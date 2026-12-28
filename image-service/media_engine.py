import io
import os
import re
import uuid
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError

from auth_deps import optional_current_user, rate_limit

router = APIRouter(prefix="/media", tags=["media"])

ALLOWED_FOLDERS = {"trees", "survival", "cutting-alerts", "drones"}
SAFE_FILENAME_RE = re.compile(r"^[a-zA-Z0-9_-]{8,80}\.(jpg|jpeg|png|webp)$")
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))  # 10 MB


def _media_root() -> Path:
    root = Path(os.getenv("MEDIA_DIR", "/data/media")).resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


@router.post("/upload", dependencies=[Depends(rate_limit("media_upload", 30, 600))])
async def upload_media(
    file: UploadFile = File(...),
    folder: str = Form("trees"),
    user: Optional[Dict[str, Any]] = Depends(optional_current_user),
):
    clean_folder = folder.strip().lower()
    if clean_folder not in ALLOWED_FOLDERS:
        raise HTTPException(status_code=400, detail="Invalid upload folder")

    # Cutting alerts allow anonymous whistleblower reports; all other uploads require auth
    if clean_folder != "cutting-alerts" and user is None:
        raise HTTPException(status_code=401, detail="Authentication required for this upload folder")

    raw = await file.read()
    if not raw or len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image empty or exceeds 10 MB limit")

    # Decode with Pillow to verify real image bytes and strip EXIF metadata cleanly
    try:
        with Image.open(io.BytesIO(raw)) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            out_buf = io.BytesIO()
            img.save(out_buf, format="JPEG", quality=88, optimize=True)
            clean_bytes = out_buf.getvalue()
    except (UnidentifiedImageError, OSError):
        raise HTTPException(status_code=400, detail="Unsupported or corrupted image file")

    dest_dir = _media_root() / clean_folder
    dest_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.jpg"
    dest_path = (dest_dir / filename).resolve()
    if not str(dest_path).startswith(str(dest_dir.resolve())):
        raise HTTPException(status_code=400, detail="Invalid target path")

    dest_path.write_bytes(clean_bytes)
    rel_path = f"{clean_folder}/{filename}"
    return {
        "ok": True,
        "path": rel_path,
        "url": f"/media/{rel_path}",
        "bytes": len(clean_bytes),
    }


@router.get("/{folder}/{filename}")
def get_media(folder: str, filename: str):
    clean_folder = folder.strip().lower()
    if clean_folder not in ALLOWED_FOLDERS or not SAFE_FILENAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="Media not found")

    root = _media_root()
    target = (root / clean_folder / filename).resolve()
    if not str(target).startswith(str(root)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Media not found")

    return FileResponse(
        path=target,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )