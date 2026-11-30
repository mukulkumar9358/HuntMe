import json

import pytest
from sqlalchemy.exc import IntegrityError

from tests.conftest import csrf_headers, make_client, post, sql

LNG, LAT = 77.3200, 28.5700  # Greater Noida


def square(lng=LNG, lat=LAT, d_lng=0.002, d_lat=0.002):
    """Axis-aligned box. At this latitude 0.002 degrees is roughly 196 m x 221 m (~43,000 m2)."""
    return {"type": "Polygon", "coordinates": [[[lng, lat], [lng + d_lng, lat], [lng + d_lng, lat + d_lat], [lng, lat + d_lat], [lng, lat]]]}


BOWTIE = {"type": "Polygon", "coordinates": [[[LNG, LAT], [LNG + 0.002, LAT + 0.002], [LNG + 0.002, LAT], [LNG, LAT + 0.002], [LNG, LAT]]]}


async def put(c, url, body):
    return await c.put(url, json=body, headers=csrf_headers(c))


async def new_room(players, **opts):
    host = await players("Host")
    r = await post(host, "/api/v1/rooms", {"room_name": "Arena Room", **opts})
    assert r.status_code == 201, r.text
    room = r.json()["room"]
    return host, room, f"/api/v1/rooms/{room['id']}/arena"


async def rows(query):
    return await sql(query)


# ------------------------------------------------------------------------------ saving
async def test_host_saves_arena_and_blocker_clears(players):
    host, room, url = await new_room(players)
    r = await put(host, url, {"boundary": square()})
    assert r.status_code == 200, r.text
    arena = r.json()
    assert arena["name"] == "Arena Room"  # defaults to the room name
    m = arena["metrics"]
    assert 40_000 < m["area_m2"] < 46_000 and m["vertices"] == 4
    assert 180 < m["width_m"] < 210 and 210 < m["height_m"] < 235
    assert abs(m["centroid_lat"] - (LAT + 0.001)) < 1e-4 and abs(m["centroid_lng"] - (LNG + 0.001)) < 1e-4
    assert arena["boundary"]["type"] == "Polygon" and arena["zone_stages"] == []

    detail = (await host.get(f"/api/v1/rooms/{room['id']}")).json()
    assert detail["arena"]["name"] == "Arena Room" and 40_000 < detail["arena"]["area_m2"] < 46_000
    assert "arena_missing" not in [b["code"] for b in detail["start_blockers"]]


async def test_arena_persists_and_is_readable_by_members_only(players):
    host, room, url = await new_room(players)
    await put(host, url, {"name": "The Park", "boundary": square()})
    pal = await players("Pal")
    await post(pal, "/api/v1/rooms/join", {"room_code": room["room_code"]})
    stranger = await players("Stranger")

    got = (await pal.get(url)).json()
    assert got["name"] == "The Park" and got["metrics"]["vertices"] == 4
    assert (await stranger.get(url)).status_code == 404
    async with make_client() as anon:
        assert (await anon.get(url)).status_code == 401


async def test_saving_again_replaces_the_arena(players):
    host, room, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    await put(host, url, {"boundary": square(d_lng=0.004, d_lat=0.004)})
    assert len(await rows("SELECT 1 FROM game_arenas")) == 1
    assert (await host.get(url)).json()["metrics"]["area_m2"] > 150_000


async def test_arena_is_stored_as_wgs84_polygon_geography_with_spatial_index(players):
    host, _, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    (row,) = await rows("SELECT ST_SRID(boundary::geometry), GeometryType(boundary::geometry), pg_typeof(boundary)::text FROM game_arenas")
    assert tuple(row) == (4326, "POLYGON", "geography")
    idx = await rows("SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_game_arenas_boundary'")
    assert idx and "gist" in idx[0][0].lower()


# ----------------------------------------------------------------------- authorisation
async def test_only_the_host_can_set_the_arena(players):
    host, room, url = await new_room(players)
    member, outsider = await players("Member"), await players("Outsider")
    await post(member, "/api/v1/rooms/join", {"room_code": room["room_code"]})
    r = await put(member, url, {"boundary": square()})
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_host"
    assert (await put(outsider, url, {"boundary": square()})).status_code == 404
    assert (await member.post(url + "/validate", json={"boundary": square()}, headers=csrf_headers(member))).status_code == 403
    assert await rows("SELECT 1 FROM game_arenas") == []


async def test_arena_requires_csrf_and_is_locked_after_start(players):
    host, room, url = await new_room(players)
    assert (await host.put(url, json={"boundary": square()})).status_code == 403  # no CSRF header
    await sql("UPDATE game_rooms SET status = 'IN_PROGRESS'")
    r = await put(host, url, {"boundary": square()})
    assert r.status_code == 409 and r.json()["error"]["code"] == "room_not_editable"


# ------------------------------------------------------------------ geometry rejection
@pytest.mark.parametrize("boundary, code", [
    (BOWTIE, "invalid_shape"),
    (square(d_lng=0.0002, d_lat=0.0002), "too_small"),
    (square(d_lng=0.05, d_lat=0.05), "too_large"),
    (square(d_lng=0.00008, d_lat=0.004), "too_narrow"),
    ({"type": "Point", "coordinates": [LNG, LAT]}, "not_a_polygon"),
    ({"type": "Polygon", "coordinates": [[[LNG, 95], [LNG + 1, 10], [LNG + 1, 20], [LNG, 95]]]}, "out_of_range"),
])
async def test_invalid_arenas_are_rejected_and_nothing_is_saved(players, boundary, code):
    host, _, url = await new_room(players)
    r = await put(host, url, {"boundary": boundary})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_arena", r.text
    assert code in [d["code"] for d in r.json()["error"]["details"]]
    assert await rows("SELECT 1 FROM game_arenas") == []


async def test_bad_save_does_not_destroy_the_existing_arena(players):
    host, _, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    assert (await put(host, url, {"boundary": BOWTIE})).status_code == 422
    assert (await host.get(url)).json()["metrics"]["vertices"] == 4


async def test_validate_is_a_dry_run(players):
    host, _, url = await new_room(players)
    ok = (await post(host, url + "/validate", {"boundary": square()})).json()
    assert ok["valid"] is True and ok["issues"] == [] and 40_000 < ok["arena"]["area_m2"] < 46_000
    bad = await post(host, url + "/validate", {"boundary": BOWTIE})
    assert bad.status_code == 200 and bad.json()["valid"] is False
    assert bad.json()["issues"][0]["code"] == "invalid_shape" and "crosses itself" in bad.json()["issues"][0]["message"]
    assert bad.json()["arena"] is None
    assert await rows("SELECT 1 FROM game_arenas") == []


# ------------------------------------------------------------------------ safe zones
INNER = square(LNG + 0.0005, LAT + 0.0005, 0.001, 0.001)          # inside the arena
INNER2 = square(LNG + 0.00075, LAT + 0.00075, 0.0005, 0.0005)     # inside INNER


def stage(boundary, offset=120, warning=60):
    return {"boundary": boundary, "activation_offset_seconds": offset, "warning_seconds": warning}


async def test_zone_stages_saved_numbered_from_two(players):
    host, room, url = await new_room(players, shrinking_zone_enabled=True)
    r = await put(host, url, {"boundary": square(), "zone_stages": [stage(INNER, 120, 60), stage(INNER2, 300, 120)]})
    assert r.status_code == 200, r.text
    stages = r.json()["zone_stages"]
    assert [s["stage_number"] for s in stages] == [2, 3]
    assert stages[0]["metrics"]["area_m2"] > stages[1]["metrics"]["area_m2"]
    assert [(s["activation_offset_seconds"], s["warning_seconds"]) for s in stages] == [(120, 60), (300, 120)]
    assert (await host.get(url)).json()["zone_stages"][1]["stage_number"] == 3
    assert (await host.get(f"/api/v1/rooms/{room['id']}")).json()["arena"]["zone_count"] == 2


async def test_zone_sharing_an_edge_with_the_arena_is_accepted_but_poking_out_is_not(players):
    host, _, url = await new_room(players, shrinking_zone_enabled=True)
    touching = square(LNG, LAT + 0.0005, 0.001, 0.001)           # flush against the arena's west edge
    r = await put(host, url, {"boundary": square(), "zone_stages": [stage(touching)]})
    assert r.status_code == 200, r.text
    poking = square(LNG - 0.00005, LAT + 0.0005, 0.001, 0.001)   # ~5 m outside the west edge
    r = await put(host, url, {"boundary": square(), "zone_stages": [stage(poking)]})
    assert r.status_code == 422 and "zone_outside_previous" in [d["code"] for d in r.json()["error"]["details"]]


async def test_zones_require_the_shrinking_zone_option(players):
    host, _, url = await new_room(players)  # shrinking zone off
    r = await put(host, url, {"boundary": square(), "zone_stages": [stage(INNER)]})
    assert r.status_code == 422 and "zones_disabled" in [d["code"] for d in r.json()["error"]["details"]]


@pytest.mark.parametrize("stages, code", [
    ([stage(square(LNG + 0.003, LAT, 0.001, 0.001))], "zone_outside_previous"),                 # entirely outside the arena
    ([stage(square(LNG + 0.0015, LAT + 0.0015, 0.001, 0.001))], "zone_outside_previous"),       # straddles the edge
    ([stage(square())], "zone_not_smaller"),                                                    # same size as the arena
    ([stage(INNER), stage(square(LNG + 0.0004, LAT + 0.0004, 0.0003, 0.0003), 300)], "zone_outside_previous"),  # 2nd outside 1st
    ([stage(INNER, 300), stage(INNER2, 200)], "stages_out_of_order"),
    ([stage(INNER, 120, 200)], "warning_before_start"),
    ([stage(INNER, 600)], "stage_after_end"),                                                   # default hunt is 600 s
    ([stage(INNER, 120, 3)], "bad_warning"),
    ([stage(BOWTIE)], "invalid_shape"),
    ([stage(INNER, 100 + i * 10) for i in range(4)], "too_many_zones"),
])
async def test_zone_stage_rules(players, stages, code):
    host, _, url = await new_room(players, shrinking_zone_enabled=True)
    r = await put(host, url, {"boundary": square(), "zone_stages": stages})
    assert r.status_code == 422, r.text
    assert code in [d["code"] for d in r.json()["error"]["details"]]
    assert await rows("SELECT 1 FROM game_arenas") == []


async def test_zone_issues_name_the_offending_stage(players):
    host, _, url = await new_room(players, shrinking_zone_enabled=True)
    r = await post(host, url + "/validate", {"boundary": square(), "zone_stages": [stage(INNER), stage(INNER, 300)]})
    issue = next(i for i in r.json()["issues"] if i["code"] == "zone_not_smaller")
    assert issue["stage"] == 3  # second safe zone is "stage 3" (stage 1 is the arena)


async def test_database_guards_zone_rows_and_cascades(players):
    host, room, url = await new_room(players, shrinking_zone_enabled=True)
    await put(host, url, {"boundary": square(), "zone_stages": [stage(INNER)]})
    with pytest.raises(IntegrityError):  # stage 1 is the arena itself
        await sql("INSERT INTO arena_zone_stages (arena_id, stage_number, boundary, activation_offset_seconds, warning_seconds) "
                  "SELECT id, 1, boundary, 60, 30 FROM game_arenas")
    with pytest.raises(IntegrityError):  # duplicate stage numbers
        await sql("INSERT INTO arena_zone_stages (arena_id, stage_number, boundary, activation_offset_seconds, warning_seconds) "
                  "SELECT arena_id, stage_number, boundary, 90, 30 FROM arena_zone_stages")
    await sql("DELETE FROM game_rooms")
    assert await rows("SELECT 1 FROM game_arenas") == [] and await rows("SELECT 1 FROM arena_zone_stages") == []


# -------------------------------------------------------------------- position checks
CENTRE = (LAT + 0.001, LNG + 0.001)


def pos(lat, lng, acc):
    return {"latitude": lat, "longitude": lng, "accuracy": acc}


async def test_position_states(players):
    host, _, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    check = lambda body: post(host, url + "/check-position", body)  # noqa: E731

    inside = (await check(pos(*CENTRE, 10))).json()
    assert (inside["state"], inside["reason"], inside["accuracy_ok"]) == ("INSIDE", None, True)

    outside = (await check(pos(LAT + 0.001, LNG - 0.001, 10))).json()  # ~98 m west of the edge
    assert outside["state"] == "OUTSIDE" and 85 <= outside["distance_to_boundary_m"] <= 110

    poor = (await check(pos(*CENTRE, 50))).json()
    assert (poor["state"], poor["reason"], poor["accuracy_ok"]) == ("UNCERTAIN", "insufficient_accuracy", False)

    edge = (await check(pos(LAT + 0.001, LNG + 0.0001, 25))).json()  # ~10 m inside the west edge, 25 m error
    assert (edge["state"], edge["reason"]) == ("UNCERTAIN", "near_boundary")


async def test_position_check_never_stores_or_echoes_coordinates(players):
    host, _, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    r = await post(host, url + "/check-position", pos(*CENTRE, 10))
    assert not ({"latitude", "longitude", "lat", "lng"} & set(r.json()))
    assert str(CENTRE[0]) not in r.text


async def test_position_check_authorisation_and_validation(players):
    host, room, url = await new_room(players)
    stranger = await players("Stranger")
    assert (await post(host, url + "/check-position", pos(*CENTRE, 10))).status_code == 404  # no arena yet
    await put(host, url, {"boundary": square()})
    assert (await post(stranger, url + "/check-position", pos(*CENTRE, 10))).status_code == 404
    for bad in (pos(95, 0, 5), pos(0, 200, 5), pos(0, 0, -1), {"latitude": 1, "longitude": 1}):
        assert (await post(host, url + "/check-position", bad)).status_code == 422
    assert (await host.post(url + "/check-position", json=pos(*CENTRE, 10))).status_code == 403  # CSRF


async def test_position_checks_are_rate_limited(players):
    host, room, url = await new_room(players)
    await put(host, url, {"boundary": square()})
    codes = [(await post(host, url + "/check-position", pos(*CENTRE, 10))).status_code for _ in range(32)]
    assert codes[:30] == [200] * 30 and codes[30:] == [429, 429]


# ------------------------------------------------------------------------- config
async def test_map_config_and_game_config(players):
    host = await players("Host")
    cfg = (await host.get("/api/v1/map-config")).json()
    assert cfg["provider"] == "openfreemap" and cfg["style_url"].startswith("https://tiles.openfreemap.org/styles/")
    game = (await host.get("/api/v1/game-config")).json()
    assert game["arena"]["area_m2"] == {"min": 2000, "max": 2000000, "default": None}
    assert game["gps_accuracy_threshold_m"] == 30 and game["arena"]["max_subzones"] == 3

    async with make_client(map_provider="maptiler", map_api_key="abc123") as c:
        assert (await c.get("/api/v1/map-config")).json()["style_url"].endswith("key=abc123")
    async with make_client(map_provider="custom", map_style_url="https://tiles.example/style.json") as c:
        assert (await c.get("/api/v1/map-config")).json()["style_url"] == "https://tiles.example/style.json"
