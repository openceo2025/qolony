"""add task estimate changes (who changed an estimate, when, from what to what)

Revision ID: 0017_add_task_estimate_changes
Revises: 0016_add_colony_placements
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "0017_add_task_estimate_changes"
down_revision = "0016_add_colony_placements"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 見積を直したときの記録（2026-12-15 社長決定「置いた人が付け、本人も直せる。直したら記録に残す」）。
    # 付け足すだけの表。既存のタスクや見積には触らない。
    op.create_table(
        "TaskEstimateChanges",
        sa.Column("Id", sa.String(length=36), primary_key=True),
        sa.Column(
            "TaskId",
            sa.String(length=36),
            sa.ForeignKey("Tasks.Id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "ChangedByUserId",
            sa.String(length=36),
            sa.ForeignKey("Users.Id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("ChangedAt", sa.DateTime(timezone=False), nullable=False, server_default=sa.func.now()),
        sa.Column("OldMinutes", sa.Integer(), nullable=False),
        sa.Column("NewMinutes", sa.Integer(), nullable=False),
        sa.Column("Source", sa.String(length=32), nullable=False, server_default="edit"),
    )
    op.create_index("ix_TaskEstimateChanges_TaskId", "TaskEstimateChanges", ["TaskId"])


def downgrade() -> None:
    op.drop_index("ix_TaskEstimateChanges_TaskId", table_name="TaskEstimateChanges")
    op.drop_table("TaskEstimateChanges")
