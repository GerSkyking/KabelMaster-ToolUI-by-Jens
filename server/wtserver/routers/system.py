"""Systemstatus für Administratoren, angemeldete Geräte und angeheftete Favoriten."""
from __future__ import annotations

import shutil
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from wtserver import alerts, audit, backup_target, store
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import Backup, Dataset, Favorite, Project, User, UserSession, utcnow
from wtserver.scope import member_project_ids
from wtserver.security import current_user, require_admin
from wtserver.version import VERSION

router = APIRouter(prefix="/api", tags=["system"])
UPDATE_KEY = "update_check"


# ---- Systemstatus ----

def _size(folder: Path) -> int:
    return sum(f.stat().st_size for f in folder.rglob("*") if f.is_file()) if folder.is_dir() else 0


@router.get("/admin/system")
def system_status(_: User = Depends(require_admin), db: Session = Depends(get_db),
                  settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    disk = shutil.disk_usage(settings.data_dir)
    last = db.scalar(select(Backup).where(Backup.kind.in_(("auto", "manual"))).order_by(Backup.created_at.desc()).limit(1))
    failure = store.get(db, alerts.FAILURE_KEY)
    if failure and last and last.created_at.date().isoformat() > failure.get("day", ""):
        failure = None  # seither wieder gesichert
    return {
        "version": VERSION, "update": store.get(db, UPDATE_KEY), "update_check": bool(settings.update_check_url),
        "disk": {"total": disk.total, "free": disk.free},
        "sizes": {"projects": _size(settings.projects_dir), "backups": _size(settings.backups_dir)},
        "backup": {"enabled": settings.backup_enabled, "time": settings.backup_time,
                   "last": last and {"at": last.created_at, "kind": last.kind, "size": last.size},
                   "failure": failure, "target": store.get(db, backup_target.STATUS_KEY)},
        "restore_test": alerts.restore_test_result(settings),
    }


def _version(text: str) -> tuple[int, ...]:
    try:
        return tuple(int(x) for x in text.lstrip("v").split("."))
    except ValueError:
        return ()


@router.post("/admin/system/update-check")
def update_check(_: User = Depends(require_admin), db: Session = Depends(get_db),
                 settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    """Fragt (nur auf Knopfdruck) nach der neuesten Veröffentlichung. Es werden keine Daten mitgeschickt."""
    if not settings.update_check_url:
        raise HTTPException(409, "Die Update-Prüfung ist abgeschaltet (UPDATE_CHECK_URL).")
    result: dict[str, Any] = {"checked_at": utcnow().isoformat(), "latest": "", "newer": False, "message": ""}
    try:
        response = httpx.get(settings.update_check_url, timeout=8, headers={"Accept": "application/json"})
        if response.status_code == 200:
            result["latest"] = str(response.json().get("tag_name", "")).lstrip("v")[:30]
            result["newer"] = _version(result["latest"]) > _version(VERSION)
        elif response.status_code == 404:
            result["message"] = "Keine Veröffentlichung sichtbar (privates Repository?)."
        else:
            result["message"] = f"Antwort {response.status_code}."
    except (httpx.HTTPError, ValueError, AttributeError):
        result["message"] = "Nicht erreichbar."
    store.put(db, UPDATE_KEY, result)
    db.commit()
    return result


# ---- Angemeldete Geräte ----

@router.get("/account/sessions")
def list_sessions(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    current = getattr(request.state, "session_id", "")
    rows = db.scalars(select(UserSession).where(UserSession.user_id == user.id).order_by(UserSession.last_seen.desc()))
    return [{"id": s.id, "user_agent": s.user_agent, "ip": s.ip, "created_at": s.created_at, "last_seen": s.last_seen,
             "current": s.id == current} for s in rows]


def _own_login(request: Request) -> None:
    if getattr(request.state, "auth_method", "") != "session":
        raise HTTPException(403, "Geräte lassen sich nur nach Anmeldung in der App abmelden.")


@router.delete("/account/sessions/{session_id}", status_code=204, response_model=None)
def end_session(session_id: str, request: Request, user: User = Depends(current_user),
                db: Session = Depends(get_db)) -> None:
    _own_login(request)
    entry = db.get(UserSession, session_id)
    if entry is None or entry.user_id != user.id:
        raise HTTPException(404, "Gerät nicht gefunden.")
    db.delete(entry)
    audit.record(db, request, "session_ended", user)
    db.commit()


@router.post("/account/sessions/end-others")
def end_other_sessions(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Alle anderen Geräte abmelden - auch solche mit Sitzungen von vor der Geräteliste."""
    _own_login(request)
    current = getattr(request.state, "session_id", "")
    if not current:
        raise HTTPException(409, "Bitte die Seite einmal neu laden und erneut versuchen.")
    db.execute(delete(UserSession).where(UserSession.user_id == user.id, UserSession.id != current))
    db.get(User, user.id).sessions_valid_from = datetime.now().timestamp()
    audit.record(db, request, "sessions_ended", user)
    db.commit()
    return {"ok": True}


# ---- Favoriten ----

@router.get("/favorites")
def list_favorites(user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    """Nur was es noch gibt und der Benutzer sehen darf."""
    allowed = set(member_project_ids(db, user))
    result = []
    for favorite in db.scalars(select(Favorite).where(Favorite.user_id == user.id).order_by(Favorite.id)):
        if favorite.kind == "project":
            project = db.get(Project, favorite.ref_id)
            if project and project.id in allowed:
                result.append({"kind": "project", "id": project.id, "name": project.name, "project": ""})
        else:
            dataset = db.get(Dataset, favorite.ref_id)
            if dataset and dataset.project_id in allowed:
                result.append({"kind": "dataset", "id": dataset.id, "name": dataset.name,
                               "project": db.get(Project, dataset.project_id).name})
    return result


def _favorite(db: Session, user: User, kind: str, ref_id: int) -> Favorite | None:
    if kind not in ("project", "dataset"):
        raise HTTPException(404, "Unbekannte Art.")
    return db.scalar(select(Favorite).where(Favorite.user_id == user.id, Favorite.kind == kind, Favorite.ref_id == ref_id))


@router.put("/favorites/{kind}/{ref_id}")
def add_favorite(kind: str, ref_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    existing = _favorite(db, user, kind, ref_id)
    item = db.get(Project if kind == "project" else Dataset, ref_id)
    project_id = item and (item.id if kind == "project" else item.project_id)
    if item is None or project_id not in member_project_ids(db, user):
        raise HTTPException(404, "Nicht gefunden.")
    if existing is None:
        db.add(Favorite(user_id=user.id, kind=kind, ref_id=ref_id))
        db.commit()
    return {"ok": True}


@router.delete("/favorites/{kind}/{ref_id}")
def remove_favorite(kind: str, ref_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    existing = _favorite(db, user, kind, ref_id)
    if existing is not None:
        db.delete(existing)
        db.commit()
    return {"ok": True}
