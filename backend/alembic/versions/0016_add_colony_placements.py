"""add colony placements (where areas and sweets sit on the ground)

Revision ID: 0016_add_colony_placements
Revises: 0015_add_colony_org
Create Date: 2026-11-28
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "0016_add_colony_placements"
down_revision = "0015_add_colony_org"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 巣の外の配置。タスクそのものの列にはせず別表にする（iQUAVIS と同期するタスクの中身と混ぜない）。
    # 既存のタスクには行を作らない。行が無いものは今までどおり自動で並べる。
    op.create_table(
        "ColonyPlacements",
        sa.Column(
            "TaskId",
            sa.String(length=36),
            sa.ForeignKey("Tasks.Id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("X", sa.Float(), nullable=False),
        sa.Column("Y", sa.Float(), nullable=False),
        sa.Column("W", sa.Float(), nullable=True),
        sa.Column("H", sa.Float(), nullable=True),
        sa.Column(
            "UpdatedByUserId",
            sa.String(length=36),
            sa.ForeignKey("Users.Id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("UpdateDate", sa.DateTime(timezone=False), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("ColonyPlacements")
