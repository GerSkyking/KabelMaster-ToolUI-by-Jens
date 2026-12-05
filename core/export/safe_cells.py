"""Eingaben dürfen in erzeugten Excel-Dateien nie als Formel ausgeführt werden."""
from __future__ import annotations


def as_text(sheet) -> None:
    """Alle Zellen mit "="-Text als Text kennzeichnen. Nur für Blätter ohne eigene Formeln verwenden."""
    for row in sheet.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.data_type = "s"
