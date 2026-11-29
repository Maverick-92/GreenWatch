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