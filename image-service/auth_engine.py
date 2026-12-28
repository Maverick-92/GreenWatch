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
import urllib.error
import urllib.parse
import urllib.request
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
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


def _issue_session(user_row: Dict[str, Any], provider: str = "email") -> Dict[str, Any]:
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
        "provider": provider,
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

# ---------------------------------------------------------------------------
# Self-hosted Google OAuth 2.0 (Authorization Code + One-Time Exchange)
# ---------------------------------------------------------------------------
_MEM_OAUTH: Dict[str, Dict[str, Any]] = {}


def _store_oauth_ephemeral(prefix: str, token: str, data: Dict[str, Any], ttl_sec: int) -> None:
    key = f"gw:oauth:{prefix}:{token}"
    payload = json.dumps(data)
    rc = _get_redis()
    if rc is not None:
        try:
            rc.set(key, payload, ex=ttl_sec)
            return
        except Exception:
            pass
    with _MEM_LOCK:
        _MEM_OAUTH[key] = {"data": data, "exp": time.time() + ttl_sec}


def _consume_oauth_ephemeral(prefix: str, token: str) -> Optional[Dict[str, Any]]:
    key = f"gw:oauth:{prefix}:{token}"
    rc = _get_redis()
    if rc is not None:
        try:
            pipe = rc.pipeline()
            pipe.get(key)
            pipe.delete(key)
            raw_val, _ = pipe.execute()
            if not raw_val:
                return None
            return json.loads(raw_val)
        except Exception:
            pass
    with _MEM_LOCK:
        entry = _MEM_OAUTH.pop(key, None)
        if not entry or entry["exp"] < time.time():
            return None
        return entry["data"]


def _google_oauth_config(request: Request) -> tuple[str, str, str]:
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    redirect_uri = os.getenv("GOOGLE_REDIRECT_URI", "").strip()
    if not redirect_uri:
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
        redirect_uri = f"{proto}://{host}/auth/google/callback"
    return client_id, client_secret, redirect_uri


def _resolve_allowed_redirect(redirect_to: Optional[str]) -> str:
    default_target = "com.rnsit.greenwatch://login-callback"
    if not redirect_to:
        return default_target
    target = redirect_to.strip()
    if target == default_target or target.startswith(f"{default_target}?"):
        return default_target
    parsed = urllib.parse.urlparse(target)
    origin = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
    allowed = {"http://localhost:5173", "https://localhost", "capacitor://localhost"}
    for raw_orig in os.getenv("CORS_ALLOWED_ORIGINS", "").split(","):
        if raw_orig.strip():
            allowed.add(raw_orig.strip().rstrip("/"))
    if origin in allowed:
        return target
    return default_target


def _append_query_param(url: str, key: str, value: str) -> str:
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}{urllib.parse.urlencode({key: value})}"


def _google_http_json(
    url: str,
    data: Optional[Dict[str, str]] = None,
    headers: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    req_headers = dict(headers or {})
    encoded = None
    if data is not None:
        encoded = urllib.parse.urlencode(data).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=encoded, headers=req_headers, method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))


class GoogleExchangeRequest(BaseModel):
    code: str = Field(..., min_length=16, max_length=256)


@router.get("/google/start")
def google_oauth_start(request: Request, redirect_to: Optional[str] = Query(default=None)):
    client_id, client_secret, redirect_uri = _google_oauth_config(request)
    if not client_id or not client_secret:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured on this server")

    safe_redirect = _resolve_allowed_redirect(redirect_to)
    state = secrets.token_urlsafe(32)
    _store_oauth_ephemeral("state", state, {"redirect_to": safe_redirect}, ttl_sec=600)

    params = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "prompt": "select_account",
        }
    )
    return RedirectResponse(url=f"https://accounts.google.com/o/oauth2/v2/auth?{params}", status_code=302)


@router.get("/google/callback")
def google_oauth_callback(
    request: Request,
    code: Optional[str] = Query(default=None),
    state: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
):
    if not state:
        raise HTTPException(status_code=400, detail="Missing OAuth state")
    state_data = _consume_oauth_ephemeral("state", state)
    if not state_data:
        raise HTTPException(status_code=400, detail="OAuth session expired. Please try signing in again.")

    target = str(state_data.get("redirect_to") or "com.rnsit.greenwatch://login-callback")
    if error or not code:
        return RedirectResponse(url=_append_query_param(target, "oauth_error", error or "cancelled"), status_code=302)

    client_id, client_secret, redirect_uri = _google_oauth_config(request)
    if not client_id or not client_secret:
        return RedirectResponse(url=_append_query_param(target, "oauth_error", "not_configured"), status_code=302)

    try:
        token_resp = _google_http_json(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        g_access = token_resp.get("access_token")
        if not g_access:
            raise ValueError("Missing Google access_token")

        userinfo = _google_http_json(
            "https://openidconnect.googleapis.com/v1/userinfo",
            headers={"Authorization": f"Bearer {g_access}"},
        )
    except Exception:
        return RedirectResponse(url=_append_query_param(target, "oauth_error", "google_token_exchange_failed"), status_code=302)

    email = str(userinfo.get("email") or "").strip().lower()
    if not email or not userinfo.get("email_verified", True):
        return RedirectResponse(url=_append_query_param(target, "oauth_error", "unverified_email"), status_code=302)

    display_name = str(userinfo.get("name") or email.split("@")[0]).strip()[:120] or email.split("@")[0]

    try:
        with db_service() as conn:
            conn.execute("SELECT set_config('app.bypass_user_lock', 'true', true)")
            row = conn.execute(
                """
                SELECT id::text AS id, name, email, role, org_or_usn, phone,
                       organization_id::text AS organization_id, branch, semester, created_at
                FROM public.users
                WHERE lower(email) = %s
                LIMIT 1
                """,
                (email,),
            ).fetchone()
            if not row:
                row = conn.execute(
                    """
                    INSERT INTO public.users (name, email, role, org_or_usn, phone, organization_id, branch, semester)
                    VALUES (%s, %s, 'volunteer', NULL, NULL, NULL, NULL, NULL)
                    RETURNING id::text AS id, name, email, role, org_or_usn, phone,
                              organization_id::text AS organization_id, branch, semester, created_at
                    """,
                    (display_name, email),
                ).fetchone()
    except Exception:
        return RedirectResponse(url=_append_query_param(target, "oauth_error", "user_provision_failed"), status_code=302)

    otc = secrets.token_urlsafe(32)
    _store_oauth_ephemeral("code", otc, {"user_id": str(row["id"]), "provider": "google"}, ttl_sec=180)
    return RedirectResponse(url=_append_query_param(target, "code", otc), status_code=302)


@router.post("/google/exchange", dependencies=[Depends(rate_limit("auth_google_exchange", 20, 600))])
def google_oauth_exchange(body: GoogleExchangeRequest):
    data = _consume_oauth_ephemeral("code", body.code.strip())
    if not data or not data.get("user_id"):
        raise HTTPException(status_code=401, detail="Invalid or expired Google login code")

    with db_service() as conn:
        user_row = _fetch_user_profile(conn, str(data["user_id"]))
    if not user_row:
        raise HTTPException(status_code=404, detail="Account not found")
    return _issue_session(user_row, provider="google")
