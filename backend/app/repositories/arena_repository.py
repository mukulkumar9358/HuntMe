"""PostGIS access for arenas. Geometry work is done in SQL on ``geography`` so distances/areas are in metres."""

import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.arena_rules import Metrics, Ring, to_geojson

_GEOM = "ST_SetSRID(ST_GeomFromGeoJSON(:gj), 4326)"


@dataclass(frozen=True)
class Inspection:
    is_valid: bool
    reason: str | None
    metrics: Metrics | None  # only when valid


@dataclass(frozen=True)
class StoredArena:
    id: uuid.UUID
    name: str
    boundary: dict[str, Any]
    updated_at: datetime


@dataclass(frozen=True)
class StoredStage:
    stage_number: int
    boundary: dict[str, Any]
    activation_offset_seconds: int
    warning_seconds: int


def _gj(ring: Ring) -> str:
    return json.dumps(to_geojson(ring))


class ArenaRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def inspect(self, ring: Ring) -> Inspection:
        sql = text(f"""
            WITH g AS (SELECT {_GEOM} AS geom)
            SELECT ST_IsValid(geom) AS is_valid,
                   ST_IsValidReason(geom) AS reason,
                   CASE WHEN ST_IsValid(geom) THEN ST_Area(geom::geography) END AS area_m2,
                   CASE WHEN ST_IsValid(geom) THEN ST_Perimeter(geom::geography) END AS perimeter_m,
                   CASE WHEN ST_IsValid(geom) THEN ST_Distance(
                        ST_SetSRID(ST_MakePoint(ST_XMin(geom), (ST_YMin(geom) + ST_YMax(geom)) / 2), 4326)::geography,
                        ST_SetSRID(ST_MakePoint(ST_XMax(geom), (ST_YMin(geom) + ST_YMax(geom)) / 2), 4326)::geography) END AS width_m,
                   CASE WHEN ST_IsValid(geom) THEN ST_Distance(
                        ST_SetSRID(ST_MakePoint((ST_XMin(geom) + ST_XMax(geom)) / 2, ST_YMin(geom)), 4326)::geography,
                        ST_SetSRID(ST_MakePoint((ST_XMin(geom) + ST_XMax(geom)) / 2, ST_YMax(geom)), 4326)::geography) END AS height_m,
                   ST_Y(ST_Centroid(geom)) AS clat,
                   ST_X(ST_Centroid(geom)) AS clng
            FROM g
        """)
        row = (await self.session.execute(sql, {"gj": _gj(ring)})).one()
        if not row.is_valid:
            return Inspection(False, row.reason, None)
        return Inspection(
            True, None,
            Metrics(
                area_m2=float(row.area_m2), perimeter_m=float(row.perimeter_m), width_m=float(row.width_m),
                height_m=float(row.height_m), centroid_lat=float(row.clat), centroid_lng=float(row.clng),
                vertices=len(ring) - 1,
            ),
        )

    async def covers(self, outer: Ring, inner: Ring, tolerance_m: float = 1.0) -> bool:
        """Is ``inner`` inside ``outer``, allowing ``tolerance_m`` of slack?

        PostGIS ``ST_Covers`` on geography is false for a polygon against itself (great-circle edges vs.
        floating point), so a zone sharing an edge with its parent would be wrongly rejected. One metre of
        slack fixes that and is far below GPS accuracy, so it can't meaningfully shift a boundary.
        """
        sql = text("""
            SELECT ST_Covers(
                ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON(:outer), 4326)::geography, CAST(:tol AS double precision)),
                ST_SetSRID(ST_GeomFromGeoJSON(:inner), 4326)::geography)
        """)
        params = {"outer": _gj(outer), "inner": _gj(inner), "tol": tolerance_m}
        return bool((await self.session.execute(sql, params)).scalar_one())

    async def replace(
        self, room_id: uuid.UUID, name: str, ring: Ring, stages: list[tuple[int, Ring, int, int]]
    ) -> None:
        """Swap the room's arena (and its zone stages) in the caller's transaction."""
        await self.session.execute(text("DELETE FROM game_arenas WHERE room_id = :rid"), {"rid": room_id})
        arena_id = uuid.uuid4()
        await self.session.execute(
            text(f"INSERT INTO game_arenas (id, room_id, name, boundary) VALUES (:id, :rid, :name, {_GEOM}::geography)"),
            {"id": arena_id, "rid": room_id, "name": name, "gj": _gj(ring)},
        )
        for number, stage_ring, offset, warning in stages:
            await self.session.execute(
                text(f"""INSERT INTO arena_zone_stages
                         (id, arena_id, stage_number, boundary, activation_offset_seconds, warning_seconds)
                         VALUES (:id, :aid, :n, {_GEOM}::geography, :offset, :warning)"""),
                {"id": uuid.uuid4(), "aid": arena_id, "n": number, "gj": _gj(stage_ring), "offset": offset, "warning": warning},
            )

    async def get(self, room_id: uuid.UUID) -> tuple[StoredArena, list[StoredStage]] | None:
        row = (await self.session.execute(
            text("SELECT id, name, ST_AsGeoJSON(boundary::geometry, 6) AS gj, updated_at FROM game_arenas WHERE room_id = :rid"),
            {"rid": room_id},
        )).first()
        if row is None:
            return None
        stage_rows = (await self.session.execute(
            text("""SELECT stage_number, ST_AsGeoJSON(boundary::geometry, 6) AS gj, activation_offset_seconds, warning_seconds
                    FROM arena_zone_stages WHERE arena_id = :aid ORDER BY stage_number"""),
            {"aid": row.id},
        )).all()
        return (
            StoredArena(row.id, row.name, json.loads(row.gj), row.updated_at),
            [StoredStage(r.stage_number, json.loads(r.gj), r.activation_offset_seconds, r.warning_seconds) for r in stage_rows],
        )

    async def summary(self, room_id: uuid.UUID) -> dict[str, Any] | None:
        row = (await self.session.execute(
            text("""SELECT a.name, ST_Area(a.boundary) AS area_m2,
                           (SELECT count(*) FROM arena_zone_stages z WHERE z.arena_id = a.id) AS zones
                    FROM game_arenas a WHERE a.room_id = :rid"""),
            {"rid": room_id},
        )).first()
        return None if row is None else {"name": row.name, "area_m2": round(float(row.area_m2)), "zone_count": int(row.zones)}

    async def position_vs_arena(self, room_id: uuid.UUID, lat: float, lng: float) -> tuple[bool, float] | None:
        """(is the point inside, metres from the point to the boundary line) or None if the room has no arena."""
        row = (await self.session.execute(
            text("""
                WITH p AS (SELECT ST_SetSRID(ST_MakePoint(:lng, :lat), 4326)::geography AS pt)
                SELECT ST_Covers(a.boundary, p.pt) AS inside,
                       ST_Distance(ST_Boundary(a.boundary::geometry)::geography, p.pt) AS d
                FROM game_arenas a, p WHERE a.room_id = :rid
            """),
            {"rid": room_id, "lat": lat, "lng": lng},
        )).first()
        return None if row is None else (bool(row.inside), float(row.d))
