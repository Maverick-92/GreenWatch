import os
import threading
from contextlib import contextmanager
from typing import Any, Dict, Iterator, Optional

import psycopg
from fastapi import HTTPException
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

_POOL_LOCK = threading.Lock()
_POOL: Optional[ConnectionPool] = None


def database_url() -> str:
    return os.getenv("DATABASE_URL", "").strip()


def get_pool() -> ConnectionPool:
    global _POOL
    url = database_url()
    if not url:
        raise HTTPException(status_code=503, detail="Database is not configured")
    if _POOL is not None:
        return _POOL
    with _POOL_LOCK:
        if _POOL is None:
            _POOL = ConnectionPool(
                conninfo=url,
                min_size=1,
                max_size=int(os.getenv("DB_POOL_MAX", "10")),
                timeout=8.0,
                kwargs={"row_factory": dict_row},
                open=True,
            )
    return _POOL


def close_pool() -> None:
    global _POOL
    with _POOL_LOCK:
        if _POOL is not None:
            _POOL.close()
            _POOL = None


@contextmanager
def db_service() -> Iterator[psycopg.Connection]:
    """Transaction running as Postgres service_role (bypasses RLS; for auth & trusted backend ops)."""
    pool = get_pool()
    try:
        with pool.connection() as conn:
            with conn.transaction():
                conn.execute("SET LOCAL ROLE service_role")
                conn.execute("SELECT set_config('app.current_role', 'service_role', true)")
                yield conn
    except psycopg.OperationalError as exc:
        raise HTTPException(status_code=503, detail="Database unreachable") from exc


@contextmanager
def db_as_user(user_id: Optional[str]) -> Iterator[psycopg.Connection]:
    """Transaction scoped to PostGIS RLS as authenticated (with auth.uid()) or anon."""
    pool = get_pool()
    try:
        with pool.connection() as conn:
            with conn.transaction():
                if user_id:
                    conn.execute("SET LOCAL ROLE authenticated")
                    conn.execute(
                        "SELECT set_config('app.current_user_id', %s, true), "
                        "set_config('app.current_role', 'authenticated', true)",
                        (str(user_id),),
                    )
                else:
                    conn.execute("SET LOCAL ROLE anon")
                    conn.execute(
                        "SELECT set_config('app.current_user_id', '', true), "
                        "set_config('app.current_role', 'anon', true)"
                    )
                yield conn
    except psycopg.OperationalError as exc:
        raise HTTPException(status_code=503, detail="Database unreachable") from exc


def db_status() -> Dict[str, Any]:
    url = database_url()
    if not url:
        return {"configured": False, "connected": False}
    try:
        pool = get_pool()
        with pool.connection(timeout=3.0) as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
            return {"configured": True, "connected": bool(row and row.get("ok") == 1)}
    except Exception:
        return {"configured": True, "connected": False}