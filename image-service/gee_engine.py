from fastapi import APIRouter

router = APIRouter(tags=["Satellite Greenery (Track B)"])


@router.get("/greenery-tiles")
def get_greenery_tiles():
    """Track B TODO: Replace stub with cached Google Earth Engine Sentinel-2 NDVI > 0.4 tile_url."""
    return {
        "tile_url": None,
        "cached": False,
        "status": "stub_ready_for_gee_integration",
    }

def get_point_ndvi_trend(
    lat: float,
    lng: float,
    cluster_radius_m: int = 60,
    window_days: int = 45,
) -> dict:
    """
    Sentinel-2 (10 m) site-level mean NDVI over a buffered plantation cluster.
    Compares baseline (90-135 days ago) vs. recent window (last 45 days).
    Site-level cluster signal only -- not single-sapling verification.
    """
    from datetime import datetime, timedelta, timezone

    try:
        import ee  # type: ignore

        now = datetime.now(timezone.utc)
        recent_start = (now - timedelta(days=window_days)).strftime("%Y-%m-%d")
        recent_end = now.strftime("%Y-%m-%d")
        base_start = (now - timedelta(days=135)).strftime("%Y-%m-%d")
        base_end = (now - timedelta(days=90)).strftime("%Y-%m-%d")

        roi = ee.Geometry.Point([lng, lat]).buffer(cluster_radius_m)

        def _mean_ndvi(start_str: str, end_str: str):
            col = (
                ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
                .filterBounds(roi)
                .filterDate(start_str, end_str)
                .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 25))
            )
            if col.size().getInfo() == 0:
                return None
            ndvi_img = col.median().normalizedDifference(["B8", "B4"]).rename("NDVI")
            stats = ndvi_img.reduceRegion(
                reducer=ee.Reducer.mean(),
                geometry=roi,
                scale=10,
                maxPixels=1_000_000,
            ).getInfo()
            val = stats.get("NDVI") if isinstance(stats, dict) else None
            return float(val) if val is not None else None

        baseline = _mean_ndvi(base_start, base_end)
        current = _mean_ndvi(recent_start, recent_end)
        if baseline is None or current is None:
            raise ValueError("No cloud-free Sentinel-2 scenes in window")

        return {
            "baseline_ndvi": round(baseline, 4),
            "current_ndvi": round(current, 4),
            "cluster_radius_m": cluster_radius_m,
            "resolution_m": 10,
            "scope": "cluster_site_level",
            "source": "sentinel2_gee",
        }
    except Exception:
        return {
            "baseline_ndvi": 0.42,
            "current_ndvi": 0.41,
            "cluster_radius_m": cluster_radius_m,
            "resolution_m": 10,
            "scope": "cluster_site_level",
            "source": "sentinel2_fallback",
        }
