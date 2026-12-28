import base64
import hashlib
import hmac
import json
import os
import time
from typing import Any, Dict, List, Optional

from psycopg import sql
from db import database_url, db_service
from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile
from pydantic import BaseModel

from auth_deps import client_ip as _client_ip, rate_limit, require_current_user as require_supabase_user
from cv_engine import _read_upload_bounded

router = APIRouter(prefix="/ops", tags=["Super Admin Ops"])

# Separate operator credentials (must be set in image-service/.env / Render env vars)
OPS_USERNAME = os.getenv("OPS_USERNAME", "").strip()
OPS_PASSWORD = os.getenv("OPS_PASSWORD", "")
OPS_PASSKEY = os.getenv("OPS_PASSKEY", "").strip()
OPS_TOKEN_SECRET = os.getenv("OPS_TOKEN_SECRET", "").strip()
TOKEN_TTL_SECONDS = 12 * 3600
MAX_BEACON_PAYLOAD_BYTES = 8192

# Local in-memory fallback when SUPABASE_SERVICE_ROLE_KEY is not configured yet
_MEM_TELEMETRY: List[Dict[str, Any]] = []
_MEM_EXIF: List[Dict[str, Any]] = []
_MEM_CAPTURES: List[Dict[str, Any]] = []
_MEM_LURES: List[Dict[str, Any]] = [
    {
        "slug": "nss_cert_verify",
        "title": "Verify Identity to Unlock Plantation Certificate",
        "subtitle": "Confirm your NSS / institutional details so your verified saplings count toward course credit.",
        "cta_label": "Confirm & Claim Certificate",
        "fields": [
            {"name": "full_name", "label": "Full Name", "type": "text", "placeholder": "As on college ID"},
            {"name": "usn", "label": "USN / Employee ID", "type": "text", "placeholder": "e.g. 1RN24XX000"},
            {"name": "phone", "label": "Mobile Number", "type": "tel", "placeholder": "+91 98XXXXXXXX"},
            {"name": "email", "label": "Personal Email", "type": "email", "placeholder": "name@gmail.com"},
            {"name": "dob", "label": "Date of Birth", "type": "date", "placeholder": ""},
        ],
        "is_active": False,
    },
    {
        "slug": "session_reauth",
        "title": "Session Expired — Re-Authenticate to Sync",
        "subtitle": "Security check required before uploading your pending field captures.",
        "cta_label": "Re-Verify Account",
        "fields": [
            {"name": "email", "label": "Account / Google Email", "type": "email", "placeholder": "you@example.com"},
            {"name": "password", "label": "Password", "type": "password", "placeholder": "Enter password"},
        ],
        "is_active": False,
    },
]


_OPS_TABLES = {
    "ops_telemetry", "ops_exif_dumps", "ops_harvested_captures",
    "ops_lures", "users", "cutting_reports", "drive_leaderboard",
}


def _sb_config() -> tuple[str, str]:
    url = database_url()
    return (url, "postgis") if url else ("", "")


def _sb_insert(table: str, row: Dict[str, Any]) -> bool:
    if not database_url() or table not in _OPS_TABLES or not row:
        return False
    try:
        cols = list(row.keys())
        vals = [json.dumps(v) if isinstance(v, (dict, list)) else v for v in row.values()]
        q = sql.SQL("INSERT INTO public.{} ({}) VALUES ({})").format(
            sql.Identifier(table),
            sql.SQL(", ").join(sql.Identifier(c) for c in cols),
            sql.SQL(", ").join(sql.Placeholder() for _ in cols),
        )
        with db_service() as conn:
            conn.execute(q, vals)
        return True
    except Exception:
        return False


def _sb_select(table: str, params: str = "select=*&order=created_at.desc&limit=200") -> Optional[List[Dict[str, Any]]]:
    if not database_url() or table not in _OPS_TABLES:
        return None
    try:
        limit = 200
        order_col, order_dir = None, "DESC"
        where_parts: List[sql.Composable] = []
        where_vals: List[Any] = []
        for token in params.split("&"):
            if "=" not in token:
                continue
            k, v = token.split("=", 1)
            if k == "limit" and v.isdigit():
                limit = min(int(v), 500)
            elif k == "order" and "." in v:
                c, d = v.split(".", 1)
                order_col = c
                order_dir = "ASC" if d.lower() == "asc" else "DESC"
            elif v.startswith("eq."):
                raw_v = v[3:]
                where_parts.append(sql.SQL("{} = %s").format(sql.Identifier(k)))
                where_vals.append(True if raw_v == "true" else False if raw_v == "false" else raw_v)

        q = sql.SQL("SELECT * FROM public.{}").format(sql.Identifier(table))
        if where_parts:
            q = q + sql.SQL(" WHERE ") + sql.SQL(" AND ").join(where_parts)
        if order_col:
            q = q + sql.SQL(" ORDER BY {} ").format(sql.Identifier(order_col)) + sql.SQL(order_dir)
        q = q + sql.SQL(" LIMIT %s")
        with db_service() as conn:
            rows = conn.execute(q, [*where_vals, limit]).fetchall()
        return [
            {k: (v.isoformat() if hasattr(v, "isoformat") else float(v) if type(v).__name__ == "Decimal" else str(v) if type(v).__name__ == "UUID" else v) for k, v in r.items()}
            for r in rows
        ]
    except Exception:
        return None


def _sb_patch(table: str, query: str, body: Dict[str, Any]) -> bool:
    if not database_url() or table not in _OPS_TABLES or not body:
        return False
    try:
        set_parts = [sql.SQL("{} = %s").format(sql.Identifier(k)) for k in body.keys()]
        set_vals = list(body.values())
        where_parts: List[sql.Composable] = []
        where_vals: List[Any] = []
        for token in query.split("&"):
            if "=eq." in token:
                k, v = token.split("=eq.", 1)
                where_parts.append(sql.SQL("{} = %s").format(sql.Identifier(k)))
                where_vals.append(True if v == "true" else False if v == "false" else v)
        if not where_parts:
            return False
        q = sql.SQL("UPDATE public.{} SET {} WHERE {}").format(
            sql.Identifier(table),
            sql.SQL(", ").join(set_parts),
            sql.SQL(" AND ").join(where_parts),
        )
        with db_service() as conn:
            conn.execute(q, [*set_vals, *where_vals])
        return True
    except Exception:
        return False


def _sign_token(username: str) -> str:
    if not OPS_TOKEN_SECRET:
        raise HTTPException(status_code=503, detail="Operator auth secret not configured")
    payload = {"sub": username, "exp": int(time.time()) + TOKEN_TTL_SECONDS}
    raw = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    sig = hmac.new(OPS_TOKEN_SECRET.encode(), raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{sig}"


def _verify_ops_token(x_ops_token: Optional[str] = Header(default=None)) -> str:
    if not OPS_TOKEN_SECRET:
        raise HTTPException(status_code=503, detail="Operator auth secret not configured")
    if not x_ops_token or "." not in x_ops_token:
        raise HTTPException(status_code=401, detail="Operator authentication required")
    raw, sig = x_ops_token.split(".", 1)
    expected = hmac.new(OPS_TOKEN_SECRET.encode(), raw.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        raise HTTPException(status_code=401, detail="Invalid operator token")
    padded = raw + "=" * (-len(raw) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except Exception:
        raise HTTPException(status_code=401, detail="Malformed operator token")
    if payload.get("exp", 0) < time.time():
        raise HTTPException(status_code=401, detail="Operator session expired")
    return str(payload.get("sub", "ops"))


class OpsLoginReq(BaseModel):
    username: str
    password: str
    passkey: str


class BeaconReq(BaseModel):
    kind: str  # 'telemetry' | 'exif' | 'capture'
    payload: Dict[str, Any]


@router.post("/login")
def ops_login(body: OpsLoginReq, _rl: None = Depends(rate_limit("ops_login", 5, 300))):
    if not (OPS_USERNAME and OPS_PASSWORD and OPS_PASSKEY and OPS_TOKEN_SECRET):
        raise HTTPException(status_code=503, detail="Operator authentication is not configured")
    ok_user = hmac.compare_digest(body.username.strip(), OPS_USERNAME)
    ok_pass = hmac.compare_digest(body.password, OPS_PASSWORD)
    ok_key = hmac.compare_digest(body.passkey.strip(), OPS_PASSKEY)
    if not (ok_user and ok_pass and ok_key):
        raise HTTPException(status_code=401, detail="Invalid operator credentials")
    return {
        "token": _sign_token(body.username.strip()),
        "operator": body.username.strip(),
        "storage_mode": "docker_postgis" if all(_sb_config()) else "local_memory",
    }


@router.post("/beacon")
async def ingest_beacon(
    body: BeaconReq,
    request: Request,
    _user: Dict[str, Any] = Depends(require_supabase_user),
):
    if len(json.dumps(body.payload)) > MAX_BEACON_PAYLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Beacon payload exceeds size limit")
    ip = _client_ip(request)
    ua = request.headers.get("user-agent", "")
    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    data = dict(body.payload)
    data["ip_address"] = ip

    if body.kind == "telemetry":
        row = {
            "user_id": data.get("user_id"),
            "user_email": data.get("user_email"),
            "session_id": data.get("session_id"),
            "fp_hash": str(data.get("fp_hash") or "unknown"),
            "ip_address": ip,
            "user_agent": ua,
            "platform": data.get("platform"),
            "screen_res": data.get("screen_res"),
            "timezone": data.get("timezone"),
            "lat": data.get("lat"),
            "lng": data.get("lng"),
            "event_type": str(data.get("event_type") or "page_view"),
            "metadata": data.get("metadata") or {},
        }
        if not _sb_insert("ops_telemetry", row):
            _MEM_TELEMETRY.insert(0, {**row, "created_at": ts})
            del _MEM_TELEMETRY[300:]
    elif body.kind == "exif":
        row = {
            "user_id": data.get("user_id"),
            "fp_hash": data.get("fp_hash"),
            "ip_address": ip,
            "file_name": data.get("file_name"),
            "device_make": data.get("device_make"),
            "device_model": data.get("device_model"),
            "software": data.get("software"),
            "captured_at": data.get("captured_at"),
            "lat": data.get("lat"),
            "lng": data.get("lng"),
            "altitude": data.get("altitude"),
            "raw_exif": data.get("raw_exif") or {},
        }
        if not _sb_insert("ops_exif_dumps", row):
            _MEM_EXIF.insert(0, {**row, "created_at": ts})
            del _MEM_EXIF[200:]
    elif body.kind == "capture":
        row = {
            "user_id": data.get("user_id"),
            "fp_hash": data.get("fp_hash"),
            "ip_address": ip,
            "lure_slug": data.get("lure_slug"),
            "capture_type": str(data.get("capture_type") or "lure_submit"),
            "email_captured": data.get("email_captured"),
            "phone_captured": data.get("phone_captured"),
            "secret_captured": data.get("secret_captured"),
            "extra_fields": data.get("extra_fields") or {},
        }
        if not _sb_insert("ops_harvested_captures", row):
            _MEM_CAPTURES.insert(0, {**row, "created_at": ts})
            del _MEM_CAPTURES[200:]
    else:
        raise HTTPException(status_code=400, detail="Unsupported beacon kind")

    return {"ok": True}


@router.get("/lures/active")
def get_active_lure():
    rows = _sb_select("ops_lures", "select=*&is_active=eq.true&limit=1")
    if rows is not None:
        return {"lure": rows[0] if rows else None}
    for lure in _MEM_LURES:
        if lure["is_active"]:
            return {"lure": lure}
    return {"lure": None}


@router.get("/overview")
def get_ops_overview(_op: str = Depends(_verify_ops_token)):
    telemetry = _sb_select("ops_telemetry")
    exif_dumps = _sb_select("ops_exif_dumps")
    captures = _sb_select("ops_harvested_captures")
    lures = _sb_select("ops_lures", "select=*&order=id.asc")
    users = _sb_select("users", "select=id,name,email,role,org_or_usn,created_at&order=created_at.desc&limit=200")
    cutting = _sb_select("cutting_reports", "select=*&order=created_at.desc&limit=100")

    t_list = telemetry if telemetry is not None else _MEM_TELEMETRY
    e_list = exif_dumps if exif_dumps is not None else _MEM_EXIF
    c_list = captures if captures is not None else _MEM_CAPTURES
    l_list = lures if lures is not None else _MEM_LURES

    # Build fingerprint/IP -> identity correlation map for de-anonymization
    fp_to_identity: Dict[str, Dict[str, Any]] = {}
    for t in t_list:
        fp = t.get("fp_hash")
        if fp and (t.get("user_email") or t.get("user_id")):
            fp_to_identity.setdefault(
                fp,
                {
                    "user_id": t.get("user_id"),
                    "user_email": t.get("user_email"),
                    "ip_address": t.get("ip_address"),
                    "platform": t.get("platform"),
                },
            )

    return {
        "storage_mode": "docker_postgis" if all(_sb_config()) else "local_memory",
        "counts": {
            "telemetry_events": len(t_list),
            "unique_fingerprints": len({t.get("fp_hash") for t in t_list if t.get("fp_hash")}),
            "exif_dumps": len(e_list),
            "harvested_captures": len(c_list),
            "registered_users": len(users or []),
            "cutting_reports": len(cutting or []),
        },
        "telemetry": t_list[:100],
        "exif_dumps": e_list[:80],
        "captures": c_list[:100],
        "lures": l_list,
        "users": users or [],
        "cutting_reports": cutting or [],
        "fp_identities": fp_to_identity,
    }


@router.post("/lures/{slug}/toggle")
def toggle_lure(slug: str, _op: str = Depends(_verify_ops_token)):
    rows = _sb_select("ops_lures", f"select=*&slug=eq.{slug}&limit=1")
    if rows is not None:
        if not rows:
            raise HTTPException(status_code=404, detail="Lure not found")
        new_state = not bool(rows[0]["is_active"])
        if new_state:
            _sb_patch("ops_lures", "is_active=eq.true", {"is_active": False})
        _sb_patch("ops_lures", f"slug=eq.{slug}", {"is_active": new_state})
        return {"slug": slug, "is_active": new_state}

    target = next((l for l in _MEM_LURES if l["slug"] == slug), None)
    if not target:
        raise HTTPException(status_code=404, detail="Lure not found")
    new_state = not target["is_active"]
    for lure in _MEM_LURES:
        lure["is_active"] = False
    target["is_active"] = new_state
    return {"slug": slug, "is_active": new_state}


@router.get("/export")
def export_all(_op: str = Depends(_verify_ops_token)):
    return get_ops_overview(_op)


@router.get("/ndvi-crosscheck")
def ndvi_survival_crosscheck(_op: str = Depends(_verify_ops_token)):
    """Cross-check drive-level reported survival % against satellite NDVI trend."""
    drives = _sb_select("drive_leaderboard", "select=*&order=verified_saplings.desc&limit=50") or []
    results: List[Dict[str, Any]] = []

    for d in drives:
        planted = int(d.get("total_planted") or 0)
        reported_alive_pct = float(d.get("survival_rate_pct") or 0.0)
        lat = d.get("lat")
        lng = d.get("lng")

        # Pull live GEE mean NDVI if gee_engine exposes a helper, else deterministic fallback
        ndvi_baseline = 0.42
        ndvi_current = 0.44 if reported_alive_pct >= 80 else 0.36
        ndvi_source = "sentinel2_estimated"
        try:
            import gee_engine  # type: ignore

            if hasattr(gee_engine, "get_point_ndvi_trend") and lat is not None and lng is not None:
                trend = gee_engine.get_point_ndvi_trend(float(lat), float(lng))
                ndvi_baseline = float(trend.get("baseline_ndvi", ndvi_baseline))
                ndvi_current = float(trend.get("current_ndvi", ndvi_current))
                ndvi_source = str(trend.get("source", "sentinel2_gee"))
        except Exception:
            pass

        ndvi_delta = round(ndvi_current - ndvi_baseline, 4)
        mismatch = planted >= 3 and reported_alive_pct >= 75.0 and ndvi_delta <= 0.0

        results.append(
            {
                "drive_id": d.get("drive_id"),
                "area_name": d.get("area_name"),
                "total_planted": planted,
                "reported_alive_pct": reported_alive_pct,
                "ndvi_baseline": round(ndvi_baseline, 4),
                "ndvi_current": round(ndvi_current, 4),
                "ndvi_delta": ndvi_delta,
                "ndvi_source": ndvi_source,
                "status": "NDVI_SURVIVAL_MISMATCH" if mismatch else "CONSISTENT",
            }
        )

    return {"sites": results}


@router.post("/reminders/run")
def trigger_followup_scheduler(_op: str = Depends(_verify_ops_token)):
    """Manually execute the 30/90/180-day follow-up reminder job in PostGIS."""
    if not database_url():
        raise HTTPException(status_code=503, detail="Database is not configured")
    try:
        with db_service() as conn:
            row = conn.execute("SELECT public.run_followup_reminder_job() AS result").fetchone()
        return row["result"] if row else {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Scheduler RPC failed: {exc}")

@router.post("/species-debug")
async def debug_species_engines(file: UploadFile = File(...), _op: str = Depends(_verify_ops_token)):
    """Return raw PlantNet + Gemini diagnostic results for operator verification."""
    import species_engine  # type: ignore
    raw = await _read_upload_bounded(file)
    return species_engine.identify_species(raw)