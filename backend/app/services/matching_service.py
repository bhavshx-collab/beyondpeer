"""
Studable API — Real-Time Matching Engine Service (Phase 5).

Provides queue management, compatibility scoring, atomic candidate reservation,
match proposal lifecycle, and Redis Pub/Sub event dispatch.

Queue Architecture:
-------------------
  matching:queue:random      ZSET   score = join_time (FIFO), member = user_id
  matching:queue:interest    ZSET   score = join_time, member = user_id
  matching:user:{uid}:request HASH   mode, status, joined_at, match_id
  matching:reserved:{uid}    STRING match_id (TTL = 45s)
  matching:match:{mid}       HASH   user1_id, user2_id, mode, status, score, expires_at
  matching:match:{mid}:acc   SET    accepted user_ids (TTL = 60s)
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.core.pubsub import publish_to_user
from app.models.block import Block
from app.models.conversation import Conversation
from app.models.match_request import MatchRequest
from app.models.user import User, UserInterest
from app.services.intent import Goal, compatible
from app.services.presence_service import (
    PresenceStatus,
    get_presence,
    set_presence,
    set_presence_validated,
)

logger = logging.getLogger(__name__)

MATCH_TIMEOUT_SECONDS = 30
RESERVATION_TTL_SECONDS = 45
QUEUE_TTL_SECONDS = 600

QUEUE_RANDOM = "matching:queue:random"
QUEUE_INTEREST = "matching:queue:interest"


def _user_req_key(user_id: str) -> str:
    return f"matching:user:{user_id}:request"


def _reserved_key(user_id: str) -> str:
    return f"matching:reserved:{user_id}"


def _match_key(match_id: str) -> str:
    return f"matching:match:{match_id}"


def _match_accepted_key(match_id: str) -> str:
    return f"matching:match:{match_id}:accepted"


def _completed_key(user_id: str) -> str:
    return f"matching:completed:{user_id}"


def _outcome_key(user_id: str) -> str:
    return f"matching:outcome:{user_id}"


def _match_lock_key(match_id: str) -> str:
    return f"matching:match:{match_id}:completing"


def _match_result_key(match_id: str) -> str:
    return f"matching:match:{match_id}:result"


def _conv_mode_key(conv_id: str) -> str:
    return f"matching:conv:{conv_id}:mode"


def _match_meta_key(match_id: str) -> str:
    return f"matching:match:{match_id}:meta"


def _parse_iso_dt(raw: str | None) -> Optional[datetime]:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def _decode_redis_hash(raw: dict[Any, Any] | None) -> dict[str, str]:
    """Normalize a Redis hash mapping regardless of client decode_responses setting."""
    if not raw:
        return {}
    return {
        (k.decode("utf-8") if isinstance(k, bytes) else str(k)): (
            v.decode("utf-8") if isinstance(v, bytes) else str(v)
        )
        for k, v in raw.items()
    }


# ── Profile & Scoring Helpers ─────────────────────────────────────────────────


def format_peer_summary(user: User) -> dict[str, Any]:
    """Extract public profile attributes safe for match proposals."""
    accepted_sent = sum(1 for c in (user.sent_connections or []) if c.status == "accepted")
    accepted_recv = sum(1 for c in (user.received_connections or []) if c.status == "accepted")
    return {
        "id": user.id,
        "displayName": user.display_name,
        "avatarUrl": user.avatar_url,
        "category": user.category,
        "headline": user.headline or "",
        "bio": user.bio or "",
        "skills": [s.skill for s in user.skills] if user.skills else [],
        "interests": [i.interest for i in user.interests] if user.interests else [],
        "languages": [l.language for l in user.languages] if user.languages else [],
        "connectionCount": accepted_sent + accepted_recv,
        "isVerified": user.is_verified,
        "role": user.role,
    }


@dataclass(frozen=True)
class SearchPreferences:
    audience: str
    language: str
    interests: frozenset[str]
    topic: str
    conversation_mode: str
    goal: str = ""

    @classmethod
    def resolve(cls, user: User, request: dict[str, str]) -> SearchPreferences:
        # Older queue entries have no overrides. An explicit [] means no tags.
        tags = json.loads(request["interests"]) if request.get("interests") else None
        if tags is None:
            tags = [item.interest for item in user.interests]
        return cls(
            audience=request.get("audience") or user.preferred_audience or "Anyone",
            language=(request.get("language") or user.preferred_language or "").casefold(),
            interests=frozenset(tag.strip().casefold() for tag in tags),
            topic=" ".join(request.get("topic", "").casefold().split()),
            goal=request.get("goal", ""),
            conversation_mode=request.get("conversation_mode") or "text_chat",
        )


def _topic_overlap(first: str, second: str) -> float:
    if not first or not second:
        return 0.0
    if first == second:
        return 1.0
    stop = {"a", "an", "and", "are", "can", "do", "for", "how", "in", "is", "my",
            "of", "on", "the", "to", "what", "with", "you", "your"}

    def words(topic: str) -> set[str]:
        return set(re.findall(r"[\w+#]+", topic)) - stop

    left, right = words(first), words(second)
    return len(left & right) / max(1, len(left | right))


def compute_interest_score(
    user1: User, user2: User,
    first: SearchPreferences | None = None, second: SearchPreferences | None = None,
) -> float:
    """Rank eligible pairs. Reserve room for a shared topic even for similar profiles."""
    first = first or SearchPreferences.resolve(user1, {})
    second = second or SearchPreferences.resolve(user2, {})
    shared = len(first.interests & second.interests)
    langs1 = {item.language.casefold() for item in user1.languages} | {first.language}
    langs2 = {item.language.casefold() for item in user2.languages} | {second.language}
    common_language = bool((langs1 & langs2) - {""})
    skills1 = {item.skill.strip().casefold() for item in user1.skills}
    skills2 = {item.skill.strip().casefold() for item in user2.skills}
    complementary = bool((skills1 & second.interests) or (skills2 & first.interests))
    score = (10 + min(36, shared * 18) + 12 * common_language
             + 8 * complementary + 4 * (user1.category == user2.category)
             + 30 * _topic_overlap(first.topic, second.topic))
    # A goal is optional. Leave ordinary interest scores intact for everyone else.
    if compatible(first.goal, second.goal):
        score += (100 - score) * 0.3
    return round(score, 1)


AUDIENCE_MAP: dict[str, set[str]] = {
    "Students": {"Student"},
    "Professionals": {"Working Professional", "Entrepreneur", "Mentor"},
    "Anyone": {"Student", "Working Professional", "Entrepreneur", "Mentor"},
}


def is_eligible_pair(db: Session, user1: User, user2: User, mode: str,
                     first: SearchPreferences | None = None,
                     second: SearchPreferences | None = None, *,
                     blocks: set[tuple[str, str]] | None = None) -> bool:
    """Check blocking, suspension, discovery permissions, and audience constraints."""
    if user1.id == user2.id:
        return False
    if user1.is_suspended or user2.is_suspended:
        return False
    if user1.deleted_at or user2.deleted_at:
        return False

    # Prevent adult-minor matching in every conversation and matching mode
    if bool(user1.is_minor) != bool(user2.is_minor):
        return False

    if mode == "random":
        if not user1.allow_random_discovery or not user2.allow_random_discovery:
            return False

    # Check audience filter (Students, Professionals, Anyone)
    audience1 = first.audience if first else user1.preferred_audience
    allowed_for_u1 = AUDIENCE_MAP.get(audience1, {audience1})
    if user2.category not in allowed_for_u1:
        return False

    audience2 = second.audience if second else user2.preferred_audience
    allowed_for_u2 = AUDIENCE_MAP.get(audience2, {audience2})
    if user1.category not in allowed_for_u2:
        return False

    # Check mutual block records
    if blocks is not None:
        return (user1.id, user2.id) not in blocks and (user2.id, user1.id) not in blocks
    block = db.execute(
        select(Block).where(
            or_(
                (Block.blocker_id == user1.id) & (Block.blocked_id == user2.id),
                (Block.blocker_id == user2.id) & (Block.blocked_id == user1.id),
            )
        )
    ).first()
    if block is not None:
        return False

    return True


# ── Queue Operations ──────────────────────────────────────────────────────────


async def join_queue(
    redis: Redis,
    db: Session,
    user_id: str,
    mode: str,
    topic: Optional[str] = None,
    audience: Optional[str] = None,
    language: Optional[str] = None,
    interests: Optional[list[str]] = None,
    conversation_mode: Optional[str] = None,
    confirm_adult: bool = False,
    save_preferences: bool = True,
    goal: Goal | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    """
    Join matching queue in 'random' or 'interest' mode.

    Stores temporary matching filters in the expiring Redis request
    so lobby selections take effect immediately in matching eligibility & scoring.
    Sets presence to MATCHING, persists MatchRequest in PostgreSQL,
    and adds user_id to the Redis sorted set.
    """
    if mode not in ("random", "interest"):
        return False, f"Invalid matching mode '{mode}'. Use 'random' or 'interest'.", {}

    # Normalize conversation_mode — default to text_chat
    conv_mode = (
        conversation_mode
        if conversation_mode in ("text_chat", "audio_call", "video_call")
        else "text_chat"
    )
    if conv_mode in ("audio_call", "video_call") and not settings.VIDEO_CALLING_ENABLED:
        return False, "Audio and video calling is currently disabled.", {}

    user = db.execute(
        select(User).options(
            joinedload(User.interests),
            joinedload(User.languages),
            joinedload(User.skills),
        ).where(User.id == user_id)
    ).unique().scalar_one_or_none()

    if not user:
        return False, "User not found.", {}
    if user.is_suspended:
        return False, "User account is suspended.", {}

    if conv_mode in ("audio_call", "video_call"):
        if user.is_minor:
            return False, "Audio and video matching is restricted to verified adults (18+).", {}
        if not user.is_adult_verified:
            if confirm_adult:
                user.is_adult_verified = True
            else:
                return False, "Adult (18+) verification and safety consent are required for audio and video calls.", {}

    # Normalize once for the queue and optional profile update.
    tags = None if interests is None else list(dict.fromkeys(
        i.strip()[:64] for i in interests if i.strip()
    ))[:15]

    # Check if already reserved or in match
    reserved = await redis.get(_reserved_key(user_id))
    if reserved:
        return False, "User is currently in an active match proposal.", {}

    current_req = _decode_redis_hash(await redis.hgetall(_user_req_key(user_id)))
    if current_req and current_req.get("status") == "QUEUED":
        return False, "User is already queued for matching.", {}

    # Older API clients persist lobby changes. The web lobby opts out by default.
    if save_preferences:
        if audience in AUDIENCE_MAP:
            user.preferred_audience = audience
        if language and language.strip():
            user.preferred_language = language.strip()[:32]
        if tags is not None:
            user.interests.clear()
            db.flush()
            user.interests.extend(UserInterest(user_id=user.id, interest=tag) for tag in tags)

    # Clear any stale completed/outcome notification when re-queuing
    await redis.delete(_completed_key(user_id))
    await redis.delete(_outcome_key(user_id))

    # Transition presence to MATCHING (backend authorized)
    await set_presence(redis, user_id, PresenceStatus.MATCHING)

    now_ts = time.time()
    queue_key = QUEUE_RANDOM if mode == "random" else QUEUE_INTEREST

    # Atomically add to Redis queue
    pipe = redis.pipeline(transaction=True)
    pipe.zadd(queue_key, {user_id: now_ts})
    pipe.hset(
        _user_req_key(user_id),
        mapping={
            "mode": mode,
            "status": "QUEUED",
            "joined_at": str(now_ts),
            "match_id": "",
            "audience": audience if audience in AUDIENCE_MAP else "",
            "language": (language or "").strip()[:32],
            "interests": json.dumps(tags),
            "goal": goal or "",
            "topic": (topic or "").strip()[:255],
            "conversation_mode": conv_mode,
        },
    )
    pipe.expire(_user_req_key(user_id), QUEUE_TTL_SECONDS)
    await pipe.execute()

    # Persist in DB
    match_req = MatchRequest(
        user1_id=user_id,
        mode=mode,
        status="QUEUED",
    )
    db.add(match_req)
    db.commit()

    # Publish real-time event
    await publish_to_user(
        redis,
        user_id,
        {
            "type": "matching.queued",
            "mode": mode,
            "conversation_mode": conv_mode,
            "joined_at": now_ts,
        },
    )

    return True, "", {
        "status": "QUEUED",
        "mode": mode,
        "conversation_mode": conv_mode,
        "joined_at": now_ts,
    }


async def cancel_queue(
    redis: Redis,
    db: Session,
    user_id: str,
) -> tuple[bool, str]:
    """Leave matching queue and return to AVAILABLE presence."""
    # Remove from both queues
    await redis.zrem(QUEUE_RANDOM, user_id)
    await redis.zrem(QUEUE_INTEREST, user_id)

    # Clean up reservation if any
    res_match_id = await redis.get(_reserved_key(user_id))
    if res_match_id:
        if isinstance(res_match_id, bytes):
            res_match_id = res_match_id.decode("utf-8")
        await redis.delete(_reserved_key(user_id))
        await redis.delete(_match_key(res_match_id))
        await redis.delete(_match_accepted_key(res_match_id))

    await redis.delete(_user_req_key(user_id))
    await redis.delete(_completed_key(user_id))
    await redis.delete(_outcome_key(user_id))

    # Mark active DB match request as CANCELLED
    active_req = db.execute(
        select(MatchRequest)
        .where(
            (MatchRequest.user1_id == user_id)
            & (MatchRequest.status.in_(["QUEUED", "MATCH_FOUND"]))
        )
        .order_by(MatchRequest.created_at.desc())
    ).scalars().first()
    if active_req:
        active_req.status = "CANCELLED"
        active_req.completed_at = datetime.now(timezone.utc)
        db.commit()

    # Revert presence to AVAILABLE
    await set_presence_validated(
        redis, user_id, PresenceStatus.AVAILABLE, allow_backend_only=True
    )

    await publish_to_user(
        redis,
        user_id,
        {"type": "matching.cancelled", "user_id": user_id},
    )

    return True, ""


async def _cleanup_match_keys(redis: Redis, match_id: str, u1_id: Optional[str], u2_id: Optional[str]) -> None:
    if u1_id:
        await redis.delete(_reserved_key(u1_id))
        await redis.delete(_user_req_key(u1_id))
    if u2_id:
        await redis.delete(_reserved_key(u2_id))
        await redis.delete(_user_req_key(u2_id))
    await redis.delete(_match_key(match_id))
    await redis.delete(_match_accepted_key(match_id))


async def _recover_completed_match_from_db(
    redis: Redis,
    db: Session,
    user_id: str,
    db_match: Optional[MatchRequest] = None,
) -> Optional[dict[str, Any]]:
    """Authoritative PostgreSQL fallback recovering an active completed match for *user_id*."""
    if db_match is None:
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=10)
        db_match = (
            db.execute(
                select(MatchRequest)
                .where(
                    MatchRequest.status == "COMPLETED",
                    MatchRequest.completed_at.is_not(None),
                    MatchRequest.completed_at >= cutoff,
                    or_(MatchRequest.user1_id == user_id, MatchRequest.user2_id == user_id),
                )
                .order_by(MatchRequest.completed_at.desc())
                .limit(1)
            )
            .scalars()
            .first()
        )
    if db_match is None or db_match.status != "COMPLETED" or not db_match.user1_id or not db_match.user2_id:
        return None

    u1_id, u2_id = db_match.user1_id, db_match.user2_id
    peer_id = u2_id if u1_id == user_id else u1_id
    conv = (
        db.execute(
            select(Conversation).where(
                Conversation.status == "active",
                or_(
                    (Conversation.participant_a == u1_id) & (Conversation.participant_b == u2_id),
                    (Conversation.participant_a == u2_id) & (Conversation.participant_b == u1_id),
                ),
            )
        )
        .scalars()
        .first()
    )
    if conv is None:
        return None

    # Only recover if user hasn't explicitly re-queued since this completion
    req_hash = _decode_redis_hash(await redis.hgetall(_user_req_key(user_id)))
    if req_hash.get("status") == "QUEUED":
        return None

    conv_mode = "text_chat"
    topic = conv.topic
    try:
        raw_res = await redis.get(_match_result_key(db_match.id))
        if raw_res:
            if isinstance(raw_res, bytes):
                raw_res = raw_res.decode("utf-8")
            parsed = json.loads(raw_res)
            conv_mode = parsed.get("conversation_mode") or conv_mode
            topic = topic or parsed.get("topic")
        else:
            raw_mode = await redis.get(_conv_mode_key(conv.id))
            if raw_mode:
                conv_mode = raw_mode.decode("utf-8") if isinstance(raw_mode, bytes) else raw_mode
            else:
                meta_raw = await redis.get(_match_meta_key(db_match.id))
                if meta_raw:
                    if isinstance(meta_raw, bytes):
                        meta_raw = meta_raw.decode("utf-8")
                    meta = json.loads(meta_raw)
                    conv_mode = meta.get("conversation_mode") or conv_mode
                    topic = topic or meta.get("topic")
    except Exception:
        pass

    peer = (
        db.execute(
            select(User)
            .options(joinedload(User.interests), joinedload(User.languages), joinedload(User.skills))
            .where(User.id == peer_id)
        )
        .unique()
        .scalar_one_or_none()
    )
    return {
        "status": "COMPLETED",
        "type": "matching.completed",
        "match_id": db_match.id,
        "conversation_id": conv.id,
        "topic": topic,
        "conversation_mode": conv_mode,
        "peer": format_peer_summary(peer) if peer else None,
    }


async def get_match_status(
    redis: Redis,
    db: Session,
    user_id: str,
) -> dict[str, Any]:
    """Retrieve authoritative matching state, reconciling Redis with PostgreSQL."""
    # Check recently completed match FIRST if already recorded in Redis
    completed_raw = await redis.get(_completed_key(user_id))
    if completed_raw:
        if isinstance(completed_raw, bytes):
            completed_raw = completed_raw.decode("utf-8")
        try:
            completed_data = json.loads(completed_raw)
            conv_id = completed_data.get("conversation_id")
            conv = db.get(Conversation, conv_id) if conv_id else None
            if conv and conv.status == "active":
                return {
                    "status": "COMPLETED",
                    **completed_data,
                }
        except Exception:
            pass

    # Check reserved key, verifying against PostgreSQL so stale Redis reservations never block COMPLETED transitions
    match_id = await redis.get(_reserved_key(user_id))
    if match_id:
        if isinstance(match_id, bytes):
            match_id = match_id.decode("utf-8")
        db_match = db.execute(select(MatchRequest).where(MatchRequest.id == match_id)).scalar_one_or_none()
        if db_match and db_match.status == "COMPLETED":
            recovered = await _recover_completed_match_from_db(redis, db, user_id, db_match=db_match)
            await _cleanup_match_keys(redis, match_id, db_match.user1_id, db_match.user2_id)
            if recovered:
                return recovered
        elif db_match and db_match.status in ("EXPIRED", "REJECTED", "CANCELLED"):
            await _cleanup_match_keys(redis, match_id, db_match.user1_id, db_match.user2_id)
            return {"status": db_match.status, "match_id": match_id}

        raw_match = await redis.hgetall(_match_key(match_id))
        if raw_match:
            match_dict = _decode_redis_hash(raw_match)
            u1_id = match_dict.get("user1_id")
            u2_id = match_dict.get("user2_id")
            peer_id = u2_id if u1_id == user_id else u1_id

            expires_dt = _parse_iso_dt(match_dict.get("expires_at"))
            accepted_members = await redis.smembers(_match_accepted_key(match_id))
            acc_set = {
                m.decode("utf-8") if isinstance(m, bytes) else str(m)
                for m in accepted_members
            }
            if db_match:
                if db_match.user1_accepted and u1_id:
                    acc_set.add(u1_id)
                if db_match.user2_accepted and u2_id:
                    acc_set.add(u2_id)

            if (
                expires_dt is not None
                and expires_dt <= datetime.now(timezone.utc)
                and not (u1_id in acc_set and u2_id in acc_set)
            ):
                await expire_match(redis, db, match_id)
                return {"status": "EXPIRED", "match_id": match_id}

            peer = db.execute(
                select(User).options(
                    joinedload(User.interests),
                    joinedload(User.languages),
                    joinedload(User.skills),
                ).where(User.id == peer_id)
            ).unique().scalar_one_or_none()

            return {
                "status": match_dict.get("status", "MATCH_FOUND"),
                "match_id": match_id,
                "mode": match_dict.get("mode"),
                "conversation_mode": match_dict.get("conversation_mode") or "text_chat",
                "topic": match_dict.get("topic") or None,
                "score": float(match_dict.get("score", 0)),
                "expires_at": match_dict.get("expires_at"),
                "self_accepted": user_id in acc_set,
                "peer_accepted": peer_id in acc_set,
                "peer": format_peer_summary(peer) if peer else None,
            }

    # Check queue state BEFORE DB completed fallback so a newly queued user sees QUEUED
    raw_req = await redis.hgetall(_user_req_key(user_id))
    if raw_req:
        req_dict = _decode_redis_hash(raw_req)
        return {
            "status": req_dict.get("status", "QUEUED"),
            "mode": req_dict.get("mode"),
            "conversation_mode": req_dict.get("conversation_mode") or "text_chat",
            "joined_at": float(req_dict.get("joined_at", 0)),
        }

    # Check recent expiration / rejection outcome
    outcome_raw = await redis.get(_outcome_key(user_id))
    if outcome_raw:
        if isinstance(outcome_raw, bytes):
            outcome_raw = outcome_raw.decode("utf-8")
        try:
            outcome_data = json.loads(outcome_raw)
            if outcome_data.get("status") in ("EXPIRED", "REJECTED"):
                return outcome_data
        except Exception:
            pass

    # Final PostgreSQL authoritative recovery for recently completed matches if Redis _completed_key expired/evicted
    recovered_db = await _recover_completed_match_from_db(redis, db, user_id)
    if recovered_db:
        return recovered_db

    return {"status": "IDLE"}


# ── Proposal & Acceptance Lifecycle ──────────────────────────────────────────


async def propose_match(
    redis: Redis,
    db: Session,
    user1: User,
    user2: User,
    mode: str,
    score: Optional[float] = None,
) -> str:
    """
    Create a match proposal between two reserved users.

    Persists to PostgreSQL, caches proposal in Redis with TTL,
    and publishes 'matching.found' to both participants.
    """
    match_id = str(uuid.uuid4())
    if score is None:
        score = compute_interest_score(user1, user2) if mode == "interest" else None

    expires_at = datetime.now(timezone.utc) + timedelta(seconds=MATCH_TIMEOUT_SECONDS)
    expires_at_iso = expires_at.isoformat()

    # Resolve topic & conversation_mode from either user's queue request
    req1 = _decode_redis_hash(await redis.hgetall(_user_req_key(user1.id)))
    req2 = _decode_redis_hash(await redis.hgetall(_user_req_key(user2.id)))
    chosen_topic = (req1.get("topic") or req2.get("topic") or "").strip() or None
    cm1 = req1.get("conversation_mode") or "text_chat"
    cm2 = req2.get("conversation_mode") or "text_chat"
    conversation_mode = cm1 if cm1 == cm2 else "text_chat"

    # Atomically reserve both users so concurrent workers cannot pair the same user twice
    r1 = await redis.set(_reserved_key(user1.id), match_id, nx=True, ex=RESERVATION_TTL_SECONDS)
    if not r1:
        logger.warning("Skipping propose_match %s: user1=%s already reserved", match_id, user1.id)
        return ""
    r2 = await redis.set(_reserved_key(user2.id), match_id, nx=True, ex=RESERVATION_TTL_SECONDS)
    if not r2:
        await redis.delete(_reserved_key(user1.id))
        logger.warning("Skipping propose_match %s: user2=%s already reserved", match_id, user2.id)
        return ""
    await set_presence(redis, user1.id, PresenceStatus.MATCHING)
    await set_presence(redis, user2.id, PresenceStatus.MATCHING)

    # Persist metadata longer than reservation window so late fallback preserves topic/mode
    await redis.set(
        _match_meta_key(match_id),
        json.dumps({"topic": chosen_topic, "conversation_mode": conversation_mode}, default=str),
        ex=600,
    )

    # Cache proposal
    await redis.hset(
        _match_key(match_id),
        mapping={
            "id": match_id,
            "user1_id": user1.id,
            "user2_id": user2.id,
            "mode": mode,
            "status": "MATCH_FOUND",
            "score": str(score if score is not None else 0.0),
            "expires_at": expires_at_iso,
            "topic": chosen_topic or "",
            "conversation_mode": conversation_mode,
        },
    )
    await redis.expire(_match_key(match_id), RESERVATION_TTL_SECONDS)

    # Persist in DB
    db_match = MatchRequest(
        id=match_id,
        user1_id=user1.id,
        user2_id=user2.id,
        mode=mode,
        status="MATCH_FOUND",
        score=score,
        expires_at=expires_at,
    )
    db.add(db_match)
    db.commit()

    # Send event to user1
    await publish_to_user(
        redis,
        user1.id,
        {
            "type": "matching.found",
            "match_id": match_id,
            "mode": mode,
            "topic": chosen_topic,
            "score": score,
            "expires_at": expires_at_iso,
            "conversation_mode": conversation_mode,
            "peer": format_peer_summary(user2),
        },
    )

    # Send event to user2
    await publish_to_user(
        redis,
        user2.id,
        {
            "type": "matching.found",
            "match_id": match_id,
            "mode": mode,
            "topic": chosen_topic,
            "score": score,
            "expires_at": expires_at_iso,
            "conversation_mode": conversation_mode,
            "peer": format_peer_summary(user1),
        },
    )

    logger.info("Match proposal created: %s between %s and %s (mode=%s)", match_id, user1.id, user2.id, mode)
    return match_id


async def _load_completed_result_for_caller(
    redis: Redis,
    db: Session,
    match_id: str,
    user_id: str,
    u1_id: str,
    u2_id: str,
    conversation_mode: str = "text_chat",
) -> Optional[dict[str, Any]]:
    """Return cached or DB-backed completion info for *user_id* if *match_id* already completed."""
    raw_res = await redis.get(_match_result_key(match_id))
    if raw_res:
        if isinstance(raw_res, bytes):
            raw_res = raw_res.decode("utf-8")
        try:
            cached = json.loads(raw_res)
            conv_id = cached.get("conversation_id")
            if conv_id:
                peer_id = u2_id if user_id == u1_id else u1_id
                peer = (
                    db.execute(
                        select(User)
                        .options(joinedload(User.interests), joinedload(User.languages), joinedload(User.skills))
                        .where(User.id == peer_id)
                    )
                    .unique()
                    .scalar_one_or_none()
                )
                return {
                    "status": "COMPLETED",
                    "conversation_id": conv_id,
                    "topic": cached.get("topic"),
                    "conversation_mode": cached.get("conversation_mode") or conversation_mode,
                    "peer": format_peer_summary(peer) if peer else None,
                }
        except Exception:
            pass

    conv = db.execute(
        select(Conversation).where(
            Conversation.status == "active",
            or_(
                (Conversation.participant_a == u1_id) & (Conversation.participant_b == u2_id),
                (Conversation.participant_a == u2_id) & (Conversation.participant_b == u1_id),
            ),
        )
    ).scalars().first()
    if conv is None:
        return None
    resolved_mode = conversation_mode
    resolved_topic = conv.topic
    try:
        raw_cm = await redis.get(_conv_mode_key(conv.id))
        if raw_cm:
            resolved_mode = raw_cm.decode("utf-8") if isinstance(raw_cm, bytes) else raw_cm
        else:
            meta_raw = await redis.get(_match_meta_key(match_id))
            if meta_raw:
                if isinstance(meta_raw, bytes):
                    meta_raw = meta_raw.decode("utf-8")
                meta = json.loads(meta_raw)
                resolved_mode = meta.get("conversation_mode") or resolved_mode
                resolved_topic = resolved_topic or meta.get("topic")
    except Exception:
        pass
    peer_id = u2_id if user_id == u1_id else u1_id
    peer = (
        db.execute(
            select(User)
            .options(joinedload(User.interests), joinedload(User.languages), joinedload(User.skills))
            .where(User.id == peer_id)
        )
        .unique()
        .scalar_one_or_none()
    )
    return {
        "status": "COMPLETED",
        "conversation_id": conv.id,
        "topic": resolved_topic,
        "conversation_mode": resolved_mode,
        "peer": format_peer_summary(peer) if peer else None,
    }


async def accept_match(
    redis: Redis,
    db: Session,
    user_id: str,
    match_id: str,
) -> tuple[bool, str, dict[str, Any]]:
    """Record acceptance from user_id. If both accept, complete the match atomically."""
    raw_match = await redis.hgetall(_match_key(match_id))
    match_topic: Optional[str] = None
    match_mode: Optional[str] = None
    conversation_mode: str = "text_chat"
    expires_dt: Optional[datetime] = None

    db_match = db.execute(select(MatchRequest).where(MatchRequest.id == match_id)).scalar_one_or_none()

    if not raw_match:
        if not db_match:
            return False, "Match proposal not found.", {}
        u1_id = db_match.user1_id
        u2_id = db_match.user2_id
        match_mode = db_match.mode
        expires_dt = db_match.expires_at
        if expires_dt and expires_dt.tzinfo is None:
            expires_dt = expires_dt.replace(tzinfo=timezone.utc)
        if user_id not in (u1_id, u2_id):
            return False, "You are not a participant in this match.", {}
        if db_match.status == "COMPLETED" and u1_id and u2_id:
            existing_info = await _load_completed_result_for_caller(
                redis, db, match_id, user_id, u1_id, u2_id, conversation_mode
            )
            if existing_info:
                return True, "", existing_info
        if db_match.status != "MATCH_FOUND":
            return False, f"Match proposal is no longer active (status: {db_match.status}).", {}
    else:
        match_dict = _decode_redis_hash(raw_match)
        u1_id = match_dict.get("user1_id")
        u2_id = match_dict.get("user2_id")
        match_topic = match_dict.get("topic") or None
        match_mode = match_dict.get("mode") or None
        conversation_mode = match_dict.get("conversation_mode") or "text_chat"
        expires_dt = _parse_iso_dt(match_dict.get("expires_at"))

        if user_id not in (u1_id, u2_id):
            return False, "You are not a participant in this match.", {}

        if db_match and db_match.status == "COMPLETED" and u1_id and u2_id:
            existing_info = await _load_completed_result_for_caller(
                redis, db, match_id, user_id, u1_id, u2_id, conversation_mode
            )
            if existing_info:
                return True, "", existing_info
        if db_match and db_match.status not in ("MATCH_FOUND", "COMPLETED"):
            return False, f"Match proposal is no longer active (status: {db_match.status}).", {}

    if expires_dt is not None and expires_dt <= datetime.now(timezone.utc):
        await expire_match(redis, db, match_id)
        return False, "Match proposal has expired.", {}

    peer_id = u2_id if user_id == u1_id else u1_id

    # Record acceptance in Redis set AND DB so both stores stay consistent
    await redis.sadd(_match_accepted_key(match_id), user_id)
    await redis.expire(_match_accepted_key(match_id), RESERVATION_TTL_SECONDS)

    if db_match:
        if user_id == u1_id and not db_match.user1_accepted:
            db_match.user1_accepted = True
            db.commit()
        elif user_id == u2_id and not db_match.user2_accepted:
            db_match.user2_accepted = True
            db.commit()

    accepted_members = await redis.smembers(_match_accepted_key(match_id))
    acc_set = {
        m.decode("utf-8") if isinstance(m, bytes) else str(m)
        for m in accepted_members
    }
    if db_match:
        if db_match.user1_accepted:
            acc_set.add(u1_id)
        if db_match.user2_accepted:
            acc_set.add(u2_id)

    # Notify users about single acceptance
    await publish_to_user(
        redis,
        user_id,
        {"type": "matching.accepted", "match_id": match_id, "user_id": user_id},
    )
    if peer_id:
        await publish_to_user(
            redis,
            peer_id,
            {"type": "matching.peer_accepted", "match_id": match_id, "user_id": user_id},
        )

    # If both users have accepted: COMPLETE MATCH ATOMICALLY
    if u1_id in acc_set and u2_id in acc_set:
        lock_acquired = await redis.set(_match_lock_key(match_id), user_id, nx=True, ex=15)
        if not lock_acquired:
            # Concurrent worker is completing the match — wait briefly and return its exact result
            for _ in range(25):
                await asyncio.sleep(0.04)
                db.expire_all()
                completed_info = await _load_completed_result_for_caller(
                    redis, db, match_id, user_id, u1_id, u2_id, conversation_mode
                )
                if completed_info:
                    return True, "", completed_info
            return False, "Match completion in progress. Please retry.", {}

        try:
            db.expire_all()
            db_match = db.execute(select(MatchRequest).where(MatchRequest.id == match_id)).scalar_one_or_none()
            if db_match and db_match.status == "COMPLETED":
                existing_info = await _load_completed_result_for_caller(
                    redis, db, match_id, user_id, u1_id, u2_id, conversation_mode
                )
                if existing_info:
                    return True, "", existing_info

            now = datetime.now(timezone.utc)
            if db_match:
                db_match.status = "COMPLETED"
                db_match.user1_accepted = True
                db_match.user2_accepted = True
                db_match.completed_at = now

            # Create or fetch ACTIVE conversation (never reuse an ended conversation)
            conv = db.execute(
                select(Conversation).where(
                    Conversation.status == "active",
                    or_(
                        (Conversation.participant_a == u1_id) & (Conversation.participant_b == u2_id),
                        (Conversation.participant_a == u2_id) & (Conversation.participant_b == u1_id),
                    ),
                )
            ).scalars().first()

            if not conv:
                conv = Conversation(
                    id=str(uuid.uuid4()),
                    participant_a=u1_id,
                    participant_b=u2_id,
                    topic=match_topic,
                    matching_mode=match_mode or (db_match.mode if db_match else None),
                    status="active",
                )
                db.add(conv)

            db.commit()

            # Update presences to IN_CONVERSATION
            await set_presence_validated(redis, u1_id, PresenceStatus.IN_CONVERSATION, allow_backend_only=True)
            await set_presence_validated(redis, u2_id, PresenceStatus.IN_CONVERSATION, allow_backend_only=True)

            # Publish completion to both participants
            u1_user = (
                db.execute(
                    select(User)
                    .options(joinedload(User.interests), joinedload(User.languages), joinedload(User.skills))
                    .where(User.id == u1_id)
                )
                .unique()
                .scalar_one_or_none()
            )
            u2_user = (
                db.execute(
                    select(User)
                    .options(joinedload(User.interests), joinedload(User.languages), joinedload(User.skills))
                    .where(User.id == u2_id)
                )
                .unique()
                .scalar_one_or_none()
            )

            u1_payload = {
                "type": "matching.completed",
                "match_id": match_id,
                "conversation_id": conv.id,
                "topic": conv.topic,
                "conversation_mode": conversation_mode,
                "peer": format_peer_summary(u2_user) if u2_user else None,
            }
            u2_payload = {
                "type": "matching.completed",
                "match_id": match_id,
                "conversation_id": conv.id,
                "topic": conv.topic,
                "conversation_mode": conversation_mode,
                "peer": format_peer_summary(u1_user) if u1_user else None,
            }

            # Store completed state BEFORE releasing reservations so polling never hits an IDLE gap
            await redis.set(_completed_key(u1_id), json.dumps(u1_payload, default=str), ex=600)
            await redis.set(_completed_key(u2_id), json.dumps(u2_payload, default=str), ex=600)
            await redis.set(_conv_mode_key(conv.id), conversation_mode, ex=3600)
            await redis.set(
                _match_result_key(match_id),
                json.dumps(
                    {
                        "conversation_id": conv.id,
                        "topic": conv.topic,
                        "conversation_mode": conversation_mode,
                    },
                    default=str,
                ),
                ex=600,
            )

            # Release reservations and matching keys
            await redis.delete(_reserved_key(u1_id))
            await redis.delete(_reserved_key(u2_id))
            await redis.delete(_user_req_key(u1_id))
            await redis.delete(_user_req_key(u2_id))
            await redis.delete(_match_key(match_id))
            await redis.delete(_match_accepted_key(match_id))

            await publish_to_user(redis, u1_id, u1_payload)
            await publish_to_user(redis, u2_id, u2_payload)

            peer_for_caller = u2_payload["peer"] if user_id == u1_id else u1_payload["peer"]
            return True, "", {
                "status": "COMPLETED",
                "conversation_id": conv.id,
                "topic": conv.topic,
                "conversation_mode": conversation_mode,
                "peer": peer_for_caller,
            }
        finally:
            await redis.delete(_match_lock_key(match_id))

    return True, "", {
        "status": "ACCEPTED",
        "awaiting_peer": True,
    }


async def reject_match(
    redis: Redis,
    db: Session,
    user_id: str,
    match_id: str,
) -> tuple[bool, str]:
    """Decline a match proposal. Reverts participants to AVAILABLE and cleans keys."""
    raw_match = await redis.hgetall(_match_key(match_id))
    u1_id = None
    u2_id = None

    if raw_match:
        match_dict = {
            k.decode("utf-8") if isinstance(k, bytes) else k: (
                v.decode("utf-8") if isinstance(v, bytes) else v
            )
            for k, v in raw_match.items()
        }
        u1_id = match_dict.get("user1_id")
        u2_id = match_dict.get("user2_id")

    db_match = db.execute(select(MatchRequest).where(MatchRequest.id == match_id)).scalar_one_or_none()
    if db_match:
        u1_id = u1_id or db_match.user1_id
        u2_id = u2_id or db_match.user2_id
        db_match.status = "REJECTED"
        if user_id == u1_id:
            db_match.user1_accepted = False
        else:
            db_match.user2_accepted = False
        db_match.completed_at = datetime.now(timezone.utc)
        db.commit()

    if not u1_id or not u2_id:
        return False, "Match not found."

    peer_id = u2_id if user_id == u1_id else u1_id

    # Write short-lived outcome for peer before clearing reservations
    await redis.set(
        _outcome_key(peer_id),
        json.dumps({"status": "REJECTED", "match_id": match_id}),
        ex=20,
    )

    # Clean reservations
    await redis.delete(_reserved_key(u1_id))
    await redis.delete(_reserved_key(u2_id))
    await redis.delete(_user_req_key(u1_id))
    await redis.delete(_user_req_key(u2_id))
    await redis.delete(_match_key(match_id))
    await redis.delete(_match_accepted_key(match_id))

    # Revert presences to AVAILABLE
    from app.services.presence_service import set_presence
    await set_presence(redis, u1_id, PresenceStatus.AVAILABLE)
    await set_presence(redis, u2_id, PresenceStatus.AVAILABLE)

    # Notify both
    await publish_to_user(
        redis,
        user_id,
        {"type": "matching.rejected", "match_id": match_id, "by": user_id},
    )
    await publish_to_user(
        redis,
        peer_id,
        {"type": "matching.rejected", "match_id": match_id, "by": user_id},
    )

    return True, ""


async def expire_match(
    redis: Redis,
    db: Session,
    match_id: str,
) -> None:
    """Invoked when the 30-second proposal window expires without mutual acceptance."""
    raw_match = await redis.hgetall(_match_key(match_id))
    u1_id = None
    u2_id = None

    if raw_match:
        match_dict = {
            k.decode("utf-8") if isinstance(k, bytes) else k: (
                v.decode("utf-8") if isinstance(v, bytes) else v
            )
            for k, v in raw_match.items()
        }
        u1_id = match_dict.get("user1_id")
        u2_id = match_dict.get("user2_id")

    db_match = db.execute(select(MatchRequest).where(MatchRequest.id == match_id)).scalar_one_or_none()
    if db_match:
        if db_match.status != "MATCH_FOUND":
            return
        u1_id = u1_id or db_match.user1_id
        u2_id = u2_id or db_match.user2_id
        db_match.status = "EXPIRED"
        db_match.completed_at = datetime.now(timezone.utc)
        db.commit()

    from app.services.presence_service import set_presence
    expired_payload = json.dumps({"status": "EXPIRED", "match_id": match_id})
    if u1_id:
        await redis.set(_outcome_key(u1_id), expired_payload, ex=20)
        await redis.delete(_reserved_key(u1_id))
        await redis.delete(_user_req_key(u1_id))
        await set_presence(redis, u1_id, PresenceStatus.AVAILABLE)
        await publish_to_user(redis, u1_id, {"type": "matching.expired", "match_id": match_id})

    if u2_id:
        await redis.set(_outcome_key(u2_id), expired_payload, ex=20)
        await redis.delete(_reserved_key(u2_id))
        await redis.delete(_user_req_key(u2_id))
        await set_presence(redis, u2_id, PresenceStatus.AVAILABLE)
        await publish_to_user(redis, u2_id, {"type": "matching.expired", "match_id": match_id})

    await redis.delete(_match_key(match_id))
    await redis.delete(_match_accepted_key(match_id))
    logger.info("Match proposal %s expired.", match_id)
