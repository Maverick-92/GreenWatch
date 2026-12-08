import asyncio
import io
import json
import math
from typing import Optional

import cv2
import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from PIL import Image

from species_engine import identify_species

router = APIRouter(tags=["CV Anti-Fraud"])

BLUR_THRESHOLD = 100.0
DUPLICATE_MAX_BITS = 8
MIN_FOLIAGE_PCT = 3.5


def compute_blur_score(img_bgr: np.ndarray) -> float:
    h, w = img_bgr.shape[:2]
    scale = 800.0 / max(w, 1)
    resized = cv2.resize(img_bgr, (800, max(1, int(h * scale))))
    gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
    ch, cw = gray.shape
    roi = gray[int(ch * 0.2) : int(ch * 0.8), int(cw * 0.2) : int(cw * 0.8)]
    return float(cv2.Laplacian(roi, cv2.CV_64F).var())


def compute_foliage_pct(img_bgr: np.ndarray) -> float:
    """Fast RGB vegetation coverage check (ExG + VARI) before calling external APIs."""
    h, w = img_bgr.shape[:2]
    scale = 640.0 / max(w, h, 1)
    small = cv2.resize(img_bgr, (max(1, int(w * scale)), max(1, int(h * scale)))).astype(np.float32) / 255.0
    b, g, r = small[:, :, 0], small[:, :, 1], small[:, :, 2]

    exg = 2.0 * g - r - b
    vari = np.clip((g - r) / (g + r - b + 1e-6), -1.0, 1.0)
    mask = (exg > 0.06) & (vari > 0.0) & (g > 0.12)
    return round(float(np.mean(mask) * 100.0), 2)


def compute_phash(gray_img: np.ndarray) -> str:
    small = cv2.resize(gray_img, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    dct = cv2.dct(small)
    low_freq = dct[:8, :8].flatten()
    med = float(np.median(low_freq[1:]))
    bits = "".join("1" if val > med else "0" for val in low_freq)
    return f"{int(bits, 2):016x}"


def compute_dhash(gray_img: np.ndarray) -> str:
    resized = cv2.resize(gray_img, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = "".join("1" if val else "0" for val in diff.flatten())
    return f"{int(bits, 2):016x}"


def hamming_distance(hex1: str, hex2: str) -> int:
    return (int(hex1, 16) ^ int(hex2, 16)).bit_count()


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 2)


def _to_float(val) -> float:
    if isinstance(val, tuple) and len(val) == 2:
        return float(val[0]) / float(val[1]) if val[1] else 0.0
    return float(val)


def _dms_to_decimal(dms, ref: str) -> Optional[float]:
    try:
        dd = _to_float(dms[0]) + (_to_float(dms[1]) / 60.0) + (_to_float(dms[2]) / 3600.0)
        if str(ref).upper() in ("S", "W"):
            dd = -dd
        return round(dd, 6)
    except Exception:
        return None


def extract_exif_gps(raw_bytes: bytes) -> dict:
    result = {"has_exif_gps": False, "lat": None, "lng": None, "timestamp": None}
    try:
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            exif = pil_img.getexif()
            if not exif:
                return result
            exif_ifd = exif.get_ifd(0x8769)
            ts = (exif_ifd.get(36867) if exif_ifd else None) or exif.get(306)
            if ts:
                result["timestamp"] = str(ts)
            gps_ifd = exif.get_ifd(0x8825)
            if gps_ifd and 2 in gps_ifd and 4 in gps_ifd:
                lat = _dms_to_decimal(gps_ifd[2], gps_ifd.get(1, "N"))
                lng = _dms_to_decimal(gps_ifd[4], gps_ifd.get(3, "E"))
                if lat is not None and lng is not None:
                    result.update({"has_exif_gps": True, "lat": lat, "lng": lng})
    except Exception:
        pass
    return result


@router.post("/verify-photo")
async def verify_photo(
    file: UploadFile = File(...),
    existing_hashes: str = Form("[]"),
    drive_lat: Optional[float] = Form(None),
    drive_lng: Optional[float] = Form(None),
    geofence_radius_m: float = Form(500.0),
):
    raw = await file.read()
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Invalid image file")

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blur_score = round(compute_blur_score(img), 2)
    is_blurry = blur_score < BLUR_THRESHOLD

    foliage_pct = compute_foliage_pct(img)
    has_foliage = foliage_pct >= MIN_FOLIAGE_PCT

    photo_phash = compute_phash(gray)
    photo_dhash = compute_dhash(gray)
    exif_gps = extract_exif_gps(raw)

    try:
        stored = json.loads(existing_hashes)
    except json.JSONDecodeError:
        stored = []

    min_distance = 64
    is_duplicate = False
    for h in stored:
        if isinstance(h, str) and len(h) == 16:
            dist = hamming_distance(photo_phash, h)
            if dist < min_distance:
                min_distance = dist
            if dist <= DUPLICATE_MAX_BITS:
                is_duplicate = True

    distance_from_drive_m = None
    out_of_drive_zone = False
    if exif_gps["has_exif_gps"] and drive_lat is not None and drive_lng is not None:
        distance_from_drive_m = haversine_m(exif_gps["lat"], exif_gps["lng"], drive_lat, drive_lng)
        out_of_drive_zone = distance_from_drive_m > geofence_radius_m

    # Gate 2: Only call Pl@ntNet + Gemini if sharpness & OpenCV foliage gate pass
    if is_blurry:
        species_info = {
            "is_plant": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "skipped_blur",
            "needs_species_review": False,
            "rejection_reason": f"Photo is too blurry (sharpness {blur_score} < {BLUR_THRESHOLD}). Hold steady and retake.",
        }
    elif not has_foliage:
        species_info = {
            "is_plant": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "opencv_foliage_gate",
            "needs_species_review": False,
            "rejection_reason": f"No plant foliage detected ({foliage_pct}% green). Point camera clearly at the sapling.",
        }
    else:
        species_info = await asyncio.to_thread(identify_species, raw)

    is_plant = bool(species_info.get("is_plant", False))
    rejection_reason = species_info.get("rejection_reason")

    if is_blurry:
        verdict = "REJECT_BLUR"
        verification_status = "rejected"
    elif not is_plant:
        verdict = "REJECT_NO_PLANT"
        verification_status = "rejected"
    elif is_duplicate:
        verdict = "FLAG_DUPLICATE"
        verification_status = "needs_review"
    elif out_of_drive_zone:
        verdict = "FLAG_GEOFENCE"
        verification_status = "needs_review"
    elif species_info.get("needs_species_review"):
        verdict = "PASS"
        verification_status = "needs_review"
    else:
        verdict = "PASS"
        verification_status = "auto_verified"

    return {
        "verdict": verdict,
        "verification_status": verification_status,
        "rejection_reason": rejection_reason,
        "image_phash": photo_phash,
        "image_dhash": photo_dhash,
        "blur_score": blur_score,
        "is_blurry": is_blurry,
        "foliage_pct": foliage_pct,
        "is_plant": is_plant,
        "species_common": species_info.get("species_common"),
        "species_scientific": species_info.get("species_scientific"),
        "species_confidence": species_info.get("species_confidence", 0.0),
        "species_source": species_info.get("species_source"),
        "is_duplicate": is_duplicate,
        "closest_bit_distance": min_distance if stored else None,
        "exif_gps": exif_gps,
        "distance_from_drive_m": distance_from_drive_m,
        "out_of_drive_zone": out_of_drive_zone,
    }