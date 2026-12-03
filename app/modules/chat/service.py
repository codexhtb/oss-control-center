"""Transactional operations for the shared staff room."""

import re
from datetime import timedelta
from uuid import UUID

from sqlalchemy import delete, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.chat.models import (
    ChatEvent,
    ChatMention,
    ChatMentionNotification,
    ChatMessage,
    ChatMessageRevision,
    ChatPin,
    ChatRead,
)
from app.modules.chat.schemas import ChatMentionView, ChatMessageView, ChatReplyView
from app.modules.identity.access import effective_permissions
from app.modules.identity.models import User
from app.modules.identity.roles import Permission, Role
from app.modules.identity.service import audit, utc_now

STAFF_ROOM_ID = UUID("00000000-0000-4000-8000-000000000001")
MESSAGE_LIMIT = 2000
SEND_LIMIT_PER_MINUTE = 12


def message_views(db: Session, messages: list[ChatMessage]) -> list[ChatMessageView]:
    reply_ids = {item.reply_to_message_id for item in messages if item.reply_to_message_id}
    parents = (
        {
            item.id: item
            for item in db.scalars(
                select(ChatMessage).where(
                    ChatMessage.room_id == STAFF_ROOM_ID, ChatMessage.id.in_(reply_ids)
                )
            )
        }
        if reply_ids
        else {}
    )
    senders = (
        dict(
            db.execute(
                select(User.id, User.login).where(
                    User.id.in_({item.sender_id for item in messages}),
                    User.deleted_at.is_(None),
                )
            ).all()
        )
        if messages
        else {}
    )
    mentions: dict[int, list[ChatMentionView]] = {}
    if messages:
        for mention in db.scalars(
            select(ChatMention).where(
                ChatMention.message_id.in_([item.id for item in messages]),
            )
        ):
            mentions.setdefault(mention.message_id, []).append(
                ChatMentionView(
                    user_id=mention.user_id,
                    login=mention.login,
                    display_name=mention.display_name,
                )
            )
    views = []
    for item in messages:
        parent = parents.get(item.reply_to_message_id)
        reply = (
            ChatReplyView(
                id=parent.id,
                sender_name=parent.sender_name,
                body=parent.body[:160] if parent.deleted_at is None else None,
                deleted=parent.deleted_at is not None,
            )
            if parent
            else None
        )
        views.append(
            ChatMessageView.model_validate(item).model_copy(
                update={
                    "reply_to": reply,
                    "sender_login": senders.get(item.sender_id),
                    "mentions": mentions.get(item.id, []),
                }
            )
        )
    return views


def latest_id(db: Session) -> int:
    return (
        db.scalar(select(func.max(ChatMessage.id)).where(ChatMessage.room_id == STAFF_ROOM_ID)) or 0
    )


def latest_event_id(db: Session) -> int:
    return db.scalar(select(func.max(ChatEvent.id)).where(ChatEvent.room_id == STAFF_ROOM_ID)) or 0


def list_messages(
    db: Session, *, before: int | None, limit: int
) -> tuple[list[ChatMessage], int | None]:
    statement = select(ChatMessage).where(
        ChatMessage.room_id == STAFF_ROOM_ID, ChatMessage.deleted_at.is_(None)
    )
    if before is not None:
        statement = statement.where(ChatMessage.id < before)
    rows = list(db.scalars(statement.order_by(ChatMessage.id.desc()).limit(limit + 1)))
    older = len(rows) > limit
    items = list(reversed(rows[:limit]))
    return items, items[0].id if older and items else None


def events_after(db: Session, after: int, limit: int = 100) -> list[tuple[ChatEvent, ChatMessage]]:
    return list(
        db.execute(
            select(ChatEvent, ChatMessage)
            .join(ChatMessage, ChatMessage.id == ChatEvent.message_id)
            .where(ChatEvent.room_id == STAFF_ROOM_ID, ChatEvent.id > after)
            .order_by(ChatEvent.id)
            .limit(limit)
        )
    )


def send_message(
    db: Session,
    *,
    sender_id: UUID,
    client_id: UUID,
    body: str,
    reply_to_message_id: int | None = None,
) -> tuple[ChatMessage, bool]:
    body = body.strip()
    if not body or len(body) > MESSAGE_LIMIT:
        raise ApiError(422, "invalid_chat_message", "Message must contain 1–2000 characters")

    # Serializes commits so event IDs are ordered by visibility for SSE cursors.
    db.execute(text("SELECT pg_advisory_xact_lock(2929, 1)"))
    # Also recheck the account after the lock, including duplicate client IDs.
    sender = db.scalar(select(User).where(User.id == sender_id).with_for_update())
    if sender is None or not sender.is_active or sender.must_change_password:
        raise ApiError(401, "unauthenticated", "Authentication required")
    existing = db.scalar(
        select(ChatMessage).where(
            ChatMessage.room_id == STAFF_ROOM_ID,
            ChatMessage.sender_id == sender_id,
            ChatMessage.client_id == client_id,
        )
    )
    if existing:
        db.commit()
        if existing.deleted_at is not None:
            raise ApiError(409, "chat_message_deleted", "Message was deleted")
        original_body = (
            db.scalar(
                select(ChatMessageRevision.body).where(
                    ChatMessageRevision.message_id == existing.id,
                    ChatMessageRevision.version == 1,
                )
            )
            or existing.body
        )
        if original_body != body or existing.reply_to_message_id != reply_to_message_id:
            raise ApiError(409, "chat_client_id_conflict", "Client message ID was already used")
        return existing, False

    if reply_to_message_id is not None:
        parent = db.scalar(
            select(ChatMessage).where(
                ChatMessage.id == reply_to_message_id,
                ChatMessage.room_id == STAFF_ROOM_ID,
                ChatMessage.deleted_at.is_(None),
            )
        )
        if parent is None:
            db.rollback()
            raise ApiError(404, "chat_message_not_found", "Message not found")

    recent = (
        db.scalar(
            select(func.count())
            .select_from(ChatMessage)
            .where(
                ChatMessage.sender_id == sender_id,
                ChatMessage.created_at >= utc_now() - timedelta(minutes=1),
            )
        )
        or 0
    )
    if recent >= SEND_LIMIT_PER_MINUTE:
        db.rollback()
        raise ApiError(429, "chat_rate_limited", "Too many chat messages")

    message = ChatMessage(
        room_id=STAFF_ROOM_ID,
        sender_id=sender_id,
        sender_name=sender.display_name,
        client_id=client_id,
        body=body,
        reply_to_message_id=reply_to_message_id,
    )
    db.add(message)
    db.flush()
    _save_mentions(db, message)
    db.add(ChatEvent(room_id=STAFF_ROOM_ID, message_id=message.id, event_type="MESSAGE"))
    db.commit()
    db.refresh(message)
    return message, True


def delete_message(db: Session, *, actor_id: UUID, message_id: int) -> bool:
    # The same lock orders deletion events with sends for resumable SSE.
    db.execute(text("SELECT pg_advisory_xact_lock(2929, 1)"))
    actor = db.scalar(select(User).where(User.id == actor_id).with_for_update())
    if actor is None or not actor.is_active or actor.must_change_password:
        raise ApiError(401, "unauthenticated", "Authentication required")
    if actor.role != Role.ADMIN or Permission.CHAT_MESSAGES_DELETE not in effective_permissions(
        db, actor
    ):
        audit(db, "chat_delete_denied", "denied", actor=actor_id)
        db.commit()
        raise ApiError(403, "forbidden", "Permission denied")
    message = db.scalar(
        select(ChatMessage)
        .where(ChatMessage.room_id == STAFF_ROOM_ID, ChatMessage.id == message_id)
        .with_for_update()
    )
    if message is None:
        db.rollback()
        raise ApiError(404, "chat_message_not_found", "Message not found")
    if message.deleted_at is not None:
        db.commit()
        return False
    db.execute(delete(ChatPin).where(ChatPin.message_id == message.id))
    message.body = ""
    message.deleted_at = utc_now()
    message.deleted_by = actor_id
    db.add(ChatEvent(room_id=STAFF_ROOM_ID, message_id=message.id, event_type="DELETE"))
    audit(db, "chat_message_deleted", "success", actor=actor_id, details={"message_id": message.id})
    db.commit()
    return True


def read_summary(db: Session, user_id: UUID) -> dict[str, int]:
    cursor = (
        db.scalar(
            select(ChatRead.last_message_id).where(
                ChatRead.room_id == STAFF_ROOM_ID, ChatRead.user_id == user_id
            )
        )
        or 0
    )
    unread = (
        db.scalar(
            select(func.count())
            .select_from(ChatMessage)
            .where(
                ChatMessage.room_id == STAFF_ROOM_ID,
                ChatMessage.id > cursor,
                ChatMessage.sender_id != user_id,
                ChatMessage.deleted_at.is_(None),
            )
        )
        or 0
    )
    return {
        "latest_id": latest_id(db),
        "latest_event_id": latest_event_id(db),
        "last_read_id": cursor,
        "unread_count": unread,
    }


def mark_read(db: Session, user_id: UUID, through_id: int) -> dict[str, int]:
    if through_id > latest_id(db):
        raise ApiError(422, "invalid_chat_cursor", "Message cursor is ahead of the room")
    statement = (
        insert(ChatRead)
        .values(room_id=STAFF_ROOM_ID, user_id=user_id, last_message_id=through_id)
        .on_conflict_do_update(
            index_elements=[ChatRead.room_id, ChatRead.user_id],
            set_={
                "last_message_id": func.greatest(ChatRead.last_message_id, through_id),
                "updated_at": func.now(),
            },
        )
    )
    db.execute(statement)
    db.commit()
    return read_summary(db, user_id)


MENTION_PATTERN = re.compile(r"(?<![\w@])@([a-zA-Z0-9][a-zA-Z0-9._-]{1,63})(?![\w@])")


def _save_mentions(db: Session, message: ChatMessage) -> None:
    logins = {match.group(1).lower() for match in MENTION_PATTERN.finditer(message.body)}
    if len(logins) > 20:
        raise ApiError(422, "too_many_mentions", "Не более 20 упоминаний в сообщении")
    previous = {
        item.login: item
        for item in db.scalars(select(ChatMention).where(ChatMention.message_id == message.id))
    }
    users = (
        list(
            db.scalars(
                select(User).where(
                    or_(
                        User.login.in_(logins),
                        User.id.in_([item.user_id for item in previous.values()]),
                    ),
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
        )
        if logins
        else []
    )
    by_id = {user.id: user for user in users}
    by_login = {user.login: user for user in users}
    db.execute(delete(ChatMention).where(ChatMention.message_id == message.id))
    for login in sorted(logins):
        prior = previous.get(login)
        # Editing an existing token must never silently rebind it after a username change/reuse.
        user = by_id.get(prior.user_id) if prior else by_login.get(login)
        if user is None:
            continue
        db.add(
            ChatMention(
                message_id=message.id,
                user_id=user.id,
                login=login,
                display_name=prior.display_name if prior else user.display_name,
            )
        )
        if user.id != message.sender_id:
            db.execute(
                insert(ChatMentionNotification)
                .values(
                    message_id=message.id,
                    recipient_id=user.id,
                )
                .on_conflict_do_nothing(constraint="uq_chat_notice_recipient")
            )


def can_pin(db: Session, user: User) -> bool:
    return user.login in {"bezhan", "nik"} or (
        user.role == Role.ADMIN
        and Permission.CHAT_MESSAGES_DELETE in effective_permissions(db, user)
    )


def _locked_message(db: Session, actor_id: UUID, message_id: int) -> tuple[User, ChatMessage]:
    db.execute(text("SELECT pg_advisory_xact_lock(2929, 1)"))
    actor = db.scalar(select(User).where(User.id == actor_id).with_for_update())
    if actor is None or not actor.is_active or actor.must_change_password:
        raise ApiError(401, "unauthenticated", "Authentication required")
    message = db.scalar(
        select(ChatMessage)
        .where(
            ChatMessage.id == message_id,
            ChatMessage.room_id == STAFF_ROOM_ID,
            ChatMessage.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if message is None:
        raise ApiError(404, "chat_message_not_found", "Сообщение удалено или недоступно")
    return actor, message


def edit_message(
    db: Session, *, actor_id: UUID, message_id: int, body: str, expected_version: int
) -> ChatMessage:
    actor, message = _locked_message(db, actor_id, message_id)
    if message.sender_id != actor.id:
        raise ApiError(403, "forbidden", "Можно редактировать только свои сообщения")
    body = body.strip()
    if not body or len(body) > MESSAGE_LIMIT:
        raise ApiError(422, "invalid_chat_message", "Сообщение должно содержать 1–2000 символов")
    # Retrying the same successful edit is harmless, even with the old expected version.
    if message.body == body:
        db.commit()
        return message
    if message.version != expected_version:
        raise ApiError(
            409, "chat_edit_conflict", "Сообщение уже изменено. Откройте редактор заново"
        )
    recent = (
        db.scalar(
            select(func.count())
            .select_from(ChatMessageRevision)
            .where(
                ChatMessageRevision.actor_id == actor_id,
                ChatMessageRevision.created_at >= utc_now() - timedelta(minutes=1),
            )
        )
        or 0
    )
    if recent >= 30:
        raise ApiError(429, "chat_rate_limited", "Слишком много изменений. Подождите минуту")
    db.add(
        ChatMessageRevision(
            message_id=message.id, version=message.version, body=message.body, actor_id=actor_id
        )
    )
    message.body = body
    message.version += 1
    message.edited_at = utc_now()
    _save_mentions(db, message)
    db.add(ChatEvent(room_id=STAFF_ROOM_ID, message_id=message.id, event_type="EDIT"))
    audit(
        db,
        "chat_message_edited",
        "success",
        actor=actor_id,
        details={"message_id": message.id, "version": message.version},
    )
    db.commit()
    db.refresh(message)
    return message


def set_pin(db: Session, *, actor_id: UUID, message_id: int, pinned: bool) -> None:
    actor, message = _locked_message(db, actor_id, message_id)
    if not can_pin(db, actor):
        raise ApiError(403, "forbidden", "Нет права управлять закреплениями")
    existing = db.get(ChatPin, message_id)
    if bool(existing) == pinned:
        db.commit()
        return
    if pinned:
        if (db.scalar(select(func.count()).select_from(ChatPin)) or 0) >= 20:
            raise ApiError(409, "chat_pin_limit", "Можно закрепить до 20 сообщений")
        db.add(ChatPin(message_id=message_id, actor_id=actor_id))
    else:
        db.delete(existing)
    event_type = "PIN" if pinned else "UNPIN"
    db.add(ChatEvent(room_id=STAFF_ROOM_ID, message_id=message.id, event_type=event_type))
    audit(
        db,
        "chat_message_pinned" if pinned else "chat_message_unpinned",
        "success",
        actor=actor_id,
        details={"message_id": message_id},
    )
    db.commit()


def pinned_messages(db: Session) -> list[ChatMessage]:
    return list(
        db.scalars(
            select(ChatMessage)
            .join(ChatPin)
            .where(
                ChatMessage.room_id == STAFF_ROOM_ID,
                ChatMessage.deleted_at.is_(None),
            )
            .order_by(ChatPin.created_at.desc(), ChatMessage.id.desc())
            .limit(20)
        )
    )


def message_context(db: Session, message_id: int, limit: int = 40) -> dict:
    target = db.scalar(
        select(ChatMessage).where(
            ChatMessage.id == message_id,
            ChatMessage.room_id == STAFF_ROOM_ID,
            ChatMessage.deleted_at.is_(None),
        )
    )
    if target is None:
        raise ApiError(404, "chat_message_not_found", "Сообщение удалено или недоступно")
    older, next_before = list_messages(db, before=message_id, limit=limit // 2)
    newer, next_after = newer_messages(db, after=message_id, limit=limit // 2)
    return {
        "items": message_views(db, [*older, target, *newer]),
        "next_before": next_before,
        "next_after": next_after,
    }


def newer_messages(db: Session, *, after: int, limit: int) -> tuple[list[ChatMessage], int | None]:
    rows = list(
        db.scalars(
            select(ChatMessage)
            .where(
                ChatMessage.room_id == STAFF_ROOM_ID,
                ChatMessage.deleted_at.is_(None),
                ChatMessage.id > after,
            )
            .order_by(ChatMessage.id)
            .limit(limit + 1)
        )
    )
    items = rows[:limit]
    return items, items[-1].id if len(rows) > limit else None


def employees(db: Session, query: str) -> list[User]:
    statement = select(User).where(User.is_active.is_(True), User.deleted_at.is_(None))
    query = query.strip()[:64]
    if query:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        statement = statement.where(
            or_(
                User.login.ilike(f"{escaped}%", escape="\\"),
                User.display_name.ilike(f"%{escaped}%", escape="\\"),
            )
        )
    return list(db.scalars(statement.order_by(User.display_name, User.id).limit(20)))
