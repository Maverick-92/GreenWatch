from contextlib import asynccontextmanager
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from auth_engine import router as auth_router
from cv_engine import router as cv_router
from data_engine import router as data_router
from db import close_pool, db_status
from drone_engine import router as drone_router
from gee_engine import router as gee_router
from media_engine import router as media_router
from ops_engine import router as ops_router
from org_engine import router as org_router
from state_store import state_backend_status


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    close_pool()


app = FastAPI(title="GreenWatch Verification, Auth, Data, Drone CV & Satellite API", lifespan=lifespan)

ALLOWED_ORIGINS = [
    o.strip() for o in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "https://localhost,capacitor://localhost,http://localhost:5173"
    ).split(",") if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Ops-Token"],
)

app.include_router(auth_router)
app.include_router(data_router)
app.include_router(media_router)
app.include_router(cv_router)
app.include_router(drone_router)
app.include_router(gee_router)
app.include_router(ops_router)
app.include_router(org_router)


@app.get("/health")
def health():
    if os.getenv("GMAIL_RELAY_URL", "").strip() and os.getenv("GMAIL_RELAY_SECRET", "").strip():
        transport = "gmail_relay"
    elif os.getenv("BREVO_API_KEY", "").strip() and os.getenv("BREVO_SENDER", "").strip():
        transport = "brevo"
    elif os.getenv("RESEND_API_KEY", "").strip():
        transport = "resend"
    elif os.getenv("SMTP_USER", "").strip() and (os.getenv("SMTP_APP_PASSWORD") or os.getenv("SMTP_PASSWORD")):
        transport = "direct_smtp"
    else:
        transport = "unconfigured"

    return {
        "status": "ok",
        "database": db_status(),
        "state_store": state_backend_status(),
        "species_engines": {
            "plantnet": bool(os.getenv("PLANTNET_API_KEY")),
            "gemini": bool(os.getenv("GEMINI_API_KEY")),
        },
        "email_dispatch": transport != "unconfigured",
        "email_transport": transport,
    }


# --- Production Security Hardening (OWASP headers + disable public Swagger/OpenAPI) ---
class _SecurityHeadersMiddleware:
    def __init__(self, asgi_app):
        self.asgi_app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.asgi_app(scope, receive, send)
            return

        async def send_with_headers(message):
            if message.get("type") == "http.response.start":
                headers = list(message.get("headers", []))
                headers.extend([
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"DENY"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"strict-transport-security", b"max-age=31536000; includeSubDomains"),
                ])
                message["headers"] = headers
            await send(message)

        await self.asgi_app(scope, receive, send_with_headers)


app.add_middleware(_SecurityHeadersMiddleware)
app.docs_url = None
app.redoc_url = None
app.openapi_url = None
app.router.routes = [
    r for r in app.router.routes
    if getattr(r, "path", None) not in {"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"}
]