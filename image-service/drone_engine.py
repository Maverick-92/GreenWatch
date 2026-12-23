import asyncio
import base64
from typing import Optional, Tuple

import cv2
import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from auth_deps import require_supabase_user
from cv_engine import extract_exif_gps

router = APIRouter(prefix="/drone", tags=["Drone Aerial CV"])

MAX_WIDTH = 1024
MAX_DRONE_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB cap per aerial image for Render 512 MB RAM safety
_DRONE_SEMAPHORE = asyncio.Semaphore(1)    # Compare holds two frames + ORB + warp in memory


async def _read_drone_upload_bounded(
    file: UploadFile, max_bytes: Optional[int] = None
) -> bytes:
    if max_bytes is None:
        max_bytes = MAX_DRONE_UPLOAD_BYTES
    chunks = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Aerial image exceeds {max_bytes // (1024 * 1024)} MB limit.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _decode_and_resize(raw: bytes, max_width: int = MAX_WIDTH) -> np.ndarray:
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Invalid aerial image file")
    h, w = img.shape[:2]
    if w > max_width:
        scale = max_width / float(w)
        img = cv2.resize(img, (max_width, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    return img


def _encode_jpeg_b64(img_bgr: np.ndarray, quality: int = 86) -> str:
    ok, buf = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError("Failed to encode output preview")
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def _compute_vegetation_indices(
    img_bgr: np.ndarray, exg_threshold: float
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    rgb = img_bgr.astype(np.float32) / 255.0
    b, g, r = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    # Excess Green Index (ExG = 2G - R - B) and Visible Atmospherically Resistant Index (VARI)
    exg = (2.0 * g) - r - b
    vari = np.clip((g - r) / (g + r - b + 1e-6), -1.0, 1.0)

    raw_mask = ((exg > exg_threshold) & (vari > 0.0) & (g > 0.12)).astype(np.uint8) * 255

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    clean_mask = cv2.morphologyEx(raw_mask, cv2.MORPH_OPEN, kernel)
    clean_mask = cv2.morphologyEx(clean_mask, cv2.MORPH_CLOSE, kernel)
    return exg, vari, clean_mask


def _try_align_after_to_before(
    before_bgr: np.ndarray, after_bgr: np.ndarray
) -> Tuple[np.ndarray, bool, Optional[np.ndarray]]:
    h, w = before_bgr.shape[:2]
    after_resized = cv2.resize(after_bgr, (w, h), interpolation=cv2.INTER_AREA)
    try:
        orb = cv2.ORB_create(1200)
        g1 = cv2.cvtColor(before_bgr, cv2.COLOR_BGR2GRAY)
        g2 = cv2.cvtColor(after_resized, cv2.COLOR_BGR2GRAY)
        kp1, des1 = orb.detectAndCompute(g1, None)
        kp2, des2 = orb.detectAndCompute(g2, None)
        if des1 is None or des2 is None or len(kp1) < 25 or len(kp2) < 25:
            return after_resized, False, None

        matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = sorted(matcher.match(des1, des2), key=lambda m: m.distance)[:200]
        if len(matches) < 25:
            return after_resized, False, None

        src_pts = np.float32([kp2[m.trainIdx].pt for m in matches]).reshape(-1, 1, 2)
        dst_pts = np.float32([kp1[m.queryIdx].pt for m in matches]).reshape(-1, 1, 2)
        H, inliers = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 5.0)
        if H is None or inliers is None:
            return after_resized, False, None

        inlier_ratio = float(inliers.sum()) / float(len(matches))
        det = float(np.linalg.det(H[:2, :2]))
        if inliers.sum() < 25 or inlier_ratio < 0.30 or not (0.5 <= abs(det) <= 2.0):
            return after_resized, False, None

        warped = cv2.warpPerspective(after_resized, H, (w, h))
        # Footprint mask prevents black warp borders from triggering false canopy-loss alerts
        footprint = cv2.warpPerspective(np.full((h, w), 255, dtype=np.uint8), H, (w, h)) > 0
        return warped, True, footprint
    except Exception:
        return after_resized, False, None


def _run_analyze(raw: bytes, exg_threshold: float, min_canopy_px: int) -> dict:
    img = _decode_and_resize(raw)
    exif_gps = extract_exif_gps(raw)

    exg, vari, mask = _compute_vegetation_indices(img, exg_threshold)
    total_px = float(mask.size)
    green_px = float(np.count_nonzero(mask))
    green_cover_pct = round((green_px / total_px) * 100.0, 2)
    barren_pct = round(100.0 - green_cover_pct, 2)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    valid_contours = [c for c in contours if cv2.contourArea(c) >= float(min_canopy_px)]

    # Build ExG false-color heatmap blended with original image + canopy outlines
    exg_norm = np.clip((exg + 0.25) / 0.75, 0.0, 1.0)
    exg_u8 = (exg_norm * 255).astype(np.uint8)
    heatmap = cv2.applyColorMap(exg_u8, cv2.COLORMAP_VIRIDIS)
    overlay = cv2.addWeighted(img, 0.58, heatmap, 0.42, 0)
    cv2.drawContours(overlay, valid_contours, -1, (140, 255, 170), 2)

    # Build clean segmented canopy map (emerald foliage vs dark slate barren ground)
    seg_map = np.full_like(img, (34, 38, 36))
    seg_map[mask > 0] = (86, 178, 62)
    for c in valid_contours:
        x, y, cw, ch = cv2.boundingRect(c)
        cv2.rectangle(seg_map, (x, y), (x + cw, y + ch), (185, 255, 195), 1)

    return {
        "green_cover_pct": green_cover_pct,
        "barren_pct": barren_pct,
        "canopy_clusters": len(valid_contours),
        "mean_exg": round(float(np.mean(exg)), 4),
        "mean_vari": round(float(np.mean(vari)), 4),
        "exg_threshold": exg_threshold,
        "image_dimensions": {"width": int(img.shape[1]), "height": int(img.shape[0])},
        "exif_gps": exif_gps,
        "heatmap_overlay_b64": _encode_jpeg_b64(overlay),
        "mask_preview_b64": _encode_jpeg_b64(seg_map),
    }


def _run_compare(before_raw: bytes, after_raw: bytes, exg_threshold: float) -> dict:
    before_img = _decode_and_resize(before_raw)
    after_img_raw = _decode_and_resize(after_raw)
    after_img, aligned, valid_overlap = _try_align_after_to_before(before_img, after_img_raw)

    _, _, before_mask = _compute_vegetation_indices(before_img, exg_threshold)
    _, _, after_mask = _compute_vegetation_indices(after_img, exg_threshold)

    b_bool = before_mask > 0
    a_bool = after_mask > 0

    if aligned and valid_overlap is not None and np.count_nonzero(valid_overlap) > 0:
        b_bool = b_bool & valid_overlap
        a_bool = a_bool & valid_overlap
        total_px = float(np.count_nonzero(valid_overlap))
    else:
        total_px = float(b_bool.size)

    before_pct = round((float(np.count_nonzero(b_bool)) / total_px) * 100.0, 2)
    after_pct = round((float(np.count_nonzero(a_bool)) / total_px) * 100.0, 2)
    net_change_pct = round(after_pct - before_pct, 2)

    gained = a_bool & (~b_bool)
    lost = b_bool & (~a_bool)
    stable = a_bool & b_bool

    gain_pct = round((float(np.count_nonzero(gained)) / total_px) * 100.0, 2)
    loss_pct = round((float(np.count_nonzero(lost)) / total_px) * 100.0, 2)

    if loss_pct >= 5.0 and net_change_pct <= -2.0:
        alert_status = "CANOPY_LOSS_ALERT"
    elif net_change_pct >= 2.0:
        alert_status = "GROWTH_VERIFIED"
    else:
        alert_status = "STABLE"

    # High-contrast diff visualization: green = new growth, red = lost canopy, teal = stable
    gray_base = cv2.cvtColor(cv2.cvtColor(after_img, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)
    diff_vis = (gray_base.astype(np.float32) * 0.45).astype(np.uint8)
    diff_vis[stable] = (92, 138, 72)
    diff_vis[gained] = (95, 225, 110)
    diff_vis[lost] = (72, 72, 235)

    return {
        "before_green_pct": before_pct,
        "after_green_pct": after_pct,
        "net_change_pct": net_change_pct,
        "gain_pct": gain_pct,
        "loss_pct": loss_pct,
        "alert_status": alert_status,
        "aligned_with_orb": aligned,
        "diff_overlay_b64": _encode_jpeg_b64(diff_vis),
    }


@router.post("/analyze")
async def analyze_drone_image(
    file: UploadFile = File(...),
    exg_threshold: float = Form(0.08),
    min_canopy_px: int = Form(120),
    user: dict = Depends(require_supabase_user),
):
    raw = await _read_drone_upload_bounded(file)
    async with _DRONE_SEMAPHORE:
        try:
            return await asyncio.to_thread(_run_analyze, raw, exg_threshold, min_canopy_px)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc))


@router.post("/compare")
async def compare_drone_images(
    before_file: UploadFile = File(...),
    after_file: UploadFile = File(...),
    exg_threshold: float = Form(0.08),
    user: dict = Depends(require_supabase_user),
):
    before_raw = await _read_drone_upload_bounded(before_file)
    after_raw = await _read_drone_upload_bounded(after_file)
    async with _DRONE_SEMAPHORE:
        try:
            return await asyncio.to_thread(_run_compare, before_raw, after_raw, exg_threshold)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc))
