"""
Studable API — People Discovery REST endpoints.

Endpoints:
  GET /api/v1/discover/users – search and filter real registered members
                               with privacy, block, and pagination support
"""

from __future__ import annotations

import math
from typing import Any, List, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.dependencies import get_current_user, get_db
from app.core.redis import get_redis
from app.models.block import Block
from app.models.connection import Connection
from app.models.user import User, UserInterest, UserSkill
from app.services.matching_service import format_peer_summary
from app.services.presence_service import (
    PresenceStatus,
    _state_key,
    get_available_users,
    get_online_users,
)

router = APIRouter(prefix="/discover", tags=["Discovery"])

AUDIENCE_CATEGORY_MAP: dict[str, tuple[str, ...]] = {
    "students": ("Student",),
    "professionals": ("Working Professional", "Entrepreneur", "Mentor"),
}

VALID_CATEGORIES = {"Student", "Working Professional", "Entrepreneur", "Mentor"}


class DiscoverUsersResponse(BaseModel):
    items: List[dict[str, Any]]
    total: int
    page: int
    limit: int
    total_pages: int
    has_next: bool
    has_prev: bool


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def _batch_get_presence(
    redis: Redis, users: List[User]
) -> dict[str, str]:
    """Return privacy-enforced presence statuses for a page of users."""
    result: dict[str, str] = {}
    visible_users = [u for u in users if u.show_online_status]
    hidden_users = [u for u in users if not u.show_online_status]

    for u in hidden_users:
        result[u.id] = PresenceStatus.OFFLINE.value

    if not visible_users:
        return result

    keys = [_state_key(u.id) for u in visible_users]
    try:
        values = await redis.mget(keys)
    except RedisError:
        for u in visible_users:
            result[u.id] = PresenceStatus.OFFLINE.value
        return result

    for u, raw in zip(visible_users, values):
        if raw is None:
            result[u.id] = PresenceStatus.OFFLINE.value
            continue
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        try:
            result[u.id] = PresenceStatus(raw).value
        except ValueError:
            result[u.id] = PresenceStatus.OFFLINE.value

    return result


@router.get(
    "/users",
    response_model=DiscoverUsersResponse,
    summary="Discover registered BeyondPeer members",
)
async def discover_users(
    q: Optional[str] = Query(
        None,
        max_length=100,
        description="Search by name, username, headline, bio, skills, or interests",
    ),
    audience: str = Query(
        "all",
        description="Filter by audience group: all, students, or professionals",
    ),
    category: Optional[str] = Query(
        None,
        description="Optional exact category filter (Student, Working Professional, Entrepreneur, Mentor)",
    ),
    interests: Optional[List[str]] = Query(
        None,
        description="Filter by one or more interest tags (repeatable or comma-separated)",
    ),
    availability: str = Query(
        "all",
        pattern="^(all|online|available)$",
        description="Filter by live presence: all, online, or available",
    ),
    sort: str = Query("directory", pattern="^(directory|recommended)$"),
    page: int = Query(1, ge=1),
    limit: int = Query(12, ge=1, le=50),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
) -> DiscoverUsersResponse:
    # 1. Mutual block exclusion
    block_rows = (
        db.execute(
            select(Block).where(
                or_(
                    Block.blocker_id == current_user.id,
                    Block.blocked_id == current_user.id,
                )
            )
        )
        .scalars()
        .all()
    )
    blocked_ids = {
        b.blocked_id if b.blocker_id == current_user.id else b.blocker_id
        for b in block_rows
    }

    conditions = [
        User.id != current_user.id,
        User.deleted_at.is_(None),
        User.is_suspended.is_(False),
    ]
    if blocked_ids:
        conditions.append(User.id.notin_(blocked_ids))

    # 2. Availability & online privacy enforcement
    if availability in ("online", "available"):
        conditions.append(User.show_online_status.is_(True))
        if availability == "available":
            eligible_ids = await get_available_users(redis, limit=1000)
        else:
            eligible_ids = await get_online_users(redis, limit=1000)
        eligible_ids = [uid for uid in eligible_ids if uid != current_user.id and uid not in blocked_ids]
        if not eligible_ids:
            return DiscoverUsersResponse(
                items=[],
                total=0,
                page=page,
                limit=limit,
                total_pages=0,
                has_next=False,
                has_prev=page > 1,
            )
        conditions.append(User.id.in_(eligible_ids))

    # 3. Audience / category filtering
    norm_audience = (audience or "all").strip().lower()
    if category and category in VALID_CATEGORIES:
        conditions.append(User.category == category)
    elif norm_audience in AUDIENCE_CATEGORY_MAP:
        conditions.append(User.category.in_(AUDIENCE_CATEGORY_MAP[norm_audience]))

    # 4. Interest tag filtering (supports repeated params and comma-separated values)
    parsed_interests: list[str] = []
    if interests:
        for raw_item in interests:
            for part in raw_item.split(","):
                cleaned = part.strip().lower()
                if cleaned:
                    parsed_interests.append(cleaned)
    if parsed_interests:
        conditions.append(
            User.interests.any(func.lower(UserInterest.interest).in_(parsed_interests))
        )

    # 5. Search across name, username, headline, bio, skills, and interests
    search_term = (q or "").strip()
    if search_term:
        pattern = f"%{_escape_like(search_term)}%"
        conditions.append(
            or_(
                User.display_name.ilike(pattern, escape="\\"),
                User.username.ilike(pattern, escape="\\"),
                User.headline.ilike(pattern, escape="\\"),
                User.bio.ilike(pattern, escape="\\"),
                User.skills.any(UserSkill.skill.ilike(pattern, escape="\\")),
                User.interests.any(UserInterest.interest.ilike(pattern, escape="\\")),
            )
        )

    where_clause = and_(*conditions)
    total = int(
        db.execute(select(func.count()).select_from(User).where(where_clause)).scalar_one()
    )

    total_pages = math.ceil(total / limit) if total > 0 else 0
    offset = (page - 1) * limit

    if total == 0 or offset >= total:
        return DiscoverUsersResponse(
            items=[],
            total=total,
            page=page,
            limit=limit,
            total_pages=total_pages,
            has_next=False,
            has_prev=page > 1 and total > 0,
        )

    # Rank before pagination. Count distinct normalized tags to avoid duplicate boosts.
    order = [User.is_verified.desc(), User.updated_at.desc(), User.id.asc()]
    if sort == "recommended":
        tags = {i.interest.strip().lower() for i in current_user.interests}
        skills = {s.skill.strip().lower() for s in current_user.skills}

        def overlap(model, column, values):
            normalized = func.lower(func.trim(column))
            return (
                select(func.count(func.distinct(normalized)))
                .where(model.user_id == User.id, normalized.in_(values))
                .correlate(User).scalar_subquery()
            )

        if tags or skills:
            score = (
                3 * overlap(UserInterest, UserInterest.interest, tags)
                + 2 * overlap(UserSkill, UserSkill.skill, tags)
                + 2 * overlap(UserInterest, UserInterest.interest, skills)
                + overlap(UserSkill, UserSkill.skill, skills)
            )
            order.insert(0, score.desc())

    users = (
        db.execute(
            select(User)
            .options(
                selectinload(User.interests),
                selectinload(User.skills),
                selectinload(User.languages),
                selectinload(User.sent_connections),
                selectinload(User.received_connections),
            )
            .where(where_clause)
            .order_by(*order)
            .offset(offset)
            .limit(limit)
        )
        .unique()
        .scalars()
        .all()
    )

    page_ids = [u.id for u in users]
    presence_map = await _batch_get_presence(redis, users)

    # Batch fetch connection states between current_user and page users
    conn_rows = (
        db.execute(
            select(Connection).where(
                Connection.status.in_(["pending", "accepted"]),
                or_(
                    and_(
                        Connection.requester_id == current_user.id,
                        Connection.recipient_id.in_(page_ids),
                    ),
                    and_(
                        Connection.recipient_id == current_user.id,
                        Connection.requester_id.in_(page_ids),
                    ),
                ),
            )
        )
        .scalars()
        .all()
    )

    conn_map: dict[str, tuple[str, str]] = {}
    for c in conn_rows:
        peer_id = c.recipient_id if c.requester_id == current_user.id else c.requester_id
        if c.status == "accepted":
            rel = "accepted"
        elif c.requester_id == current_user.id:
            rel = "pending_outgoing"
        else:
            rel = "pending_incoming"
        conn_map[peer_id] = (c.id, rel)

    items: List[dict[str, Any]] = []
    for u in users:
        summary = format_peer_summary(u)
        summary["presenceStatus"] = presence_map.get(u.id, PresenceStatus.OFFLINE.value)
        conn_info = conn_map.get(u.id)
        if conn_info:
            summary["connectionId"] = conn_info[0]
            summary["connectionStatus"] = conn_info[1]
        else:
            summary["connectionStatus"] = "none"
        items.append(summary)

    return DiscoverUsersResponse(
        items=items,
        total=total,
        page=page,
        limit=limit,
        total_pages=total_pages,
        has_next=page < total_pages,
        has_prev=page > 1,
    )
