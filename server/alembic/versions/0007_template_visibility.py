"""Vorlagen: Sichtbarkeit "nur fuer mich" / "fuer alle" (vorhandene bleiben fuer alle sichtbar)

Revision ID: 0007
Revises: 0006
"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 0002 legt Tabellen aus den Modellen an: auf neuen Datenbanken gibt es die Spalte dann schon
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("templates")}
    if "shared" not in columns:
        op.add_column("templates", sa.Column("shared", sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade() -> None:
    with op.batch_alter_table("templates") as batch:
        batch.drop_column("shared")
