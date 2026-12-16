"""FastAPI entry point. Run the database bootstrap once before starting the service."""

import logging
import os
from contextlib import asynccontextmanager

import psycopg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from . import evidence, identity, reports, workflow
from .db import connect

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    identity.signing_key()
    yield


app = FastAPI(title="Shield ComplyTrack", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("CLIENT_ORIGIN", "http://localhost:5173").rstrip("/")],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)
for api in (identity, workflow, evidence, reports):
    app.include_router(api.router)


@app.get("/api/health")
def health():
    return {"success": True, "message": "Shield ComplyTrack API is running."}


@app.get("/api/db-health")
def db_health(db: identity.DB):
    db.execute("SELECT 1 FROM shield_migrations")
    return {"success": True, "database": "connected"}


def failure(status, message):
    return JSONResponse({"success": False, "message": message}, status_code=status)


@app.exception_handler(HTTPException)
async def http_problem(request, exc):
    return failure(exc.status_code, exc.detail)


@app.exception_handler(RequestValidationError)
async def validation_problem(request, exc):
    # Never echo input values (passwords or uploaded bytes) in errors.
    return failure(422, "Check the required fields and try again.")


@app.exception_handler(psycopg.Error)
async def database_problem(request, exc):
    logger.error("Database request failed (%s)", exc.sqlstate)
    return failure(
        503, "Database operation failed. Check the database setup and try again."
    )


EVENTS = {
    "login": ("LOGIN", "authentication"),
    "logout": ("LOGOUT", "authentication"),
    "list_users": ("USER_LIST", "users"),
    "create_user": ("USER_CREATE", "users"),
    "edit_control": ("CONTROL_UPDATE", "control"),
    "review_control": ("CONTROL_REVIEW", "control"),
    "upload": ("EVIDENCE_UPLOAD", "control"),
    "download": ("EVIDENCE_DOWNLOAD", "evidence"),
    "remove": ("EVIDENCE_DELETE", "evidence"),
    "review": ("EVIDENCE_REVIEW", "evidence"),
    "report": ("REPORT_DOWNLOAD", "framework"),
    "assess": ("ASSESSMENT_RUN", "framework"),
}


def audit(request, status):
    endpoint = getattr(request.scope.get("endpoint"), "__name__", None)
    event = EVENTS.get(endpoint)
    if endpoint == "toggle":
        event = (getattr(request.state, "action", "USER_STATUS"), "users")
    if not event and status in (401, 403):
        event = ("ACCESS_DENIED", "api")
    if not event:
        return
    actor = getattr(request.state, "actor", {})
    target = next(iter(request.path_params.values()), None)
    if endpoint == "report":
        target = request.query_params.get("framework", "all")
    # Keep payloads, query strings and bearer tokens out of the audit log.
    if target and (
        len(str(target)) > 64
        or not str(target).replace("-", "").replace("_", "").isalnum()
    ):
        target = None
    try:
        with connect() as db:
            db.execute(
                """INSERT INTO audit_logs(actor_id,actor_role,action,target_type,target_id,http_status)
                          VALUES (%s,%s,%s,%s,%s,%s)""",
                (actor.get("id"), actor.get("role"), *event, target, status),
            )
    except psycopg.Error as exc:
        logger.error("Audit write failed (%s)", exc.sqlstate)


@app.middleware("http")
async def log_request(request: Request, call_next):
    size = request.headers.get("content-length", "0")
    if not size.isascii() or not size.isdigit() or len(size) > 16:
        return failure(400, "Invalid request size.")
    if request.method == "POST" and int(size) > evidence.LIMIT + 65536:
        return failure(413, "Maximum file size is 5 MB.")
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    await run_in_threadpool(audit, request, response.status_code)
    return response
