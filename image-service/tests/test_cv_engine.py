import io
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Allow running pytest from either repo root or image-service/
SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

import cv_engine  # noqa: E402

app = FastAPI()
import auth_deps
app.include_router(cv_engine.router)
app.dependency_overrides[auth_deps.require_supabase_user] = lambda: {"id": "test-user", "email": "test@rnsit.test"}
app.dependency_overrides[auth_deps.require_ngo_admin] = lambda: {"id": "test-admin", "role": "ngo_admin", "organization_id": "test-org"}
client = TestClient(app)


def _encode_jpg(img_bgr: np.ndarray, quality: int = 92) -> bytes:
    ok, buf = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    assert ok
    return buf.tobytes()


def _make_sharp_foliage(width: int = 1600, height: int = 1200, seed: int = 42) -> np.ndarray:
    """Synthetic soil + textured green foliage with sharp edges and rich DCT structure."""
    rng = np.random.default_rng(seed)
    img = np.full((height, width, 3), (35, 50, 75), dtype=np.uint8)  # dark soil BGR
    for _ in range(180):
        x = int(rng.integers(0, width))
        y = int(rng.integers(0, height))
        r = int(rng.integers(18, 95))
        color = (
            int(rng.integers(10, 40)),   # B
            int(rng.integers(145, 240)), # G
            int(rng.integers(15, 55)),   # R
        )
        cv2.circle(img, (x, y), r, color, -1)
    # Sharp leaf-vein grid inside ROI for realistic high-frequency edges
    for k in range(0, width, 40):
        cv2.line(img, (k, 0), (k, height), (15, 190, 25), 2)
    return img


def _make_sharp_non_plant(width: int = 800, height: int = 600) -> np.ndarray:
    """High-contrast grayscale checkerboard: very sharp, 0% green foliage."""
    yy, xx = np.indices((height, width))
    board = (((xx // 16) + (yy // 16)) % 2).astype(np.uint8)
    gray = np.where(board == 0, 230, 35).astype(np.uint8)
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)


def _make_blurry_green(width: int = 800, height: int = 600) -> np.ndarray:
    """Smooth green image with virtually zero Laplacian variance."""
    return np.full((height, width, 3), (25, 185, 35), dtype=np.uint8)


def test_haversine_accuracy():
    # RNSIT Bengaluru to ~1.11 km north (0.01 deg latitude)
    dist = cv_engine.haversine_m(12.9022, 77.5186, 12.9122, 77.5186)
    assert 1100.0 <= dist <= 1125.0


def test_reject_blur_skips_external_ai(monkeypatch):
    called = {"count": 0}

    def fake_ai(_raw):
        called["count"] += 1
        return {"is_plant": True}

    monkeypatch.setattr(cv_engine, "identify_species", fake_ai)
    raw = _encode_jpg(_make_blurry_green())

    res = client.post("/verify-photo", files={"file": ("blur.jpg", raw, "image/jpeg")})
    assert res.status_code == 200
    body = res.json()
    assert body["verdict"] == "REJECT_BLUR"
    assert body["verification_status"] == "rejected"
    assert body["is_blurry"] is True
    assert body["species_source"] == "skipped_blur"
    assert called["count"] == 0


def test_reject_non_plant_foliage_gate_skips_ai(monkeypatch):
    called = {"count": 0}

    def fake_ai(_raw):
        called["count"] += 1
        return {"is_plant": True}

    monkeypatch.setattr(cv_engine, "identify_species", fake_ai)
    raw = _encode_jpg(_make_sharp_non_plant())

    res = client.post("/verify-photo", files={"file": ("wall.jpg", raw, "image/jpeg")})
    assert res.status_code == 200
    body = res.json()
    assert body["is_blurry"] is False
    assert body["foliage_pct"] < cv_engine.MIN_FOLIAGE_PCT
    assert body["verdict"] == "REJECT_NO_PLANT"
    assert body["species_source"] == "opencv_foliage_gate"
    assert called["count"] == 0


def test_clean_sapling_auto_verified_and_ai_payload_downscaled(monkeypatch):
    captured_bytes = {}

    def fake_ai(jpeg_bytes: bytes):
        captured_bytes["data"] = jpeg_bytes
        return {
            "is_plant": True,
            "species_common": "Neem",
            "species_scientific": "Azadirachta indica",
            "species_confidence": 0.91,
            "species_source": "plantnet_plus_gemini",
            "needs_species_review": False,
            "rejection_reason": None,
        }

    monkeypatch.setattr(cv_engine, "identify_species", fake_ai)
    monkeypatch.setattr(
        cv_engine,
        "extract_exif_gps",
        lambda _raw: {
            "has_exif_gps": True,
            "has_camera_exif": True,
            "lat": 12.9022,
            "lng": 77.5186,
            "timestamp": "2026:12:11 10:00:00",
        },
    )
    raw = _encode_jpg(_make_sharp_foliage(width=2000, height=1500))

    res = client.post(
        "/verify-photo",
        files={"file": ("neem.jpg", raw, "image/jpeg")},
        data={"existing_hashes": json.dumps(["not-a-valid-hex!", "0000000000000000"])},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["verdict"] == "PASS"
    assert body["verification_status"] == "auto_verified"
    assert body["is_plant"] is True
    assert body["species_common"] == "Neem"
    assert len(body["image_phash"]) == 16

    # Confirm AI engine received a downscaled <= 1024px image, not the full 2000x1500 frame
    ai_img = cv2.imdecode(np.frombuffer(captured_bytes["data"], np.uint8), cv2.IMREAD_COLOR)
    assert max(ai_img.shape[:2]) <= cv_engine.AI_MAX_DIM


def test_phash_flags_recompressed_duplicate(monkeypatch):
    monkeypatch.setattr(
        cv_engine,
        "identify_species",
        lambda _raw: {
            "is_plant": True,
            "species_common": "Pongamia",
            "species_scientific": "Millettia pinnata",
            "species_confidence": 0.88,
            "species_source": "mock",
            "needs_species_review": False,
            "rejection_reason": None,
        },
    )
    img = _make_sharp_foliage(seed=99)
    original_raw = _encode_jpg(img, quality=95)
    recompressed_raw = _encode_jpg(img, quality=55)

    r1 = client.post("/verify-photo", files={"file": ("orig.jpg", original_raw, "image/jpeg")})
    orig_phash = r1.json()["image_phash"]

    r2 = client.post(
        "/verify-photo",
        files={"file": ("recomp.jpg", recompressed_raw, "image/jpeg")},
        data={"existing_hashes": json.dumps([orig_phash])},
    )
    assert r2.status_code == 200
    body = r2.json()
    assert body["is_duplicate"] is True
    assert body["closest_bit_distance"] <= cv_engine.DUPLICATE_MAX_BITS
    assert body["verdict"] == "FLAG_DUPLICATE"
    assert body["verification_status"] == "needs_review"


def test_geofence_flag_out_of_drive_zone(monkeypatch):
    monkeypatch.setattr(
        cv_engine,
        "extract_exif_gps",
        lambda _raw: {
            "has_exif_gps": True,
            "lat": 12.9200,
            "lng": 77.5186,
            "timestamp": "2026:12:11 10:00:00",
        },
    )
    monkeypatch.setattr(
        cv_engine,
        "identify_species",
        lambda _raw: {
            "is_plant": True,
            "species_common": "Banyan",
            "species_scientific": "Ficus benghalensis",
            "species_confidence": 0.90,
            "species_source": "mock",
            "needs_species_review": False,
            "rejection_reason": None,
        },
    )
    raw = _encode_jpg(_make_sharp_foliage(seed=7))
    res = client.post(
        "/verify-photo",
        files={"file": ("far.jpg", raw, "image/jpeg")},
        data={"drive_lat": "12.9022", "drive_lng": "77.5186", "geofence_radius_m": "500"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["out_of_drive_zone"] is True
    assert body["distance_from_drive_m"] > 500
    assert body["verdict"] == "FLAG_GEOFENCE"
    assert body["verification_status"] == "needs_review"


def test_rejects_oversized_and_invalid_uploads(monkeypatch):
    bad = client.post("/verify-photo", files={"file": ("bad.jpg", b"not-a-jpeg", "image/jpeg")})
    assert bad.status_code == 400

    monkeypatch.setattr(cv_engine, "MAX_UPLOAD_BYTES", 1024)
    huge = client.post("/verify-photo", files={"file": ("big.jpg", b"x" * 2048, "image/jpeg")})
    assert huge.status_code == 413


def test_test_cv_engine_requires_auth():
    saved = dict(app.dependency_overrides)
    app.dependency_overrides.clear()
    try:
        res = client.post("/verify-photo", files={"file": ("x.jpg", b"abc", "image/jpeg")})
        assert res.status_code == 401
    finally:
        app.dependency_overrides.update(saved)
