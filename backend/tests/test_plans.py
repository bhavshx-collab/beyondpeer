"""Exercise private scheduling across different authenticated accounts."""

import uuid
from datetime import datetime, timedelta, timezone

import fakeredis.aioredis
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.routes import plans
from app.core.database import Base, get_db
from app.core.redis import get_redis
from app.core.security import create_access_token
from app.main import app
from app.models.conversation import Conversation
from app.models.user import User, UserSkill
from app.services.matching_service import SearchPreferences, compute_interest_score


@pytest.fixture()
def setup(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        users = [
            User(
                id=str(uuid.uuid4()),
                username=f"planner{i}",
                display_name=f"Planner {i}",
                email=f"person{i}@example.test",
                category="Student",
            )
            for i in range(4)
        ]
        db.add_all(users)
        db.commit()
        clock = [datetime.now(timezone.utc)]
        monkeypatch.setattr(plans, "now_utc", lambda: clock[0])
        app.dependency_overrides[get_db] = lambda: db
        redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
        app.dependency_overrides[get_redis] = lambda: redis
        try:
            with TestClient(app) as client:

                def request(user, method="GET", path="", data=None):
                    headers = {"Authorization": f"Bearer {create_access_token(user.id)}"} if user else {}
                    return client.request(
                        method,
                        "/api/v1" + path
                        if path.startswith("/users/") or path == "/notifications"
                        else "/api/v1/plans" + path,
                        headers=headers,
                        json=data,
                    )

                yield request, users, db, clock
        finally:
            app.dependency_overrides.clear()
    engine.dispose()


def proposal(peer, now, minutes=60):
    return {
        "peer_id": peer.id,
        "goal": "project",
        "topic": "Build a study app",
        "starts_at": (now + timedelta(minutes=minutes))
        .astimezone(timezone(timedelta(hours=5, minutes=30)))
        .isoformat(),
    }


def test_private_plans_and_shared_chat(setup):
    req, (a, b, c, _), db, clock = setup
    assert req(None).status_code == 401
    sent = req(a, "POST", "", proposal(b, clock[0]))
    assert sent.status_code == 201, sent.text
    prefix = "/" + sent.json()["id"]
    assert req(c).json()["items"] == []
    assert req(c, "POST", prefix + "/accept").status_code == 404
    assert req(a, "POST", prefix + "/accept").status_code == 403
    row = req(b).json()["items"][0]
    assert row["incoming"] and row["peer"]["id"] == a.id
    assert datetime.fromisoformat(row["starts_at"]) == clock[0] + timedelta(hours=1)
    assert req(b, "GET", "/notifications").json()[0]["type"] == "chat_plan"
    assert req(b, "POST", prefix + "/join").status_code == 409
    assert req(b, "POST", prefix + "/accept").status_code == 200
    assert req(b, "POST", prefix + "/accept").status_code == 409
    assert req(a, "POST", prefix + "/join").status_code == 409
    clock[0] += timedelta(hours=1)
    chat = req(a, "POST", prefix + "/join").json()
    assert chat["peer"]["id"] == b.id
    assert req(b, "POST", prefix + "/join").json()["id"] == chat["id"]
    assert req(c, "POST", prefix + "/join").status_code == 404
    assert db.query(Conversation).count() == 1
    clock[0] += timedelta(minutes=30)
    assert req(b, "POST", prefix + "/join").status_code == 409
    assert req(a).json()["items"] == []


def test_reject_duplicate_overlap_and_cancel(setup):
    req, (a, b, c, d), _, clock = setup
    first = "/" + req(a, "POST", "", proposal(b, clock[0])).json()["id"]
    assert req(b, "POST", "", proposal(a, clock[0])).status_code == 409
    second = "/" + req(c, "POST", "", proposal(b, clock[0], 89)).json()["id"]
    assert req(b, "POST", first + "/accept").status_code == 200
    assert req(b, "POST", second + "/accept").status_code == 409
    assert req(b, "POST", "", proposal(d, clock[0], 90)).status_code == 201
    assert req(a, "POST", first + "/cancel").status_code == 200
    assert req(b, "POST", second + "/decline").status_code == 200
    assert req(c, "POST", "", proposal(b, clock[0])).status_code == 409
    assert req(a).json()["items"] == []


def test_time_bounds_and_expiry(setup):
    req, (a, b, *rest), _, clock = setup
    for minute in [-10, 4, 60 * 24 * 31]:
        assert req(a, "POST", "", proposal(b, clock[0], minute)).status_code == 422
    request = proposal(b, clock[0])
    assert req(a, "POST", "", {**request, "starts_at": "2027-02-10T00:00"}).status_code == 422
    assert req(a, "POST", "", {**request, "topic": "  "}).status_code == 422
    path = "/" + req(a, "POST", "", request).json()["id"]
    clock[0] += timedelta(hours=1)
    assert req(b).json()["items"] == []
    assert req(b, "POST", path + "/accept").status_code == 409


def test_visibility_and_permanent_block_cancellation(setup):
    req, (a, b, c, d), db, clock = setup
    c.is_minor = True
    d.preferred_audience = "Professionals"
    db.commit()
    assert req(c).status_code == 403
    for other in (a, c, d):
        assert req(a, "POST", "", proposal(other, clock[0])).status_code == 404
    path = "/" + req(a, "POST", "", proposal(b, clock[0])).json()["id"]
    assert req(b, "POST", path + "/accept").status_code == 200
    assert req(a, "POST", f"/users/{b.id}/block").status_code == 201
    assert req(a, "GET", "/notifications").json() == []
    assert req(b, "GET", "/notifications").json() == []
    assert req(b, "POST", "/suggestions", {"goal": "project"}).json() == []
    assert req(b, "POST", "", proposal(a, clock[0])).status_code == 404
    assert req(a, "DELETE", f"/users/{b.id}/block").status_code == 200
    assert not req(a).json()["items"]
    clock[0] += timedelta(hours=1)
    assert req(b, "POST", path + "/join").status_code == 409


def test_tfidf_and_opt_in_goal_visibility(setup):
    req, (a, b, c, d), db, clock = setup
    b.skills.append(UserSkill(skill="PostgreSQL"))
    b.show_online_status = False
    db.commit()

    def search(goal, topic=""):
        return req(a, "POST", "/suggestions", {"goal": goal, "topic": topic}).json()

    ranked = search("open", "PostgreSQL query tuning")
    assert ranked[0]["peer"]["id"] == b.id
    assert "email" not in ranked[0]["peer"] and "presenceStatus" not in ranked[0]["peer"]
    assert req(c, "PUT", "/preferences", {"goal": "mentor", "accepting": True}).is_success
    assert search("career")[0]["peer"]["id"] == c.id
    assert req(d, "PUT", "/preferences", {"accepting": False}).is_success
    assert req(a, "POST", "", proposal(d, clock[0])).status_code == 404
    assert len(search("open")) == 2
    clock[0] += timedelta(days=7)
    assert all(not row["goal"] for row in search("career"))
    assert req(c).json()["goal"] is None


def test_live_intent_prefers_complementary_goals(setup):
    _, (a, b, c, d), db, clock = setup

    def score(goal):
        return compute_interest_score(
            a,
            b,
            SearchPreferences.resolve(a, {"goal": "career"}),
            SearchPreferences.resolve(b, {"goal": goal}),
        )

    assert score("mentor") > score("career")
    assert score("open") == compute_interest_score(a, b)


def test_chat_opt_out_rate_limit_and_direct_invites(setup):
    req, (a, b, c, d), db, clock = setup
    b.notify_connection_requests = False
    d.onboarding_completed = False
    db.commit()
    assert req(d).status_code == 403
    assert req(a, "POST", "", proposal(d, clock[0])).status_code == 404
    suggestions = req(a, "POST", "/suggestions", {"peer_id": b.id, "goal": "study"}).json()
    assert [item["peer"]["id"] for item in suggestions] == [b.id]
    assert req(a, "POST", "", {**proposal(b, clock[0]), "goal": "unknown"}).status_code == 422
    for _ in range(10):
        plan = req(a, "POST", "", proposal(b, clock[0]))
        assert plan.status_code == 201
        assert req(a, "POST", "/" + plan.json()["id"] + "/cancel").status_code == 200
    assert req(b, "GET", "/notifications").json() == []
    assert req(a, "POST", "", proposal(c, clock[0])).status_code == 429
    clock[0] += timedelta(hours=25)
    assert req(a, "POST", "", proposal(c, clock[0])).status_code == 201
