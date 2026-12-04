"""Paketverzeichnis: welche Reiter es gibt, in welcher Version und wie weit sie ohne Server funktionieren.

Jeder Reiter ist ein eigenes Paket (eigener, nachgeladener JavaScript-Baustein der Web-App). Die App zeigt dieses
Verzeichnis unter „Pakete“ an, vergleicht es mit dem lokal installierten Stand und aktualisiert Pakete im Hintergrund.
Offline-Stufen:

* ``full``    – rechnet komplett im Gerät (Daten liegen in IndexedDB), auch der Export.
* ``preview`` – Vorschau rechnet im Gerät, Export als Excel/PDF braucht den Server (CSV geht auch offline).
* ``server``  – rechnet auf dem Server (Verbindung nötig).
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path

PACKAGE_SCHEMA = 1


@dataclass(frozen=True)
class Package:
    id: str
    title: str
    description: str
    version: str
    offline: str  # full | preview | server
    light: bool = True  # in der abgespeckten Ausgabe enthalten


PACKAGES: tuple[Package, ...] = (
    Package("cable", "Kabelzug", "Kabel eintragen, Fortschritt und Prognose – komplett offline.", "1.0.0", "full"),
    Package("search", "Einzelsuche", "Liste durchsuchen; „Exakter Treffer“, Res/ResMS-Trennung. Vorschau sowie Excel/PDF im Gerät.", "1.3.0", "full"),
    Package("batch", "Stapelsuche", "Mehrere Begriffe auf einmal, Treffer je Begriff. Vorschau sowie Excel/PDF (ZIP) im Gerät.", "1.3.0", "full"),
    Package("highlight", "Farbmarkierung", "Treffer farbig markieren; Vorschau sowie Excel/PDF im Gerät.", "1.1.0", "full"),
    Package("kmk", "KMK", "Etiketten, Raster-Excel, Kontrollliste und PDF im Gerät; bis zu 4 gleiche Etiketten, danach Warnung. Das Abhaken „beschriftet“ trägt das Datum lokal ein und gleicht später ab.", "1.4.0", "full"),
    Package("cabinet", "Schrank-Erkennung", "Schränke erkennen, ansehen und als Einzel- oder Sammeldatei (Excel/PDF) im Gerät exportieren.", "1.1.0", "full"),
    Package("translate", "Übersetzer", "Werte aus einer zweiten Tabelle eintragen. Ohne Verbindung mit Listen des Projekts einer .xlsx/.ods/.csv-Datei von diesem Gerät oder einer früher online gewählten Server-Datei als Quelle.", "1.3.0", "full", light=False),
    Package("overview", "Übersicht", "Fortschritt je Querschnitt, Prognose (auch in die Liste schreiben), Excel und Tagesbericht im Gerät.", "1.1.0", "full"),
)

def build_id(static_dir: Path | None) -> str:
    """Kennung der ausgelieferten Web-App (ändert sich mit jedem neuen Build)."""
    if static_dir is None:
        return "dev"
    index = static_dir / "index.html"
    if not index.is_file():
        return "dev"
    return hashlib.sha256(index.read_bytes()).hexdigest()[:12]


def manifest(edition: str, static_dir: Path | None) -> dict:
    items = [p for p in PACKAGES if edition != "light" or p.light]
    return {
        "schema": PACKAGE_SCHEMA,
        "build": build_id(static_dir),
        "edition": edition,
        "packages": [
            {"id": p.id, "title": p.title, "description": p.description, "version": p.version, "offline": p.offline}
            for p in items
        ],
    }
