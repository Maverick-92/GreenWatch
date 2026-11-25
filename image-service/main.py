from fastapi import FastAPI, File, Form, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import cv2
import numpy as np
import json

app = FastAPI(title="GreenWatch Image Verification Service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BLUR_THRESHOLD = 80.0       # Lower Laplacian variance = blurrier image
DUPLICATE_MAX_BITS = 8      # Hamming distance <= 8 out of 64 bits -> duplicate


def compute_dhash(gray_img: np.ndarray) -> str:
    """Compute a 64-bit difference perceptual hash (16-char hex string)."""
    resized = cv2.resize(gray_img, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = "".join("1" if val else "0" for val in diff.flatten())
    return f"{int(bits, 2):016x}"


def hamming_distance(hex1: str, hex2: str) -> int:
    return bin(int(hex1, 16) ^ int(hex2, 16)).count("1")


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
    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    is_blurry = blur_score < BLUR_THRESHOLD

    photo_hash = compute_dhash(gray)

    try:
        stored = json.loads(existing_hashes)
    except json.JSONDecodeError:
        stored = []

    min_distance = 64
    is_duplicate = False
    for h in stored:
        if isinstance(h, str) and len(h) == 16:
            dist = hamming_distance(photo_hash, h)
            if dist < min_distance:
                min_distance = dist
            if dist <= DUPLICATE_MAX_BITS:
                is_duplicate = True

    return {
        "image_phash": photo_hash,
        "blur_score": round(blur_score, 2),
        "is_blurry": is_blurry,
        "is_duplicate": is_duplicate,
        "closest_bit_distance": min_distance if stored else None,
    }
