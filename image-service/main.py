import io
import json
from typing import Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image

app = FastAPI(title="GreenWatch Image Verification Service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BLUR_THRESHOLD = 100.0      # Normalized at 800px width (lower = blurrier)
DUPLICATE_MAX_BITS = 8      # Hamming distance <= 8 out of 64 bits -> duplicate


def compute_blur_score(img_bgr: np.ndarray) -> float:
    """Resize to 800px wide and compute Laplacian variance on center 60% ROI."""
    h, w = img_bgr.shape[:2]
    scale = 800.0 / max(w, 1)
    resized = cv2.resize(img_bgr, (800, max(1, int(h * scale))))
    gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
    ch, cw = gray.shape
    roi = gray[int(ch * 0.2) : int(ch * 0.8), int(cw * 0.2) : int(cw * 0.8)]
    return float(cv2.Laplacian(roi, cv2.CV_64F).var())


def compute_phash(gray_img: np.ndarray) -> str:
    """Compute a 64-bit 2D DCT perceptual hash (16-char hex string)."""
    small = cv2.resize(gray_img, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    dct = cv2.dct(small)
    low_freq = dct[:8, :8].flatten()
    med = float(np.median(low_freq[1:]))  # Exclude DC term F(0,0) for brightness invariance
    bits = "".join("1" if val > med else "0" for val in low_freq)
    return f"{int(bits, 2):016x}"


def compute_dhash(gray_img: np.ndarray) -> str:
    """Compute a 64-bit difference perceptual hash (16-char hex string)."""
    resized = cv2.resize(gray_img, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = "".join("1" if val else "0" for val in diff.flatten())
    return f"{int(bits, 2):016x}"


def hamming_distance(hex1: str, hex2: str) -> int:
    return (int(hex1, 16) ^ int(hex2, 16)).bit_count()


def _to_float(val) -> float:
    if isinstance(val, tuple) and len(val) == 2:
        return float(val[0]) / float(val[1]) if val[1] else 0.0
    return float(val)


def _dms_to_decimal(dms, ref: str) -> Optional[float]:
    try:
        deg = _to_float(dms[0])
        mins = _to_float(dms[1])
        secs = _to_float(dms[2])
        dd = deg + (mins / 60.0) + (secs / 3600.0)
        if str(ref).upper() in ("S", "W"):
            dd = -dd
        return round(dd, 6)  # 6 decimals = ~11 cm precision
    except Exception:
        return None


def extract_exif_gps(raw_bytes: bytes) -> dict:
    """Extract GPS latitude, longitude, and capture timestamp from JPEG EXIF."""
    result = {"has_exif_gps": False, "lat": None, "lng": None, "timestamp": None}
    try:
        with Image.open(io.BytesIO(raw_bytes)) as pil_img:
            exif = pil_img.getexif()
            if not exif:
                return result

            # Capture timestamp (DateTimeOriginal in Exif IFD 0x8769, fallback to DateTime 306)
            exif_ifd = exif.get_ifd(0x8769)
            ts = (exif_ifd.get(36867) if exif_ifd else None) or exif.get(306)
            if ts:
                result["timestamp"] = str(ts)

            # GPS IFD (0x8825)
            gps_ifd = exif.get_ifd(0x8825)
            if gps_ifd and 2 in gps_ifd and 4 in gps_ifd:
                lat = _dms_to_decimal(gps_ifd[2], gps_ifd.get(1, "N"))
                lng = _dms_to_decimal(gps_ifd[4], gps_ifd.get(3, "E"))
                if lat is not None and lng is not None:
                    result["has_exif_gps"] = True
                    result["lat"] = lat
                    result["lng"] = lng
    except Exception:
        pass
    return result


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/verify-photo")
async def verify_photo(
    file: UploadFile = File(...),
    existing_hashes: str = Form("[]"),
):
    raw = await file.read()
    arr = np.frombuffer(raw, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Invalid image file")

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blur_score = round(compute_blur_score(img), 2)
    is_blurry = blur_score < BLUR_THRESHOLD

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

    verdict = "REJECT_BLUR" if is_blurry else ("FLAG_DUPLICATE" if is_duplicate else "PASS")

    return {
        "verdict": verdict,
        "image_phash": photo_phash,
        "image_dhash": photo_dhash,
        "blur_score": blur_score,
        "is_blurry": is_blurry,
        "is_duplicate": is_duplicate,
        "closest_bit_distance": min_distance if stored else None,
        "exif_gps": exif_gps,
    }