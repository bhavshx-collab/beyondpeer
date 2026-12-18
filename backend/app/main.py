"""
Studable API â€” FastAPI application entry point.
"""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError

from app.core.config import settings
from app.core.redis import close_redis_pool, get_redis_client
from app.api.routes import health
from app.api.routes import auth as auth_router
from app.api.routes import presence as presence_router
from app.api.routes import ws_ticket
from app.api.routes import matching as matching_router
from app.api.routes import messaging as messaging_router
from app.api.routes import admin as admin_router
from app.api.routes import blocks as blocks_router
from app.api.routes import connections as connections_router
from app.api.routes import discover as discover_router
from app.api.routes import plans as plans_router
from app.api.routes import notifications as notifications_router
from app.api.routes import reports as reports_router
from app.api.routes import user_settings as user_settings_router
from app.api.routes import webrtc as webrtc_router
from app.api.websockets import presence_ws
from app.api.websockets import matching_ws
from app.api.websockets import messaging_ws
from app.api.websockets import signaling_ws
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from app.core.limiter import limiter
from app.core.security_audit import install_access_log_redaction_filter
from app.workers.matching_worker import matching_worker_loop

logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s â€” %(message)s",
)
install_access_log_redaction_filter()
logger = logging.getLogger(__name__)

app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description=(
        "**BeyondPeer API** — A real-time networking platform where students and "
        "professionals meet, exchange ideas and discover opportunities.\n\n"
        "Beyond connections. Beyond boundaries."
    ),
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None if settings.is_production else "/redoc",
    openapi_url=None if settings.is_production else "/openapi.json",
)

# Attach slowapi rate limiter
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


# ── Streaming / Chunked Request Body Size Limit Middleware (ASGI) ─────────────
_MAX_REQUEST_BODY_BYTES = 1_048_576  # 1 MiB
_MAX_AVATAR_MULTIPART_BYTES = 2 * 1024 * 1024 + 65_536  # 2 MiB file + multipart overhead
_TOO_LARGE_BODY = b'{"detail":"Request payload too large."}'


class _PayloadTooLarge(Exception):
    pass


class RequestBodySizeLimitMiddleware:
    """ASGI middleware enforcing max payload bytes for Content-Length and chunked streams."""

    def __init__(self, app_inner, max_bytes: int = _MAX_REQUEST_BODY_BYTES) -> None:
        self.app = app_inner
        self.max_bytes = max_bytes

    def _limit_for_scope(self, scope) -> int:
        method = str(scope.get("method", "")).upper()
        path = str(scope.get("path", ""))
        if method == "POST" and path == "/api/v1/users/me/avatar":
            return _MAX_AVATAR_MULTIPART_BYTES
        return self.max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_max_bytes = self._limit_for_scope(scope)
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        raw_cl = headers.get(b"content-length")
        if raw_cl is not None:
            try:
                if int(raw_cl) > request_max_bytes:
                    resp = JSONResponse(status_code=413, content={"detail": "Request payload too large."})
                    await resp(scope, receive, send)
                    return
            except ValueError:
                resp = JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
                await resp(scope, receive, send)
                return

        total_bytes = 0
        too_large = False
        response_started = False

        async def _limited_receive():
            nonlocal total_bytes, too_large
            message = await receive()
            if message["type"] == "http.request":
                chunk = message.get("body", b"")
                total_bytes += len(chunk)
                if total_bytes > request_max_bytes:
                    too_large = True
                    raise _PayloadTooLarge()
            return message

        async def _tracked_send(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                if too_large:
                    filtered = [
                        (k, v)
                        for k, v in message.get("headers", [])
                        if k.lower() != b"content-length"
                    ]
                    filtered.append((b"content-length", str(len(_TOO_LARGE_BODY)).encode("ascii")))
                    message = {**message, "status": 413, "headers": filtered}
            elif message["type"] == "http.response.body" and too_large:
                message = {"type": "http.response.body", "body": _TOO_LARGE_BODY, "more_body": False}
            await send(message)

        try:
            await self.app(scope, _limited_receive, _tracked_send)
        except _PayloadTooLarge:
            if not response_started:
                resp = JSONResponse(status_code=413, content={"detail": "Request payload too large."})
                await resp(scope, receive, send)


app.add_middleware(RequestBodySizeLimitMiddleware, max_bytes=_MAX_REQUEST_BODY_BYTES)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), geolocation=()"
    if settings.is_production:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response

# Background matching worker task handle
_worker_task: Optional[asyncio.Task] = None


# â”€â”€ Lifespan events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


@app.on_event("startup")
async def on_startup() -> None:
    """Initialize background services (matching engine worker)."""
    global _worker_task
    install_access_log_redaction_filter()
    try:
        redis = get_redis_client()
        _worker_task = asyncio.create_task(matching_worker_loop(redis, interval=2.0))
        logger.info("Matching background worker task created.")
    except Exception as exc:
        logger.warning("Could not start matching background worker: %s", exc)
    logger.info("CORS allowed origins: %s (production=%s)", settings.CORS_ORIGINS, settings.is_production)
    issues = settings.validate_production_security()
    if issues:
        for issue in issues:
            logger.critical("PRODUCTION SECURITY ERROR: %s", issue)
        raise RuntimeError("Production startup aborted due to security configuration errors: " + "; ".join(issues))


@app.on_event("shutdown")
async def on_shutdown() -> None:
    """Gracefully close long-lived connections and background tasks on shutdown."""
    global _worker_task
    if _worker_task and not _worker_task.done():
        _worker_task.cancel()
        try:
            await _worker_task
        except asyncio.CancelledError:
            pass
    await close_redis_pool()
    logger.info("Studable API shutdown complete.")


# â”€â”€ Exception handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
@app.exception_handler(OperationalError)
async def db_operational_error_handler(request: Request, exc: OperationalError) -> JSONResponse:
    logger.error("Database connection error on %s: %s", request.url.path, exc)
    return JSONResponse(
        status_code=503,
        content={"detail": "Database service is temporarily unavailable. Please verify database connection."},
    )


# ── CORS ─────────────────────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Requested-With"],
    expose_headers=["X-Access-Token"],
)

# â”€â”€ Routers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.include_router(health.router, prefix="/api/v1")
app.include_router(auth_router.router, prefix="/api/v1")
app.include_router(presence_router.router, prefix="/api/v1")
app.include_router(ws_ticket.router, prefix="/api/v1")
app.include_router(matching_router.router, prefix="/api/v1")
app.include_router(messaging_router.router, prefix="/api/v1")
app.include_router(blocks_router.router, prefix="/api/v1")
app.include_router(connections_router.router, prefix="/api/v1")
app.include_router(discover_router.router, prefix="/api/v1")
app.include_router(plans_router.router, prefix="/api/v1")
app.include_router(notifications_router.router, prefix="/api/v1")
app.include_router(reports_router.router, prefix="/api/v1")
app.include_router(admin_router.router, prefix="/api/v1")
app.include_router(user_settings_router.router, prefix="/api/v1")
app.include_router(webrtc_router.router, prefix="/api/v1")

# â”€â”€ WebSockets â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.include_router(presence_ws.router, prefix="/api/v1")
app.include_router(matching_ws.router, prefix="/api/v1")
app.include_router(messaging_ws.router, prefix="/api/v1")
app.include_router(signaling_ws.router, prefix="/api/v1")


# â”€â”€ Root â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
@app.get("/health", tags=["Health"], summary="Root health check alias")
async def root_health() -> dict:
    return await health.health_check()


@app.get("/", tags=["Root"], summary="API root")
def root() -> dict:
    return {
        "message": "BeyondPeer API is running",
        "version": settings.APP_VERSION,
        "docs": "/docs",
    }





