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
                    (b"content-security-policy", b"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://server.arcgisonline.com https://earthengine.googleapis.com https://*.googleusercontent.com; connect-src 'self' https://api.github.com https://server.arcgisonline.com https://earthengine.googleapis.com; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'"),
                    (b"permissions-policy", b"camera=(self), geolocation=(self), microphone=()"),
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

# --- Self-Hosted Companion Website & Android App Links (active when WEB_DIST_DIR is mounted) ---
_WEB_DIST_ENV = os.getenv("WEB_DIST_DIR", "").strip()
if _WEB_DIST_ENV:
    from pathlib import Path as _WebPath
    from fastapi import HTTPException as _WebHTTPException
    from fastapi.responses import FileResponse as _WebFileResponse

    _WEB_ROOT = _WebPath(_WEB_DIST_ENV).resolve()
    _RESERVED_PREFIXES = ("auth", "data", "media", "cv", "drone", "gee", "ops", "org", "health", "docs", "redoc", "openapi.json")
    _STATIC_EXTS = {
        ".js", ".mjs", ".css", ".map", ".svg", ".png", ".jpg", ".jpeg", ".webp",
        ".ico", ".json", ".webmanifest", ".woff", ".woff2", ".txt", ".xml",
    }

    if (_WEB_ROOT / "index.html").is_file():
        @app.get("/{full_path:path}", include_in_schema=False)
        def _serve_web_spa(full_path: str):
            clean = full_path.lstrip("/")
            first_seg = clean.split("/", 1)[0] if clean else ""
            if first_seg in _RESERVED_PREFIXES or (first_seg.startswith(".") and first_seg != ".well-known"):
                raise _WebHTTPException(status_code=404, detail="Not found")

            if clean:
                candidate = (_WEB_ROOT / clean).resolve()
                try:
                    candidate.relative_to(_WEB_ROOT)
                except ValueError:
                    raise _WebHTTPException(status_code=404, detail="Not found")
                if candidate.is_file():
                    media_type = "application/json" if candidate.name == "assetlinks.json" else None
                    headers = (
                        {"Cache-Control": "no-cache, no-store, must-revalidate"}
                        if candidate.name in {"index.html", "sw.js", "manifest.webmanifest"}
                        else {"Cache-Control": "public, max-age=31536000, immutable"}
                        if first_seg == "assets"
                        else None
                    )
                    return _WebFileResponse(candidate, media_type=media_type, headers=headers)

                # Never serve index.html for missing JS/CSS/image assets
                if first_seg == "assets" or _WebPath(clean).suffix.lower() in _STATIC_EXTS:
                    raise _WebHTTPException(status_code=404, detail="Asset not found")

            return _WebFileResponse(
                _WEB_ROOT / "index.html",
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
