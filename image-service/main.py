import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from cv_engine import router as cv_router
from drone_engine import router as drone_router
from gee_engine import router as gee_router
from ops_engine import router as ops_router
from org_engine import router as org_router

app = FastAPI(title="GreenWatch Verification, Drone CV & Satellite API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(cv_router)
app.include_router(drone_router)
app.include_router(gee_router)
app.include_router(ops_router)
app.include_router(org_router)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "species_engines": {
            "plantnet": bool(os.getenv("PLANTNET_API_KEY")),
            "gemini": bool(os.getenv("GEMINI_API_KEY")),
        },
        "email_dispatch": bool(
            (os.getenv("SMTP_USER") and (os.getenv("SMTP_APP_PASSWORD") or os.getenv("SMTP_PASSWORD")))
            or os.getenv("GMAIL_RELAY_URL") or os.getenv("BREVO_API_KEY") or os.getenv("RESEND_API_KEY")
        ),
    }