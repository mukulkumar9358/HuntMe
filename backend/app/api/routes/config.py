from fastapi import APIRouter, Depends

from app.core.config import Settings
from app.core.dependencies import get_settings_dep
from app.core.game_rules import game_config

router = APIRouter(tags=["config"])


@router.get("/game-config")
async def get_game_config(settings: Settings = Depends(get_settings_dep)) -> dict:
    """Official limits and defaults. The frontend renders its forms from this, never from constants."""
    return game_config(settings)


@router.get("/map-config")
async def get_map_config(settings: Settings = Depends(get_settings_dep)) -> dict:
    """Which map style to load. Tile keys (if any) are public by nature: restrict them by domain at the provider."""
    if settings.map_provider == "maptiler":
        style = f"https://api.maptiler.com/maps/streets-v2/style.json?key={settings.map_api_key}"
    elif settings.map_provider == "custom":
        style = settings.map_style_url
    else:
        style = "https://tiles.openfreemap.org/styles/liberty"
    return {"provider": settings.map_provider, "style_url": style}
