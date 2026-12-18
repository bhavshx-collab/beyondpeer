"""Private invitations and goal-based suggestions independent of live presence."""

from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.dependencies import get_current_user, get_db
from app.models.block import Block
from app.models.conversation import Conversation
from app.models.notification import Notification
from app.models.plan import ChatPlan, PlanPreferences
from app.models.user import User
from app.services.intent import COMPLEMENT, Goal, rank_peers
from app.services.matching_service import AUDIENCE_MAP, format_peer_summary, is_eligible_pair
from app.services.messaging_service import is_blocked

router = APIRouter(prefix="/plans", tags=["Planned conversations"])
DURATION = timedelta(minutes=30)


def now_utc():
    return datetime.now(timezone.utc)


def utc(value: datetime):
    # SQLite returns naive values even for UTC timezone-aware columns.
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


class Preferences(BaseModel):
    accepting: bool
    goal: Goal | None = None


class Search(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    goal: Goal
    topic: str = Field(default="", max_length=255)
    peer_id: UUID | None = None


class Invite(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    goal: Goal
    topic: str = Field(min_length=1, max_length=255)
    peer_id: UUID
    starts_at: AwareDatetime


def member(user: User = Depends(get_current_user)):
    if user.is_minor or not user.onboarding_completed:
        raise HTTPException(403, "Planning is available to adults with a completed profile.")
    return user


def active_goal(pref, now):
    if pref and pref.accepting and pref.visible_until and utc(pref.visible_until) > now:
        return pref.goal
    return None


def blocked_ids(db, uid):
    return {
        b if a == uid else a
        for a, b in db.execute(
            select(Block.blocker_id, Block.blocked_id).where(
                or_(Block.blocker_id == uid, Block.blocked_id == uid)
            )
        )
    }


def visible_members():
    return (
        User.is_minor.is_(False),
        User.deleted_at.is_(None),
        User.onboarding_completed.is_(True),
        User.is_suspended.is_(False),
    )


def lock_members(db, ids):
    # Every writer locks both members in the same order, including when
    # two different invitations contend for one person's time.
    return {
        u.id: u
        for u in db.scalars(
            select(User)
            .where(User.id.in_(ids), *visible_members())
            .order_by(User.id)
            .execution_options(populate_existing=True)
            .with_for_update()
        )
    }


def peer_data(user):
    return {
        "id": user.id,
        "displayName": user.display_name,
        "avatarUrl": user.avatar_url,
        "category": user.category,
        "headline": user.headline or "",
    }


def participant(ids):
    return or_(ChatPlan.sender_id.in_(ids), ChatPlan.recipient_id.in_(ids))


def has_conflict(db, ids, start):
    return (
        db.scalar(
            select(ChatPlan.id)
            .where(
                participant(ids),
                ChatPlan.status == "accepted",
                ChatPlan.starts_at > start - DURATION,
                ChatPlan.starts_at < start + DURATION,
            )
            .limit(1)
        )
        is not None
    )


def notify(db, plan, actor, other, title):
    if other.notify_connection_requests:
        db.add(
            Notification(
                type="chat_plan",
                user_id=other.id,
                related_user_id=actor.id,
                related_entity_id=plan.id,
                title=title,
                description=f"{actor.display_name} · Open Chat plans for details.",
            )
        )


@router.get("")
def overview(me: User = Depends(member), db: Session = Depends(get_db)):
    now = now_utc()
    pref = db.get(PlanPreferences, me.id)
    goal = active_goal(pref, now)
    rows = db.scalars(
        select(ChatPlan)
        .where(
            participant([me.id]),
            or_(
                and_(ChatPlan.status == "pending", ChatPlan.starts_at > now),
                and_(ChatPlan.status == "accepted", ChatPlan.starts_at > now - DURATION),
            ),
        )
        .order_by(ChatPlan.starts_at, ChatPlan.id)
    ).all()
    peers = {
        p.id: p
        for p in db.scalars(
            select(User).where(
                User.id.in_(
                    {pid for row in rows for pid in (row.sender_id, row.recipient_id)} - {me.id}
                ),
                User.id.notin_(blocked_ids(db, me.id)),
                *visible_members(),
            )
        )
    }
    items = []
    for row in rows:
        incoming = row.recipient_id == me.id
        peer = peers.get(row.sender_id if incoming else row.recipient_id)
        if not peer:
            continue
        items.append(
            {
                "id": row.id,
                "status": row.status,
                "incoming": incoming,
                "peer": peer_data(peer),
                "goal": row.goal,
                "topic": row.topic,
                "starts_at": utc(row.starts_at),
                "opened": bool(row.conversation_id),
            }
        )
    return {
        "items": items,
        "accepting": pref.accepting if pref else True,
        "goal": goal,
        "visible_until": utc(pref.visible_until) if goal else None,
        "server_time": now,
    }


@router.put("/preferences")
def preferences(body: Preferences, me: User = Depends(member), db: Session = Depends(get_db)):
    lock_members(db, [me.id])
    pref = db.get(PlanPreferences, me.id) or PlanPreferences(user_id=me.id)
    pref.accepting = body.accepting
    pref.goal = body.goal if body.accepting else None
    pref.visible_until = now_utc() + timedelta(days=7) if pref.goal else None
    db.add(pref)
    db.commit()
    return {"success": True}


@router.post("/suggestions")
def suggestions(body: Search, me: User = Depends(member), db: Session = Depends(get_db)):
    now = now_utc()
    audiences = [key for key, categories in AUDIENCE_MAP.items() if me.category in categories]
    visible_goal = case((PlanPreferences.visible_until > now, PlanPreferences.goal), else_=None)
    desired = COMPLEMENT.get(body.goal, body.goal)
    query = (
        select(User, visible_goal.label("public_goal"))
        .outerjoin(PlanPreferences, User.id == PlanPreferences.user_id)
        .options(selectinload(User.skills), selectinload(User.interests))
        .where(
            User.id != me.id,
            *visible_members(),
            User.id.notin_(blocked_ids(db, me.id)),
            User.category.in_(AUDIENCE_MAP.get(me.preferred_audience, {me.preferred_audience})),
            User.preferred_audience.in_([*audiences, me.category]),
            or_(PlanPreferences.user_id.is_(None), PlanPreferences.accepting.is_(True)),
        )
        .order_by(case((visible_goal == desired, 0), else_=1), User.updated_at.desc(), User.id)
        .limit(300)
    )
    if body.peer_id:
        query = query.where(User.id == str(body.peer_id))
    ranked = rank_peers(me, body.goal, body.topic, db.execute(query).tuples().all())
    return [
        {
            "peer": peer_data(user),
            "goal": goal,
            "reason": reason,
            "skills": [s.skill for s in user.skills][:4],
        }
        for _, user, goal, reason in ranked[:8]
    ]


@router.post("", status_code=201)
def invite(body: Invite, me: User = Depends(member), db: Session = Depends(get_db)):
    ids = [me.id, str(body.peer_id)]
    people = lock_members(db, ids)
    target = people.get(ids[1])
    pref = db.get(PlanPreferences, ids[1])
    if (
        len(people) != 2
        or not target
        or (pref and not pref.accepting)
        or not is_eligible_pair(db, me, target, "interest")
    ):
        raise HTTPException(404, "This peer is unavailable for invitations.")
    start, now = utc(body.starts_at), now_utc()
    if not now + timedelta(minutes=5) <= start <= now + timedelta(days=30):
        raise HTTPException(422, "Pick a time between 5 minutes and 30 days from now.")
    recent = now - timedelta(days=1)
    existing = db.scalar(
        select(ChatPlan.id)
        .where(
            ChatPlan.sender_id.in_(ids),
            ChatPlan.recipient_id.in_(ids),
            or_(
                and_(ChatPlan.status == "pending", ChatPlan.starts_at > now),
                and_(ChatPlan.status == "accepted", ChatPlan.starts_at > now - DURATION),
                and_(
                    ChatPlan.status == "declined",
                    ChatPlan.sender_id == me.id,
                    ChatPlan.created_at > recent,
                ),
            ),
        )
        .limit(1)
    )
    if existing:
        raise HTTPException(409, "You have a plan or recent invitation with this peer.")
    if (
        db.scalar(
            select(func.count())
            .select_from(ChatPlan)
            .where(
                ChatPlan.sender_id == me.id,
                ChatPlan.created_at > recent,
            )
        )
        >= 10
    ):
        raise HTTPException(429, "You can send up to 10 invitations in 24 hours.")
    if has_conflict(db, [me.id], start):
        raise HTTPException(409, "You already have a chat at that time.")
    plan = ChatPlan(
        sender_id=me.id, recipient_id=target.id, goal=body.goal, topic=body.topic, starts_at=start
    )
    db.add(plan)
    db.flush()
    notify(db, plan, me, target, "New chat invitation")
    db.commit()
    return {"id": plan.id}


@router.post("/{plan_id}/{action}")
def respond(
    plan_id: UUID,
    action: Literal["accept", "decline", "cancel", "join"],
    me: User = Depends(member),
    db: Session = Depends(get_db),
):
    ids = db.execute(
        select(ChatPlan.sender_id, ChatPlan.recipient_id).where(
            ChatPlan.id == str(plan_id),
            participant([me.id]),
        )
    ).first()
    if not ids:
        raise HTTPException(404, "Plan not found.")
    people = lock_members(db, list(ids))
    plan = db.scalar(select(ChatPlan).where(ChatPlan.id == str(plan_id)).with_for_update())
    if len(people) != 2 or not plan or is_blocked(db, *ids):
        raise HTTPException(404, "This plan is unavailable.")
    incoming = me.id == plan.recipient_id
    peer = people[plan.sender_id if incoming else plan.recipient_id]
    start, now = utc(plan.starts_at), now_utc()
    if action == "join":
        if plan.status != "accepted" or not start <= now < start + DURATION:
            raise HTTPException(409, "Join during the confirmed 30-minute time slot.")
        if not plan.conversation_id:
            conv = Conversation(
                participant_a=plan.sender_id,
                participant_b=plan.recipient_id,
                topic=plan.topic,
                matching_mode="scheduled",
                status="active",
            )
            db.add(conv)
            db.flush()
            plan.conversation_id = conv.id
            notify(db, plan, me, peer, "Your planned chat is open")
            db.commit()
        else:
            conv = db.get(Conversation, plan.conversation_id)
            if not conv or conv.status != "active":
                raise HTTPException(409, "This conversation has ended.")
        return {"id": conv.id, "peer": format_peer_summary(peer), "topic": conv.topic}

    if plan.status not in ("accepted", "pending") or start <= now:
        raise HTTPException(409, "This invitation is no longer editable.")
    if action == "cancel":
        if plan.status == "pending" and incoming:
            raise HTTPException(403, "Use decline for an incoming invitation.")
        plan.status = "cancelled"
    else:
        if not incoming:
            raise HTTPException(403, "Only the recipient can answer.")
        if plan.status != "pending":
            raise HTTPException(409, "Already answered.")
        if action == "accept":
            if not is_eligible_pair(db, me, peer, "interest"):
                raise HTTPException(409, "Your audience preferences no longer match.")
            if has_conflict(db, list(ids), start):
                raise HTTPException(409, "That time is no longer available. Choose another time.")
            plan.status = "accepted"
        else:
            plan.status = "declined"
    notify(db, plan, me, peer, f"Chat invitation {plan.status}")
    db.commit()
    return {"status": plan.status}
