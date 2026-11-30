"""Pure arena rules: GeoJSON parsing/normalisation, size limits, zone timing, and GPS-vs-boundary classification.

PostGIS does the geometry work (validity, area, containment); everything that can be decided without a database
lives here so it can be unit-tested directly.
"""

import math
from dataclasses import dataclass
from typing import Any

from app.core import game_rules as rules

Ring = list[tuple[float, float]]  # (lng, lat), closed (first == last)


@dataclass(frozen=True)
class Issue:
    code: str
    message: str
    stage: int | None = None  # None = the arena itself; otherwise the zone stage number (2..)


@dataclass(frozen=True)
class Metrics:
    area_m2: float
    perimeter_m: float
    width_m: float
    height_m: float
    centroid_lat: float
    centroid_lng: float
    vertices: int


def to_geojson(ring: Ring) -> dict[str, Any]:
    return {"type": "Polygon", "coordinates": [[[lng, lat] for lng, lat in ring]]}


def parse_polygon(geojson: Any, stage: int | None = None) -> tuple[Ring | None, list[Issue]]:
    """Validate shape and coordinates of a GeoJSON Polygon and return a normalised closed ring.

    Normalisation: coordinates rounded to 6 decimals (~0.1 m), an unclosed ring is closed, and consecutive
    duplicate points (a common result of double-taps) are dropped.
    """

    def bad(code: str, message: str) -> tuple[None, list[Issue]]:
        return None, [Issue(code, message, stage)]

    if not isinstance(geojson, dict) or geojson.get("type") != "Polygon":
        return bad("not_a_polygon", "The boundary must be a polygon.")
    rings = geojson.get("coordinates")
    if not isinstance(rings, list) or not rings:
        return bad("not_a_polygon", "The boundary must be a polygon.")
    if len(rings) > 1:
        return bad("holes_not_supported", "Polygons with holes aren't supported. Draw a single outline.")
    raw = rings[0]
    if not isinstance(raw, list):
        return bad("not_a_polygon", "The boundary must be a polygon.")

    points: Ring = []
    for pos in raw:
        if not (isinstance(pos, (list, tuple)) and len(pos) >= 2 and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in pos[:2])):
            return bad("bad_coordinates", "Each point needs a longitude and latitude.")
        lng, lat = float(pos[0]), float(pos[1])
        if not (math.isfinite(lng) and math.isfinite(lat)):
            return bad("bad_coordinates", "Coordinates must be real numbers.")
        if not (-180.0 <= lng <= 180.0) or not (-rules.LAT_LIMIT <= lat <= rules.LAT_LIMIT):
            return bad("out_of_range", "A point is outside the supported map area.")
        p = (round(lng, 6), round(lat, 6))
        if not points or points[-1] != p:
            points.append(p)

    if len(points) > 1 and points[0] == points[-1]:
        points.pop()  # re-closed below, after counting distinct corners
    if len(set(points)) < 3:
        return bad("too_few_points", "Add at least three corners.")
    if len(points) > rules.ARENA_MAX_VERTICES:
        return bad("too_many_points", f"Use at most {rules.ARENA_MAX_VERTICES} corners.")
    return [*points, points[0]], []


def size_issues(m: Metrics, *, min_area: float, max_area: float, min_side: float, stage: int | None) -> list[Issue]:
    issues: list[Issue] = []
    label = "The area" if stage is None else f"Safe zone {stage - 1}"
    if m.area_m2 < min_area:
        issues.append(Issue("too_small", f"{label} is too small (minimum {min_area:,.0f} m²).", stage))
    if m.area_m2 > max_area:
        issues.append(Issue("too_large", f"{label} is too large (maximum {max_area / 1_000_000:.1f} km²).", stage))
    if min(m.width_m, m.height_m) < min_side:
        issues.append(Issue("too_narrow", f"{label} is too narrow (at least {min_side:.0f} m across).", stage))
    return issues


def friendly_validity_reason(reason: str | None) -> str:
    text = (reason or "").lower()
    if "self-intersection" in text or "ring self-intersection" in text:
        return "The outline crosses itself. Drag a corner so the lines don't overlap."
    return "That shape isn't a valid area. Try redrawing it."


@dataclass(frozen=True)
class ZoneTiming:
    activation_offset_seconds: int
    warning_seconds: int


def timing_issues(stages: list[ZoneTiming], hunt_duration_seconds: int) -> list[Issue]:
    issues: list[Issue] = []
    previous = 0
    for i, s in enumerate(stages):
        n = i + 2
        if not rules.WARNING_MIN <= s.warning_seconds <= rules.WARNING_MAX:
            issues.append(Issue("bad_warning", f"Warning time must be {rules.WARNING_MIN}–{rules.WARNING_MAX} seconds.", n))
        if s.activation_offset_seconds <= previous:
            issues.append(Issue("stages_out_of_order", "Each safe zone must start after the previous one.", n))
        if s.activation_offset_seconds < s.warning_seconds:
            issues.append(Issue("warning_before_start", "The warning can't come before the hunt starts.", n))
        if s.activation_offset_seconds >= hunt_duration_seconds:
            issues.append(Issue("stage_after_end", "A safe zone must start before the hunt ends.", n))
        previous = max(previous, s.activation_offset_seconds)
    return issues


@dataclass(frozen=True)
class PositionResult:
    state: str  # INSIDE | OUTSIDE | UNCERTAIN
    reason: str | None  # insufficient_accuracy | near_boundary | None


def classify_position(*, inside: bool, distance_to_boundary_m: float, accuracy_m: float, threshold_m: float) -> PositionResult:
    """One GPS fix is never proof: a poor fix, or one nearer the edge than its own error, is 'uncertain'.

    Callers must not disqualify anyone on UNCERTAIN (spec: no penalties from a single inaccurate reading).
    """
    if accuracy_m > threshold_m:
        return PositionResult("UNCERTAIN", "insufficient_accuracy")
    if distance_to_boundary_m < accuracy_m:
        return PositionResult("UNCERTAIN", "near_boundary")
    return PositionResult("INSIDE" if inside else "OUTSIDE", None)
