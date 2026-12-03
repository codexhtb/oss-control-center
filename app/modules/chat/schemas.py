"""Public chat contracts. Sender identity is always taken from the session."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class SendChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: UUID
    body: str = Field(min_length=1, max_length=2000)
    reply_to_message_id: int | None = Field(default=None, ge=1)


class ChatReplyView(BaseModel):
    id: int
    sender_name: str
    body: str | None
    deleted: bool


class ChatMentionView(BaseModel):
    user_id: UUID
    login: str
    display_name: str


class EditChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str = Field(min_length=1, max_length=2000)
    expected_version: int = Field(ge=1)


class ChatMessageView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    sender_id: UUID
    sender_name: str
    sender_login: str | None = None
    version: int = 1
    edited_at: datetime | None = None
    mentions: list[ChatMentionView] = Field(default_factory=list)
    body: str
    created_at: datetime
    reply_to: ChatReplyView | None = None


class ChatHistory(BaseModel):
    items: list[ChatMessageView]
    next_before: int | None
    next_after: int | None = None


class ChatSummary(BaseModel):
    latest_id: int
    latest_event_id: int
    last_read_id: int
    unread_count: int


class MarkChatRead(BaseModel):
    through_id: int = Field(ge=0)


class ChatPins(BaseModel):
    items: list[ChatMessageView]
    can_manage: bool


class ChatEmployee(BaseModel):
    id: UUID
    login: str
    display_name: str
