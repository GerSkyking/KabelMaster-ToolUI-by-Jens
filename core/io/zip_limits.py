"""Schutz vor ZIP-Bomben: entpackte Größe prüfen, bevor eine hochgeladene Datei gelesen wird."""
from __future__ import annotations

import zipfile

MAX_EXPANDED_BYTES = 600 * 1024 * 1024


class ZipTooLargeError(ValueError):
    pass


def check_zip(source, limit: int = MAX_EXPANDED_BYTES) -> None:
    """``source``: Pfad oder Dateiobjekt. Keine ZIP-Datei: nichts tun (das meldet der eigentliche Leser)."""
    try:
        with zipfile.ZipFile(source) as archive:
            total = sum(info.file_size for info in archive.infolist())
    except (zipfile.BadZipFile, OSError):
        return
    finally:
        if hasattr(source, "seek"):
            source.seek(0)
    if total > limit:
        raise ZipTooLargeError("Die Datei ist entpackt zu groß.")
