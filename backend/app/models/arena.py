import uuid
from datetime import datetime

from geoalchemy2 import Geography
from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.infrastructure.database import Base


class GameArena(Base):
    """The playing area for a room: one WGS84 polygon stored as PostGIS geography (distances in metres)."""

    __tablename__ = "game_arenas"
    __table_args__ = (Index("idx_game_arenas_boundary", "boundary", postgresql_using="gist"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    room_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("game_rooms.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    boundary = mapped_column(Geography(geometry_type="POLYGON", srid=4326, spatial_index=False), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ArenaZoneStage(Base):
    """A host-approved safe subzone. Stage 1 is the arena itself, so subzones are numbered from 2."""

    __tablename__ = "arena_zone_stages"
    __table_args__ = (
        UniqueConstraint("arena_id", "stage_number", name="uq_arena_zone_stages_arena_id_stage_number"),
        CheckConstraint("stage_number >= 2", name="stage_number_min"),
        CheckConstraint("activation_offset_seconds > 0", name="activation_positive"),
        CheckConstraint("warning_seconds > 0", name="warning_positive"),
        Index("idx_arena_zone_stages_boundary", "boundary", postgresql_using="gist"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    arena_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("game_arenas.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage_number: Mapped[int] = mapped_column(Integer, nullable=False)
    boundary = mapped_column(Geography(geometry_type="POLYGON", srid=4326, spatial_index=False), nullable=False)
    # Seconds after the HUNTING phase begins.
    activation_offset_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    warning_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
