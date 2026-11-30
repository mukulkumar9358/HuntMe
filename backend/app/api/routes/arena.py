import uuid

from fastapi import APIRouter, Depends
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.dependencies import (
    check_rate_limit, get_current_user, get_db, get_redis, get_settings_dep, require_csrf,
)
from app.infrastructure.realtime import notify_room_changed
from app.models.user import User
from app.schemas.arena import ArenaIn, ArenaOut, PositionIn, PositionOut, ValidationOut
from app.services.arena_service import ArenaService

router = APIRouter(prefix="/rooms/{room_id}/arena", tags=["arena"])


async def _limit(redis: Redis, scope: str, user: User, settings: Settings, attempts: int) -> None:
    await check_rate_limit(redis, scope, str(user.id), attempts, settings.room_rate_limit_window_seconds)


@router.put("", response_model=ArenaOut, dependencies=[Depends(require_csrf)])
async def save_arena(
    room_id: uuid.UUID, body: ArenaIn,
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis), settings: Settings = Depends(get_settings_dep),
) -> ArenaOut:
    await _limit(redis, "arena_save", user, settings, 30)
    arena = await ArenaService(session, settings).save(user, room_id, body)
    await notify_room_changed(redis, room_id)
    return arena


@router.get("", response_model=ArenaOut)
async def get_arena(
    room_id: uuid.UUID,
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> ArenaOut:
    return await ArenaService(session, settings).get(user, room_id)


@router.post("/validate", response_model=ValidationOut, dependencies=[Depends(require_csrf)])
async def validate_arena(
    room_id: uuid.UUID, body: ArenaIn,
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis), settings: Settings = Depends(get_settings_dep),
) -> ValidationOut:
    """Dry run used for live feedback while drawing. Nothing is saved."""
    await _limit(redis, "arena_validate", user, settings, 60)
    return await ArenaService(session, settings).validate(user, room_id, body)


@router.post("/check-position", response_model=PositionOut, dependencies=[Depends(require_csrf)])
async def check_position(
    room_id: uuid.UUID, body: PositionIn,
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis), settings: Settings = Depends(get_settings_dep),
) -> PositionOut:
    """Compare the caller's own GPS reading with the arena. Not stored, and says nothing about anyone else."""
    await _limit(redis, "arena_position", user, settings, 30)
    return await ArenaService(session, settings).check_position(user, room_id, body)
