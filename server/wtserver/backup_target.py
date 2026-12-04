"""Zweites Ziel für Sicherungen: ein Ordner (z. B. eingebundenes NAS) oder WebDAV (z. B. Nextcloud)."""
from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from sqlalchemy.orm import Session

from wtserver import store
from wtserver.config import Settings
from wtserver.models import utcnow

log = logging.getLogger("wtserver.backup")
KEY, STATUS_KEY = "backup_target", "backup_target_status"
TIMEOUT = httpx.Timeout(180, connect=15)
DEFAULT = {"type": "off", "path": "", "url": "", "username": "", "password": ""}


class TargetError(RuntimeError):
    pass


def config(db: Session) -> dict[str, str]:
    return {**DEFAULT, **(store.get(db, KEY) or {})}


def public(db: Session) -> dict[str, Any]:
    """Für die Oberfläche: ohne Passwort, mit dem Ergebnis der letzten Übertragung."""
    cfg = config(db)
    return {**{k: cfg[k] for k in ("type", "path", "url", "username")}, "has_password": bool(cfg["password"]),
            "status": store.get(db, STATUS_KEY)}


def _client(settings: Settings, cfg: dict[str, str]) -> httpx.Client:
    password = store.decrypt(settings, cfg["password"])
    auth = (cfg["username"], password) if cfg["username"] else None
    return httpx.Client(auth=auth, timeout=TIMEOUT)


def _url(cfg: dict[str, str], name: str) -> str:
    return f"{cfg['url'].rstrip('/')}/{quote(name)}"


def _check(response: httpx.Response, ok: tuple[int, ...]) -> None:
    if response.status_code in (401, 403):
        raise TargetError("Anmeldung abgelehnt (Benutzername oder App-Passwort prüfen).")
    if response.status_code not in ok:
        raise TargetError(f"Der Server antwortet mit Fehler {response.status_code}.")


def send(settings: Settings, cfg: dict[str, str], file: Path) -> None:
    try:
        if cfg["type"] == "folder":
            folder = Path(cfg["path"])
            if not folder.is_dir():
                raise TargetError(f"Ordner {cfg['path']} gibt es nicht (in Docker muss er eingebunden sein).")
            part = folder / f".{file.name}.part"
            shutil.copyfile(file, part)
            part.replace(folder / file.name)
        elif cfg["type"] == "webdav":
            with _client(settings, cfg) as client:
                made = client.request("MKCOL", cfg["url"].rstrip("/") + "/")
                _check(made, (201, 301, 405))  # 405: gibt es schon
                with file.open("rb") as handle:
                    sent = client.put(_url(cfg, file.name), content=handle,
                                      headers={"Content-Length": str(file.stat().st_size)})
                _check(sent, (200, 201, 204))
    except TargetError:
        raise
    except (OSError, httpx.HTTPError, httpx.InvalidURL) as exc:
        raise TargetError(f"Übertragung fehlgeschlagen: {exc}"[:300]) from exc


def remove(settings: Settings, cfg: dict[str, str], name: str) -> None:
    try:
        if cfg["type"] == "folder":
            (Path(cfg["path"]) / name).unlink(missing_ok=True)
        elif cfg["type"] == "webdav":
            with _client(settings, cfg) as client:
                client.delete(_url(cfg, name))
    except (OSError, httpx.HTTPError, httpx.InvalidURL):
        log.warning("Alte Sicherung am zweiten Ziel nicht entfernt: %s", name)


def copy(db: Session, settings: Settings, file: Path) -> dict[str, Any] | None:
    """Sicherung zum zweiten Ziel übertragen und das Ergebnis merken. Fehler brechen die Sicherung nicht ab."""
    cfg = config(db)
    if cfg["type"] == "off":
        return None
    status = {"ok": True, "at": utcnow().isoformat(), "file": file.name, "message": "Übertragen."}
    try:
        send(settings, cfg, file)
    except TargetError as exc:
        status.update(ok=False, message=str(exc))
        log.error("Zweites Sicherungsziel: %s", exc)
    store.put(db, STATUS_KEY, status)
    db.commit()
    return status
