import os
from typing import Any, Dict, Optional

import jwt
import psycopg
from fastapi import Depends, Header, HTTPException, Request

from db import database_url, db_service
from state_store import rate_limit_hit

JWT_ALGORITHM = "HS256"


def require_env(name: str) -> str:
    val = os.getenv(name, "").strip()
    if not val:
        raise RuntimeError(f"Required security env var '{name}' is not set.")
    return val


def jwt_secret() -> str:
    secret = os.getenv("JWT_SECRET", "").strip()
    if len(secret) < 16:
        raise HTTPException(status_code=503, detail="JWT authentication is not configured")
    return secret


def client_ip(request: Request) -> str:
    """Only trust X-Forwarded-For when running behind a configured reverse proxy (Caddy/Nginx)."""
    trust_proxy = os.getenv("TRUST_PROXY_HEADERS", "false").strip().lower() in {"1", "true", "yes"}
    if trust_proxy:
        xff = request.headers.get("x-forwarded-for", "").strip()
        if xff:
            hops = max(1, int(os.getenv("TRUSTED_PROXY_HOPS", "1")))
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                idx = max(0, len(parts) - hops)
                return parts[idx]
    return request.client.host if request.client else "unknown"


def rate_limit(scope: str, max_hits: int, window_sec: int):
    def _dep(request: Request) -> None:
        ip = client_ip(request)
        allowed, retry_after = rate_limit_hit(scope, ip, max_hits, window_sec)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded. Try again shortly.",
                headers={"Retry-After": str(retry_after)},
            )

    return _dep


def decode_access_token(token: str) -> Dict[str, Any]:
    secret = jwt_secret()
    try:
        payload = jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid session token")

    if payload.get("typ") != "access" or not payload.get("sub"):
        raise HTTPException(status_code=401, detail="Malformed auth token")

    return {
        "id": str(payload["sub"]),
        "email": payload.get("email"),
        "role": payload.get("role", "volunteer"),
        "organization_id": payload.get("organization_id"),
    }


def require_current_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty Bearer token")
    return decode_access_token(token)


def optional_current_user(authorization: Optional[str] = Header(default=None)) -> Optional[Dict[str, Any]]:
    if not authorization:
        return None
    if not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Invalid Authorization header")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty Bearer token")
    return decode_access_token(token)


# Backwards-compatible alias used by cv_engine, drone_engine, gee_engine, ops_engine & tests
require_supabase_user = require_current_user


def require_ngo_admin(user: Dict[str, Any] = Depends(require_current_user)) -> Dict[str, Any]:
    if not database_url():
        raise HTTPException(status_code=503, detail="Database is not configured for role checks")
    try:
        with db_service() as conn:
            row = conn.execute(
                "SELECT id::text AS id, email, role, organization_id::text AS organization_id "
                "FROM public.users WHERE id = %s",
                (user["id"],),
            ).fetchone()
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise HTTPException(status_code=503, detail="Unable to verify admin role") from exc

    if not row or row.get("role") != "ngo_admin":
        raise HTTPException(status_code=403, detail="NGO admin role required")
    return {
        **user,
        "email": row.get("email") or user.get("email"),
        "role": row["role"],
        "organization_id": row.get("organization_id"),
    }