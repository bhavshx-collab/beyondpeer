"""An optional public goal and private invitations to scheduled text conversations."""

import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class PlanPreferences(Base):
    __tablename__ = "plan_preferences"

    user_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    accepting: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    goal: Mapped[str | None] = mapped_column(String(24))
    visible_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ChatPlan(Base):
    __tablename__ = "chat_plans"
    __table_args__ = (
        CheckConstraint("sender_id <> recipient_id", name="ck_chat_plan_peers"),
        CheckConstraint(
            "status IN ('pending','accepted','declined','cancelled')", name="ck_chat_plan_status"
        ),
        Index("ix_chat_plan_sender", "sender_id", "starts_at"),
        Index("ix_chat_plan_recipient", "recipient_id", "starts_at"),
    )

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid.uuid4())
    )
    sender_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), ForeignKey("users.id", ondelete="CASCADE")
    )
    recipient_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), ForeignKey("users.id", ondelete="CASCADE")
    )
    goal: Mapped[str] = mapped_column(String(24))
    topic: Mapped[str] = mapped_column(String(255))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    conversation_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), ForeignKey("conversations.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
