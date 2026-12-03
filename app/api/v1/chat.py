"""Authenticated shared staff chat and resumable message stream."""

import asyncio
import json
from typing import Annotated

from fastapi import APIRouter, Path, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.api.v1.identity import SESSION_COOKIE, CsrfIdentityDep, CurrentIdentityDep, SessionDep
from app.core.errors import ApiError
from app.modules.chat.schemas import (
    ChatEmployee,
    ChatHistory,
    ChatMessageView,
    ChatPins,
    ChatSummary,
    EditChatMessage,
    MarkChatRead,
    SendChatMessage,
)
from app.modules.chat.service import (
    can_pin,
    delete_message,
    edit_message,
    employees,
    events_after,
    latest_event_id,
    list_messages,
    mark_read,
    message_context,
    message_views,
    newer_messages,
    pinned_messages,
    read_summary,
    send_message,
    set_pin,
)
from app.modules.identity.service import current_identity

router = APIRouter(prefix="/chat", tags=["chat"])
MessageId = Annotated[int, Path(ge=1, le=9007199254740991)]


@router.get("/summary", response_model=ChatSummary)
def summary(identity: CurrentIdentityDep, db: SessionDep) -> dict[str, int]:
    return read_summary(db, identity.user.id)


@router.get("/messages", response_model=ChatHistory)
def history(
    identity: CurrentIdentityDep,
    db: SessionDep,
    before: int | None = Query(default=None, ge=1),
    after: int | None = Query(default=None, ge=1),
    limit: int = Query(default=40, ge=1, le=100),
) -> ChatHistory:
    if before is not None and after is not None:
        raise ApiError(422, "invalid_chat_cursor", "Choose before or after")
    if after is not None:
        items, next_after = newer_messages(db, after=after, limit=limit)
        return ChatHistory(items=message_views(db, items), next_before=None, next_after=next_after)
    items, next_before = list_messages(db, before=before, limit=limit)
    return ChatHistory(
        items=message_views(db, items),
        next_before=next_before,
    )


@router.post("/messages", response_model=ChatMessageView)
def send(
    payload: SendChatMessage,
    response: Response,
    identity: CsrfIdentityDep,
    db: SessionDep,
) -> ChatMessageView:
    message, created = send_message(
        db,
        sender_id=identity.user.id,
        client_id=payload.client_id,
        body=payload.body,
        reply_to_message_id=payload.reply_to_message_id,
    )
    response.status_code = 201 if created else 200
    return message_views(db, [message])[0]


@router.post("/read", response_model=ChatSummary)
def read(payload: MarkChatRead, identity: CsrfIdentityDep, db: SessionDep) -> dict[str, int]:
    return mark_read(db, identity.user.id, payload.through_id)


@router.delete("/messages/{message_id}", status_code=204)
def delete(message_id: MessageId, identity: CsrfIdentityDep, db: SessionDep) -> Response:
    if message_id < 1:
        raise ApiError(422, "invalid_chat_message_id", "Invalid message ID")
    delete_message(db, actor_id=identity.user.id, message_id=message_id)
    return Response(status_code=204)


@router.get("/employees", response_model=list[ChatEmployee])
def mention_employees(
    identity: CurrentIdentityDep, db: SessionDep, q: str = Query("", max_length=64)
):
    return [
        ChatEmployee(id=user.id, login=user.login, display_name=user.display_name)
        for user in employees(db, q)
    ]


@router.get("/pins", response_model=ChatPins)
def pins(identity: CurrentIdentityDep, db: SessionDep):
    return ChatPins(
        items=message_views(db, pinned_messages(db)), can_manage=can_pin(db, identity.user)
    )


@router.get("/messages/{message_id}/context", response_model=ChatHistory)
def context(message_id: MessageId, identity: CurrentIdentityDep, db: SessionDep):
    return message_context(db, message_id)


@router.patch("/messages/{message_id}", response_model=ChatMessageView)
def edit(
    message_id: MessageId, payload: EditChatMessage, identity: CsrfIdentityDep, db: SessionDep
):
    return message_views(
        db,
        [
            edit_message(
                db,
                actor_id=identity.user.id,
                message_id=message_id,
                body=payload.body,
                expected_version=payload.expected_version,
            )
        ],
    )[0]


@router.put("/pins/{message_id}", status_code=204)
def pin(message_id: MessageId, identity: CsrfIdentityDep, db: SessionDep):
    set_pin(db, actor_id=identity.user.id, message_id=message_id, pinned=True)


@router.delete("/pins/{message_id}", status_code=204)
def unpin(message_id: MessageId, identity: CsrfIdentityDep, db: SessionDep):
    set_pin(db, actor_id=identity.user.id, message_id=message_id, pinned=False)


def _poll(engine: Engine, token: str | None, cursor: int) -> list[dict] | None:
    with Session(engine) as db:
        try:
            identity = current_identity(db, token)
            if identity.user.must_change_password:
                return None
        except ApiError:
            return None
        result = []
        events = events_after(db, cursor)
        views = dict(
            zip(
                (message.id for _, message in events),
                message_views(db, [message for _, message in events]),
                strict=True,
            )
        )
        for event, message in events:
            if event.event_type in {"PIN", "UNPIN"}:
                result.append({"id": event.id, "type": "pins", "data": {}})
            elif event.event_type == "DELETE":
                result.append(
                    {"id": event.id, "type": "delete", "data": {"message_id": message.id}}
                )
            elif message.deleted_at is None:
                result.append(
                    {
                        "id": event.id,
                        "type": "edit" if event.event_type == "EDIT" else "message",
                        "data": views[message.id].model_dump(mode="json"),
                    }
                )
            else:
                result.append({"id": event.id, "type": "skip", "data": {}})
        return result


@router.get("/events")
async def events(
    request: Request,
    identity: CurrentIdentityDep,
    db: SessionDep,
    after: int | None = Query(default=None, ge=0),
) -> StreamingResponse:
    del identity  # The dependency authenticates before the stream starts.
    last_event = request.headers.get("last-event-id")
    if last_event is not None:
        if not last_event.isdecimal() or len(last_event) > 20:
            raise ApiError(422, "invalid_chat_cursor", "Invalid event cursor")
        cursor = int(last_event)
    else:
        cursor = after if after is not None else latest_event_id(db)
    if cursor > latest_event_id(db):
        raise ApiError(422, "invalid_chat_cursor", "Event cursor is ahead of the room")

    engine = db.get_bind()
    token = request.cookies.get(SESSION_COOKIE)

    async def stream():
        nonlocal cursor
        idle = 0
        while not await request.is_disconnected():
            batch = await asyncio.to_thread(_poll, engine, token, cursor)
            if batch is None:
                return
            if batch:
                idle = 0
                for item in batch:
                    cursor = item["id"]
                    if item["type"] == "skip":
                        continue
                    payload = json.dumps(item["data"], ensure_ascii=False)
                    yield f"id: {cursor}\nevent: {item['type']}\ndata: {payload}\n\n"
            else:
                idle += 1
                if idle >= 20:
                    idle = 0
                    yield ": keepalive\n\n"
            await asyncio.sleep(0.75)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
