import hashlib
import json
import os
import secrets
import threading
import time
from typing import Any, Dict, Optional

import jwt
import psycopg
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth_deps import JWT_ALGORITHM, jwt_secret, rate_limit, require_current_user
from db import db_as_user, db_service

router = APIRouter(prefix="/auth", tags=["auth"])

_PH = PasswordHasher()
# Dummy hash used when an email is not found so login timing stays uniform
_DUMMY_HASH = _PH.hash("greenwatch-constant-time-dummy-password")

ACCESS_TTL_SEC = int(os.getenv("JWT_ACCESS_TTL_SEC", "3600"))
REFRESH_TTL_SEC = int(os.getenv("JWT_REFRESH_TTL_SEC", str(30 * 24 * 3600)))

_MEM_REFRESH: Dict[str, Dict[str, Any]] = {}
_MEM_LOCK = threading.Lock()
_REDIS_CLIENT = None


def _get_redis():
    global _REDIS_CLIENT
    url = os.getenv("REDIS_URL", "").strip()
    if not url:
        return None
    if _REDIS_CLIENT is None:
        try:
            import redis
            _REDIS_CLIENT = redis.Redis.from_url(url, decode_responses=True, socket_timeout=2.0)
        except Exception:
            return None
    return _REDIS_CLIENT


def _hash_refresh(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _store_refresh(raw_token: str, user_id: str) -> None:
    key = f"gw:refresh:{_hash_refresh(raw_token)}"
    payload = json.dumps({"user_id": user_id, "exp": int(time.time()) + REFRESH_TTL_SEC})
    rc = _get_redis()
    if rc is not None:
        try:
            rc.set(key, payload, ex=REFRESH_TTL_SEC)
            return
        except Exception:
            pass
    with _MEM_LOCK:
        _MEM_REFRESH[key] = {"user_id": user_id, "exp": time.time() + REFRESH_TTL_SEC}


def _consume_refresh(raw_token: str) -> Optional[str]:
    key = f"gw:refresh:{_hash_refresh(raw_token)}"
    rc = _get_redis()
    if rc is not None:
        try:
            pipe = rc.pipeline()
            pipe.get(key)
            pipe.delete(key)
            raw_val, _ = pipe.execute()
            if not raw_val:
                return None
            data = json.loads(raw_val)
            return str(data["user_id"])
        except Exception:
            pass
    with _MEM_LOCK:
        entry = _MEM_REFRESH.pop(key, None)
        if not entry or entry["exp"] < time.time():
            return None
        return str(entry["user_id"])


def _delete_refresh(raw_token: str) -> None:
    key = f"gw:refresh:{_hash_refresh(raw_token)}"
    rc = _get_redis()
    if rc is not None:
        try:
            rc.delete(key)
            return
        except Exception:
            pass
    with _MEM_LOCK:
        _MEM_REFRESH.pop(key, None)


def _issue_session(user_row: Dict[str, Any]) -> Dict[str, Any]:
    now = int(time.time())
    access_claims = {
        "typ": "access",
        "sub": str(user_row["id"]),
        "email": user_row["email"],
        "role": user_row["role"],
        "organization_id": user_row.get("organization_id"),
        "iat": now,
        "exp": now + ACCESS_TTL_SEC,
    }
    access_token = jwt.encode(access_claims, jwt_secret(), algorithm=JWT_ALGORITHM)
    refresh_token = secrets.token_urlsafe(48)
    _store_refresh(refresh_token, str(user_row["id"]))
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": ACCESS_TTL_SEC,
        "user": user_row,
    }


def _fetch_user_profile(conn: psycopg.Connection, user_id: str) -> Optional[Dict[str, Any]]:
    row = conn.execute(
        """
        SELECT id::text AS id, name, email, role, org_or_usn, phone,
               organization_id::text AS organization_id, branch, semester, created_at
        FROM public.users
        WHERE id = %s
        """,
        (user_id,),
    ).fetchone()
    if row and row.get("created_at") is not None:
        row["created_at"] = row["created_at"].isoformat()
    return row


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=254)
    password: str = Field(..., min_length=8, max_length=128)
    name: Optional[str] = Field(default=None, max_length=120)
    org_or_usn: Optional[str] = Field(default=None, max_length=80)
    phone: Optional[str] = Field(default=None, max_length=20)
    branch: Optional[str] = Field(default=None, max_length=80)
    semester: Optional[int] = Field(default=None, ge=1, le=8)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=254)
    password: str = Field(..., min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(..., min_length=16, max_length=256)


class JoinOrgRequest(BaseModel):
    join_code: str = Field(..., min_length=4, max_length=64)


class RedeemPasskeyRequest(BaseModel):
    passkey: str = Field(..., min_length=4, max_length=128)
    org_name: Optional[str] = Field(default=None, max_length=160)
    org_type: Optional[str] = Field(default=None, max_length=32)


@router.post("/register", dependencies=[Depends(rate_limit("auth_register", 10, 600))])
def register(body: RegisterRequest):
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(status_code=400, detail="Valid email address is required")

    display_name = (body.name or "").strip() or email.split("@")[0]
    org_or_usn = (body.org_or_usn or "").strip() or None
    phone = (body.phone or "").strip() or None
    branch = (body.branch or "").strip() or None
    pw_hash = _PH.hash(body.password)

    try:
        with db_service() as conn:
            conn.execute("SELECT set_config('app.bypass_user_lock', 'true', true)")
            row = conn.execute(
                """
                INSERT INTO public.users (name, email, role, org_or_usn, phone, organization_id, branch, semester)
                VALUES (%s, %s, 'volunteer', %s, %s, NULL, %s, %s)
                RETURNING id::text AS id, name, email, role, org_or_usn, phone,
                          organization_id::text AS organization_id, branch, semester, created_at
                """,
                (display_name, email, org_or_usn, phone, branch, body.semester),
            ).fetchone()
            conn.execute(
                "INSERT INTO public.user_credentials (user_id, password_hash) VALUES (%s, %s)",
                (row["id"], pw_hash),
            )
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="An account with this email already exists")
    except psycopg.errors.CheckViolation as exc:
        raise HTTPException(status_code=400, detail=f"Invalid registration field: {exc.diag.constraint_name or 'format check failed'}")

    if row.get("created_at") is not None:
        row["created_at"] = row["created_at"].isoformat()
    return _issue_session(row)


@router.post("/login", dependencies=[Depends(rate_limit("auth_login", 15, 600))])
def login(body: LoginRequest):
    email = body.email.strip().lower()
    with db_service() as conn:
        rec = conn.execute(
            """
            SELECT u.id::text AS id, u.name, u.email, u.role, u.org_or_usn, u.phone,
                   u.organization_id::text AS organization_id, u.branch, u.semester, u.created_at,
                   c.password_hash
            FROM public.users u
            JOIN public.user_credentials c ON c.user_id = u.id
            WHERE lower(u.email) = %s
            LIMIT 1
            """,
            (email,),
        ).fetchone()

    if not rec:
        try:
            _PH.verify(_DUMMY_HASH, body.password)
        except VerifyMismatchError:
            pass
        raise HTTPException(status_code=401, detail="Invalid email or password")

    stored_hash = rec.pop("password_hash")
    try:
        _PH.verify(stored_hash, body.password)
    except VerifyMismatchError:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    if _PH.check_needs_rehash(stored_hash):
        with db_service() as conn:
            conn.execute(
                "UPDATE public.user_credentials SET password_hash = %s, updated_at = now() WHERE user_id = %s",
                (_PH.hash(body.password), rec["id"]),
            )

    if rec.get("created_at") is not None:
        rec["created_at"] = rec["created_at"].isoformat()
    return _issue_session(rec)


@router.post("/refresh", dependencies=[Depends(rate_limit("auth_refresh", 30, 600))])
def refresh(body: RefreshRequest):
    user_id = _consume_refresh(body.refresh_token)
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid or expired refresh token")

    with db_service() as conn:
        user_row = _fetch_user_profile(conn, user_id)
    if not user_row:
        raise HTTPException(status_code=401, detail="Account no longer exists")
    return _issue_session(user_row)


@router.post("/logout")
def logout(body: RefreshRequest):
    _delete_refresh(body.refresh_token)
    return {"ok": True}


@router.get("/me")
def me(user: Dict[str, Any] = Depends(require_current_user)):
    with db_service() as conn:
        profile = _fetch_user_profile(conn, user["id"])
    if not profile:
        raise HTTPException(status_code=404, detail="User profile not found")
    return profile


@router.post("/join-org", dependencies=[Depends(rate_limit("auth_join_org", 15, 600))])
def join_org(body: JoinOrgRequest, user: Dict[str, Any] = Depends(require_current_user)):
    try:
        with db_as_user(user["id"]) as conn:
            row = conn.execute(
                "SELECT public.join_org_by_code(%s) AS result",
                (body.join_code.strip(),),
            ).fetchone()
    except psycopg.Error as exc:
        msg = exc.diag.message_primary if exc.diag and exc.diag.message_primary else "Unable to join organization"
        code = 404 if exc.sqlstate == "P0002" else 400
        raise HTTPException(status_code=code, detail=msg)
    return row["result"]


@router.post("/redeem-passkey", dependencies=[Depends(rate_limit("auth_redeem_pk", 10, 600))])
def redeem_passkey(body: RedeemPasskeyRequest, user: Dict[str, Any] = Depends(require_current_user)):
    try:
        with db_as_user(user["id"]) as conn:
            row = conn.execute(
                "SELECT public.redeem_org_passkey(%s, %s, %s) AS result",
                (body.passkey.strip(), body.org_name, body.org_type),
            ).fetchone()
    except psycopg.Error as exc:
        msg = exc.diag.message_primary if exc.diag and exc.diag.message_primary else "Invalid passkey"
        code = 403 if exc.sqlstate == "42501" else 400
        raise HTTPException(status_code=code, detail=msg)
    return row["result"]