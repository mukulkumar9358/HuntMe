import math

import pytest

from app.services.arena_rules import (
    Metrics, ZoneTiming, classify_position, parse_polygon, size_issues, timing_issues,
)
from app.services.geocode_service import parse_results


def poly(*points):
    return {"type": "Polygon", "coordinates": [[list(p) for p in points]]}


SQUARE = poly((77.32, 28.57), (77.322, 28.57), (77.322, 28.572), (77.32, 28.572), (77.32, 28.57))


def codes(issues):
    return [i.code for i in issues]


def test_valid_polygon_is_normalised_and_closed():
    ring, issues = parse_polygon(SQUARE)
    assert issues == [] and ring[0] == ring[-1] and len(ring) == 5


def test_unclosed_ring_is_closed_and_duplicate_taps_dropped():
    ring, issues = parse_polygon(poly((77.32, 28.57), (77.32, 28.57), (77.322, 28.57), (77.322, 28.572), (77.32, 28.572)))
    assert issues == [] and len(ring) == 5 and ring[0] == ring[-1]


def test_coordinates_are_rounded_to_six_decimals():
    ring, _ = parse_polygon(poly((77.3200001234, 28.57), (77.322, 28.57), (77.322, 28.572), (77.3200001234, 28.57)))
    assert ring[0] == (77.32, 28.57)


@pytest.mark.parametrize("geo, code", [
    (None, "not_a_polygon"),
    ({"type": "Point", "coordinates": [1, 2]}, "not_a_polygon"),
    ({"type": "Polygon", "coordinates": []}, "not_a_polygon"),
    ({"type": "Polygon", "coordinates": "x"}, "not_a_polygon"),
    (poly((77.32, 28.57), (77.322, 28.57), (77.32, 28.57)), "too_few_points"),
    (poly((77.32, 28.57), (77.32, 28.57), (77.32, 28.57), (77.32, 28.57)), "too_few_points"),
    (poly((77.32, 95), (77.322, 28.57), (77.322, 28.572), (77.32, 95)), "out_of_range"),
    (poly((77.32, 89), (77.322, 28.57), (77.322, 28.572)), "out_of_range"),   # beyond the polar limit
    (poly((200, 28.57), (77.322, 28.57), (77.322, 28.572)), "out_of_range"),
    (poly((77.32, "x"), (77.322, 28.57), (77.322, 28.572)), "bad_coordinates"),
    (poly((77.32,), (77.322, 28.57), (77.322, 28.572)), "bad_coordinates"),
    (poly((True, 28.57), (77.322, 28.57), (77.322, 28.572)), "bad_coordinates"),
    (poly((math.nan, 28.57), (77.322, 28.57), (77.322, 28.572)), "bad_coordinates"),
    ({"type": "Polygon", "coordinates": [SQUARE["coordinates"][0], SQUARE["coordinates"][0]]}, "holes_not_supported"),
])
def test_parse_rejections(geo, code):
    ring, issues = parse_polygon(geo)
    assert ring is None and codes(issues) == [code]


def test_too_many_vertices_rejected():
    pts = [(77.32 + i * 1e-5, 28.57 + (i % 2) * 1e-5) for i in range(150)]
    ring, issues = parse_polygon(poly(*pts))
    assert ring is None and codes(issues) == ["too_many_points"]


def test_issue_carries_stage_number():
    _, issues = parse_polygon(None, stage=3)
    assert issues[0].stage == 3


def m(area=40_000, w=200, h=200):
    return Metrics(area_m2=area, perimeter_m=800, width_m=w, height_m=h, centroid_lat=0, centroid_lng=0, vertices=4)


def test_size_rules():
    kw = dict(min_area=2_000, max_area=2_000_000, min_side=30, stage=None)
    assert size_issues(m(), **kw) == []
    assert codes(size_issues(m(area=500, w=20, h=25), **kw)) == ["too_small", "too_narrow"]
    assert codes(size_issues(m(area=3_000_000), **kw)) == ["too_large"]
    assert "Safe zone 1" in size_issues(m(area=100), min_area=500, max_area=1e9, min_side=1, stage=2)[0].message


def test_zone_timing_rules():
    assert timing_issues([ZoneTiming(120, 60), ZoneTiming(300, 120)], hunt_duration_seconds=600) == []
    assert codes(timing_issues([ZoneTiming(300, 60), ZoneTiming(200, 60)], 600)) == ["stages_out_of_order"]
    assert codes(timing_issues([ZoneTiming(100, 120)], 600)) == ["warning_before_start"]
    assert codes(timing_issues([ZoneTiming(600, 60)], 600)) == ["stage_after_end"]
    assert codes(timing_issues([ZoneTiming(200, 5)], 600)) == ["bad_warning"]
    assert timing_issues([ZoneTiming(120, 60)], 600) == [] and timing_issues([], 600) == []


@pytest.mark.parametrize("inside, dist, acc, expected", [
    (True, 100, 10, ("INSIDE", None)),
    (False, 100, 10, ("OUTSIDE", None)),
    (True, 100, 31, ("UNCERTAIN", "insufficient_accuracy")),   # poor fix: never trusted
    (False, 100, 80, ("UNCERTAIN", "insufficient_accuracy")),
    (True, 12, 25, ("UNCERTAIN", "near_boundary")),            # closer to the edge than the error margin
    (False, 12, 25, ("UNCERTAIN", "near_boundary")),
    (True, 30, 30, ("INSIDE", None)),                          # exactly at the threshold is acceptable
])
def test_classify_position(inside, dist, acc, expected):
    r = classify_position(inside=inside, distance_to_boundary_m=dist, accuracy_m=acc, threshold_m=30)
    assert (r.state, r.reason) == expected


def test_geocoder_results_are_normalised_and_junk_dropped():
    payload = [
        {"lat": "28.57", "lon": "77.32", "display_name": "Place", "boundingbox": ["28.4", "28.7", "77.3", "77.6"], "type": "city"},
        {"bad": "entry"},
        {"lat": "999", "lon": "0", "display_name": "x", "boundingbox": ["0", "1", "0", "1"]},
        {"lat": "a", "lon": "b", "display_name": "x", "boundingbox": ["0", "1", "0", "1"]},
    ]
    (r,) = parse_results(payload)
    assert r["bbox"] == [77.3, 28.4, 77.6, 28.7]  # [west, south, east, north]
    assert parse_results("nope") == [] and parse_results({}) == []
    assert len(parse_results([payload[0]] * 20)) == 5
