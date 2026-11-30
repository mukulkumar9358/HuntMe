"""Arena use-cases: validate, save (host only), read, and check a player's own position against the boundary."""

import uuid
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import AsyncSession

from app.core import game_rules as rules
from app.core.config import Settings
from app.core.errors import AppError
from app.models.room import GameRoom
from app.models.user import User
from app.repositories.arena_repository import ArenaRepository, Inspection
from app.repositories.room_repository import RoomRepository
from app.schemas.arena import (
    ArenaIn, ArenaOut, IssueOut, MetricsOut, PositionIn, PositionOut, ValidationOut, ZoneStageOut,
)
from app.services import arena_rules as ar
from app.services.arena_rules import Issue, Metrics, Ring
from app.services.room_service import room_not_found


def _metrics_out(m: Metrics | None) -> MetricsOut | None:
    if m is None:
        return None
    return MetricsOut(
        area_m2=round(m.area_m2, 1), perimeter_m=round(m.perimeter_m, 1), width_m=round(m.width_m, 1),
        height_m=round(m.height_m, 1), centroid_lat=round(m.centroid_lat, 6), centroid_lng=round(m.centroid_lng, 6),
        vertices=m.vertices,
    )


@dataclass
class Evaluation:
    issues: list[Issue] = field(default_factory=list)
    arena_ring: Ring | None = None
    arena_metrics: Metrics | None = None
    stage_rings: list[Ring | None] = field(default_factory=list)
    stage_metrics: list[Metrics | None] = field(default_factory=list)

    @property
    def valid(self) -> bool:
        return not self.issues


class ArenaService:
    def __init__(self, session: AsyncSession, settings: Settings) -> None:
        self.session = session
        self.settings = settings
        self.rooms = RoomRepository(session)
        self.arenas = ArenaRepository(session)

    # ----------------------------------------------------------------- evaluation
    async def _inspect(self, ring: Ring, stage: int | None, ev: Evaluation) -> Inspection:
        insp = await self.arenas.inspect(ring)
        if not insp.is_valid:
            ev.issues.append(Issue("invalid_shape", ar.friendly_validity_reason(insp.reason), stage))
        return insp

    async def evaluate(self, room: GameRoom, data: ArenaIn) -> Evaluation:
        ev = Evaluation()
        ring, errs = ar.parse_polygon(data.boundary)
        ev.issues += errs
        if ring is not None:
            insp = await self._inspect(ring, None, ev)
            if insp.metrics is not None:
                ev.issues += ar.size_issues(
                    insp.metrics, min_area=rules.ARENA_MIN_AREA_M2, max_area=rules.ARENA_MAX_AREA_M2,
                    min_side=rules.ARENA_MIN_SIDE_M, stage=None,
                )
                ev.arena_ring, ev.arena_metrics = ring, insp.metrics

        stages = data.zone_stages
        if stages and not room.shrinking_zone_enabled:
            ev.issues.append(Issue("zones_disabled", "Safe zones are only available when the shrinking zone is turned on."))
            return ev
        if len(stages) > rules.ZONE_MAX_SUBZONES:
            ev.issues.append(Issue("too_many_zones", f"Use at most {rules.ZONE_MAX_SUBZONES} safe zones."))
            return ev

        previous_ring, previous_metrics = ev.arena_ring, ev.arena_metrics
        for i, st in enumerate(stages):
            n = i + 2
            z_ring, errs = ar.parse_polygon(st.boundary, stage=n)
            ev.issues += errs
            z_metrics: Metrics | None = None
            if z_ring is not None:
                z_insp = await self._inspect(z_ring, n, ev)
                z_metrics = z_insp.metrics
                if z_metrics is not None:
                    ev.issues += ar.size_issues(
                        z_metrics, min_area=rules.ZONE_MIN_AREA_M2, max_area=rules.ARENA_MAX_AREA_M2,
                        min_side=rules.ARENA_MIN_SIDE_M / 2, stage=n,
                    )
                    if previous_ring is not None and previous_metrics is not None:
                        if not await self.arenas.covers(previous_ring, z_ring):
                            where = "the arena" if n == 2 else f"safe zone {n - 2}"
                            ev.issues.append(Issue("zone_outside_previous", f"Safe zone {n - 1} must sit inside {where}.", n))
                        elif z_metrics.area_m2 >= previous_metrics.area_m2:
                            ev.issues.append(Issue("zone_not_smaller", f"Safe zone {n - 1} must be smaller than the one before it.", n))
            ev.stage_rings.append(z_ring if z_metrics is not None else None)
            ev.stage_metrics.append(z_metrics)
            if z_metrics is not None and z_ring is not None:
                previous_ring, previous_metrics = z_ring, z_metrics

        ev.issues += ar.timing_issues(
            [ar.ZoneTiming(s.activation_offset_seconds, s.warning_seconds) for s in stages], room.hunt_duration_seconds
        )
        return ev

    @staticmethod
    def _validation_out(ev: Evaluation) -> ValidationOut:
        return ValidationOut(
            valid=ev.valid,
            issues=[IssueOut(code=i.code, message=i.message, stage=i.stage) for i in ev.issues],
            arena=_metrics_out(ev.arena_metrics),
            zone_stages=[_metrics_out(m) for m in ev.stage_metrics],
        )

    # ------------------------------------------------------------------- host actions
    async def _host_room(self, actor: User, room_id: uuid.UUID, *, lock: bool) -> GameRoom:
        room = await (self.rooms.get_room_for_update(room_id) if lock else self.rooms.get_room(room_id))
        if room is None or await self.rooms.active_member_by_user(room_id, actor.id) is None:
            raise room_not_found()
        if room.host_user_id != actor.id:
            raise AppError(403, "not_host", "Only the host can set the playing area.")
        if room.status != "WAITING":
            raise AppError(409, "room_not_editable", "The area is locked once the game has started.")
        return room

    async def validate(self, actor: User, room_id: uuid.UUID, data: ArenaIn) -> ValidationOut:
        room = await self._host_room(actor, room_id, lock=False)
        return self._validation_out(await self.evaluate(room, data))

    async def save(self, actor: User, room_id: uuid.UUID, data: ArenaIn) -> ArenaOut:
        room = await self._host_room(actor, room_id, lock=True)
        ev = await self.evaluate(room, data)
        if not ev.valid or ev.arena_ring is None:
            raise AppError(
                422, "invalid_arena", "That area can't be used yet.",
                details=[{"code": i.code, "message": i.message, "stage": i.stage} for i in ev.issues],
            )
        stages = [
            (i + 2, ev.stage_rings[i], s.activation_offset_seconds, s.warning_seconds)
            for i, s in enumerate(data.zone_stages)
        ]
        name = (data.name or room.room_name).strip()[: rules.ARENA_NAME_MAX]
        await self.arenas.replace(room.id, name, ev.arena_ring, stages)  # type: ignore[arg-type]
        await self.session.commit()
        return await self._read(room.id)

    # ---------------------------------------------------------------------- reading
    async def _read(self, room_id: uuid.UUID) -> ArenaOut:
        stored = await self.arenas.get(room_id)
        if stored is None:
            raise AppError(404, "arena_not_found", "No playing area has been set yet.")
        arena, stages = stored
        ring, _ = ar.parse_polygon(arena.boundary)
        metrics = (await self.arenas.inspect(ring)).metrics if ring else None
        out_stages = []
        for s in stages:
            s_ring, _ = ar.parse_polygon(s.boundary)
            s_metrics = (await self.arenas.inspect(s_ring)).metrics if s_ring else None
            out_stages.append(ZoneStageOut(
                stage_number=s.stage_number, boundary=s.boundary, activation_offset_seconds=s.activation_offset_seconds,
                warning_seconds=s.warning_seconds, metrics=_metrics_out(s_metrics),
            ))
        return ArenaOut(
            id=arena.id, name=arena.name, boundary=arena.boundary, metrics=_metrics_out(metrics),
            zone_stages=out_stages, updated_at=arena.updated_at,
        )

    async def get(self, user: User, room_id: uuid.UUID) -> ArenaOut:
        if await self.rooms.active_member_by_user(room_id, user.id) is None:
            raise room_not_found()
        return await self._read(room_id)

    # --------------------------------------------------------------- position check
    async def check_position(self, user: User, room_id: uuid.UUID, pos: PositionIn) -> PositionOut:
        """Where is *my own* reading relative to the arena? Never reveals or stores anyone's location."""
        if await self.rooms.active_member_by_user(room_id, user.id) is None:
            raise room_not_found()
        result = await self.arenas.position_vs_arena(room_id, pos.latitude, pos.longitude)
        if result is None:
            raise AppError(404, "arena_not_found", "No playing area has been set yet.")
        inside, distance = result
        threshold = self.settings.gps_accuracy_threshold_m
        verdict = ar.classify_position(
            inside=inside, distance_to_boundary_m=distance, accuracy_m=pos.accuracy, threshold_m=threshold
        )
        return PositionOut(
            state=verdict.state, reason=verdict.reason,  # type: ignore[arg-type]
            accuracy_m=round(pos.accuracy, 1), accuracy_ok=pos.accuracy <= threshold,
            distance_to_boundary_m=int(round(distance / 5.0) * 5),
        )
