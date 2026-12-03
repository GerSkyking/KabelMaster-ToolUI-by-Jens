"""Tagesbericht: wer hat den Eintrag fuer jemand anderen angelegt?

Revision ID: 0008
Revises: 0007
"""
import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # fruehere Revisionen legen Tabellen aus den Modellen an: auf neuen Datenbanken gibt es die Spalte schon
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("work_logs")}
    if "entered_by" not in columns:
        op.add_column("work_logs", sa.Column("entered_by", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("work_logs") as batch:
        batch.drop_column("entered_by")