"""Mängel je Projekt (Status, Termin, zuständig, Fotos vorher/nachher, Ausgabe als PDF/Excel) und Textbausteine für
wiederkehrende Tätigkeiten."""
from __future__ import annotations

import secrets
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from wtserver import audit, photos, push, reports
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import Attachment, Defect, Project, ProjectMember, Snippet, User, utcnow
from wtserver.scope import member_project_ids, project_names, tzinfo, to_local, valid_day
from wtserver.security import current_user, find_user_by_name, get_project

router = APIRouter(prefix="/api", tags=["defects"])

STATUS = "^(offen|arbeit|erledigt)$"
STATUS_LABEL = {"offen": "Offen", "arbeit": "In Arbeit", "erledigt": "Erledigt"}
PHASES = ("vorher", "nachher")
MAX_PHOTOS_PER_PHASE = 6


class DefectIn(BaseModel):
    project_id: int
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=4000)
    place: str = Field(default="", max_length=200)
    assignee: str = Field(default="", max_length=150)
    due: str = ""


class DefectPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    place: str | None = Field(default=None, max_length=200)
    assignee: str | None = Field(default=None, max_length=150)
    due: str | None = None
    status: str | None = Field(default=None, pattern=STATUS)


def defect_out(d: Defect, names: dict[int, str]) -> dict[str, Any]:
    return {"id": d.id, "project_id": d.project_id, "project": names.get(d.project_id, ""), "title": d.title,
            "description": d.description, "place": d.place, "assignee": d.assignee, "status": d.status, "due": d.due,
            "created_by": d.created_by, "created_at": d.created_at, "updated_by": d.updated_by, "photos": []}


def _photos(db: Session, defects: list[Defect]) -> dict[str, list[Attachment]]:
    uids = [d.uid for d in defects if d.uid]
    found: dict[str, list[Attachment]] = {}
    if uids:
        projects = {d.project_id for d in defects}
        for a in db.scalars(select(Attachment).where(Attachment.kind.in_(PHASES), Attachment.ref.in_(uids),
                                                     Attachment.project_id.in_(projects)).order_by(Attachment.id)):
            found.setdefault(a.ref, []).append(a)
    return found


def _with_photos(db: Session, defects: list[Defect], names: dict[int, str]) -> list[dict[str, Any]]:
    found = _photos(db, defects)
    return [{**defect_out(d, names), "photos": [
        {"id": a.id, "phase": a.kind, "by": a.created_by, "url": f"/api/cables/{a.project_id}/photos/{a.id}"}
        for a in found.get(d.uid, [])]} for d in defects]


def _assignee(db: Session, project_id: int, name: str) -> str:
    """Zuständig kann nur ein Mitglied des Projekts sein."""
    if not name.strip():
        return ""
    user = find_user_by_name(db, name)
    member = user and db.scalar(select(ProjectMember.id).where(ProjectMember.project_id == project_id,
                                                               ProjectMember.user_id == user.id))
    if not user or not (member or user.role == "admin"):
        raise HTTPException(422, "Zuständig kann nur ein Mitglied des Projekts sein.")
    return user.username


def _notify(tasks: BackgroundTasks, db: Session, defect: Defect, actor: User) -> None:
    if not defect.assignee or defect.assignee == actor.username:
        return
    target = find_user_by_name(db, defect.assignee)
    if target:
        project = db.get(Project, defect.project_id)
        tasks.add_task(push.notify, [target.id], f"Mangel für dich – {project.name}", defect.title,
                       f"/projects/{project.id}/maengel")


@router.get("/defects")
def list_defects(project_id: int | None = None, user: User = Depends(current_user),
                 db: Session = Depends(get_db)) -> list[dict]:
    if project_id is not None:
        get_project(db, user, project_id)
        ids = [project_id]
    else:
        ids = member_project_ids(db, user)
    rows = list(db.scalars(select(Defect).where(Defect.project_id.in_(ids))))
    # offene zuerst, darin nach Termin (ohne Termin ans Ende), dann die neuesten
    rows.sort(key=lambda d: (d.status == "erledigt", d.due or "9999", -d.id))
    return _with_photos(db, rows, project_names(db, ids))


@router.get("/defects/export")
def export_defects(project_id: int, format: str = "pdf", done: bool = False, user: User = Depends(current_user),
                   db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> Response:
    """Mängelliste zum Weitergeben; ``done`` nimmt auch die erledigten mit."""
    project = get_project(db, user, project_id)
    rows = list(db.scalars(select(Defect).where(Defect.project_id == project.id).order_by(Defect.id)))
    rows = [d for d in rows if done or d.status != "erledigt"]
    folder = settings.projects_dir / project.slug / "anhaenge"
    found = _photos(db, rows)
    zone = tzinfo(settings)
    items = []
    for d in rows:
        pictures: dict[str, list[Path]] = {}
        for a in found.get(d.uid, []):
            if (folder / a.filename).is_file():
                pictures.setdefault(a.kind, []).append(folder / a.filename)
        items.append({"title": d.title, "description": d.description, "place": d.place, "assignee": d.assignee,
                      "status": STATUS_LABEL.get(d.status, d.status), "due": _german(d.due), "created_by": d.created_by,
                      "created": to_local(d.created_at, zone).strftime("%d.%m.%Y"), "photos": pictures})
    if format == "xlsx":
        content = reports.table_xlsx(
            "Mängel", ["Nr.", "Mangel", "Beschreibung", "Ort", "Zuständig", "Termin", "Status", "Erfasst von", "Erfasst am"],
            [[n, i["title"], i["description"], i["place"], i["assignee"], i["due"], i["status"], i["created_by"], i["created"]]
             for n, i in enumerate(items, 1)], [6, 34, 44, 20, 16, 12, 12, 16, 12],
            [[*i["photos"].get("vorher", []), *i["photos"].get("nachher", [])] for i in items])
        media, name = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", f"Maengel_{project.slug}.xlsx"
    elif format == "pdf":
        content, media, name = reports.defects_pdf(project.name, items), "application/pdf", f"Maengel_{project.slug}.pdf"
    else:
        raise HTTPException(422, "Format ist pdf oder xlsx.")
    return Response(content, media_type=media,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


def _german(day: str) -> str:
    return ".".join(reversed(day.split("-"))) if day else ""


@router.post("/defects", status_code=201)
def create_defect(body: DefectIn, request: Request, tasks: BackgroundTasks, user: User = Depends(current_user),
                  db: Session = Depends(get_db)) -> dict:
    project = get_project(db, user, body.project_id, "editor")
    defect = Defect(project_id=project.id, title=body.title.strip(), description=body.description.strip(),
                    place=body.place.strip(), assignee=_assignee(db, project.id, body.assignee),
                    due=valid_day(body.due, "Termin") if body.due else "", created_by=user.username,
                    updated_by=user.username, uid=secrets.token_hex(8))
    db.add(defect)
    db.flush()
    audit.record(db, request, "defect_created", user, f"project:{project.id}", {"defect": defect.id})
    db.commit()
    _notify(tasks, db, defect, user)
    return defect_out(defect, {project.id: project.name})


def _defect(db: Session, user: User, defect_id: int) -> tuple[Project, Defect]:
    defect = db.get(Defect, defect_id)
    if defect is None:
        raise HTTPException(404, "Mangel nicht gefunden.")
    return get_project(db, user, defect.project_id, "editor"), defect


@router.patch("/defects/{defect_id}")
def update_defect(defect_id: int, body: DefectPatch, request: Request, tasks: BackgroundTasks,
                  user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    project, defect = _defect(db, user, defect_id)
    changes = body.model_dump(exclude_none=True)
    if changes.get("due"):
        valid_day(changes["due"], "Termin")
    if "assignee" in changes:
        changes["assignee"] = _assignee(db, project.id, changes["assignee"])
    new_assignee = "assignee" in changes and changes["assignee"] != defect.assignee
    for key, value in changes.items():
        setattr(defect, key, value)
    defect.updated_by, defect.updated_at = user.username, utcnow()
    audit.record(db, request, "defect_updated", user, f"project:{project.id}",
                 {"defect": defect.id, "fields": sorted(changes)})
    db.commit()
    if new_assignee:
        _notify(tasks, db, defect, user)
    return _with_photos(db, [defect], {project.id: project.name})[0]


@router.delete("/defects/{defect_id}", status_code=204, response_model=None)
def delete_defect(defect_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> None:
    project, defect = _defect(db, user, defect_id)
    audit.record(db, request, "defect_deleted", user, f"project:{project.id}", {"title": defect.title})
    files = _photos(db, [defect]).get(defect.uid, [])
    for attachment in files:
        db.delete(attachment)
    db.delete(defect)
    db.commit()
    for attachment in files:
        (settings.projects_dir / project.slug / "anhaenge" / attachment.filename).unlink(missing_ok=True)


# ---- Fotos vorher / nachher ----

@router.post("/defects/{defect_id}/photos", status_code=201)
def add_defect_photo(defect_id: int, file: UploadFile = File(...), phase: str = Form("vorher"),
                     user: User = Depends(current_user), db: Session = Depends(get_db),
                     settings: Settings = Depends(get_settings)) -> dict:
    project, defect = _defect(db, user, defect_id)
    if phase not in PHASES:
        raise HTTPException(422, "Foto bitte als vorher oder nachher angeben.")
    if not defect.uid:  # Mängel aus der Zeit vor den Fotos
        defect.uid = secrets.token_hex(8)
    if sum(a.kind == phase for a in _photos(db, [defect]).get(defect.uid, [])) >= MAX_PHOTOS_PER_PHASE:
        raise HTTPException(422, f"Höchstens {MAX_PHOTOS_PER_PHASE} Fotos {phase}.")
    name = photos.store(file, settings.projects_dir / project.slug / "anhaenge")
    db.add(Attachment(project_id=project.id, kind=phase, ref=defect.uid, filename=name,
                      created_by=user.display_name or user.username))
    db.commit()
    return _with_photos(db, [defect], {project.id: project.name})[0]


@router.delete("/defects/{defect_id}/photos/{photo_id}")
def delete_defect_photo(defect_id: int, photo_id: int, request: Request, user: User = Depends(current_user),
                        db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, defect = _defect(db, user, defect_id)
    attachment = db.get(Attachment, photo_id)
    if (attachment is None or attachment.project_id != project.id or attachment.kind not in PHASES
            or attachment.ref != defect.uid):
        raise HTTPException(404, "Foto nicht gefunden.")
    path = settings.projects_dir / project.slug / "anhaenge" / attachment.filename
    audit.record(db, request, "defect_photo_deleted", user, f"project:{project.id}", {"defect": defect.id})
    db.delete(attachment)
    db.commit()
    path.unlink(missing_ok=True)
    return _with_photos(db, [defect], {project.id: project.name})[0]


# ---- Textbausteine ----

class SnippetIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    shared: bool = False


def _snippet_out(s: Snippet, user: User) -> dict[str, Any]:
    return {"id": s.id, "text": s.text, "shared": s.shared, "owner": s.owner_name,
            "mine": s.owner_id == user.id or user.role == "admin"}


@router.get("/snippets")
def list_snippets(user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    rows = db.scalars(select(Snippet).where(or_(Snippet.owner_id == user.id, Snippet.shared.is_(True)))
                      .order_by(Snippet.text))
    return [_snippet_out(s, user) for s in rows]


@router.post("/snippets", status_code=201)
def create_snippet(body: SnippetIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    snippet = Snippet(owner_id=user.id, owner_name=user.display_name or user.username, text=body.text.strip(),
                      shared=body.shared)
    db.add(snippet)
    db.commit()
    return _snippet_out(snippet, user)


@router.delete("/snippets/{snippet_id}", status_code=204, response_model=None)
def delete_snippet(snippet_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> None:
    snippet = db.get(Snippet, snippet_id)
    if snippet is None or (snippet.owner_id != user.id and user.role != "admin"):
        raise HTTPException(404, "Textbaustein nicht gefunden.")
    db.delete(snippet)
    db.commit()
