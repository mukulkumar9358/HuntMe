import httpx
from fastapi import APIRouter, Depends, Query, Request
from redis.asyncio import Redis

from app.core.config import Settings
from app.core.dependencies import check_rate_limit, get_current_user, get_redis, get_settings_dep
from app.models.user import User
from app.services.geocode_service import ATTRIBUTION, GeocodeService

router = APIRouter(tags=["geocode"])


def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


@router.get("/geocode")
async def geocode(
    q: str = Query(min_length=3, max_length=120),
    user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    settings: Settings = Depends(get_settings_dep),
    http: httpx.AsyncClient = Depends(get_http),
) -> dict:
    """Search for a place by name. Submit-to-search only: the public provider forbids search-as-you-type."""
    await check_rate_limit(redis, "geocode_user", str(user.id), settings.geocode_user_rate_limit_attempts, 60)
    results = await GeocodeService(http, redis, settings).search(q)
    return {"results": results, "attribution": ATTRIBUTION}
