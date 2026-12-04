"""Einstellungen in der Datenbank (AppSetting) und Verschlüsselung gespeicherter Geheimnisse mit dem SECRET_KEY."""
from __future__ import annotations

import base64
import hashlib
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from wtserver.config import Settings
from wtserver.models import AppSetting


def get(db: Session, key: str, default: Any = None) -> Any:
    row = db.get(AppSetting, key)
    return default if row is None else row.value


def put(db: Session, key: str, value: Any) -> None:
    row = db.get(AppSetting, key)
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value
    db.flush()


def _fernet(settings: Settings) -> Fernet:
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"wt-store:" + settings.secret_key.encode()).digest()))


def encrypt(settings: Settings, plain: str) -> str:
    return _fernet(settings).encrypt(plain.encode()).decode() if plain else ""


def decrypt(settings: Settings, token: str) -> str:
    """Leer, wenn nichts gespeichert ist oder der SECRET_KEY inzwischen ein anderer ist."""
    if not token:
        return ""
    try:
        return _fernet(settings).decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return ""
