import os
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict, Optional

import requests
from fastapi import Depends, Header, HTTPException, Request

_RATE_BUCKETS: Dict[str, Deque[float]] = defaultdict(deque)
_MAX_RATE_KEYS = 5000


def require_env(name: str) -> str:
    val = os.getenv(name, "").strip()
    if not val:
        raise RuntimeError(f"Required security env var '{name}' is not set.")
    return val


def client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def rate_limit(scope: str, max_hits: int, window_sec: int):
    def _dep(request: Request) -> None:
        now = time.time()
        ip = client_ip(request)
        key = f"{scope}:{ip}"
        if len(_RATE_BUCKETS) > _MAX_RATE_KEYS and key not in _RATE_BUCKETS:
            _RATE_BUCKETS.clear()
        bucket = _RATE_BUCKETS[key]
        cutoff = now - window_sec
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= max_hits:
            raise HTTPException(status_code=429, detail="Rate limit exceeded. Try again shortly.")
        bucket.append(now)

    return _dep


def _supabase_cfg():
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    anon_or_svc = (
        os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_SECRET_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or ""
    ).strip()
    if not url or not anon_or_svc:
        raise HTTPException(status_code=503, detail="Auth verification backend not configured")
    return url, anon_or_svc


def require_supabase_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty Bearer token")

    url, api_key = _supabase_cfg()
    try:
        r = requests.get(
            f"{url}/auth/v1/user",
            headers={"apikey": api_key, "Authorization": f"Bearer {token}"},
            timeout=6,
        )
    except requests.RequestException:
        raise HTTPException(status_code=503, detail="Auth service unreachable")

    if r.status_code != 200:
        raise HTTPException(status_code=401, detail="Invalid or expired session token")

    user = r.json()
    if not user.get("id"):
        raise HTTPException(status_code=401, detail="Malformed auth token")
    return user


def require_ngo_admin(user: Dict[str, Any] = Depends(require_supabase_user)) -> Dict[str, Any]:
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    svc_key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_SECRET_KEY") or "").strip()
    if not url or not svc_key:
        raise HTTPException(status_code=503, detail="Admin role check not configured")

    uid = user["id"]
    r = requests.get(
        f"{url}/rest/v1/users",
        params={"id": f"eq.{uid}", "select": "id,role,organization_id", "limit": "1"},
        headers={"apikey": svc_key, "Authorization": f"Bearer {svc_key}"},
        timeout=6,
    )
    rows = r.json() if r.ok else []
    profile = rows[0] if rows else None
    if not profile or profile.get("role") != "ngo_admin":
        raise HTTPException(status_code=403, detail="NGO admin role required")
    return {**user, "role": profile["role"], "organization_id": profile.get("organization_id")}