import os
import threading
import time

import ee
from cachetools import TTLCache
from fastapi import APIRouter, HTTPException

router = APIRouter(tags=["Satellite Greenery (Track B)"])

CACHE_TTL_SECONDS = 6 * 60 * 60  # 6-hour cache
NDVI_THRESHOLD = 0.4
# Bengaluru bounding box: [west, south, east, north]
BENGALURU_BBOX = [77.40, 12.80, 77.80, 13.20]

_cache: TTLCache = TTLCache(maxsize=16, ttl=CACHE_TTL_SECONDS)
_lock = threading.Lock()
_ee_ready = False


def _init_ee() -> bool:
    """Initialise Earth Engine lazily so the API still boots without credentials."""
    global _ee_ready
    if _ee_ready:
        return True

    project = os.environ.get("GEE_PROJECT")
    account = os.environ.get("GEE_SERVICE_ACCOUNT")
    key_file = os.environ.get("GEE_KEY_FILE")

    if account and key_file:
        creds = ee.ServiceAccountCredentials(account, key_file)
        ee.Initialize(creds, project=project)
    elif project:
        # Dev shortcut: uses credentials from `earthengine authenticate`
        ee.Initialize(project=project)
    else:
        return False

    _ee_ready = True
    return True


def _build_tile_url(days: int, max_cloud: int) -> str:
    region = ee.Geometry.Rectangle(BENGALURU_BBOX)
    end = ee.Date(int(time.time() * 1000))

    composite = (
        ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
        .filterBounds(region)
        .filterDate(end.advance(-days, "day"), end)
        .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", max_cloud))
        .median()
    )

    ndvi = composite.normalizedDifference(["B8", "B4"])  # (NIR - Red) / (NIR + Red)
    greenery = ndvi.updateMask(ndvi.gt(NDVI_THRESHOLD))

    map_id = greenery.getMapId(
        {"min": NDVI_THRESHOLD, "max": 0.9, "palette": ["a8e063", "2e7d32", "004d1a"]}
    )
    return map_id["tile_fetcher"].url_format


@router.get("/greenery-tiles")
def get_greenery_tiles(days: int = 90, max_cloud: int = 20):
    """Cached Sentinel-2 NDVI > 0.4 greenery tile URL for Bengaluru."""
    key = (days, max_cloud)

    cached = _cache.get(key)
    if cached:
        return {**cached, "cached": True}

    with _lock:  # avoid duplicate Earth Engine calls on simultaneous requests
        cached = _cache.get(key)
        if cached:
            return {**cached, "cached": True}

        try:
            if not _init_ee():
                return {
                    "tile_url": None,
                    "cached": False,
                    "status": "gee_not_configured",
                }
            tile_url = _build_tile_url(days, max_cloud)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Earth Engine error: {exc}")

        now = int(time.time())
        result = {
            "tile_url": tile_url,
            "status": "ok",
            "generated_at": now,
            "expires_at": now + CACHE_TTL_SECONDS,
        }
        _cache[key] = result
        return {**result, "cached": False}