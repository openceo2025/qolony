"""keep erased chalk (who erased it and when) instead of deleting the row

Revision ID: 0018_add_colony_policy_erase
Revises: 0017_add_task_estimate_changes
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "0018_add_colony_policy_erase"
down_revision = "0017_add_task_estimate_changes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # チョークの消しゴム（2026-12-15 社長指摘）。消した線や字は行を消さず「消した印」を付け、誰がいつ消したかを残す。
    # SQLiteでは既存テーブルへの名前付きFK追加ができないため、列だけ足す（0014 と同じ）。
    # 参照整合はアプリ側（消した操作の利用者IDだけを書く）で担保する。
    op.add_column("ColonyPolicies", sa.Column("ErasedAt", sa.DateTime(timezone=False), nullable=True))
    op.add_column("ColonyPolicies", sa.Column("ErasedByUserId", sa.String(length=36), nullable=True))


def downgrade() -> None:
    op.drop_column("ColonyPolicies", "ErasedByUserId")
    op.drop_column("ColonyPolicies", "ErasedAt")
