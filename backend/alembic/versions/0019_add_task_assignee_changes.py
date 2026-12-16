"""add task assignee changes (who moved a task to whom, and how much actual went with it)

Revision ID: 0019_add_task_assignee_changes
Revises: 0018_add_colony_policy_erase
Create Date: 2026-12-16
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "0019_add_task_assignee_changes"
down_revision = "0018_add_colony_policy_erase"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 巣の外でアリを動かして担当を替えた記録（2026-12-16 社長要望「実績があっても、確かめてから実績ごと付け替える」）。
    # 付け足すだけの表。既存のタスクや実績には触らない。
    op.create_table(
        "TaskAssigneeChanges",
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
        sa.Column(
            "FromUserId",
            sa.String(length=36),
            sa.ForeignKey("Users.Id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "ToUserId",
            sa.String(length=36),
            sa.ForeignKey("Users.Id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("ActualMinutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("Source", sa.String(length=32), nullable=False, server_default="colony_move"),
    )
    op.create_index("ix_TaskAssigneeChanges_TaskId", "TaskAssigneeChanges", ["TaskId"])


def downgrade() -> None:
    op.drop_index("ix_TaskAssigneeChanges_TaskId", table_name="TaskAssigneeChanges")
    op.drop_table("TaskAssigneeChanges")
