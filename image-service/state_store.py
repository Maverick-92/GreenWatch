import json
import os
import threading
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict, Optional, Tuple

try:
    import redis  # type: ignore
except ImportError:
    redis = None  # type: ignore

_LOCK = threading.Lock()
_MEM_OTP_MAX = 500
_MEM_OTP: Dict[str, Dict[str, Any]] = {}
_MEM_RATE_MAX = 2000
_MEM_RATE: Dict[str, Deque[float]] = defaultdict(deque)

_REDIS_CLIENT = None
_REDIS_INIT_DONE = False
_REDIS_RETRY_AT = 0.0


def _get_redis():
    """Return a healthy Redis client if REDIS_URL is configured, else None (RAM fallback)."""
    global _REDIS_CLIENT, _REDIS_INIT_DONE, _REDIS_RETRY_AT

    url = os.getenv("REDIS_URL", "").strip()
    if not url or redis is None:
        return None

    now = time.time()
    if _REDIS_CLIENT is not None:
        return _REDIS_CLIENT
    if _REDIS_INIT_DONE and now < _REDIS_RETRY_AT:
        return None

    try:
        client = redis.Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
        )
        client.ping()
        _REDIS_CLIENT = client
        _REDIS_INIT_DONE = True
        return _REDIS_CLIENT
    except Exception:
        _REDIS_CLIENT = None
        _REDIS_INIT_DONE = True
        _REDIS_RETRY_AT = now + 30.0
        return None


def _reset_redis_on_error() -> None:
    global _REDIS_CLIENT, _REDIS_RETRY_AT
    _REDIS_CLIENT = None
    _REDIS_RETRY_AT = time.time() + 15.0


def state_backend_status() -> Dict[str, Any]:
    url = os.getenv("REDIS_URL", "").strip()
    r = _get_redis()
    connected = False
    if r is not None:
        try:
            connected = bool(r.ping())
        except Exception:
            _reset_redis_on_error()
            connected = False
    return {
        "backend": "redis" if connected else "memory",
        "redis_configured": bool(url),
        "redis_connected": connected,
    }


def _prune_mem_otp(now: float) -> None:
    if len(_MEM_OTP) <= _MEM_OTP_MAX:
        return
    expired = [k for k, v in _MEM_OTP.items() if now > float(v.get("exp", 0))]
    for k in expired:
        _MEM_OTP.pop(k, None)
    if len(_MEM_OTP) > _MEM_OTP_MAX:
        oldest = sorted(_MEM_OTP.items(), key=lambda kv: float(kv[1].get("sent_at", 0)))
        for k, _ in oldest[: len(_MEM_OTP) - _MEM_OTP_MAX]:
            _MEM_OTP.pop(k, None)


def otp_get(email: str) -> Optional[Dict[str, Any]]:
    key = f"gw:otp:{email}"
    r = _get_redis()
    if r is not None:
        try:
            raw = r.get(key)
            return json.loads(raw) if raw else None
        except Exception:
            _reset_redis_on_error()

    with _LOCK:
        rec = _MEM_OTP.get(email)
        return dict(rec) if rec else None


def otp_set(email: str, record: Dict[str, Any], ttl_sec: int) -> None:
    key = f"gw:otp:{email}"
    safe_ttl = max(1, int(ttl_sec))
    r = _get_redis()
    if r is not None:
        try:
            r.setex(key, safe_ttl, json.dumps(record))
            return
        except Exception:
            _reset_redis_on_error()

    with _LOCK:
        _prune_mem_otp(time.time())
        _MEM_OTP[email] = dict(record)


def otp_delete(email: str) -> None:
    key = f"gw:otp:{email}"
    r = _get_redis()
    if r is not None:
        try:
            r.delete(key)
            return
        except Exception:
            _reset_redis_on_error()

    with _LOCK:
        _MEM_OTP.pop(email, None)


def rate_limit_hit(scope: str, ip: str, max_hits: int, window_sec: int) -> Tuple[bool, int]:
    """Increment rate-limit bucket; returns (allowed, retry_after_sec)."""
    safe_window = max(1, int(window_sec))
    r = _get_redis()
    if r is not None:
        key = f"gw:rl:{scope}:{ip}"
        try:
            count = int(r.incr(key))
            if count == 1:
                r.expire(key, safe_window)
                ttl = safe_window
            else:
                ttl = int(r.ttl(key))
                if ttl < 0:
                    r.expire(key, safe_window)
                    ttl = safe_window
            if count > max_hits:
                return False, max(1, ttl)
            return True, 0
        except Exception:
            _reset_redis_on_error()

    now = time.time()
    key = f"{scope}:{ip}"
    with _LOCK:
        if len(_MEM_RATE) > _MEM_RATE_MAX and key not in _MEM_RATE:
            _MEM_RATE.clear()
        bucket = _MEM_RATE[key]
        cutoff = now - safe_window
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= max_hits:
            retry_after = max(1, int(bucket[0] + safe_window - now))
            return False, retry_after
        bucket.append(now)
        return True, 0