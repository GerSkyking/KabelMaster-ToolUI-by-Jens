"""Hochgeladene Fotos prüfen und neu kodieren: nur echte Bilder, richtig gedreht, ohne Ortsangaben, handlich klein."""
from __future__ import annotations

import io
import secrets
from pathlib import Path

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps

MAX_PHOTO_MB = 12
MAX_PHOTO_EDGE = 1600


def store(file: UploadFile, folder: Path) -> str:
    """Speichert das Foto als JPEG unter zufälligem Namen und liefert diesen."""
    content = file.file.read(MAX_PHOTO_MB * 1024 * 1024 + 1)
    if len(content) > MAX_PHOTO_MB * 1024 * 1024:
        raise HTTPException(413, f"Foto größer als {MAX_PHOTO_MB} MB.")
    try:
        with Image.open(io.BytesIO(content), formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > 60_000_000:
                raise ValueError("zu viele Pixel")
            picture = ImageOps.exif_transpose(image).convert("RGB")
        picture.thumbnail((MAX_PHOTO_EDGE, MAX_PHOTO_EDGE))
    except Exception:  # noqa: BLE001 - jede Art kaputter oder fremder Datei
        raise HTTPException(422, "Das Foto konnte nicht gelesen werden (JPG, PNG oder WebP).") from None
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{secrets.token_hex(8)}.jpg"
    picture.save(folder / name, "JPEG", quality=82)
    return name
