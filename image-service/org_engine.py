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

from auth_deps import rate_limit, require_ngo_admin

router = APIRouter(prefix="/org", tags=["Organizations, Roster & OTP"])

OTP_SECRET = (os.getenv("OTP_SECRET") or os.getenv("OPS_TOKEN_SECRET") or "").strip()
OTP_TTL_SECONDS = 600
OTP_RESEND_COOLDOWN_SECONDS = 60
_OTP_STORE_MAX_SIZE = 500
_OTP_STORE: Dict[str, Dict[str, Any]] = {}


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
        msg["From"] = f"GreenWatch <{sender}>"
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
    recipients: List[RecipientItem]


@router.post("/dispatch-drive-notifications")
def dispatch_drive_notifications(
    body: DispatchDriveReq,
    admin: Dict[str, Any] = Depends(require_ngo_admin),
):
    if not admin.get("organization_id") or body.organization_id != admin["organization_id"]:
        raise HTTPException(status_code=403, detail="Cannot dispatch notifications for another organization")
    sem_label = (
        f"Semesters {', '.join(str(s) for s in sorted(body.target_semesters))}"
        if body.target_semesters
        else "All Members"
    )
    site_text = body.site_address or "Check location pin inside GreenWatch"
    smtp_ready = _email_configured()

    sent_count = failed_count = queued_count = 0
    statuses: List[Dict[str, Any]] = []

    for rec in body.recipients:
        clean_email = rec.email.strip().lower()
        if not clean_email or "@" not in clean_email:
            continue

        if rec.recipient_type != "unregistered_student":
            statuses.append({
                "email": clean_email,
                "recipient_type": rec.recipient_type,
                "delivery_status": "app_notification",
                "detail": "handled_by_android_app_notification",
            })
            continue

        if rec.recipient_type == "unregistered_student":
            subject = f"[{body.org_name}] Action Required: Register on GreenWatch for {body.drive_title}"
            body_text = (
                f"Hello {rec.name or 'Student'},\n\n"
                f"{body.org_name} has scheduled a plantation drive for {sem_label}:\n"
                f"  Drive: {body.drive_title}\n"
                f"  Date: {body.drive_date}\n"
                f"  Location: {site_text}\n\n"
                f"Our records show you have not registered on GreenWatch yet"
                f"{f' (USN: {rec.usn})' if rec.usn else ''}.\n"
                f"Please register on GreenWatch under '{body.org_name}' so your planted saplings "
                f"and AICTE/NSS points are verified automatically.\n\n- GreenWatch"
            )
        else:
            subject = f"[{body.org_name}] New Plantation Drive: {body.drive_title}"
            body_text = (
                f"Hello {rec.name or 'Volunteer'},\n\n"
                f"A new plantation drive is now live for {body.org_name} ({sem_label}):\n"
                f"  Drive: {body.drive_title}\n"
                f"  Date: {body.drive_date}\n"
                f"  Location: {site_text}\n\n"
                f"Open GreenWatch -> Log Sapling to participate.\n\n- GreenWatch"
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


def _prune_otp_store(now: float) -> None:
    if len(_OTP_STORE) <= _OTP_STORE_MAX_SIZE:
        return
    expired = [k for k, v in _OTP_STORE.items() if now > float(v.get("exp", 0))]
    for k in expired:
        _OTP_STORE.pop(k, None)
    if len(_OTP_STORE) > _OTP_STORE_MAX_SIZE:
        oldest = sorted(_OTP_STORE.items(), key=lambda kv: float(kv[1].get("sent_at", 0)))
        for k, _ in oldest[: len(_OTP_STORE) - _OTP_STORE_MAX_SIZE]:
            _OTP_STORE.pop(k, None)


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
        return {"ok": False, "mode": "supabase_fallback", "message": "Use Supabase OTP fallback."}

    now = time.time()
    existing = _OTP_STORE.get(clean_email)
    if existing and (now - float(existing.get("sent_at", 0))) < OTP_RESEND_COOLDOWN_SECONDS:
        raise HTTPException(
            status_code=429,
            detail="Please wait 60 seconds before requesting another code.",
        )

    _prune_otp_store(now)
    code = f"{secrets.randbelow(900000) + 100000}"
    _OTP_STORE[clean_email] = {
        "hash": _hash_otp(clean_email, code),
        "exp": now + OTP_TTL_SECONDS,
        "sent_at": now,
        "attempts": 0,
    }
    subject = f"Your GreenWatch Verification Code: {code}"
    text = (
        f"Hello {body.name or 'GreenWatch User'},\n\n"
        f"Your 6-digit GreenWatch verification code is: {code}\n"
        f"This code expires in 10 minutes.\n\n- GreenWatch Security"
    )
    ok, detail = _send_email(clean_email, subject, text)
    if not ok:
        return {"ok": False, "mode": "supabase_fallback", "message": f"Email error ({detail}); using fallback."}
    return {"ok": True, "mode": "smtp_sent", "message": f"6-digit OTP sent to {clean_email}."}


@router.post("/verify-otp")
def verify_gmail_otp(
    body: VerifyOtpReq,
    _rl: None = Depends(rate_limit("verify_otp", 15, 600)),
):
    if not OTP_SECRET:
        raise HTTPException(status_code=503, detail="OTP secret is not configured")
    clean_email = body.email.strip().lower()
    clean_code = body.code.strip()
    record = _OTP_STORE.get(clean_email)
    if not record:
        raise HTTPException(status_code=400, detail="No active OTP found. Request a new code.")
    if time.time() > float(record["exp"]):
        _OTP_STORE.pop(clean_email, None)
        raise HTTPException(status_code=400, detail="OTP expired. Request a new code.")

    record["attempts"] = int(record.get("attempts", 0)) + 1
    if record["attempts"] > 6:
        _OTP_STORE.pop(clean_email, None)
        raise HTTPException(status_code=429, detail="Too many attempts. Request a new code.")

    if not hmac.compare_digest(_hash_otp(clean_email, clean_code), str(record["hash"])):
        raise HTTPException(status_code=400, detail="Incorrect 6-digit code.")

    _OTP_STORE.pop(clean_email, None)
    return {"ok": True, "verified": True}