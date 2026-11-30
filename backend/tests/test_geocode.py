import asyncio
import itertools

import httpx

from tests.conftest import make_client, register

PLACE = {"lat": "28.5700", "lon": "77.3200", "display_name": "Greater Noida, Uttar Pradesh, India",
         "boundingbox": ["28.4", "28.7", "77.3", "77.6"], "type": "city"}


_counter = itertools.count(1)


class Upstream:
    """Stands in for Nominatim and records what we sent it."""

    def __init__(self, payload=None, status=200, raise_error=False):
        self.calls: list[httpx.Request] = []
        self.payload, self.status, self.raise_error = [PLACE] if payload is None else payload, status, raise_error

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.raise_error:
            raise httpx.ConnectError("boom")
        return httpx.Response(self.status, json=self.payload)


async def client_with(upstream: Upstream, **settings):
    cm = make_client(geocoder_contact="ops@huntme.example", **settings)
    c = await cm.__aenter__()
    c.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream.handler))
    n = next(_counter)
    r = await register(c, username=f"Geo_User{n}", email=f"geo{n}@example.com")
    assert r.status_code == 201, r.text
    return cm, c


async def test_search_returns_normalised_results_and_attribution():
    up = Upstream()
    cm, c = await client_with(up)
    try:
        r = await c.get("/api/v1/geocode", params={"q": "Greater Noida"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["attribution"] == "© OpenStreetMap contributors"
        assert body["results"] == [{
            "name": "Greater Noida, Uttar Pradesh, India", "latitude": 28.57, "longitude": 77.32,
            "bbox": [77.3, 28.4, 77.6, 28.7], "kind": "city",
        }]
    finally:
        await cm.__aexit__(None, None, None)


async def test_upstream_request_follows_the_providers_policy():
    up = Upstream()
    cm, c = await client_with(up)
    try:
        await c.get("/api/v1/geocode", params={"q": "  Greater   Noida "})
        (req,) = up.calls
        assert req.url.host == "nominatim.openstreetmap.org" and req.url.path == "/search"
        assert req.headers["user-agent"] == "HuntMe/0.1 (ops@huntme.example)"  # identifies the app and a contact
        assert req.url.params["q"] == "Greater Noida" and req.url.params["format"] == "jsonv2"
        assert req.url.params["limit"] == "5" and "key" not in req.url.params
    finally:
        await cm.__aexit__(None, None, None)


async def test_api_key_is_sent_when_configured():
    up = Upstream()
    cm, c = await client_with(up, geocoder_api_key="secret-key", geocoder_base_url="https://eu1.locationiq.example/v1")
    try:
        await c.get("/api/v1/geocode", params={"q": "Greater Noida"})
        assert up.calls[0].url.params["key"] == "secret-key" and up.calls[0].url.host == "eu1.locationiq.example"
    finally:
        await cm.__aexit__(None, None, None)


async def test_repeat_searches_are_served_from_cache_without_touching_the_provider():
    up = Upstream()
    cm, c = await client_with(up)
    try:
        for q in ("Greater Noida", "greater  noida", "GREATER NOIDA"):  # same query after normalisation
            assert (await c.get("/api/v1/geocode", params={"q": q})).status_code == 200
        assert len(up.calls) == 1
    finally:
        await cm.__aexit__(None, None, None)


async def test_global_one_request_per_second_limit_applies_across_users():
    up = Upstream()
    cm, c = await client_with(up)
    try:
        assert (await c.get("/api/v1/geocode", params={"q": "first place"})).status_code == 200
        r = await c.get("/api/v1/geocode", params={"q": "second place"})  # different query, within the same second
        assert r.status_code == 429 and r.json()["error"]["code"] == "geocode_busy" and r.headers["retry-after"] == "1"
        assert len(up.calls) == 1

        async with make_client(geocoder_contact="ops@huntme.example") as other:  # a different user, same app-wide budget
            other.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(up.handler))
            await register(other, username="Other_User", email="other@example.com")
            assert (await other.get("/api/v1/geocode", params={"q": "third place"})).status_code == 429

        await asyncio.sleep(1.2)
        assert (await c.get("/api/v1/geocode", params={"q": "second place"})).status_code == 200
        assert len(up.calls) == 2
    finally:
        await cm.__aexit__(None, None, None)


async def test_provider_failures_become_a_clean_502_and_are_not_cached():
    for i, up in enumerate((Upstream(status=429), Upstream(status=500), Upstream(raise_error=True))):
        if i:
            await asyncio.sleep(1.2)  # a failed call still used the provider's one-per-second slot
        cm, c = await client_with(up)
        try:
            r = await c.get("/api/v1/geocode", params={"q": "somewhere"})
            assert r.status_code == 502 and r.json()["error"]["code"] == "geocoder_unavailable"
            assert "nominatim" not in r.text.lower()  # no upstream detail leaks
        finally:
            await cm.__aexit__(None, None, None)

    await asyncio.sleep(1.2)
    up = Upstream(status=500)
    cm, c = await client_with(up)
    try:
        await c.get("/api/v1/geocode", params={"q": "retry me"})
        await asyncio.sleep(1.2)
        up.status = 200
        assert (await c.get("/api/v1/geocode", params={"q": "retry me"})).status_code == 200  # failure wasn't cached
    finally:
        await cm.__aexit__(None, None, None)


async def test_garbage_from_the_provider_is_dropped():
    up = Upstream(payload=[{"nope": 1}, {"lat": "x", "lon": "y"}])
    cm, c = await client_with(up)
    try:
        r = await c.get("/api/v1/geocode", params={"q": "weird place"})
        assert r.status_code == 200 and r.json()["results"] == []
    finally:
        await cm.__aexit__(None, None, None)


async def test_query_validation_and_auth():
    up = Upstream()
    cm, c = await client_with(up)
    try:
        assert (await c.get("/api/v1/geocode", params={"q": "ab"})).status_code == 422
        assert (await c.get("/api/v1/geocode", params={"q": "x" * 121})).status_code == 422
        assert (await c.get("/api/v1/geocode")).status_code == 422
        assert up.calls == []
    finally:
        await cm.__aexit__(None, None, None)
    async with make_client() as anon:
        assert (await anon.get("/api/v1/geocode", params={"q": "Greater Noida"})).status_code == 401


async def test_per_user_rate_limit():
    up = Upstream()
    cm, c = await client_with(up, geocode_user_rate_limit_attempts=3, geocoder_cache_seconds=3600)
    try:
        codes = [(await c.get("/api/v1/geocode", params={"q": "cached place"})).status_code for _ in range(5)]
        assert codes == [200, 200, 200, 429, 429]  # even cached lookups count against the user
    finally:
        await cm.__aexit__(None, None, None)
