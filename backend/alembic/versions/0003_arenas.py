"""arenas and zone stages (PostGIS geography polygons)

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-27
"""
from alembic import op
import geoalchemy2
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "game_arenas",
        sa.Column("id", sa.Uuid(), nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("room_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("boundary", geoalchemy2.Geography(geometry_type="POLYGON", srid=4326, spatial_index=False), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id", name="pk_game_arenas"),
        sa.ForeignKeyConstraint(["room_id"], ["game_rooms.id"], name="fk_game_arenas_room_id_game_rooms", ondelete="CASCADE"),
        sa.UniqueConstraint("room_id", name="uq_game_arenas_room_id"),
    )
    op.create_index("idx_game_arenas_boundary", "game_arenas", ["boundary"], postgresql_using="gist")

    op.create_table(
        "arena_zone_stages",
        sa.Column("id", sa.Uuid(), nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("arena_id", sa.Uuid(), nullable=False),
        sa.Column("stage_number", sa.Integer(), nullable=False),
        sa.Column("boundary", geoalchemy2.Geography(geometry_type="POLYGON", srid=4326, spatial_index=False), nullable=False),
        sa.Column("activation_offset_seconds", sa.Integer(), nullable=False),
        sa.Column("warning_seconds", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id", name="pk_arena_zone_stages"),
        sa.ForeignKeyConstraint(["arena_id"], ["game_arenas.id"], name="fk_arena_zone_stages_arena_id_game_arenas", ondelete="CASCADE"),
        sa.UniqueConstraint("arena_id", "stage_number", name="uq_arena_zone_stages_arena_id_stage_number"),
        sa.CheckConstraint("stage_number >= 2", name="ck_arena_zone_stages_stage_number_min"),
        sa.CheckConstraint("activation_offset_seconds > 0", name="ck_arena_zone_stages_activation_positive"),
        sa.CheckConstraint("warning_seconds > 0", name="ck_arena_zone_stages_warning_positive"),
    )
    op.create_index("ix_arena_zone_stages_arena_id", "arena_zone_stages", ["arena_id"])
    op.create_index("idx_arena_zone_stages_boundary", "arena_zone_stages", ["boundary"], postgresql_using="gist")


def downgrade() -> None:
    op.drop_table("arena_zone_stages")
    op.drop_table("game_arenas")
