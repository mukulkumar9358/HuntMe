import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.core import game_rules as rules


class ZoneStageIn(BaseModel):
    boundary: dict[str, Any]
    activation_offset_seconds: int = Field(ge=1, le=86_400)
    warning_seconds: int = Field(default=rules.WARNING_DEFAULT, ge=1, le=3600)


class ArenaIn(BaseModel):
    name: str | None = Field(default=None, max_length=rules.ARENA_NAME_MAX)
    boundary: dict[str, Any]
    zone_stages: list[ZoneStageIn] = Field(default_factory=list, max_length=20)


class IssueOut(BaseModel):
    code: str
    message: str
    stage: int | None = None


class MetricsOut(BaseModel):
    area_m2: float
    perimeter_m: float
    width_m: float
    height_m: float
    centroid_lat: float
    centroid_lng: float
    vertices: int


class ValidationOut(BaseModel):
    valid: bool
    issues: list[IssueOut]
    arena: MetricsOut | None = None
    zone_stages: list[MetricsOut | None] = Field(default_factory=list)


class ZoneStageOut(BaseModel):
    stage_number: int
    boundary: dict[str, Any]
    activation_offset_seconds: int
    warning_seconds: int
    metrics: MetricsOut | None = None


class ArenaOut(BaseModel):
    id: uuid.UUID
    name: str
    boundary: dict[str, Any]
    metrics: MetricsOut | None
    zone_stages: list[ZoneStageOut]
    updated_at: datetime


class PositionIn(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy: float = Field(ge=0, le=100_000, description="Reported GPS accuracy radius in metres")


class PositionOut(BaseModel):
    state: Literal["INSIDE", "OUTSIDE", "UNCERTAIN"]
    reason: Literal["insufficient_accuracy", "near_boundary"] | None
    accuracy_m: float
    accuracy_ok: bool
    distance_to_boundary_m: int | None = None  # the caller's own position only, rounded to 5 m


class ArenaSummaryOut(BaseModel):
    name: str
    area_m2: int
    zone_count: int
