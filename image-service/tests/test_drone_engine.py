import sys
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient

SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

import drone_engine  # noqa: E402

app = FastAPI()
import auth_deps
app.include_router(drone_engine.router)
app.dependency_overrides[auth_deps.require_supabase_user] = lambda: {"id": "test-user", "email": "test@rnsit.test"}
app.dependency_overrides[auth_deps.require_ngo_admin] = lambda: {"id": "test-admin", "role": "ngo_admin", "organization_id": "test-org"}
client = TestClient(app)


def _encode_jpg(img_bgr: np.ndarray, quality: int = 92) -> bytes:
    ok, buf = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    assert ok
    return buf.tobytes()


def _make_aerial_plot(clusters: list[tuple[int, int, int]], width: int = 640, height: int = 480) -> np.ndarray:
    """Synthetic textured soil background with distinct circular green tree canopies."""
    rng = np.random.default_rng(1234)
    # Textured soil so ORB keypoints exist across roads/ground
    base = rng.integers(55, 115, size=(height, width, 3), dtype=np.uint8)
    base[:, :, 0] = np.clip(base[:, :, 0] - 10, 0, 255)  # B
    base[:, :, 1] = np.clip(base[:, :, 1] - 5, 0, 255)   # G
    base[:, :, 2] = np.clip(base[:, :, 2] + 15, 0, 255)  # R (earthy soil)

    # High-contrast campus pathway grid for ORB feature matching
    for k in range(40, width, 120):
        cv2.line(base, (k, 0), (k, height), (180, 185, 195), 4)
    for k in range(40, height, 120):
        cv2.line(base, (0, k), (width, k), (175, 180, 190), 4)

    for (cx, cy, r) in clusters:
        cv2.circle(base, (cx, cy), r, (22, 185, 32), -1)
    return base


def test_drone_analyze_detects_canopy_clusters():
    img = _make_aerial_plot([(140, 140, 45), (460, 310, 55)])
    res = client.post("/drone/analyze", files={"file": ("uav.jpg", _encode_jpg(img), "image/jpeg")})
    assert res.status_code == 200
    body = res.json()
    assert body["canopy_clusters"] == 2
    assert 4.0 <= body["green_cover_pct"] <= 12.0
    assert abs(body["green_cover_pct"] + body["barren_pct"] - 100.0) < 0.05
    assert body["heatmap_overlay_b64"].startswith("data:image/jpeg;base64,")
    assert body["mask_preview_b64"].startswith("data:image/jpeg;base64,")


def test_drone_compare_detects_canopy_loss_alert():
    before = _make_aerial_plot([(160, 160, 75), (440, 260, 85)])
    after = _make_aerial_plot([(160, 160, 75)])  # Second large canopy cleared

    res = client.post(
        "/drone/compare",
        files={
            "before_file": ("before.jpg", _encode_jpg(before), "image/jpeg"),
            "after_file": ("after.jpg", _encode_jpg(after), "image/jpeg"),
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["alert_status"] == "CANOPY_LOSS_ALERT"
    assert body["loss_pct"] >= 5.0
    assert body["net_change_pct"] <= -2.0
    assert body["diff_overlay_b64"].startswith("data:image/jpeg;base64,")


def test_drone_compare_detects_growth_verified():
    before = _make_aerial_plot([(160, 160, 50)])
    after = _make_aerial_plot([(160, 160, 50), (420, 260, 85)])

    res = client.post(
        "/drone/compare",
        files={
            "before_file": ("before.jpg", _encode_jpg(before), "image/jpeg"),
            "after_file": ("after.jpg", _encode_jpg(after), "image/jpeg"),
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["alert_status"] == "GROWTH_VERIFIED"
    assert body["net_change_pct"] >= 2.0


def test_drone_compare_orb_alignment_avoids_false_loss_on_shifted_frame():
    before = _make_aerial_plot([(180, 180, 60), (420, 260, 65)])
    # Simulate slight 18 px UAV camera drift (no actual deforestation)
    M = np.float32([[1, 0, 18], [0, 1, -12]])
    shifted_after = cv2.warpAffine(before, M, (before.shape[1], before.shape[0]))

    res = client.post(
        "/drone/compare",
        files={
            "before_file": ("before.jpg", _encode_jpg(before), "image/jpeg"),
            "after_file": ("after.jpg", _encode_jpg(shifted_after), "image/jpeg"),
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["aligned_with_orb"] is True
    assert body["alert_status"] == "STABLE"
    assert abs(body["net_change_pct"]) < 1.5


def test_drone_rejects_invalid_and_oversized_files(monkeypatch):
    bad = client.post("/drone/analyze", files={"file": ("bad.jpg", b"not-image", "image/jpeg")})
    assert bad.status_code == 400

    monkeypatch.setattr(drone_engine, "MAX_DRONE_UPLOAD_BYTES", 1024)
    huge = client.post("/drone/analyze", files={"file": ("huge.jpg", b"x" * 2048, "image/jpeg")})
    assert huge.status_code == 413


def test_test_drone_engine_requires_auth():
    saved = dict(app.dependency_overrides)
    app.dependency_overrides.clear()
    try:
        res = client.post("/drone/analyze", files={"file": ("x.jpg", b"abc", "image/jpeg")})
        assert res.status_code == 401
    finally:
        app.dependency_overrides.update(saved)
