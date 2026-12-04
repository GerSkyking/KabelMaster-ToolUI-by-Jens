"""Zwei-Faktor-Anmeldung am Benutzer: Code prüfen (auch Wiederherstellungscodes) und zurücksetzen."""
from __future__ import annotations

from wtserver import store, totp
from wtserver.config import Settings
from wtserver.models import User
from wtserver.security import sha256


def check(user: User, code: str, settings: Settings) -> bool:
    """True, wenn der Code gilt. Verbraucht ihn (der Aufrufer speichert)."""
    secret = store.decrypt(settings, user.totp_secret)
    counter = totp.verify(secret, code, user.totp_last or 0) if secret else None
    if counter is not None:
        user.totp_last = counter
        return True
    hashed = sha256(code.strip().lower())
    if hashed in (user.totp_recovery or []):
        user.totp_recovery = [c for c in user.totp_recovery if c != hashed]
        return True
    return False


def reset(user: User) -> None:
    user.totp_enabled, user.totp_secret, user.totp_recovery, user.totp_last = False, "", None, 0
