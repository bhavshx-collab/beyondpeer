"""
Tests for People Discovery (/api/v1/discover/users) and separation from Matching (/connect).

Covers:
  - Authentication & non-self/deleted/suspended enforcement
  - Search across display_name, headline, bio, skills, and interests
  - Audience/category filtering (students vs professionals) & multi-interest filter
  - Privacy enforcement (show_online_status=False masked as OFFLINE & excluded from availability filters)
  - Mutual block exclusion
  - Pagination metadata & deterministic page slicing
  - Connection integration across two separate authenticated accounts + matching queue isolation
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Generator

import fakeredis.aioredis as fakeredis_async
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.redis import get_redis
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.block import Block
from app.models.user import User, UserInterest, UserSkill

SQLITE_URL = "sqlite:///file:discover_suite?mode=memory&cache=shared&uri=true"
_engine = create_engine(
    SQLITE_URL,
    connect_args={"check_same_thread": False, "uri": True},
    poolclass=StaticPool,
)


@event.listens_for(_engine, "connect")
def _enable_fk(dbapi_conn, record):
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()


_TestSessionLocal = sessionmaker(
    bind=_engine, autocommit=False, autoflush=False, expire_on_commit=False
)


@pytest.fixture(scope="module", autouse=True)
def setup_tables():
    import app.models  # noqa: F401
    Base.metadata.create_all(bind=_engine)
    yield
    Base.metadata.drop_all(bind=_engine)


@pytest.fixture()
def db() -> Generator[Session, None, None]:
    session = _TestSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture()
def fake_redis():
    return fakeredis_async.FakeRedis(decode_responses=True)


@pytest.fixture()
def client(db: Session, fake_redis) -> Generator[TestClient, None, None]:
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_redis] = lambda: fake_redis
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _make_member(
    db: Session,
    *,
    display_name: str,
    category: str = "Student",
    headline: str = "",
    bio: str = "",
    skills: list[str] | None = None,
    interests: list[str] | None = None,
    show_online_status: bool = True,
    is_suspended: bool = False,
    deleted: bool = False,
    is_verified: bool = True,
) -> User:
    uid = str(uuid.uuid4())
    user = User(
        id=uid,
        username=f"d_{uid[:8]}",
        email=f"{uid[:8]}@example.com",
        password_hash=hash_password("SecurePass123!"),
        display_name=display_name,
        category=category,
        headline=headline,
        bio=bio,
        show_online_status=show_online_status,
        is_suspended=is_suspended,
        is_verified=is_verified,
        deleted_at=datetime.now(timezone.utc) if deleted else None,
    )
    for sk in skills or []:
        user.skills.append(UserSkill(user_id=uid, skill=sk))
    for tag in interests or []:
        user.interests.append(UserInterest(user_id=uid, interest=tag))
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _auth_header(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


class TestDiscoverDirectory:
    def test_unauthenticated_discover_rejected(self, client: TestClient):
        res = client.get("/api/v1/discover/users")
        assert res.status_code == 401

    @pytest.mark.asyncio
    async def test_search_filters_privacy_blocks_and_pagination(self, db: Session):
        fake_redis = fakeredis_async.FakeRedis(decode_responses=True)
        viewer = _make_member(db, display_name="Viewer Self", category="Student")

        u_student = _make_member(
            db,
            display_name="Riya Verma",
            category="Student",
            headline="CS Undergrad",
            bio="Building ML compilers",
            skills=["Python", "PyTorch"],
            interests=["AI and Machine Learning", "Programming"],
            show_online_status=True,
        )
        u_pro = _make_member(
            db,
            display_name="Marcus Chen",
            category="Working Professional",
            headline="Staff Backend Engineer",
            bio="Distributed storage & Rust systems",
            skills=["Rust", "PostgreSQL"],
            interests=["Technology", "Startups"],
            show_online_status=True,
        )
        u_mentor = _make_member(
            db,
            display_name="Nadia Kapoor",
            category="Mentor",
            headline="Startup Advisor",
            bio="Helping first-time founders scale",
            skills=["Product Strategy"],
            interests=["Entrepreneurship", "Startups"],
            show_online_status=False,  # privacy hidden!
        )
        u_blocked_by_me = _make_member(
            db,
            display_name="Blocked Target",
            category="Student",
            skills=["Rust"],
        )
        u_blocked_me = _make_member(
            db,
            display_name="Blocked Me",
            category="Mentor",
            skills=["Rust"],
        )
        _make_member(db, display_name="Suspended Hidden", is_suspended=True, skills=["Python"])
        _make_member(db, display_name="Deleted Hidden", deleted=True, skills=["Python"])

        db.add(Block(blocker_id=viewer.id, blocked_id=u_blocked_by_me.id))
        db.add(Block(blocker_id=u_blocked_me.id, blocked_id=viewer.id))
        db.commit()

        await fake_redis.set(f"presence:user:{u_student.id}:state", "AVAILABLE")
        await fake_redis.set(f"presence:user:{u_pro.id}:state", "ONLINE")
        await fake_redis.set(f"presence:user:{u_mentor.id}:state", "AVAILABLE")

        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_redis] = lambda: fake_redis
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                # Base listing excludes self, suspended, deleted, and mutual blocks
                all_res = await client.get("/api/v1/discover/users", headers=_auth_header(viewer))
                assert all_res.status_code == 200, all_res.text
                body = all_res.json()
                returned_ids = {item["id"] for item in body["items"]}
                assert returned_ids == {u_student.id, u_pro.id, u_mentor.id}
                assert "email" not in body["items"][0]

                # Privacy check: u_mentor has show_online_status=False -> masked OFFLINE despite Redis AVAILABLE
                mentor_item = next(i for i in body["items"] if i["id"] == u_mentor.id)
                assert mentor_item["presenceStatus"] == "OFFLINE"

                # Availability=available excludes u_mentor (privacy) and u_pro (only ONLINE)
                avail_res = await client.get(
                    "/api/v1/discover/users?availability=available",
                    headers=_auth_header(viewer),
                )
                assert [i["id"] for i in avail_res.json()["items"]] == [u_student.id]

                # Availability=online includes u_student (AVAILABLE) and u_pro (ONLINE), excludes u_mentor
                online_res = await client.get(
                    "/api/v1/discover/users?availability=online",
                    headers=_auth_header(viewer),
                )
                assert {i["id"] for i in online_res.json()["items"]} == {u_student.id, u_pro.id}

                # Audience filters: students vs professionals
                stu_res = await client.get(
                    "/api/v1/discover/users?audience=students",
                    headers=_auth_header(viewer),
                )
                assert [i["id"] for i in stu_res.json()["items"]] == [u_student.id]

                pro_res = await client.get(
                    "/api/v1/discover/users?audience=professionals",
                    headers=_auth_header(viewer),
                )
                assert {i["id"] for i in pro_res.json()["items"]} == {u_pro.id, u_mentor.id}

                # Search by skill ("pytorch") and name ("marcus") and bio ("founders")
                q_skill = (
                    await client.get("/api/v1/discover/users?q=pytorch", headers=_auth_header(viewer))
                ).json()
                assert [i["id"] for i in q_skill["items"]] == [u_student.id]

                q_name = (
                    await client.get("/api/v1/discover/users?q=marcus", headers=_auth_header(viewer))
                ).json()
                assert [i["id"] for i in q_name["items"]] == [u_pro.id]

                q_bio = (
                    await client.get("/api/v1/discover/users?q=founders", headers=_auth_header(viewer))
                ).json()
                assert [i["id"] for i in q_bio["items"]] == [u_mentor.id]

                # Interest multi-filter
                int_res = (
                    await client.get(
                        "/api/v1/discover/users?interests=Startups",
                        headers=_auth_header(viewer),
                    )
                ).json()
                assert {i["id"] for i in int_res["items"]} == {u_pro.id, u_mentor.id}

                # Pagination: limit=2 -> page 1 (2 items, has_next=True), page 2 (1 item, has_next=False)
                p1 = (
                    await client.get(
                        "/api/v1/discover/users?page=1&limit=2", headers=_auth_header(viewer)
                    )
                ).json()
                p2 = (
                    await client.get(
                        "/api/v1/discover/users?page=2&limit=2", headers=_auth_header(viewer)
                    )
                ).json()
                assert p1["total"] == 3
                assert p1["total_pages"] == 2
                assert p1["has_next"] is True
                assert p1["has_prev"] is False
                assert p2["has_next"] is False
                assert p2["has_prev"] is True
                assert len(p1["items"]) == 2
                assert len(p2["items"]) == 1
                assert {i["id"] for i in p1["items"]}.isdisjoint({i["id"] for i in p2["items"]})
        finally:
            app.dependency_overrides.clear()

    def test_two_account_discover_connect_and_match_lobby_isolation(
        self, client: TestClient, db: Session
    ):
        alice = _make_member(
            db,
            display_name="Alice Discovery",
            category="Student",
            skills=["TypeScript"],
            interests=["Technology"],
        )
        bob = _make_member(
            db,
            display_name="Bob Discovery",
            category="Entrepreneur",
            skills=["Go", "Kubernetes"],
            interests=["Startups", "Technology"],
        )

        # 1. Alice discovers Bob with connectionStatus == "none"
        a_disc = client.get(
            "/api/v1/discover/users?q=Bob", headers=_auth_header(alice)
        ).json()
        assert len(a_disc["items"]) == 1
        assert a_disc["items"][0]["id"] == bob.id
        assert a_disc["items"][0]["connectionStatus"] == "none"

        # 2. Alice requests connection from Discover card -> visible in both My Connections & Notifications
        req = client.post(
            "/api/v1/connections/request",
            headers=_auth_header(alice),
            json={"target_user_id": bob.id},
        )
        assert req.status_code == 201
        conn_id = req.json()["id"]

        a_disc_pending = client.get(
            "/api/v1/discover/users?q=Bob", headers=_auth_header(alice)
        ).json()
        assert a_disc_pending["items"][0]["connectionStatus"] == "pending_outgoing"
        assert a_disc_pending["items"][0]["connectionId"] == conn_id

        # 3. Bob discovers Alice -> sees pending_incoming & Accept action readiness
        b_disc_pending = client.get(
            "/api/v1/discover/users?q=Alice", headers=_auth_header(bob)
        ).json()
        assert b_disc_pending["items"][0]["connectionStatus"] == "pending_incoming"
        assert b_disc_pending["items"][0]["connectionId"] == conn_id

        # 4. Bob accepts -> both Discover & My Connections reflect accepted
        acc = client.post(
            f"/api/v1/connections/{conn_id}/accept", headers=_auth_header(bob)
        )
        assert acc.status_code == 200
        a_disc_acc = client.get(
            "/api/v1/discover/users?q=Bob", headers=_auth_header(alice)
        ).json()
        assert a_disc_acc["items"][0]["connectionStatus"] == "accepted"

        # 5. Connect Lobby (/matching/join & /matching/status) continues working independently
        join_a = client.post(
            "/api/v1/matching/join",
            headers=_auth_header(alice),
            json={"mode": "interest", "topic": "Systems Architecture"},
        )
        assert join_a.status_code == 200
        assert join_a.json()["status"] == "QUEUED"
        cancel_a = client.post("/api/v1/matching/cancel", headers=_auth_header(alice))
        assert cancel_a.status_code == 200


def test_recommendations_rank_before_pagination_and_respect_blocks(client, db):
    viewer = _make_member(db, display_name="TopicViewer", interests=["Design"], skills=["Python"])
    closest = _make_member(db, display_name="RankCandidate A", interests=["design", "Python"])
    skilled = _make_member(db, display_name="RankCandidate B", skills=["DESIGN"])
    _make_member(db, display_name="RankCandidate C")
    hidden = _make_member(db, display_name="RankCandidate D", interests=["Design", "Python"])
    db.add(Block(blocker_id=hidden.id, blocked_id=viewer.id))
    db.commit()
    for page, expected in enumerate([closest, skilled], 1):
        response = client.get("/api/v1/discover/users", params={
            "sort": "recommended", "q": "RankCandidate", "page": page, "limit": 1,
        }, headers=_auth_header(viewer))
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 3
        assert response.json()["items"][0]["id"] == expected.id
