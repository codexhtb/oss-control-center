"""Synthetic identities and long history, only in the disposable Aurora database."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.engine import get_engine
from app.modules.chat.models import ChatEvent, ChatMessage
from app.modules.chat.service import STAFF_ROOM_ID
from app.modules.identity.crypto import hash_password
from app.modules.identity.models import User
from app.modules.identity.roles import Role


def main():
    settings = Settings.from_env()
    if settings.postgres_db != "oss_chat_aurora_test" or settings.app_env != "dev":
        raise SystemExit("Disposable Aurora database required")
    credentials = json.loads(Path("/run/dev-users.json").read_text())
    with Session(get_engine()) as db:
        if db.scalar(select(func.count()).select_from(User)):
            raise SystemExit("Acceptance database must be empty")
        users = []
        for login, label, role, credential in (
            ("nik", "Инженер Aurora", Role.ENGINEER, "dev-engineer"),
            ("bezhan", "Администратор Aurora", Role.ADMIN, "dev-admin"),
            ("dev-operator", "Оператор · тест", Role.OPERATOR, "dev-operator"),
        ):
            user = User(
                login=login,
                display_name=label,
                role=role,
                password_hash=hash_password(credentials[credential]),
            )
            db.add(user)
            users.append(user)
        db.flush()
        for index in range(300):
            sender = users[index % 3]
            message = ChatMessage(
                room_id=STAFF_ROOM_ID,
                sender_id=sender.id,
                sender_name=sender.display_name,
                created_at=datetime.now(UTC) - timedelta(days=1, seconds=300 - index),
                client_id=uuid4(),
                body=(
                    "Синтетическая история "
                    + str(index + 1)
                    + ". Проверка связи команды и качества интерфейса."
                ),
            )
            db.add(message)
            db.flush()
            db.add(ChatEvent(room_id=STAFF_ROOM_ID, message_id=message.id, event_type="MESSAGE"))
        db.commit()
    print("Synthetic Aurora users and 300 messages ready")


if __name__ == "__main__":
    main()
