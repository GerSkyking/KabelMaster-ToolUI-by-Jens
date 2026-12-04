"""Bautagebuch: Stammdaten je Projekt, Berichte und Fotos

Revision ID: 0009
Revises: 0008
"""
from alembic import op

from wtserver.models import DiaryConfig, DiaryPhoto, DiaryReport

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

TABLES = (DiaryConfig, DiaryReport, DiaryPhoto)


def upgrade() -> None:
    # fruehere Revisionen legen Tabellen aus den Modellen an: auf neuen Datenbanken kann es sie schon geben
    for model in TABLES:
        model.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    for model in reversed(TABLES):
        model.__table__.drop(op.get_bind(), checkfirst=True)
