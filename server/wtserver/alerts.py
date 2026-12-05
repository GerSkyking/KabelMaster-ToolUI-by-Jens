"""Administratoren benachrichtigen, wenn mit den Sicherungen etwas nicht stimmt - je Anlass nur einmal."""
from __future__ import annotations

import json
import logging
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import backup_target, push, store
from wtserver.config import Settings
from wtserver.models import User

log = logging.getLogger("wtserver.alerts")
KEY = "alerts"  # merkt sich je Anlass, wofür schon benachrichtigt wurde
FAILURE_KEY = "backup_failure"


def restore_test_result(settings: Settings) -> dict[str, Any] | None:
    """Ergebnis des letzten Wiederherstellungstests (schreibt der Test-Container nach DATA_DIR/restoretest)."""
    try:
        result = json.loads((settings.data_dir / "restoretest" / "result.json").read_text(encoding="utf-8"))
        return result if isinstance(result, dict) else None
    except (OSError, ValueError):
        return None


def _notify_once(db: Session, settings: Settings, cause: str, marker: str, title: str, body: str) -> bool:
    seen = dict(store.get(db, KEY) or {})
    if seen.get(cause) == marker:
        return False
    seen[cause] = marker
    store.put(db, KEY, seen)
    db.commit()
    admins = list(db.scalars(select(User.id).where(User.role == "admin", User.is_active.is_(True))))
    push.send(db, settings, admins, title, body, "/admin")
    db.commit()
    return True


def backup_failed(session_factory, settings: Settings, message: str) -> None:
    """Aus dem Zeitplan: Fehlschlag merken (Anzeige im Systemstatus) und einmal am Tag melden."""
    try:
        with session_factory() as db:
            today = date.today().isoformat()
            store.put(db, FAILURE_KEY, {"day": today, "message": message[:300]})
            db.commit()
            _notify_once(db, settings, "backup", today, "Sicherung fehlgeschlagen", message[:200])
    except Exception:  # noqa: BLE001 - z. B. Datenbank nicht erreichbar
        log.exception("Warnung zur Sicherung konnte nicht gesendet werden")


def check(db: Session, settings: Settings) -> None:
    status = store.get(db, backup_target.STATUS_KEY)
    if status and not status.get("ok"):
        _notify_once(db, settings, "target", status.get("at", ""), "Sicherung nicht am zweiten Ziel",
                     status.get("message", ""))
    result = restore_test_result(settings)
    if result and not result.get("ok"):
        text = result.get("error") or "; ".join(result.get("differences", [])[:3])
        _notify_once(db, settings, "restore", str(result.get("checked_at")), "Wiederherstellungstest fehlgeschlagen",
                     text[:200])
