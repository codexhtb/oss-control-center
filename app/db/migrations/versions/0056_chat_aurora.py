"""Additive staff chat editing, pins and durable mentions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0056_chat_aurora"
down_revision = "0055_field_work_details"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "chat_messages",
        sa.Column(
            "version",
            sa.Integer(),
            nullable=False,
            server_default="1",
        ),
    )
    op.add_column("chat_messages", sa.Column("edited_at", sa.DateTime(timezone=True)))
    op.drop_constraint("uq_chat_events_message_type", "chat_events", type_="unique")
    op.drop_constraint("ck_chat_events_type", "chat_events", type_="check")
    op.create_check_constraint(
        "ck_chat_events_type",
        "chat_events",
        "event_type IN ('MESSAGE', 'DELETE', 'EDIT', 'PIN', 'UNPIN')",
    )
    op.create_index(
        "uq_chat_events_original",
        "chat_events",
        ["message_id", "event_type"],
        unique=True,
        postgresql_where=sa.text("event_type IN ('MESSAGE', 'DELETE')"),
    )
    op.create_table(
        "chat_message_revisions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("message_id", sa.BigInteger(), sa.ForeignKey("chat_messages.id"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("body", sa.String(2000), nullable=False),
        sa.Column("actor_id", postgresql.UUID(), sa.ForeignKey("app_users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("message_id", "version", name="uq_chat_revision"),
    )
    op.create_table(
        "chat_pins",
        sa.Column(
            "message_id", sa.BigInteger(), sa.ForeignKey("chat_messages.id"), primary_key=True
        ),
        sa.Column("actor_id", postgresql.UUID(), sa.ForeignKey("app_users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_table(
        "chat_mentions",
        sa.Column(
            "message_id", sa.BigInteger(), sa.ForeignKey("chat_messages.id"), primary_key=True
        ),
        sa.Column("user_id", postgresql.UUID(), sa.ForeignKey("app_users.id"), nullable=False),
        sa.Column("login", sa.String(64), primary_key=True),
        sa.Column("display_name", sa.String(150), nullable=False),
    )
    op.create_table(
        "chat_mention_notifications",
        sa.Column("id", postgresql.UUID(), primary_key=True),
        sa.Column("message_id", sa.BigInteger(), sa.ForeignKey("chat_messages.id"), nullable=False),
        sa.Column("recipient_id", postgresql.UUID(), sa.ForeignKey("app_users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("read_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("message_id", "recipient_id", name="uq_chat_notice_recipient"),
    )
    op.create_index(
        "ix_chat_notice_recipient", "chat_mention_notifications", ["recipient_id", "read_at"]
    )


def downgrade() -> None:
    # Preserve accepted messages, revisions and read states. Roll back app images instead.
    bind = op.get_bind()
    if any(
        bind.scalar(sa.text(f"SELECT EXISTS(SELECT 1 FROM {table})"))
        for table in (
            "chat_message_revisions",
            "chat_pins",
            "chat_mentions",
            "chat_mention_notifications",
        )
    ) or bind.scalar(
        sa.text(
            "SELECT EXISTS(SELECT 1 FROM chat_events WHERE event_type NOT IN ('MESSAGE','DELETE'))"
        )
    ):
        raise RuntimeError(
            "Chat data requires 0056; roll back application images without downgrade"
        )
    for table in (
        "chat_mention_notifications",
        "chat_mentions",
        "chat_pins",
        "chat_message_revisions",
    ):
        op.drop_table(table)
    op.drop_index("uq_chat_events_original", table_name="chat_events")
    op.drop_constraint("ck_chat_events_type", "chat_events", type_="check")
    op.create_check_constraint(
        "ck_chat_events_type", "chat_events", "event_type IN ('MESSAGE', 'DELETE')"
    )
    op.create_unique_constraint(
        "uq_chat_events_message_type", "chat_events", ["message_id", "event_type"]
    )
    op.drop_column("chat_messages", "edited_at")
    op.drop_column("chat_messages", "version")
