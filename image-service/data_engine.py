from datetime import date, datetime
from decimal import Decimal
import json
from typing import Any, Dict, List, Optional, Set, Tuple, Union
from uuid import UUID

import psycopg
from psycopg import sql
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth_deps import optional_current_user, require_current_user, require_ngo_admin
from db import db_as_user, db_service

router = APIRouter(prefix="/api", tags=["data"])

# Exact schema allow-list matching docker/init/02_schema.sql.
# user_credentials and org_passkeys are intentionally excluded.
WRITABLE_TABLES: Dict[str, Set[str]] = {
    "cutting_reports": {
        "id", "client_id", "reporter_id", "location_geom", "photo_url",
        "blur_score", "image_phash", "note", "status", "created_at",
        "description", "violator_category", "permit_notice_posted",
        "tree_count_estimate", "authority_ref_no", "escalated_to",
        "evidence_sha256", "ndvi_delta", "linked_drive_id",
    },
    "drive_notifications": {
        "id", "drive_id", "organization_id", "recipient_user_id",
        "recipient_email", "recipient_name", "recipient_type", "channel",
        "delivery_status", "message", "is_read", "created_at",
    },
    "drive_participants": {
        "id", "drive_id", "user_id", "verified_by", "aicte_hours",
    },
    "followup_alerts": {
        "id", "tree_id", "drive_id", "planted_by", "milestone_days",
        "status", "flagged_at", "resolved_at",
    },
    "org_student_roster": {
        "id", "organization_id", "name", "usn", "branch", "semester",
        "email", "phone", "uploaded_by", "created_at",
    },
    "organizations": {
        "id", "name", "org_type", "join_code", "created_by", "created_at",
    },
    "plantation_drives": {
        "id", "title", "organizer_id", "location_geom", "geofence_radius_m",
        "drive_date", "target_count", "status", "organization_id",
        "target_semesters", "target_branches", "site_address",
    },
    "survival_logs": {
        "id", "client_id", "tree_id", "checked_by", "status", "photo_url",
        "blur_score", "image_phash", "duplicate_flag", "checked_at",
    },
    "trees": {
        "id", "client_id", "drive_id", "planted_by", "species",
        "location_geom", "location_source", "out_of_drive_zone", "photo_url",
        "blur_score", "image_phash", "image_dhash", "duplicate_flag",
        "admin_verified", "planted_date", "status", "created_at",
    },
    "users": {
        "id", "name", "email", "role", "org_or_usn", "created_at",
        "phone", "organization_id", "branch", "semester",
    },
}

READONLY_VIEWS: Dict[str, Set[str]] = {
    "active_clearing_zones": {
        "report_id", "lat", "lng", "nearby_alerts_14d",
        "cluster_trees_affected", "cluster_canopy_debt",
    },
    "drive_leaderboard": {
        "drive_id", "area_name", "lat", "lng", "target_count",
        "total_planted", "verified_saplings", "alive_count", "survival_rate_pct",
    },
    "drives_with_coords": {
        "id", "title", "organizer_id", "organization_id", "org_name",
        "org_type", "target_semesters", "target_branches", "site_address",
        "lat", "lng", "geofence_radius_m", "drive_date", "target_count", "status",
    },
    "followup_reminders_due": {
        "tree_id", "drive_id", "drive_title", "planted_by", "volunteer_name",
        "volunteer_email", "species", "status", "planted_on",
        "days_since_planted", "last_checked_at", "checkin_count", "milestone_days_due",
    },
    "public_cutting_reports": {
        "id", "lat", "lng", "photo_url", "description", "note", "status",
        "created_at", "violator_category", "permit_notice_posted",
        "tree_count_estimate", "authority_ref_no", "escalated_to",
        "evidence_sha256", "ndvi_delta", "linked_drive_id",
    },
    "public_organizations": {
        "id", "name", "org_type", "created_at",
    },
    "species_survival_stats": {
        "species", "total_planted", "verified_count",
        "alive_count", "dead_count", "survival_rate_pct",
    },
    "trees_with_coords": {
        "id", "client_id", "drive_id", "drive_title", "organization_id",
        "org_name", "planted_by", "volunteer_name", "org_or_usn", "species",
        "lat", "lng", "location_source", "out_of_drive_zone", "photo_url",
        "blur_score", "image_phash", "duplicate_flag", "admin_verified",
        "planted_date", "status", "created_at",
    },
    "volunteer_leaderboard": {
        "user_id", "name", "organization_id", "total_planted",
        "verified_saplings", "verified_alive", "survival_rate_pct",
        "first_planted_on", "last_planted_on",
    },
    "volunteer_trust_scores": {
        "user_id", "name", "email", "org_or_usn", "role", "total_uploads",
        "verified_uploads", "duplicate_hits", "geofence_flags",
        "low_blur_hits", "burst_hits", "avg_blur_score", "trust_score",
        "trust_tier", "requires_manual_review",
    },
}

ALL_RELATIONS: Dict[str, Set[str]] = {**WRITABLE_TABLES, **READONLY_VIEWS}
GEOGRAPHY_COLS: Set[str] = {"location_geom"}

SIMPLE_OPS: Dict[str, str] = {
    "eq": "=",
    "neq": "!=",
    "gt": ">",
    "gte": ">=",
    "lt": "<",
    "lte": "<=",
    "like": "LIKE",
    "ilike": "ILIKE",
    "contains": "@>",
    "overlaps": "&&",
}


def _serialize_val(val: Any) -> Any:
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, UUID):
        return str(val)
    if isinstance(val, memoryview):
        return val.tobytes().hex()
    if isinstance(val, bytes):
        return val.hex()
    if isinstance(val, list):
        return [_serialize_val(v) for v in val]
    if isinstance(val, dict):
        return {k: _serialize_val(v) for k, v in val.items()}
    return val


def _serialize_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{k: _serialize_val(v) for k, v in row.items()} for row in rows]


def _require_relation(relation: str, writable: bool = False) -> Set[str]:
    pool = WRITABLE_TABLES if writable else ALL_RELATIONS
    cols = pool.get(relation)
    if cols is None:
        raise HTTPException(status_code=404, detail=f"Unknown or read-only relation '{relation}'")
    return cols


def _validate_col(col: str, allowed_cols: Set[str]) -> str:
    clean = col.strip()
    if clean not in allowed_cols:
        raise HTTPException(status_code=400, detail=f"Invalid column '{clean}'")
    return clean


def _parse_select(select_raw: str, allowed_cols: Set[str]) -> sql.Composable:
    raw = (select_raw or "*").strip()
    if not raw or raw == "*":
        return sql.SQL("*")
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    if not parts:
        return sql.SQL("*")
    return sql.SQL(", ").join(sql.Identifier(_validate_col(p, allowed_cols)) for p in parts)


def _compile_single_filter(item: Dict[str, Any], allowed_cols: Set[str], params: List[Any]) -> sql.Composable:
    if "or" in item:
        sub_items = item["or"]
        if not isinstance(sub_items, list) or not sub_items:
            raise HTTPException(status_code=400, detail="Invalid 'or' filter")
        clauses = [_compile_single_filter(sub, allowed_cols, params) for sub in sub_items]
        return sql.SQL("(") + sql.SQL(" OR ").join(clauses) + sql.SQL(")")

    col = _validate_col(str(item.get("col", "")), allowed_cols)
    op = str(item.get("op", "eq")).strip().lower()
    val = item.get("val")
    ident = sql.Identifier(col)

    if op in {"is", "not_is"}:
        neg = "NOT " if op == "not_is" else ""
        if val is None or str(val).lower() == "null":
            return sql.SQL("{} IS " + neg + "NULL").format(ident)
        if val is True or str(val).lower() == "true":
            return sql.SQL("{} IS " + neg + "TRUE").format(ident)
        if val is False or str(val).lower() == "false":
            return sql.SQL("{} IS " + neg + "FALSE").format(ident)
        raise HTTPException(status_code=400, detail="Operator 'is' only supports null, true, or false")

    if op == "in":
        if not isinstance(val, list):
            raise HTTPException(status_code=400, detail="Operator 'in' requires a list value")
        params.append(val)
        return sql.SQL("{} = ANY(%s)").format(ident)

    sql_op = SIMPLE_OPS.get(op)
    if not sql_op:
        raise HTTPException(status_code=400, detail=f"Unsupported filter operator '{op}'")

    params.append(val)
    return sql.SQL("{} " + sql_op + " %s").format(ident)


def _build_where(filters: Optional[List[Dict[str, Any]]], allowed_cols: Set[str]) -> Tuple[sql.Composable, List[Any]]:
    if not filters:
        return sql.SQL(""), []
    params: List[Any] = []
    clauses = [_compile_single_filter(f, allowed_cols, params) for f in filters]
    return sql.SQL(" WHERE ") + sql.SQL(" AND ").join(clauses), params


def _build_order(order_items: Optional[List[Dict[str, Any]]], allowed_cols: Set[str]) -> sql.Composable:
    if not order_items:
        return sql.SQL("")
    parts: List[sql.Composable] = []
    for item in order_items:
        col = _validate_col(str(item.get("col", "")), allowed_cols)
        asc = bool(item.get("ascending", True))
        direction = sql.SQL("ASC") if asc else sql.SQL("DESC")
        nulls_first = item.get("nulls_first")
        if nulls_first is True:
            parts.append(sql.SQL("{} {} NULLS FIRST").format(sql.Identifier(col), direction))
        elif nulls_first is False:
            parts.append(sql.SQL("{} {} NULLS LAST").format(sql.Identifier(col), direction))
        else:
            parts.append(sql.SQL("{} {}").format(sql.Identifier(col), direction))
    return sql.SQL(" ORDER BY ") + sql.SQL(", ").join(parts)


def _value_placeholder(col: str, val: Any) -> sql.Composable:
    if col in GEOGRAPHY_COLS and isinstance(val, str):
        return sql.SQL("(%s)::geography")
    return sql.SQL("%s")


def _translate_pg_error(exc: psycopg.Error) -> HTTPException:
    code = exc.sqlstate or ""
    msg = exc.diag.message_primary if exc.diag and exc.diag.message_primary else "Database operation failed"
    if code == "42501":
        return HTTPException(status_code=403, detail=msg)
    if code == "23505":
        return HTTPException(status_code=409, detail=msg)
    if code == "P0002":
        return HTTPException(status_code=404, detail=msg)
    if code in {"23503", "23514", "23502", "22P02", "22023"}:
        return HTTPException(status_code=400, detail=msg)
    return HTTPException(status_code=500, detail="Database error")


def _parse_json_param(raw: Optional[str], name: str) -> Optional[List[Dict[str, Any]]]:
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail=f"Invalid JSON in '{name}'")
    if not isinstance(parsed, list):
        raise HTTPException(status_code=400, detail=f"'{name}' must be a JSON array")
    return parsed


class InsertPayload(BaseModel):
    rows: Union[Dict[str, Any], List[Dict[str, Any]]]
    on_conflict: Optional[str] = None
    ignore_duplicates: bool = False
    returning: str = "minimal"


class UpdatePayload(BaseModel):
    values: Dict[str, Any] = Field(..., min_length=1)
    filters: List[Dict[str, Any]] = Field(..., min_length=1)
    returning: str = "minimal"


class DeletePayload(BaseModel):
    filters: List[Dict[str, Any]] = Field(..., min_length=1)
    returning: str = "minimal"


@router.get("/db/{relation}")
def select_rows(
    relation: str,
    select: str = Query(default="*"),
    filters: Optional[str] = Query(default=None),
    order: Optional[str] = Query(default=None),
    limit: int = Query(default=1000, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    count: Optional[str] = Query(default=None),
    head: bool = Query(default=False),
    user: Optional[Dict[str, Any]] = Depends(optional_current_user),
):
    allowed_cols = _require_relation(relation, writable=False)
    select_sql = _parse_select(select, allowed_cols)
    parsed_filters = _parse_json_param(filters, "filters")
    parsed_order = _parse_json_param(order, "order")

    where_sql, params = _build_where(parsed_filters, allowed_cols)
    order_sql = _build_order(parsed_order, allowed_cols)
    rel_ident = sql.Identifier("public", relation)

    try:
        with db_as_user(user["id"] if user else None) as conn:
            total: Optional[int] = None
            if count == "exact":
                cnt_q = sql.SQL("SELECT count(*) AS total FROM {}{}").format(rel_ident, where_sql)
                cnt_row = conn.execute(cnt_q, params).fetchone()
                total = int(cnt_row["total"]) if cnt_row else 0

            if head:
                return {"data": [], "count": total}

            data_q = sql.SQL("SELECT {} FROM {}{}{} LIMIT %s OFFSET %s").format(
                select_sql, rel_ident, where_sql, order_sql
            )
            rows = conn.execute(data_q, [*params, limit, offset]).fetchall()
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)

    return {"data": _serialize_rows(rows), "count": total}


@router.post("/db/{relation}", status_code=201)
def insert_rows(
    relation: str,
    body: InsertPayload,
    user: Optional[Dict[str, Any]] = Depends(optional_current_user),
):
    allowed_cols = _require_relation(relation, writable=True)
    items = body.rows if isinstance(body.rows, list) else [body.rows]
    if not items or len(items) > 1000:
        raise HTTPException(status_code=400, detail="Provide between 1 and 1000 rows")

    # Union of keys across rows, preserving order & validating every column name
    cols: List[str] = []
    seen: Set[str] = set()
    for row in items:
        if not isinstance(row, dict) or not row:
            raise HTTPException(status_code=400, detail="Each row must be a non-empty JSON object")
        for k in row.keys():
            clean = _validate_col(k, allowed_cols)
            if clean not in seen:
                seen.add(clean)
                cols.append(clean)

    rel_ident = sql.Identifier("public", relation)
    col_idents = sql.SQL(", ").join(sql.Identifier(c) for c in cols)

    value_tuples: List[sql.Composable] = []
    params: List[Any] = []
    for row in items:
        placeholders: List[sql.Composable] = []
        for c in cols:
            if c in row:
                placeholders.append(_value_placeholder(c, row[c]))
                params.append(row[c])
            else:
                placeholders.append(sql.SQL("DEFAULT"))
        value_tuples.append(sql.SQL("(") + sql.SQL(", ").join(placeholders) + sql.SQL(")"))

    conflict_sql = sql.SQL("")
    if body.on_conflict:
        conflict_cols = [_validate_col(c, allowed_cols) for c in body.on_conflict.split(",") if c.strip()]
        if not conflict_cols:
            raise HTTPException(status_code=400, detail="Invalid on_conflict column")
        conflict_idents = sql.SQL(", ").join(sql.Identifier(c) for c in conflict_cols)
        update_cols = [c for c in cols if c not in conflict_cols]
        if body.ignore_duplicates or not update_cols:
            conflict_sql = sql.SQL(" ON CONFLICT ({}) DO NOTHING").format(conflict_idents)
        else:
            assignments = sql.SQL(", ").join(
                sql.SQL("{c} = EXCLUDED.{c}").format(c=sql.Identifier(c)) for c in update_cols
            )
            conflict_sql = sql.SQL(" ON CONFLICT ({}) DO UPDATE SET {}").format(conflict_idents, assignments)

    ret_sql = sql.SQL(" RETURNING *") if body.returning == "representation" else sql.SQL("")
    query = sql.SQL("INSERT INTO {} ({}) VALUES {}{}{}").format(
        rel_ident, col_idents, sql.SQL(", ").join(value_tuples), conflict_sql, ret_sql
    )

    try:
        with db_as_user(user["id"] if user else None) as conn:
            if body.returning == "representation":
                rows = conn.execute(query, params).fetchall()
                return {"data": _serialize_rows(rows)}
            conn.execute(query, params)
            return {"data": []}
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)


@router.patch("/db/{relation}")
def update_rows(
    relation: str,
    body: UpdatePayload,
    user: Optional[Dict[str, Any]] = Depends(optional_current_user),
):
    allowed_cols = _require_relation(relation, writable=True)
    set_clauses: List[sql.Composable] = []
    set_params: List[Any] = []

    for k, v in body.values.items():
        col = _validate_col(k, allowed_cols)
        set_clauses.append(sql.SQL("{} = {}").format(sql.Identifier(col), _value_placeholder(col, v)))
        set_params.append(v)

    where_sql, where_params = _build_where(body.filters, allowed_cols)
    ret_sql = sql.SQL(" RETURNING *") if body.returning == "representation" else sql.SQL("")
    query = sql.SQL("UPDATE {} SET {}{}{}").format(
        sql.Identifier("public", relation),
        sql.SQL(", ").join(set_clauses),
        where_sql,
        ret_sql,
    )

    try:
        with db_as_user(user["id"] if user else None) as conn:
            if body.returning == "representation":
                rows = conn.execute(query, [*set_params, *where_params]).fetchall()
                return {"data": _serialize_rows(rows)}
            cur = conn.execute(query, [*set_params, *where_params])
            return {"data": [], "rowcount": cur.rowcount}
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)


@router.delete("/db/{relation}")
def delete_rows(
    relation: str,
    body: DeletePayload,
    user: Optional[Dict[str, Any]] = Depends(optional_current_user),
):
    allowed_cols = _require_relation(relation, writable=True)
    where_sql, where_params = _build_where(body.filters, allowed_cols)
    ret_sql = sql.SQL(" RETURNING *") if body.returning == "representation" else sql.SQL("")
    query = sql.SQL("DELETE FROM {}{}{}").format(
        sql.Identifier("public", relation),
        where_sql,
        ret_sql,
    )

    try:
        with db_as_user(user["id"] if user else None) as conn:
            if body.returning == "representation":
                rows = conn.execute(query, where_params).fetchall()
                return {"data": _serialize_rows(rows)}
            cur = conn.execute(query, where_params)
            return {"data": [], "rowcount": cur.rowcount}
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)


@router.post("/rpc/{fn_name}")
def call_rpc(
    fn_name: str,
    args: Optional[Dict[str, Any]] = None,
    user: Dict[str, Any] = Depends(require_current_user),
):
    payload = args or {}
    try:
        if fn_name == "join_org_by_code":
            code = str(payload.get("p_join_code") or payload.get("join_code") or "").strip()
            with db_as_user(user["id"]) as conn:
                row = conn.execute("SELECT public.join_org_by_code(%s) AS result", (code,)).fetchone()
            return {"data": row["result"] if row else None}

        if fn_name == "redeem_org_passkey":
            passkey = str(payload.get("p_passkey") or payload.get("passkey") or "").strip()
            org_name = payload.get("p_org_name") or payload.get("org_name")
            org_type = payload.get("p_org_type") or payload.get("org_type")
            with db_as_user(user["id"]) as conn:
                row = conn.execute(
                    "SELECT public.redeem_org_passkey(%s, %s, %s) AS result",
                    (passkey, org_name, org_type),
                ).fetchone()
            return {"data": row["result"] if row else None}

        if fn_name == "run_followup_reminder_job":
            # Re-verify NGO admin status fresh from Postgres
            require_ngo_admin(user)
            with db_service() as conn:
                row = conn.execute("SELECT public.run_followup_reminder_job() AS result").fetchone()
            return {"data": row["result"] if row else None}
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)

    raise HTTPException(status_code=404, detail=f"Unknown RPC '{fn_name}'")


@router.get("/notifications/poll")
def poll_notifications(
    since: Optional[str] = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    user: Dict[str, Any] = Depends(require_current_user),
):
    """Lightweight authenticated replacement for Supabase Realtime on drive_notifications."""
    try:
        with db_as_user(user["id"]) as conn:
            if since:
                rows = conn.execute(
                    """
                    SELECT id, drive_id, organization_id, recipient_user_id, recipient_email,
                           recipient_name, recipient_type, channel, delivery_status,
                           message, is_read, created_at
                    FROM public.drive_notifications
                    WHERE recipient_user_id = %s AND created_at > %s::timestamptz
                    ORDER BY created_at DESC
                    LIMIT %s
                    """,
                    (user["id"], since, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id, drive_id, organization_id, recipient_user_id, recipient_email,
                           recipient_name, recipient_type, channel, delivery_status,
                           message, is_read, created_at
                    FROM public.drive_notifications
                    WHERE recipient_user_id = %s AND is_read = false
                    ORDER BY created_at DESC
                    LIMIT %s
                    """,
                    (user["id"], limit),
                ).fetchall()
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise _translate_pg_error(exc)

    return {"data": _serialize_rows(rows)}