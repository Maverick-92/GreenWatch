import hashlib
import hmac
import os
import secrets
import smtplib
import ssl
import time
from email.message import EmailMessage
from typing import Any, Dict, List, Optional

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth_deps import rate_limit, require_current_user, require_ngo_admin
from state_store import otp_delete, otp_get, otp_set

router = APIRouter(prefix="/org", tags=["Organizations, Roster & OTP"])

OTP_SECRET = (os.getenv("OTP_SECRET") or os.getenv("OPS_TOKEN_SECRET") or "").strip()
OTP_TTL_SECONDS = 600
OTP_RESEND_COOLDOWN_SECONDS = 60
# OTP state is managed by state_store.py (Redis when REDIS_URL is set, RAM fallback otherwise)


def _relay_config() -> tuple[str, str]:
    url = os.getenv("GMAIL_RELAY_URL", "").strip()
    secret = os.getenv("GMAIL_RELAY_SECRET", "").strip()
    return url, secret


def _brevo_config() -> tuple[str, str]:
    key = os.getenv("BREVO_API_KEY", "").strip()
    sender = os.getenv("BREVO_SENDER_EMAIL", os.getenv("SMTP_USER", "")).strip()
    return key, sender


def _smtp_config() -> tuple[str, int, str, str, str]:
    host = os.getenv("SMTP_HOST", "smtp.gmail.com").strip()
    port = int(os.getenv("SMTP_PORT", "465").strip() or "465")
    user = os.getenv("SMTP_USER", "").strip()
    password = os.getenv("SMTP_APP_PASSWORD", os.getenv("SMTP_PASSWORD", "")).strip()
    sender = os.getenv("SMTP_FROM", user).strip() or user
    return host, port, user, password, sender


def _resend_key() -> str:
    return os.getenv("RESEND_API_KEY", "").strip()


def _email_configured() -> bool:
    relay_url, relay_secret = _relay_config()
    brevo_key, brevo_sender = _brevo_config()
    _, _, user, pw, _ = _smtp_config()
    return bool((relay_url and relay_secret) or (brevo_key and brevo_sender) or _resend_key() or (user and pw))


def _send_email(to_email: str, subject: str, body_text: str) -> tuple[bool, str]:
    # 1. Google Apps Script Gmail HTTPS Relay (Port 443 — never blocked on Render Free Tier)
    relay_url, relay_secret = _relay_config()
    if relay_url:
        if not relay_secret:
            return False, "relay_secret_not_configured"
        try:
            r = requests.post(
                relay_url,
                json={"secret": relay_secret, "to": to_email, "subject": subject, "body": body_text},
                allow_redirects=True,
                timeout=15,
            )
            if r.status_code == 200:
                try:
                    data = r.json()
                    if data.get("ok"):
                        return True, "sent_gmail_relay"
                    return False, f"relay_rejected: {data.get('error', r.text[:120])}"
                except Exception:
                    return False, f"relay_non_json: {r.text[:120]}"
            return False, f"relay_http_{r.status_code}: {r.text[:120]}"
        except Exception as exc:
            return False, f"relay_error: {exc}"

    # 2. Brevo HTTP API (Port 443)
    brevo_key, brevo_sender = _brevo_config()
    if brevo_key and brevo_sender:
        try:
            r = requests.post(
                "https://api.brevo.com/v3/smtp/email",
                headers={"api-key": brevo_key, "Content-Type": "application/json"},
                json={
                    "sender": {"name": "GreenWatch", "email": brevo_sender},
                    "to": [{"email": to_email}],
                    "subject": subject,
                    "textContent": body_text,
                },
                timeout=12,
            )
            if r.status_code in (200, 201, 202):
                return True, "sent_brevo"
            return False, f"brevo_{r.status_code}: {r.text[:120]}"
        except Exception as exc:
            return False, f"brevo_error: {exc}"

    # 3. Resend HTTP API (Port 443)
    resend_api_key = _resend_key()
    if resend_api_key:
        try:
            from_addr = os.getenv("RESEND_FROM", "GreenWatch <onboarding@resend.dev>")
            r = requests.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {resend_api_key}", "Content-Type": "application/json"},
                json={"from": from_addr, "to": [to_email], "subject": subject, "text": body_text},
                timeout=10,
            )
            if r.status_code in (200, 201):
                return True, "sent_resend"
            return False, f"resend_{r.status_code}: {r.text[:120]}"
        except Exception as exc:
            return False, f"resend_error: {exc}"

    # 4. Direct SMTP fallback (for local/paid servers)
    host, port, user, password, sender = _smtp_config()
    if not user or not password:
        return False, "email_not_configured"

    try:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = sender if "<" in sender else f"GreenWatch <{sender}>"
        msg["To"] = to_email
        msg.set_content(body_text)

        context = ssl.create_default_context()
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=context, timeout=12) as server:
                server.login(user, password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=12) as server:
                server.starttls(context=context)
                server.login(user, password)
                server.send_message(msg)
        return True, "sent_smtp"
    except Exception as exc:
        return False, f"smtp_error: {exc}"


@router.get("/geocode")
def forward_geocode(
    q: str = Query(..., min_length=2, max_length=160),
    _rl: None = Depends(rate_limit("geocode", 30, 60)),
):
    query_text = q.strip()
    if not any(k in query_text.lower() for k in ("bengaluru", "bangalore", "india", "karnataka")):
        search_q = f"{query_text}, Bengaluru, Karnataka, India"
    else:
        search_q = query_text
    try:
        r = requests.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": search_q, "format": "json", "limit": 5, "addressdetails": 1},
            headers={"User-Agent": "GreenWatch-RNSIT/1.0 (urban-forestry-project)"},
            timeout=8,
        )
        if r.status_code != 200:
            raise HTTPException(status_code=502, detail="Geocoder unavailable")
        items = r.json() or []
        return {
            "results": [
                {
                    "display_name": item.get("display_name", query_text),
                    "lat": round(float(item["lat"]), 6),
                    "lng": round(float(item["lon"]), 6),
                }
                for item in items
                if "lat" in item and "lon" in item
            ]
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Geocode error: {exc}")


class RecipientItem(BaseModel):
    email: str
    name: Optional[str] = None
    usn: Optional[str] = None
    semester: Optional[int] = None
    branch: Optional[str] = None
    recipient_type: str = "unregistered_student"


class DispatchDriveReq(BaseModel):
    drive_id: int
    organization_id: str
    org_name: str
    drive_title: str
    drive_date: str
    site_address: Optional[str] = None
    target_semesters: Optional[List[int]] = None
    mode: str = "drive_launch"
    recipients: List[RecipientItem]


@router.post("/dispatch-drive-notifications")
def dispatch_drive_notifications(
    body: DispatchDriveReq,
    admin: Dict[str, Any] = Depends(require_ngo_admin),
    _rl: None = Depends(rate_limit("dispatch_drive_notifs", 5, 600)),
):
    if not admin.get("organization_id") or body.organization_id != admin["organization_id"]:
        raise HTTPException(status_code=403, detail="Cannot dispatch notifications for another organization")
    if len(body.recipients) > 200:
        raise HTTPException(status_code=400, detail="Maximum 200 recipients per dispatch batch")
    sem_label = (
        f"Semesters {', '.join(str(s) for s in sorted(body.target_semesters))}"
        if body.target_semesters
        else "All Members"
    )
    site_text = body.site_address or "Check location pin inside GreenWatch"
    smtp_ready = _email_configured()
    app_url = os.getenv("PUBLIC_APP_URL", "https://greenwatch.desmana-hue.ts.net").strip().rstrip("/")
    join_url = f"{app_url}/?join_drive={body.drive_id}" if body.drive_id else app_url

    join_code = None
    try:
        from db import db_service
        with db_service() as conn:
            org_row = conn.execute(
                "SELECT join_code FROM public.organizations WHERE id = %s LIMIT 1",
                (body.organization_id,),
            ).fetchone()
            if org_row and org_row.get("join_code"):
                join_code = str(org_row["join_code"]).strip()
    except Exception:
        join_code = None

    code_line = f"  Organization Join Code: {join_code}\n" if join_code else ""

    sent_count = failed_count = queued_count = 0
    statuses: List[Dict[str, Any]] = []

    for rec in body.recipients:
        clean_email = rec.email.strip().lower()
        if not clean_email or "@" not in clean_email:
            continue

        if body.mode == "roster_invite":
            if rec.recipient_type != "unregistered_student":
                continue
            subject = f"[{body.org_name}] Create Your GreenWatch Volunteer Account"
            body_text = (
                f"Hello {rec.name or 'Volunteer'},\n\n"
                f"{body.org_name} has added you to their GreenWatch volunteer roster"
                f"{f' (USN: {rec.usn})' if rec.usn else ''}.\n\n"
                f"Create your volunteer account before upcoming plantation drives:\n"
                f"{code_line}"
                f"  Open GreenWatch & Download App: {app_url}\n\n"
                f"Sign up using this email ({clean_email}) and enter the Join Code above so your "
                f"planted saplings and attendance are tracked automatically.\n\n- GreenWatch"
            )
        elif rec.recipient_type == "unregistered_student":
            subject = f"[{body.org_name}] Create Your GreenWatch Account to Join: {body.drive_title}"
            body_text = (
                f"Hello {rec.name or 'Student'},\n\n"
                f"{body.org_name} has scheduled a plantation drive for {sem_label}:\n"
                f"  Drive: {body.drive_title}\n"
                f"  Date: {body.drive_date}\n"
                f"  Location: {site_text}\n\n"
                f"Our records show you have not created a GreenWatch account yet"
                f"{f' (USN: {rec.usn})' if rec.usn else ''}.\n"
                f"Create your account and join this drive here:\n"
                f"{code_line}"
                f"  Create Account / Join Drive: {join_url}\n\n"
                f"Register under '{body.org_name}' so your planted saplings and verification "
                f"records are logged automatically.\n\n- GreenWatch"
            )
        else:
            subject = f"[{body.org_name}] Join Plantation Drive: {body.drive_title}"
            body_text = (
                f"Hello {rec.name or 'Volunteer'},\n\n"
                f"A new plantation drive is now live for {body.org_name} ({sem_label}):\n"
                f"  Drive: {body.drive_title}\n"
                f"  Date: {body.drive_date}\n"
                f"  Location: {site_text}\n\n"
                f"Click below to open GreenWatch and join this drive (Log Sapling):\n"
                f"  Join Drive: {join_url}\n\n- GreenWatch"
            )

        if smtp_ready:
            ok, detail = _send_email(clean_email, subject, body_text)
            if ok:
                sent_count += 1
                status = "sent"
            else:
                failed_count += 1
                status = "failed"
        else:
            queued_count += 1
            status = "queued"
            detail = "email_not_configured"

        statuses.append({
            "email": clean_email,
            "recipient_type": rec.recipient_type,
            "delivery_status": status,
            "detail": detail,
        })

    return {
        "ok": True,
        "smtp_configured": smtp_ready,
        "total_recipients": len(statuses),
        "emails_sent": sent_count,
        "emails_failed": failed_count,
        "emails_queued": queued_count,
        "results": statuses,
    }


class SendOtpReq(BaseModel):
    email: str
    name: Optional[str] = None


class VerifyOtpReq(BaseModel):
    email: str
    code: str


def _hash_otp(email: str, code: str) -> str:
    if not OTP_SECRET:
        raise HTTPException(status_code=503, detail="OTP secret is not configured")
    return hmac.new(OTP_SECRET.encode(), f"{email}:{code}".encode(), hashlib.sha256).hexdigest()


@router.post("/send-otp")
def send_gmail_otp(
    body: SendOtpReq,
    _rl: None = Depends(rate_limit("send_otp", 5, 600)),
):
    if not OTP_SECRET:
        raise HTTPException(status_code=503, detail="OTP secret is not configured")
    clean_email = body.email.strip().lower()
    if "@" not in clean_email:
        raise HTTPException(status_code=400, detail="Valid email required")

    if not _email_configured():
        return {"ok": False, "mode": "email_unconfigured", "message": "Email OTP transport is not configured."}

    now = time.time()
    existing = otp_get(clean_email)
    if existing and (now - float(existing.get("sent_at", 0))) < OTP_RESEND_COOLDOWN_SECONDS:
        raise HTTPException(
            status_code=429,
            detail="Please wait 60 seconds before requesting another code.",
        )

    code = f"{secrets.randbelow(900000) + 100000}"
    otp_set(
        clean_email,
        {
            "hash": _hash_otp(clean_email, code),
            "exp": now + OTP_TTL_SECONDS,
            "sent_at": now,
            "attempts": 0,
        },
        OTP_TTL_SECONDS,
    )
    subject = f"Your GreenWatch Verification Code: {code}"
    text = (
        f"Hello {body.name or 'GreenWatch User'},\n\n"
        f"Your 6-digit GreenWatch verification code is: {code}\n"
        f"This code expires in 10 minutes.\n\n- GreenWatch Security"
    )
    ok, detail = _send_email(clean_email, subject, text)
    if not ok:
        otp_delete(clean_email)
        return {"ok": False, "mode": "email_error", "message": f"Email delivery failed ({detail})."}
    return {"ok": True, "mode": detail, "message": f"6-digit OTP sent to {clean_email}."}


@router.post("/verify-otp")
def verify_gmail_otp(
    body: VerifyOtpReq,
    _rl: None = Depends(rate_limit("verify_otp", 15, 600)),
):
    if not OTP_SECRET:
        raise HTTPException(status_code=503, detail="OTP secret is not configured")
    clean_email = body.email.strip().lower()
    clean_code = body.code.strip()
    record = otp_get(clean_email)
    if not record:
        raise HTTPException(status_code=400, detail="No active OTP found. Request a new code.")

    now = time.time()
    remaining_ttl = int(float(record["exp"]) - now)
    if remaining_ttl <= 0:
        otp_delete(clean_email)
        raise HTTPException(status_code=400, detail="OTP expired. Request a new code.")

    record["attempts"] = int(record.get("attempts", 0)) + 1
    if record["attempts"] > 6:
        otp_delete(clean_email)
        raise HTTPException(status_code=429, detail="Too many attempts. Request a new code.")

    if not hmac.compare_digest(_hash_otp(clean_email, clean_code), str(record["hash"])):
        otp_set(clean_email, record, remaining_ttl)
        raise HTTPException(status_code=400, detail="Incorrect 6-digit code.")

    otp_delete(clean_email)
    return {"ok": True, "verified": True}

class RequestAdminKeyReq(BaseModel):
    org_name: str
    org_type: str = "nss"


def _generate_mixed_admin_key(length: int = 8) -> str:
    upper = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    lower = "abcdefghijkmnopqrstuvwxyz"
    digits = "23456789"
    special = "@#$%&*!?"
    chars = [
        secrets.choice(upper),
        secrets.choice(upper),
        secrets.choice(lower),
        secrets.choice(lower),
        secrets.choice(digits),
        secrets.choice(digits),
        secrets.choice(special),
        secrets.choice(special),
    ]
    pool = upper + lower + digits + special
    while len(chars) < length:
        chars.append(secrets.choice(pool))
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars[:length])


def _insert_one_time_passkey(passkey_hash: str, org_name: str, org_type: str) -> None:
    import psycopg

    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        raise HTTPException(status_code=503, detail="Database is not configured")
    with psycopg.connect(db_url) as conn:
        with conn.cursor() as cur:
            cur.execute("SET LOCAL ROLE service_role")
            cur.execute(
                """
                INSERT INTO public.org_passkeys (passkey_hash, org_name, org_type, max_uses, is_active)
                VALUES (%s, %s, %s, 1, true)
                """,
                (passkey_hash, org_name, org_type),
            )
        conn.commit()


def _mask_email(addr: str) -> str:
    if "@" not in addr:
        return addr
    local, domain = addr.split("@", 1)
    if len(local) <= 2:
        return f"{local[0]}*@{domain}"
    return f"{local[:2]}{'*' * min(6, len(local) - 2)}@{domain}"


@router.post("/request-admin-key")
def request_admin_key(
    body: RequestAdminKeyReq,
    user: Dict[str, Any] = Depends(require_current_user),
    _rl: None = Depends(rate_limit("request_admin_key", 5, 600)),
):
    org_name = body.org_name.strip()
    org_type = body.org_type.strip().lower()
    if len(org_name) < 3:
        raise HTTPException(status_code=400, detail="Organization name must be at least 3 characters.")
    if org_type not in {"nss", "ngo", "municipal"}:
        org_type = "ngo"

    if not _email_configured():
        raise HTTPException(status_code=503, detail="Email delivery is not configured on the server.")

    delivery_mode = os.getenv("ADMIN_KEY_DELIVERY", "maintainer").strip().lower()
    applicant_email = str(user.get("email") or "").strip().lower()
    if delivery_mode == "maintainer":
        target_email = (os.getenv("ADMIN_KEY_APPROVER_EMAIL") or os.getenv("SMTP_USER") or "").strip().lower()
    else:
        target_email = applicant_email

    if "@" not in target_email:
        raise HTTPException(status_code=400, detail="No valid Gmail address found for this account.")

    raw_key = _generate_mixed_admin_key(8)
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    _insert_one_time_passkey(key_hash, org_name, org_type)

    subject = f"Your GreenWatch Admin Access Key: {raw_key}"
    body_text = (
        f"Hello,\n\n"
        f"An organization coordinator registration was requested for '{org_name}' ({org_type.upper()})"
        f" by {applicant_email}.\n\n"
        f"Your one-time 8-character Admin Key is:\n\n"
        f"    {raw_key}\n\n"
        f"Enter this key in the GreenWatch verification window (case-sensitive, includes symbols).\n\n"
        f"- GreenWatch"
    )
    ok, detail = _send_email(target_email, subject, body_text)
    if not ok:
        raise HTTPException(status_code=502, detail=f"Could not email admin key ({detail}).")

    return {
        "ok": True,
        "key_length": 8,
        "delivery_mode": delivery_mode,
        "sent_to": _mask_email(target_email),
    }
