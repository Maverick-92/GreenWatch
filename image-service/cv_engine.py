import asyncio
import io
import json
import math
import os
import time
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np
import requests
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from PIL import Image, UnidentifiedImageError

from auth_deps import rate_limit, require_supabase_user
from species_engine import identify_species

Image.MAX_IMAGE_PIXELS = 25_000_000
ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}

router = APIRouter(tags=["CV Anti-Fraud"])

BLUR_THRESHOLD = 50.0
DUPLICATE_MAX_BITS = 8
MIN_FOLIAGE_PCT = 3.5

MAX_UPLOAD_BYTES = 12 * 1024 * 1024
AI_MAX_DIM = 1024
_CV_SEMAPHORE = asyncio.Semaphore(2)
_GEO_CACHE: Dict[Tuple[float, float], Tuple[float, Dict[str, Any]]] = {}

_FACE_CASCADE = None
try:
    cascade_path = os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
    if os.path.exists(cascade_path):
        _FACE_CASCADE = cv2.CascadeClassifier(cascade_path)
except Exception:
    _FACE_CASCADE = None


def detect_faces_local(gray_img: np.ndarray) -> int:
    if _FACE_CASCADE is None:
        return 0
    try:
        h, w = gray_img.shape[:2]
        scale = 640.0 / max(w, h, 1)
        small = cv2.resize(gray_img, (max(1, int(w * scale)), max(1, int(h * scale))))
        faces = _FACE_CASCADE.detectMultiScale(
            small, scaleFactor=1.15, minNeighbors=6, minSize=(36, 36)
        )
        return int(len(faces))
    except Exception:
        return 0


def compute_blur_score(img_bgr: np.ndarray) -> float:
    h, w = img_bgr.shape[:2]
    scale = 800.0 / max(w, 1)
    resized = cv2.resize(img_bgr, (800, max(1, int(h * scale))))
    gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
    ch, cw = gray.shape
    roi = gray[int(ch * 0.2) : int(ch * 0.8), int(cw * 0.2) : int(cw * 0.8)]
    return float(cv2.Laplacian(roi, cv2.CV_64F).var())


def compute_foliage_pct(img_bgr: np.ndarray) -> float:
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
    result = {
        "has_exif_gps": False,
        "has_camera_exif": False,
        "camera_make": None,
        "lat": None,
        "lng": None,
        "timestamp": None,
    }
    try:
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            exif = pil_img.getexif()
            if not exif:
                return result
            make = exif.get(271)
            model = exif.get(272)
            exif_ifd = exif.get_ifd(0x8769)
            ts = (exif_ifd.get(36867) if exif_ifd else None) or exif.get(306)
            if ts:
                result["timestamp"] = str(ts)
            if make or model:
                result["has_camera_exif"] = True
                result["camera_make"] = f"{make or ''} {model or ''}".strip()
            gps_ifd = exif.get_ifd(0x8825)
            if gps_ifd and 2 in gps_ifd and 4 in gps_ifd:
                lat = _dms_to_decimal(gps_ifd[2], gps_ifd.get(1, "N"))
                lng = _dms_to_decimal(gps_ifd[4], gps_ifd.get(3, "E"))
                if lat is not None and lng is not None:
                    result.update({"has_exif_gps": True, "lat": lat, "lng": lng})
    except Exception:
        pass
    return result


async def _read_upload_bounded(file: UploadFile, max_bytes: Optional[int] = None) -> bytes:
    if max_bytes is None:
        max_bytes = MAX_UPLOAD_BYTES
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
                detail=f"Image exceeds {max_bytes // (1024 * 1024)} MB limit.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _encode_ai_jpeg(img_bgr: np.ndarray, max_dim: int = AI_MAX_DIM) -> bytes:
    h, w = img_bgr.shape[:2]
    largest = max(h, w)
    if largest > max_dim:
        scale = max_dim / float(largest)
        resized = cv2.resize(
            img_bgr,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        resized = img_bgr
    ok, buf = cv2.imencode(".jpg", resized, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok:
        raise ValueError("Failed to encode JPEG for species engine")
    return buf.tobytes()


def _validate_image_bytes(raw: bytes) -> None:
    try:
        with Image.open(io.BytesIO(raw)) as pil_img:
            fmt = (pil_img.format or "").upper()
            if fmt not in ALLOWED_IMAGE_FORMATS:
                raise ValueError(f"Unsupported image format: {fmt or 'unknown'}. Allowed: JPEG, PNG, WEBP.")
            pil_img.verify()
    except Image.DecompressionBombError:
        raise ValueError("Image dimensions exceed maximum allowed pixel limit.")
    except (UnidentifiedImageError, OSError):
        raise ValueError("Invalid or corrupted image file.")


def _run_local_cv(raw: bytes, stored_hashes: list, drive_lat: Optional[float], drive_lng: Optional[float], geofence_radius_m: float) -> dict:
    _validate_image_bytes(raw)
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Invalid image file")

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blur_score = round(compute_blur_score(img), 2)
    is_blurry = blur_score < BLUR_THRESHOLD
    faces_detected = detect_faces_local(gray)

    foliage_pct = compute_foliage_pct(img)
    has_foliage = foliage_pct >= MIN_FOLIAGE_PCT

    photo_phash = compute_phash(gray)
    photo_dhash = compute_dhash(gray)
    exif_gps = extract_exif_gps(raw)

    min_distance = 64
    is_duplicate = False
    valid_hash_count = 0
    for h in stored_hashes:
        if isinstance(h, str) and len(h) == 16:
            try:
                dist = hamming_distance(photo_phash, h)
            except ValueError:
                continue
            valid_hash_count += 1
            if dist < min_distance:
                min_distance = dist
            if dist <= DUPLICATE_MAX_BITS:
                is_duplicate = True

    distance_from_drive_m = None
    out_of_drive_zone = False
    if exif_gps["has_exif_gps"] and drive_lat is not None and drive_lng is not None:
        distance_from_drive_m = haversine_m(exif_gps["lat"], exif_gps["lng"], drive_lat, drive_lng)
        out_of_drive_zone = distance_from_drive_m > geofence_radius_m

    ai_jpeg = None
    if not is_blurry and has_foliage and faces_detected == 0:
        ai_jpeg = _encode_ai_jpeg(img)

    return {
        "blur_score": blur_score,
        "is_blurry": is_blurry,
        "faces_detected": faces_detected,
        "foliage_pct": foliage_pct,
        "has_foliage": has_foliage,
        "photo_phash": photo_phash,
        "photo_dhash": photo_dhash,
        "exif_gps": exif_gps,
        "is_duplicate": is_duplicate,
        "closest_bit_distance": min_distance if valid_hash_count else None,
        "distance_from_drive_m": distance_from_drive_m,
        "out_of_drive_zone": out_of_drive_zone,
        "ai_jpeg": ai_jpeg,
    }


@router.get("/reverse-geocode")
def reverse_geocode(
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    _rl: None = Depends(rate_limit("geocode", 30, 60)),
):
    key = (round(lat, 4), round(lng, 4))
    now = time.time()
    cached = _GEO_CACHE.get(key)
    if cached and cached[0] > now:
        return cached[1]

    url = "https:" + "//nominatim.openstreetmap.org/reverse"
    place_name = f"{lat:.4f}, {lng:.4f}"
    short_area = "Bengaluru"
    try:
        r = requests.get(
            url,
            params={"format": "jsonv2", "lat": lat, "lon": lng, "zoom": 16, "addressdetails": 1},
            headers={"User-Agent": "GreenWatch-RNSIT/1.0 (urban-forestry-audit)"},
            timeout=6,
        )
        if r.ok:
            data = r.json()
            addr = data.get("address") or {}
            parts = [
                addr.get("road") or addr.get("amenity") or addr.get("university") or addr.get("park"),
                addr.get("neighbourhood") or addr.get("suburb") or addr.get("village") or addr.get("residential"),
                addr.get("city") or addr.get("town") or addr.get("state_district"),
            ]
            clean_parts = [p for p in dict.fromkeys(parts) if p]
            if clean_parts:
                place_name = ", ".join(clean_parts[:3])
                short_area = clean_parts[0]
            elif data.get("display_name"):
                place_name = ", ".join(data["display_name"].split(",")[:3]).strip()
                short_area = place_name.split(",")[0].strip()
    except Exception:
        pass

    result = {"lat": lat, "lng": lng, "place_name": place_name, "short_area": short_area}
    if len(_GEO_CACHE) > 1000:
        _GEO_CACHE.clear()
    _GEO_CACHE[key] = (now + 24 * 3600, result)
    return result


@router.post("/verify-photo")
async def verify_photo(
    file: UploadFile = File(...),
    existing_hashes: str = Form("[]"),
    drive_lat: Optional[float] = Form(None),
    drive_lng: Optional[float] = Form(None),
    geofence_radius_m: float = Form(500.0),
    user: Dict[str, Any] = Depends(require_supabase_user),
):
    raw = await _read_upload_bounded(file)

    try:
        stored = json.loads(existing_hashes)
        if not isinstance(stored, list):
            stored = []
        stored = stored[:2000]
    except json.JSONDecodeError:
        stored = []

    async with _CV_SEMAPHORE:
        try:
            local = await asyncio.to_thread(
                _run_local_cv,
                raw,
                stored,
                drive_lat,
                drive_lng,
                geofence_radius_m,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    del raw
    ai_jpeg = local.pop("ai_jpeg")

    if local["is_blurry"]:
        species_info = {
            "is_plant": False,
            "contains_people": False,
            "is_authentic": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "skipped_blur",
            "needs_species_review": False,
            "rejection_reason": f"Photo is too blurry (sharpness {local['blur_score']} < {BLUR_THRESHOLD}). Hold steady and retake.",
        }
    elif local["faces_detected"] > 0:
        species_info = {
            "is_plant": False,
            "contains_people": True,
            "is_authentic": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "opencv_face_gate",
            "needs_species_review": False,
            "rejection_reason": "People or faces detected in photo. Please photograph only the sapling in the ground.",
        }
    elif not local["has_foliage"]:
        species_info = {
            "is_plant": False,
            "contains_people": False,
            "is_authentic": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "opencv_foliage_gate",
            "needs_species_review": False,
            "rejection_reason": f"No plant foliage detected ({local['foliage_pct']}% green). Point camera clearly at the sapling.",
        }
    else:
        species_info = await asyncio.to_thread(identify_species, ai_jpeg)

    is_plant = bool(species_info.get("is_plant", False))
    rejection_reason = species_info.get("rejection_reason")
    missing_camera_exif = not bool(local["exif_gps"].get("has_camera_exif"))

    if local["is_blurry"]:
        verdict = "REJECT_BLUR"
        verification_status = "rejected"
    elif species_info.get("contains_people"):
        verdict = "REJECT_PEOPLE"
        verification_status = "rejected"
    elif not is_plant:
        verdict = "REJECT_NO_PLANT"
        verification_status = "rejected"
    elif local["is_duplicate"]:
        verdict = "FLAG_DUPLICATE"
        verification_status = "needs_review"
    elif local["out_of_drive_zone"]:
        verdict = "FLAG_GEOFENCE"
        verification_status = "needs_review"
    elif missing_camera_exif:
        verdict = "FLAG_NO_EXIF"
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
        "image_phash": local["photo_phash"],
        "image_dhash": local["photo_dhash"],
        "blur_score": local["blur_score"],
        "is_blurry": local["is_blurry"],
        "foliage_pct": local["foliage_pct"],
        "is_plant": is_plant,
        "species_common": species_info.get("species_common"),
        "species_scientific": species_info.get("species_scientific"),
        "species_confidence": species_info.get("species_confidence", 0.0),
        "species_source": species_info.get("species_source"),
        "is_duplicate": local["is_duplicate"],
        "closest_bit_distance": local["closest_bit_distance"],
        "exif_gps": local["exif_gps"],
        "distance_from_drive_m": local["distance_from_drive_m"],
        "out_of_drive_zone": local["out_of_drive_zone"],
    }
