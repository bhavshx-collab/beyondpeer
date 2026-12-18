"""Add opt-in goals and scheduled chat invitations."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0006_chat_plans"
down_revision = "0005_add_google_oauth"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "plan_preferences",
        sa.Column("user_id", UUID(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("accepting", sa.Boolean(), nullable=False),
        sa.Column("goal", sa.String(24)),
        sa.Column("visible_until", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "chat_plans",
        sa.Column("id", UUID(), primary_key=True),
        sa.Column("sender_id", UUID(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("recipient_id", UUID(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("goal", sa.String(24), nullable=False),
        sa.Column("topic", sa.String(255), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("conversation_id", UUID(), sa.ForeignKey("conversations.id", ondelete="SET NULL")),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("sender_id <> recipient_id", name="ck_chat_plan_peers"),
        sa.CheckConstraint(
            "status IN ('pending','accepted','declined','cancelled')", name="ck_chat_plan_status"
        ),
    )
    op.create_index("ix_chat_plan_sender", "chat_plans", ["sender_id", "starts_at"])
    op.create_index("ix_chat_plan_recipient", "chat_plans", ["recipient_id", "starts_at"])


def downgrade():
    op.drop_table("chat_plans")
    op.drop_table("plan_preferences")
