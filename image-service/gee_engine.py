import os
import threading
import time
from typing import Literal, Optional

from cachetools import TTLCache
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth_deps import require_supabase_user

try:
    import ee
except ImportError:  # Allows Track A (CV service) to boot without earthengine-api
    ee = None

router = APIRouter(tags=["Satellite Greenery (Track B)"])

CACHE_TTL_SECONDS = 6 * 60 * 60  # 6-hour cache
NDVI_THRESHOLD = 0.4
# Bengaluru bounding box: [west, south, east, north]
BENGALURU_BBOX = [77.40, 12.80, 77.80, 13.20]
S2_COLLECTION = "COPERNICUS/S2_SR_HARMONIZED"
TILE_ATTRIBUTION = "Sentinel-2 (ESA Copernicus) via Google Earth Engine"

_cache: TTLCache = TTLCache(maxsize=16, ttl=CACHE_TTL_SECONDS)
_lock = threading.Lock()
_ee_ready = False


class GreeneryTileResponse(BaseModel):
    tile_url: Optional[str] = None
    status: Literal["ok", "gee_not_configured", "no_imagery"]
    cached: bool
    ndvi_threshold: float = NDVI_THRESHOLD
    bbox: list[float] = BENGALURU_BBOX
    attribution: str = TILE_ATTRIBUTION
    generated_at: Optional[int] = None
    expires_at: Optional[int] = None
    message: Optional[str] = None


def _init_ee() -> bool:
    """Initialise Earth Engine lazily so the API still boots without credentials."""
    global _ee_ready
    if _ee_ready:
        return True
    if ee is None:
        return False

    project = os.environ.get("GEE_PROJECT")
    account = os.environ.get("GEE_SERVICE_ACCOUNT")
    key_file = os.environ.get("GEE_KEY_FILE")
    key_json = os.environ.get("GEE_KEY_JSON")  # Useful for Render/cloud deploys

    if account and key_json:
        creds = ee.ServiceAccountCredentials(account, key_data=key_json)
        ee.Initialize(credentials=creds, project=project)
    elif account and key_file:
        if not os.path.isfile(key_file):
            raise FileNotFoundError(f"GEE_KEY_FILE not found: {key_file}")
        creds = ee.ServiceAccountCredentials(account, key_file=key_file)
        ee.Initialize(credentials=creds, project=project)
    elif project:
        # Local dev shortcut: uses credentials from `earthengine authenticate`
        ee.Initialize(project=project)
    else:
        return False

    _ee_ready = True
    return True


def _build_tile_url(days: int, max_cloud: int) -> Optional[str]:
    region = ee.Geometry.Rectangle(BENGALURU_BBOX)
    end = ee.Date(int(time.time() * 1000))

    collection = (
        ee.ImageCollection(S2_COLLECTION)
        .filterBounds(region)
        .filterDate(end.advance(-days, "day"), end)
        .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", max_cloud))
    )

    if collection.size().getInfo() == 0:
        return None

    composite = collection.median().clip(region)
    ndvi = composite.normalizedDifference(["B8", "B4"]).rename("NDVI")
    greenery = ndvi.updateMask(ndvi.gt(NDVI_THRESHOLD))

    map_id = greenery.getMapId(
        {"min": NDVI_THRESHOLD, "max": 0.9, "palette": ["a8e063", "2e7d32", "004d1a"]}
    )
    return map_id["tile_fetcher"].url_format


@router.get("/greenery-tiles", response_model=GreeneryTileResponse)
def get_greenery_tiles(
    days: int = Query(default=90, ge=7, le=365, description="Lookback window in days"),
    max_cloud: int = Query(default=20, ge=5, le=100, description="Max scene cloud %"),
    refresh: bool = Query(default=False, description="Bypass cache and mint a fresh tile URL"),
    user: dict = Depends(require_supabase_user),
) -> GreeneryTileResponse:
    """Cached Sentinel-2 NDVI > 0.4 greenery tile URL for Bengaluru."""
    key = (days, max_cloud)

    with _lock:
        if not refresh:
            cached = _cache.get(key)
            if cached:
                return GreeneryTileResponse(**cached, cached=True)

        try:
            if not _init_ee():
                return GreeneryTileResponse(
                    status="gee_not_configured",
                    cached=False,
                    message="Set GEE_PROJECT (and service account env vars) to enable satellite tiles.",
                )
            tile_url = _build_tile_url(days, max_cloud)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Earth Engine error: {exc}")

        if not tile_url:
            return GreeneryTileResponse(
                status="no_imagery",
                cached=False,
                message=f"No Sentinel-2 scenes under {max_cloud}% cloud cover in the last {days} days.",
            )

        now = int(time.time())
        payload = {
            "tile_url": tile_url,
            "status": "ok",
            "generated_at": now,
            "expires_at": now + CACHE_TTL_SECONDS,
        }
        _cache[key] = payload
        return GreeneryTileResponse(**payload, cached=False)


_ndvi_trend_cache: dict = {}


def get_point_ndvi_trend(
    lat: float,
    lng: float,
    cluster_radius_m: int = 60,
    window_days: int = 90,
) -> dict:
    """
    Sentinel-2 (10 m) site-level mean NDVI over a buffered plantation cluster.
    Compares recent window vs. prior window with cloud-threshold fallback.
    """
    from datetime import datetime, timedelta, timezone

    cache_key = (round(lat, 4), round(lng, 4), cluster_radius_m, window_days)
    now_ts = time.time()
    cached = _ndvi_trend_cache.get(cache_key)
    if cached and cached[0] > now_ts:
        return cached[1]

    try:
        if not _init_ee():
            raise RuntimeError("GEE credentials not configured")

        now = datetime.now(timezone.utc)
        recent_start = (now - timedelta(days=window_days)).strftime("%Y-%m-%d")
        recent_end = now.strftime("%Y-%m-%d")
        base_start = (now - timedelta(days=window_days * 2)).strftime("%Y-%m-%d")
        base_end = recent_start

        roi = ee.Geometry.Point([lng, lat]).buffer(cluster_radius_m)

        def _mean_ndvi(start_str: str, end_str: str):
            for max_cloud in (35, 65, 90):
                col = (
                    ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
                    .filterBounds(roi)
                    .filterDate(start_str, end_str)
                    .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", max_cloud))
                )
                if col.size().getInfo() == 0:
                    continue
                ndvi_img = col.median().normalizedDifference(["B8", "B4"]).rename("NDVI")
                stats = ndvi_img.reduceRegion(
                    reducer=ee.Reducer.mean(),
                    geometry=roi,
                    scale=10,
                    maxPixels=1_000_000,
                ).getInfo()
                val = stats.get("NDVI") if isinstance(stats, dict) else None
                if val is not None:
                    return float(val)
            return None

        baseline = _mean_ndvi(base_start, base_end)
        current = _mean_ndvi(recent_start, recent_end)
        if baseline is None or current is None:
            raise ValueError("No Sentinel-2 scenes available in window")

        result = {
            "baseline_ndvi": round(baseline, 4),
            "current_ndvi": round(current, 4),
            "cluster_radius_m": cluster_radius_m,
            "resolution_m": 10,
            "scope": "cluster_site_level",
            "source": "sentinel2_gee",
        }
        _ndvi_trend_cache[cache_key] = (now_ts + 6 * 3600, result)
        return result
    except Exception as exc:
        return {
            "baseline_ndvi": 0.42,
            "current_ndvi": 0.41,
            "cluster_radius_m": cluster_radius_m,
            "resolution_m": 10,
            "scope": "cluster_site_level",
            "source": f"sentinel2_fallback ({type(exc).__name__}: {str(exc)[:80]})",
        }
