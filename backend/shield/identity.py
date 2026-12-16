import hashlib
import os
import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

import bcrypt
import jwt
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from .db import get_db

router = APIRouter(prefix="/api")
DB = Annotated[psycopg.Connection, Depends(get_db, scope="function")]
MANAGERS = {"admin", "compliance_officer"}
AUDITOR = "external_auditor"
OWNER = "control_owner"
USER_FIELDS = "id,name,email,role,is_active,created_at"
ISSUER = "shield-complytrack"
AUDIENCE = "shield-complytrack-web"
DUMMY = bcrypt.hashpw(os.urandom(24), bcrypt.gensalt(12))


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Login(Input):
    email: str = Field(max_length=254)
    password: str = Field(max_length=72)


class NewUser(Login):
    name: str = Field(min_length=1, max_length=120)
    role: Literal["compliance_officer", "control_owner", "external_auditor"]


class Toggle(Input):
    is_active: StrictBool


def normal_email(raw):
    value = raw.strip().lower()
    if len(value) > 254 or not re.fullmatch(
        r"[^\s@\x00]+@[^\s@\x00]+\.[^\s@\x00]+", value
    ):
        raise HTTPException(400, "Enter a valid email address.")
    return value


def hash_password(password):
    if len(password) < 12 or len(password.encode()) > 72 or not password.strip():
        raise HTTPException(400, "Use 12 or more characters, up to 72 bytes.")
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(12)).decode()


def signing_key():
    value = os.getenv("JWT_SECRET", "")
    if not re.fullmatch(r"[a-fA-F0-9]{64}", value):
        raise RuntimeError("Configure JWT_SECRET with 32 random bytes in hexadecimal.")
    return value


def current_user(request: Request, db: DB):
    token = request.headers.get("authorization", "")
    if not token.lower().startswith("bearer "):
        raise HTTPException(401, "Please sign in.")
    try:
        payload = jwt.decode(
            token[7:],
            signing_key(),
            algorithms=["HS256"],
            issuer=ISSUER,
            audience=AUDIENCE,
            options={"require": ["exp", "sub", "ver"]},
        )
        uid = int(payload["sub"])
    except (ValueError, TypeError, jwt.InvalidTokenError):
        raise HTTPException(401, "Invalid or expired session.")
    user = db.execute(
        f"SELECT {USER_FIELDS} FROM users WHERE id=%s AND is_active AND auth_version=%s",
        (uid, payload["ver"]),
    ).fetchone()
    if not user:
        raise HTTPException(401, "Please sign in again.")
    request.state.actor = user
    return user


User = Annotated[dict, Depends(current_user)]


def require(user, roles):
    if user["role"] not in roles:
        raise HTTPException(403, "You do not have permission for this operation.")


@router.post("/auth/login")
def login(body: Login, request: Request, db: DB):
    email = normal_email(body.email)
    fingerprint = hashlib.sha256(
        (request.client.host if request.client else "unknown").encode()
    ).hexdigest()
    # A separate short transaction keeps failures counted even if login is rejected.
    db.execute(
        "DELETE FROM login_attempts WHERE started_at < NOW()-INTERVAL '15 minutes'"
    )
    count = db.execute(
        """INSERT INTO login_attempts(fingerprint,tries) VALUES(%s,1)
        ON CONFLICT(fingerprint) DO UPDATE SET tries=login_attempts.tries+1 RETURNING tries""",
        (fingerprint,),
    ).fetchone()["tries"]
    db.commit()
    if count > 10:
        raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")
    user = db.execute(
        f"SELECT {USER_FIELDS},password_hash,auth_version FROM users WHERE email=%s",
        (email,),
    ).fetchone()
    encoded = user.pop("password_hash").encode() if user else DUMMY
    raw = body.password.encode()
    if (
        len(raw) > 72
        or not bcrypt.checkpw(raw, encoded)
        or not user
        or not user["is_active"]
    ):
        raise HTTPException(401, "Invalid email or password.")
    db.execute(
        "UPDATE login_attempts SET tries=greatest(0,tries-1) WHERE fingerprint=%s",
        (fingerprint,),
    )
    request.state.actor = user
    token = jwt.encode(
        {
            "sub": str(user["id"]),
            "ver": user.pop("auth_version"),
            "exp": datetime.now(UTC) + timedelta(hours=1),
            "aud": AUDIENCE,
            "iss": ISSUER,
        },
        signing_key(),
        algorithm="HS256",
    )
    return {"success": True, "user": user, "token": token}


@router.get("/auth/me")
def me(user: User):
    return {"success": True, "user": user}


@router.post("/auth/logout")
def logout(user: User, db: DB):
    db.execute(
        "UPDATE users SET auth_version=auth_version+1 WHERE id=%s", (user["id"],)
    )
    return {"success": True}


@router.get("/users")
def list_users(user: User, db: DB):
    require(user, {"admin"})
    return {
        "success": True,
        "users": db.execute(f"SELECT {USER_FIELDS} FROM users ORDER BY id").fetchall(),
    }


@router.post("/users", status_code=201)
def create_user(body: NewUser, user: User, db: DB):
    require(user, {"admin"})
    if not body.name.strip() or "\0" in body.name:
        raise HTTPException(400, "Enter a name.")
    record = db.execute(
        f"""INSERT INTO users(name,email,role,password_hash) VALUES(%s,%s,%s,%s)
        ON CONFLICT(email) DO NOTHING RETURNING {USER_FIELDS}""",
        (
            body.name.strip(),
            normal_email(body.email),
            body.role,
            hash_password(body.password),
        ),
    ).fetchone()
    if not record:
        raise HTTPException(409, "That email is already in use.")
    return {"success": True, "user": record, "message": "User created."}


@router.patch("/users/{uid}/active")
def toggle(uid: int, body: Toggle, user: User, db: DB, request: Request):
    request.state.action = "USER_ACTIVATE" if body.is_active else "USER_DEACTIVATE"
    require(user, {"admin"})
    record = db.execute(
        f"""UPDATE users SET is_active=%s,auth_version=auth_version+1
        WHERE id=%s AND role<>'admin' RETURNING {USER_FIELDS}""",
        (body.is_active, uid),
    ).fetchone()
    if not record:
        raise HTTPException(404, "No editable user found.")
    return {
        "success": True,
        "user": record,
        "message": "User activated." if body.is_active else "User deactivated.",
    }


@router.get("/audit-logs")
def logs(user: User, db: DB):
    require(user, {"admin"})
    return {
        "success": True,
        "logs": db.execute(
            "SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200"
        ).fetchall(),
    }
