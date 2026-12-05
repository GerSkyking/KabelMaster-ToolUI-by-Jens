"""Restenden und Meterzahlen, Mängelfotos, Protokolle, abgeschlossene Projekte, Geräteliste, Favoriten

Revision ID: 0011
Revises: 0010
"""
import sqlalchemy as sa
from alembic import op

from wtserver.models import (Defect, Drum, DrumPull, Favorite, Project, ProtocolRecord, ProtocolTemplate, User,
                             UserSession)

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

TABLES = (UserSession, Favorite, ProtocolTemplate, ProtocolRecord)
COLUMNS = {User: ("sessions_valid_from",), Project: ("archived",), Defect: ("uid",), Drum: ("kind", "start_mark"),
           DrumPull: ("start_mark", "end_mark", "from_cable")}


def upgrade() -> None:
    # fruehere Revisionen legen Tabellen aus den Modellen an: auf neuen Datenbanken kann es alles schon geben
    for model in TABLES:
        model.__table__.create(op.get_bind(), checkfirst=True)
    inspector = sa.inspect(op.get_bind())
    for model, names in COLUMNS.items():
        present = {c["name"] for c in inspector.get_columns(model.__tablename__)}
        for name in names:
            if name not in present:
                column = model.__table__.columns[name]
                op.add_column(model.__tablename__, sa.Column(name, column.type, nullable=column.nullable,
                                                             server_default=column.server_default and
                                                             column.server_default.arg))


def downgrade() -> None:
    for model, names in COLUMNS.items():
        for name in names:
            op.drop_column(model.__tablename__, name)
    for model in reversed(TABLES):
        model.__table__.drop(op.get_bind(), checkfirst=True)
