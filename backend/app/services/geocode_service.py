"""Place search via a Nominatim-compatible API, with the public service's policy built in.

Policy (https://operations.osmfoundation.org/policies/nominatim/): at most 1 request/second for the whole
application, an identifying User-Agent, cached results, and no search-as-you-type. Cache hits cost nothing; a
cache miss must win a global one-second slot in Redis or the caller is told to retry.
"""

import hashlib
import json
import logging
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.config import Settings
from app.core.errors import AppError

logger = logging.getLogger("huntme.geocode")

SLOT_KEY = "geocode:global-slot"
SLOT_MS = 1100  # a little over one second, so we never sit exactly on the limit
MAX_RESULTS = 5
ATTRIBUTION = "© OpenStreetMap contributors"


def user_agent(settings: Settings) -> str:
    return f"HuntMe/0.1 ({settings.geocoder_contact})" if settings.geocoder_contact else "HuntMe/0.1"


def parse_results(payload: Any) -> list[dict[str, Any]]:
    """Normalise Nominatim jsonv2 results; silently drop malformed entries."""
    if not isinstance(payload, list):
        return []
    out: list[dict[str, Any]] = []
    for item in payload[:MAX_RESULTS]:
        try:
            lat, lng = float(item["lat"]), float(item["lon"])
            south, north, west, east = (float(v) for v in item["boundingbox"])
            if not (-90 <= lat <= 90 and -180 <= lng <= 180):
                continue
            out.append({
                "name": str(item.get("display_name", ""))[:200],
                "latitude": lat, "longitude": lng,
                "bbox": [west, south, east, north],  # MapLibre order: [west, south, east, north]
                "kind": str(item.get("type", ""))[:40],
            })
        except (KeyError, TypeError, ValueError):
            continue
    return out


class GeocodeService:
    def __init__(self, http: httpx.AsyncClient, redis: Redis, settings: Settings) -> None:
        self.http, self.redis, self.settings = http, redis, settings

    async def search(self, query: str) -> list[dict[str, Any]]:
        q = " ".join(query.split())
        cache_key = "geocode:cache:" + hashlib.sha1(q.lower().encode()).hexdigest()
        try:
            cached = await self.redis.get(cache_key)
            if cached:
                return json.loads(cached)
            if not await self.redis.set(SLOT_KEY, "1", px=SLOT_MS, nx=True):
                raise AppError(429, "geocode_busy", "Search is busy. Try again in a moment.", headers={"Retry-After": "1"})
        except RedisError:
            logger.error("geocode_redis_unavailable")
            raise AppError(503, "geocoder_unavailable", "Place search is unavailable right now.") from None

        params: dict[str, str] = {"q": q, "format": "jsonv2", "limit": str(MAX_RESULTS), "addressdetails": "0"}
        if self.settings.geocoder_api_key:
            params["key"] = self.settings.geocoder_api_key
        try:
            resp = await self.http.get(
                f"{self.settings.geocoder_base_url.rstrip('/')}/search",
                params=params,
                headers={"User-Agent": user_agent(self.settings), "Accept": "application/json"},
            )
        except httpx.HTTPError:
            logger.error("geocoder_request_failed")
            raise AppError(502, "geocoder_unavailable", "Place search is unavailable right now.") from None
        if resp.status_code != 200:
            logger.error("geocoder_bad_status", extra={"status": resp.status_code})
            raise AppError(502, "geocoder_unavailable", "Place search is unavailable right now.")
        try:
            results = parse_results(resp.json())
        except ValueError:
            raise AppError(502, "geocoder_unavailable", "Place search is unavailable right now.") from None

        if self.settings.geocoder_cache_seconds:
            try:
                await self.redis.set(cache_key, json.dumps(results), ex=self.settings.geocoder_cache_seconds)
            except RedisError:
                logger.error("geocode_cache_write_failed")
        return results
