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
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

router = APIRouter(prefix="/org", tags=["Organizations, Roster & OTP"])

OTP_SECRET = os.getenv("OTP_SECRET", os.getenv("OPS_TOKEN_SECRET", "gw-gmail-otp-hmac-2026"))
OTP_TTL_SECONDS = 600
_OTP_STORE: Dict[str, Dict[str, Any]] = {}


def _relay_config() -> tuple[str, str]:
    url = os.getenv("GMAIL_RELAY_URL", "").strip()
    secret = os.getenv("GMAIL_RELAY_SECRET", "gw-relay-2026").strip()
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
    relay_url, _ = _relay_config()
    brevo_key, brevo_sender = _brevo_config()
    _, _, user, pw, _ = _smtp_config()
    return bool(relay_url or (brevo_key and brevo_sender) or _resend_key() or (user and pw))


def _send_email(to_email: str, subject: str, body_text: str) -> tuple[bool, str]:
    # 1. Google Apps Script Gmail HTTPS Relay (Port 443 — never blocked on Render Free Tier)
    relay_url, relay_secret = _relay_config()
    if relay_url:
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
                    return True, "sent_gmail_relay"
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
def forward_geocode(q: str = Query(..., min_length=2, max_length=160)):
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
def dispatch_drive_notifications(body: DispatchDriveReq):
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
    return hmac.new(OTP_SECRET.encode(), f"{email}:{code}".encode(), hashlib.sha256).hexdigest()


@router.post("/send-otp")
def send_gmail_otp(body: SendOtpReq):
    clean_email = body.email.strip().lower()
    if "@" not in clean_email:
        raise HTTPException(status_code=400, detail="Valid email required")

    if not _email_configured():
        return {"ok": False, "mode": "supabase_fallback", "message": "Use Supabase OTP fallback."}

    code = f"{secrets.randbelow(900000) + 100000}"
    _OTP_STORE[clean_email] = {
        "hash": _hash_otp(clean_email, code),
        "exp": time.time() + OTP_TTL_SECONDS,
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
def verify_gmail_otp(body: VerifyOtpReq):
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