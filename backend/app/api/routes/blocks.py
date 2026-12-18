"""
Studable API — Block/Unblock REST endpoints (Phase 7).

Endpoints:
  GET    /api/v1/blocks             – list users I've blocked
  POST   /api/v1/users/{id}/block   – block a user
  DELETE /api/v1/users/{id}/block   – unblock a user
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from redis.asyncio import Redis
from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.orm import Session

from app.core.dependencies import get_current_user, get_db
from app.core.pubsub import publish_to_user
from app.core.redis import get_redis
from app.models.block import Block
from app.models.connection import Connection
from app.models.notification import Notification
from app.models.plan import ChatPlan
from app.models.conversation import Conversation
from app.models.user import User
from app.services.matching_service import format_peer_summary
from app.services.presence_service import PresenceStatus, set_presence

router = APIRouter(tags=["Blocks"])


class BlockedUserOut(BaseModel):
    blocked_id: str
    blocked_at: str
    user: Optional[dict[str, Any]] = None


@router.get("/blocks", summary="List blocked users")
def list_blocks(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[BlockedUserOut]:
    rows = db.execute(
        select(Block).where(Block.blocker_id == current_user.id)
    ).scalars().all()
    if not rows:
        return []
    ids = [b.blocked_id for b in rows]
    users = db.execute(select(User).where(User.id.in_(ids))).scalars().all()
    user_map = {u.id: u for u in users}
    return [
        BlockedUserOut(
            blocked_id=b.blocked_id,
            blocked_at=b.created_at.isoformat(),
            user=format_peer_summary(user_map[b.blocked_id]) if b.blocked_id in user_map else None,
        )
        for b in rows
    ]


@router.post("/users/{user_id}/block", status_code=status.HTTP_201_CREATED, summary="Block a user")
async def block_user(
    user_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
) -> dict:
    if user_id == current_user.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot block yourself")
    target = db.get(User, user_id)
    if target is None or target.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    ids = [current_user.id, user_id]
    db.execute(select(User.id).where(User.id.in_(ids)).order_by(User.id).with_for_update()).all()
    existing = db.execute(
        select(Block).where(and_(Block.blocker_id == current_user.id, Block.blocked_id == user_id))
    ).scalar_one_or_none()
    if existing:
        return {"blocked": True, "already_blocked": True}

    block = Block(blocker_id=current_user.id, blocked_id=user_id)
    db.add(block)

    # Remove any pending/accepted connection between the pair
    conns = db.execute(
        select(Connection).where(
            or_(
                and_(Connection.requester_id == current_user.id, Connection.recipient_id == user_id),
                and_(Connection.requester_id == user_id, Connection.recipient_id == current_user.id),
            )
        )
    ).scalars().all()
    removed_conn_ids = [c.id for c in conns]
    for c in conns:
        db.delete(c)

    # Unblocking later must not reactivate a scheduled invitation.
    db.execute(update(ChatPlan).where(
        ChatPlan.sender_id.in_(ids), ChatPlan.recipient_id.in_(ids),
        ChatPlan.status.in_(["pending", "accepted"]),
    ).values(status="cancelled"))

    db.execute(delete(Notification).where(
        Notification.type == "chat_plan", Notification.user_id.in_(ids),
        Notification.related_user_id.in_(ids),
    ))

    # End any active conversation between the pair
    active_convs = db.execute(
        select(Conversation).where(
            Conversation.status == "active",
            or_(
                and_(Conversation.participant_a == current_user.id, Conversation.participant_b == user_id),
                and_(Conversation.participant_a == user_id, Conversation.participant_b == current_user.id),
            ),
        )
    ).scalars().all()
    ended_conv_ids = []
    now = datetime.now(timezone.utc)
    for conv in active_convs:
        conv.status = "ended"
        conv.ended_at = now
        ended_conv_ids.append(conv.id)

    db.commit()

    for cid in ended_conv_ids:
        for pid in (current_user.id, user_id):
            await set_presence(redis, pid, PresenceStatus.ONLINE)
            await publish_to_user(redis, pid, {
                "type": "conversation.ended",
                "conversation_id": cid,
                "ended_by": current_user.id,
            })

    for conn_id in removed_conn_ids:
        await publish_to_user(redis, user_id, {
            "type": "connection.removed",
            "connection_id": conn_id,
        })

    return {"blocked": True}


@router.delete("/users/{user_id}/block", summary="Unblock a user")
def unblock_user(
    user_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    block = db.execute(
        select(Block).where(and_(Block.blocker_id == current_user.id, Block.blocked_id == user_id))
    ).scalar_one_or_none()
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Block not found")
    db.delete(block)
    db.commit()
    return {"unblocked": True}
