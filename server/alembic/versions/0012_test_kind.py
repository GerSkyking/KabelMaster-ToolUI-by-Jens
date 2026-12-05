"""Art der Prüfung in der Prüfliste (bisherige Einträge: ISO-Prüfung)

Revision ID: 0012
Revises: 0011
"""
import sqlalchemy as sa
from alembic import op

from wtserver.models import CableTest

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # auf neuen Datenbanken legt eine fruehere Revision die Tabelle schon vollstaendig an
    present = {c["name"] for c in sa.inspect(op.get_bind()).get_columns(CableTest.__tablename__)}
    if "kind" not in present:
        column = CableTest.__table__.columns["kind"]
        op.add_column(CableTest.__tablename__, sa.Column("kind", column.type, nullable=column.nullable,
                                                         server_default=column.server_default.arg))


def downgrade() -> None:
    op.drop_column(CableTest.__tablename__, "kind")
