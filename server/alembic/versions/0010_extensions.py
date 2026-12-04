"""Adressen je Projekt, Mängel, Textbausteine, Fotos an Kabeln, Trommeln, Prüflisten, Push, Einstellungen, Zwei-Faktor, Unterschriften

Revision ID: 0010
Revises: 0009
"""
import sqlalchemy as sa
from alembic import op

from wtserver.models import (AppSetting, Attachment, CableTest, Defect, DiaryConfig, DiaryReport, Drum, DrumPull,
                             Project, PushSubscription, Snippet, User)

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

TABLES = (AppSetting, Defect, Snippet, Attachment, Drum, DrumPull, CableTest, PushSubscription)
COLUMNS = {User: ("totp_secret", "totp_enabled", "totp_recovery", "totp_last"),
           Project: ("site_address", "hotel_name", "hotel_address"),
           DiaryConfig: ("weather_place", "reminder", "skipped_days"), DiaryReport: ("signatures",)}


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
