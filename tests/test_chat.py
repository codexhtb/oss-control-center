"""Shared staff chat: persistence, access, cursors, idempotency and reconnect."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import URL, Engine
from sqlalchemy.orm import Session, sessionmaker

from app.api.v1.chat import _poll
from app.core.config import get_settings
from app.db.session import get_session
from app.main import create_app
from app.modules.chat.models import ChatMessage
from app.modules.identity.crypto import hash_password
from app.modules.identity.models import User
from app.modules.identity.roles import Role

ORIGIN = "https://oss.example.test"
PASSWORD = "A-long-test-password-42!"


@pytest.fixture
def chat_engine(isolated_postgres_url: URL, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv(
        "ALEMBIC_DATABASE_URL", isolated_postgres_url.render_as_string(hide_password=False)
    )
    command.upgrade(Config(str(Path(__file__).resolve().parents[1] / "alembic.ini")), "head")
    engine = create_engine(isolated_postgres_url)
    yield engine
    engine.dispose()


@pytest.fixture
def chat_clients(chat_engine: Engine, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("AUTH_ALLOW_HTTP_LOOPBACK", "false")
    monkeypatch.setenv("AUTH_HASH_KEY", "test-only-key-with-at-least-32-bytes")
    get_settings.cache_clear()
    app = create_app()
    factory = sessionmaker(chat_engine, expire_on_commit=False)

    def test_session():
        with factory() as db:
            yield db

    app.dependency_overrides[get_session] = test_session
    with Session(chat_engine) as db:
        for name, role, active in [
            ("operator", Role.OPERATOR, True),
            ("engineer", Role.ENGINEER, True),
            ("admin", Role.ADMIN, True),
            ("inactive", Role.OPERATOR, False),
        ]:
            db.add(
                User(
                    login=name,
                    display_name=name.title(),
                    role=role,
                    password_hash=hash_password(PASSWORD),
                    is_active=active,
                )
            )
        db.commit()
    try:
        with (
            TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as operator,
            TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as engineer,
            TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as admin,
        ):
            for client, login in [(operator, "operator"), (engineer, "engineer"), (admin, "admin")]:
                assert (
                    client.post(
                        "/api/v1/auth/login", json={"login": login, "password": PASSWORD}
                    ).status_code
                    == 200
                )
            yield operator, engineer, admin
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def send(
    client: TestClient,
    body: str,
    client_id: str | None = None,
    reply_to_message_id: int | None = None,
):
    return client.post(
        "/api/v1/chat/messages",
        json={
            "body": body,
            "client_id": client_id or str(uuid4()),
            "reply_to_message_id": reply_to_message_id,
        },
        headers={"X-CSRF-Token": client.cookies["oss_csrf"]},
    )


def read(client: TestClient, through_id: int):
    return client.post(
        "/api/v1/chat/read",
        json={"through_id": through_id},
        headers={"X-CSRF-Token": client.cookies["oss_csrf"]},
    )


def remove(client: TestClient, message_id: int, *, csrf: bool = True):
    headers = {"X-CSRF-Token": client.cookies["oss_csrf"]} if csrf else {}
    return client.delete(f"/api/v1/chat/messages/{message_id}", headers=headers)


def test_admin_deletes_any_message_and_reconnects(chat_engine: Engine, chat_clients):
    operator, engineer, admin = chat_clients
    client_id = str(uuid4())
    message = send(operator, "Private text to erase", client_id).json()
    message_id = message["id"]
    event_cursor = engineer.get("/api/v1/chat/summary").json()["latest_event_id"]
    assert remove(operator, message_id).status_code == 403
    assert remove(engineer, message_id).status_code == 403
    assert remove(admin, message_id, csrf=False).status_code == 403
    assert remove(admin, message_id).status_code == 204
    assert remove(admin, message_id).status_code == 204
    assert admin.get("/api/v1/chat/messages").json()["items"] == []
    assert engineer.get("/api/v1/chat/summary").json()["unread_count"] == 0
    assert _poll(chat_engine, engineer.cookies["oss_session"], event_cursor) == [
        {"id": event_cursor + 1, "type": "delete", "data": {"message_id": message_id}}
    ]
    assert send(operator, "Private text to erase", client_id).status_code == 409
    with Session(chat_engine) as db:
        stored = db.get(ChatMessage, message_id)
        assert stored is not None and stored.body == "" and stored.deleted_by is not None
        assert db.scalar(text("SELECT count(*) FROM chat_events WHERE event_type='DELETE'")) == 1
        assert (
            db.scalar(
                text(
                    "SELECT count(*) FROM identity_audit_events "
                    "WHERE details::text LIKE '%Private text to erase%'"
                )
            )
            == 0
        )


def test_admin_delete_respects_saved_grant(chat_engine: Engine, chat_clients):
    operator, _, admin = chat_clients
    message_id = send(operator, "Test grant").json()["id"]
    with Session(chat_engine) as db:
        db.execute(text("UPDATE app_users SET permissions_customized = true WHERE login = 'admin'"))
        db.commit()
    assert remove(admin, message_id).status_code == 403
    assert operator.get("/api/v1/chat/messages").json()["items"][0]["id"] == message_id


def test_chat_send_history_unread_read_and_reconnect(chat_engine: Engine, chat_clients):
    operator, engineer, admin = chat_clients
    assert operator.get("/api/v1/chat/summary").json()["unread_count"] == 0
    first = send(operator, "  Первая строка\nВторая строка  ")
    assert first.status_code == 201
    item = first.json()
    assert item["body"] == "Первая строка\nВторая строка"
    assert item["sender_name"] == "Operator"
    assert operator.get("/api/v1/chat/summary").json()["unread_count"] == 0
    assert engineer.get("/api/v1/chat/summary").json()["unread_count"] == 1
    assert admin.get("/api/v1/chat/summary").json()["unread_count"] == 1
    assert engineer.get("/api/v1/chat/messages").json()["items"] == [item]
    assert read(engineer, item["id"]).json()["unread_count"] == 0
    assert read(engineer, 0).json()["last_read_id"] == item["id"]
    assert admin.get("/api/v1/chat/summary").json()["unread_count"] == 1
    second = send(admin, "Ответ").json()
    assert [m["id"] for m in operator.get("/api/v1/chat/messages?limit=1").json()["items"]] == [
        second["id"]
    ]
    older = operator.get(f"/api/v1/chat/messages?before={second['id']}").json()
    assert [m["id"] for m in older["items"]] == [item["id"]]
    # A reconnect resumes strictly after the last delivered event.
    assert [
        m["data"]["id"] for m in _poll(chat_engine, operator.cookies["oss_session"], item["id"])
    ] == [second["id"]]
    with Session(chat_engine) as db:
        assert db.scalar(select(ChatMessage).where(ChatMessage.id == item["id"])) is not None


def test_reply_survives_history_reconnect_and_target_deletion(chat_engine: Engine, chat_clients):
    operator, engineer, admin = chat_clients
    original = send(operator, "Исходный вопрос").json()
    cursor = engineer.get("/api/v1/chat/summary").json()["latest_event_id"]
    client_id = str(uuid4())
    reply = send(engineer, "Ответ оператору", client_id, original["id"])
    assert reply.status_code == 201
    expected = {
        "id": original["id"],
        "sender_name": "Operator",
        "body": "Исходный вопрос",
        "deleted": False,
    }
    assert reply.json()["reply_to"] == expected
    assert send(engineer, "Ответ оператору", client_id, original["id"]).status_code == 200
    assert send(engineer, "Ответ оператору", client_id).status_code == 409
    assert operator.get("/api/v1/chat/messages?limit=1").json()["items"][0]["reply_to"] == expected
    event = _poll(chat_engine, operator.cookies["oss_session"], cursor)[0]
    assert event["data"]["reply_to"] == expected
    assert send(engineer, "Нет исходного", reply_to_message_id=999999).status_code == 404
    assert send(engineer, "Неверный ID", reply_to_message_id=-1).status_code == 422

    assert remove(admin, original["id"]).status_code == 204
    history = operator.get("/api/v1/chat/messages").json()["items"]
    assert len(history) == 1
    assert history[0]["reply_to"] == {**expected, "body": None, "deleted": True}
    assert "Исходный вопрос" not in str(history)
    assert send(engineer, "На удалённое", reply_to_message_id=original["id"]).status_code == 404


def test_chat_idempotency_validation_and_inactive_account(chat_engine: Engine, chat_clients):
    operator, engineer, _ = chat_clients
    client_id = str(uuid4())
    first = send(operator, "Same", client_id)
    assert first.status_code == 201
    repeated = send(operator, "Same", client_id)
    assert repeated.status_code == 200
    assert repeated.json()["id"] == first.json()["id"]
    assert send(operator, "Different", client_id).status_code == 409
    assert engineer.get("/api/v1/chat/summary").json()["unread_count"] == 1
    assert send(operator, " ").status_code == 422
    assert send(operator, "x" * 2001).status_code == 422
    assert (
        operator.post(
            "/api/v1/chat/messages",
            json={"body": "x", "client_id": str(uuid4()), "sender_id": str(uuid4())},
            headers={"X-CSRF-Token": operator.cookies["oss_csrf"]},
        ).status_code
        == 422
    )
    assert (
        operator.post(
            "/api/v1/chat/messages", json={"body": "x", "client_id": str(uuid4())}
        ).status_code
        == 403
    )
    assert read(operator, 999999).status_code == 422
    with Session(chat_engine) as db:
        db.execute(text("UPDATE app_users SET is_active = false WHERE login = 'operator'"))
        db.commit()
    assert operator.get("/api/v1/chat/messages").status_code == 401
    assert send(operator, "Denied").status_code == 401
    assert _poll(chat_engine, operator.cookies["oss_session"], 0) is None


def test_chat_concurrent_senders_and_rate_limit(chat_clients):
    operator, engineer, _ = chat_clients
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda pair: send(pair[0], pair[1]),
                [(operator, "operator message"), (engineer, "engineer message")],
            )
        )
    assert [result.status_code for result in results] == [201, 201]
    assert results[0].json()["id"] != results[1].json()["id"]
    for index in range(11):
        assert send(operator, f"Message {index}").status_code == 201
    assert send(operator, "Rate limit").status_code == 429


def edit(client, message, body, version=1, csrf=True):
    return client.patch(
        f"/api/v1/chat/messages/{message}",
        json={"body": body, "expected_version": version},
        headers={"X-CSRF-Token": client.cookies["oss_csrf"]} if csrf else {},
    )


def pin(client, message, method="put", csrf=True):
    return getattr(client, method)(
        f"/api/v1/chat/pins/{message}",
        headers={"X-CSRF-Token": client.cookies["oss_csrf"]} if csrf else {},
    )


def test_edit_author_version_history_and_repeat(chat_engine, chat_clients):
    operator, engineer, admin = chat_clients
    client_id = str(uuid4())
    original = send(operator, "Исходный текст", client_id).json()
    mid = original["id"]
    cursor = operator.get("/api/v1/chat/summary").json()["latest_event_id"]
    assert edit(engineer, mid, "Чужое изменение").status_code == 403
    assert edit(admin, mid, "Администратор тоже не автор").status_code == 403
    assert edit(operator, mid, "Без CSRF", csrf=False).status_code == 403
    result = edit(operator, mid, "Новый текст\nIP: 192.0.2.1 <script>alert(1)</script>")
    assert result.status_code == 200
    assert result.json()["version"] == 2 and result.json()["edited_at"] is not None
    assert edit(operator, mid, result.json()["body"]).status_code == 200
    assert edit(operator, mid, "Устаревшее изменение").status_code == 409
    assert edit(operator, mid, " ", version=2).status_code == 422
    assert edit(operator, mid, "x" * 2001, version=2).status_code == 422
    assert send(operator, "Исходный текст", client_id).status_code == 200
    assert len(_poll(chat_engine, engineer.cookies["oss_session"], cursor)) == 1
    assert _poll(chat_engine, engineer.cookies["oss_session"], cursor)[0]["type"] == "edit"
    assert _poll(chat_engine, engineer.cookies["oss_session"], cursor)[0]["data"]["version"] == 2
    with Session(chat_engine) as db:
        assert db.scalar(text("SELECT count(*) FROM chat_message_revisions")) == 1
        assert db.scalar(text("SELECT body FROM chat_message_revisions")) == "Исходный текст"
        assert (
            db.scalar(
                text(
                    "SELECT count(*) FROM identity_audit_events WHERE action='chat_message_edited'"
                )
            )
            == 1
        )
    assert remove(admin, mid).status_code == 204
    assert edit(operator, mid, "Нельзя вернуть удалённое", version=2).status_code == 404


def test_concurrent_edits_do_not_overwrite(chat_clients):
    operator, _, _ = chat_clients
    message = send(operator, "Первая версия").json()
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(lambda body: edit(operator, message["id"], body), ["Вторая A", "Вторая B"])
        )
    assert sorted(result.status_code for result in results) == [200, 409]


def test_pins_permissions_sync_delete_and_idempotency(chat_engine, chat_clients):
    operator, engineer, admin = chat_clients
    one = send(operator, "Закреплённое сообщение").json()["id"]
    two = send(engineer, "Второе закрепление").json()["id"]
    assert operator.get("/api/v1/chat/pins").json() == {"items": [], "can_manage": False}
    assert pin(operator, one).status_code == 403
    assert pin(engineer, one).status_code == 403
    assert pin(admin, one, csrf=False).status_code == 403
    assert pin(admin, one).status_code == 204
    assert pin(admin, one).status_code == 204
    assert pin(admin, two).status_code == 204
    assert len(operator.get("/api/v1/chat/pins").json()["items"]) == 2
    assert [event["type"] for event in _poll(chat_engine, operator.cookies["oss_session"], 2)] == [
        "pins",
        "pins",
    ]
    with Session(chat_engine) as db:
        db.execute(text("UPDATE app_users SET permissions_customized=true WHERE login='admin'"))
        db.commit()
    assert pin(admin, one, method="delete").status_code == 403
    # Privilege is identified by login, never by the mutable display name.
    with Session(chat_engine) as db:
        db.execute(text("UPDATE app_users SET display_name='nik' WHERE login='operator'"))
        db.execute(text("UPDATE app_users SET login='nik' WHERE login='engineer'"))
        db.commit()
    assert pin(operator, one, method="delete").status_code == 403
    assert pin(engineer, one, method="delete").status_code == 204
    assert pin(engineer, one, method="delete").status_code == 204
    assert engineer.get("/api/v1/chat/messages").json()["items"][1]["sender_login"] == "nik"


def test_mentions_center_privacy_edit_dedup_and_deleted_message(chat_engine, chat_clients):
    operator, engineer, admin = chat_clients
    message = send(operator, "@engineer @ENGINEER @operator @inactive @missing вопрос").json()
    assert len(message["mentions"]) == 2
    assert {mention["login"] for mention in message["mentions"]} == {"operator", "engineer"}
    response = engineer.get("/api/v1/notifications/center").json()
    assert response["unread_count"] == 1
    notice = response["items"][0]
    assert notice["source"] == "chat_mention" and notice["chat_message_id"] == message["id"]
    assert notice["ticket_id"] is None
    assert operator.get("/api/v1/notifications/center").json()["unread_count"] == 0
    path = f"/api/v1/notifications/center/chat_mention/{notice['id']}/read"
    assert (
        operator.post(path, headers={"X-CSRF-Token": operator.cookies["oss_csrf"]}).status_code
        == 404
    )
    assert (
        engineer.post(path, headers={"X-CSRF-Token": engineer.cookies["oss_csrf"]}).status_code
        == 204
    )
    assert edit(operator, message["id"], "@engineer уточнение @admin").status_code == 200
    assert engineer.get("/api/v1/notifications/center").json()["unread_count"] == 0
    assert admin.get("/api/v1/notifications/center").json()["unread_count"] == 1
    assert edit(operator, message["id"], "Без упоминания", version=2).status_code == 200
    assert edit(operator, message["id"], "@engineer ещё раз", version=3).status_code == 200
    assert engineer.get("/api/v1/notifications/center").json()["unread_count"] == 0
    with Session(chat_engine) as db:
        assert db.scalar(text("SELECT count(*) FROM chat_mention_notifications")) == 2
    assert remove(admin, message["id"]).status_code == 204
    assert admin.get("/api/v1/notifications/center").json()["unread_count"] == 0


def test_employee_search_and_bounded_context(chat_engine, chat_clients):
    operator, engineer, admin = chat_clients
    found = operator.get("/api/v1/chat/employees?q=Eng").json()
    assert [user["login"] for user in found] == ["engineer"]
    assert set(found[0]) == {"id", "login", "display_name"}
    assert len(operator.get("/api/v1/chat/employees").json()) == 3
    assert operator.get("/api/v1/chat/employees?q=%").json() == []
    first = send(operator, "Давно").json()
    # Synthetic SQL fixture avoids the public send rate limit.
    with Session(chat_engine) as db:
        sender = db.scalar(select(User).where(User.login == "engineer"))
        for index in range(105):
            db.add(
                ChatMessage(
                    room_id=UUID("00000000-0000-4000-8000-000000000001"),
                    sender_id=sender.id,
                    sender_name=sender.display_name,
                    client_id=uuid4(),
                    body=f"History {index}",
                )
            )
        db.commit()
    page = operator.get(f"/api/v1/chat/messages/{first['id']}/context").json()
    assert len(page["items"]) == 21 and page["items"][0]["id"] == first["id"]
    assert page["next_after"] is not None
    newer = operator.get(f"/api/v1/chat/messages?after={page['next_after']}&limit=40").json()
    assert len(newer["items"]) == 40
    assert operator.get("/api/v1/chat/messages?before=1&after=2").status_code == 422
    assert remove(admin, first["id"]).status_code == 204
    assert engineer.get(f"/api/v1/chat/messages/{first['id']}/context").status_code == 404
    assert engineer.get("/api/v1/chat/messages/999999/context").status_code == 404


def test_new_operations_reject_foreign_origin_and_room(chat_engine, chat_clients):
    operator, _, admin = chat_clients
    message = send(operator, "Проверка границ").json()["id"]
    headers = {"X-CSRF-Token": operator.cookies["oss_csrf"], "Origin": "https://evil.test"}
    assert (
        operator.patch(
            f"/api/v1/chat/messages/{message}",
            headers=headers,
            json={"body": "Подмена", "expected_version": 1},
        ).status_code
        == 403
    )
    assert (
        admin.put(
            f"/api/v1/chat/pins/{message}",
            headers={
                "X-CSRF-Token": admin.cookies["oss_csrf"],
                "Origin": "https://evil.test",
            },
        ).status_code
        == 403
    )
    assert operator.get("/api/v1/chat/messages/999999999999999999999/context").status_code == 422
    with Session(chat_engine) as db:
        room_id = uuid4()
        db.execute(
            text("INSERT INTO chat_rooms (id, kind, slug) VALUES (:id, 'DIRECT', 'test-direct')"),
            {"id": room_id},
        )
        db.execute(
            text("UPDATE chat_messages SET room_id=:room WHERE id=:id"),
            {"room": room_id, "id": message},
        )
        db.commit()
    assert operator.get(f"/api/v1/chat/messages/{message}/context").status_code == 404
    assert edit(operator, message, "Чужая комната").status_code == 404
    assert pin(admin, message).status_code == 404


def test_aurora_migration_refuses_to_erase_revision_history(chat_engine, chat_clients):
    operator, _, _ = chat_clients
    message = send(operator, "История должна сохраниться").json()["id"]
    assert edit(operator, message, "Текущий текст").status_code == 200
    with pytest.raises(RuntimeError, match="roll back application images"):
        command.downgrade(
            Config(str(Path(__file__).resolve().parents[1] / "alembic.ini")),
            "0055_field_work_details",
        )
    with Session(chat_engine) as db:
        assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0056_chat_aurora"
        assert (
            db.scalar(text("SELECT body FROM chat_message_revisions"))
            == "История должна сохраниться"
        )


def test_mention_keeps_user_id_when_login_is_renamed_or_reused(chat_engine, chat_clients):
    operator, _, _ = chat_clients
    message = send(operator, "@engineer вопрос").json()
    original_id = message["mentions"][0]["user_id"]
    with Session(chat_engine) as db:
        db.execute(text("UPDATE app_users SET login='renamed-engineer' WHERE login='engineer'"))
        replacement = User(
            login="engineer",
            display_name="Another engineer",
            role=Role.ENGINEER,
            password_hash=hash_password(PASSWORD),
        )
        db.add(replacement)
        db.commit()
        replacement_id = replacement.id
    edited = edit(operator, message["id"], "@engineer @renamed-engineer уточнение").json()
    assert len(edited["mentions"]) == 2
    assert {mention["user_id"] for mention in edited["mentions"]} == {original_id}
    with Session(chat_engine) as db:
        assert (
            db.scalar(
                text("SELECT count(*) FROM chat_mention_notifications WHERE recipient_id=:id"),
                {"id": replacement_id},
            )
            == 0
        )
