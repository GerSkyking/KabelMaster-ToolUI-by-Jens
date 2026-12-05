"""Ausgabe-Variante (voll / abgespeckt) und Paketverzeichnis. Beides ist ohne Anmeldung lesbar (enthält keine Daten)."""
from __future__ import annotations

from fastapi import APIRouter

from wtserver import packages
from wtserver.config import get_settings

router = APIRouter(prefix="/api", tags=["edition"])

# Funktionen der Web-App; die abgespeckte Ausgabe lässt Planung/Verwaltung weg und behält Listen + Werkzeuge.
FEATURES_FULL = ["projects", "tools", "shop", "board", "schedule", "worklog", "templates", "backups", "admin", "share",
                 "defects", "cables", "today", "protocols"]
FEATURES_LIGHT = ["projects", "tools", "templates", "share"]


def current_edition() -> str:
    return "light" if get_settings().edition.strip().lower() == "light" else "full"


def features(edition: str | None = None) -> list[str]:
    return FEATURES_LIGHT if (edition or current_edition()) == "light" else FEATURES_FULL


@router.get("/edition")
def edition() -> dict:
    ed = current_edition()
    return {"edition": ed, "features": features(ed)}


@router.get("/packages/manifest")
def package_manifest() -> dict:
    return packages.manifest(current_edition(), get_settings().static_dir)
