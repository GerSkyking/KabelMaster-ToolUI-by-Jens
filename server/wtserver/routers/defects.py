"""Mängel je Projekt (Status, Termin, zuständig) und Textbausteine für wiederkehrende Tätigkeiten."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from wtserver import audit, push
from wtserver.db import get_db
from wtserver.models import Defect, Project, ProjectMember, Snippet, User, utcnow
from wtserver.scope import member_project_ids, project_names, valid_day
from wtserver.security import current_user, find_user_by_name, get_project

router = APIRouter(prefix="/api", tags=["defects"])

STATUS = "^(offen|arbeit|erledigt)$"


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
            "created_by": d.created_by, "created_at": d.created_at, "updated_by": d.updated_by}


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
    names = project_names(db, ids)
    return [defect_out(d, names) for d in rows]


@router.post("/defects", status_code=201)
def create_defect(body: DefectIn, request: Request, tasks: BackgroundTasks, user: User = Depends(current_user),
                  db: Session = Depends(get_db)) -> dict:
    project = get_project(db, user, body.project_id, "editor")
    defect = Defect(project_id=project.id, title=body.title.strip(), description=body.description.strip(),
                    place=body.place.strip(), assignee=_assignee(db, project.id, body.assignee),
                    due=valid_day(body.due, "Termin") if body.due else "", created_by=user.username,
                    updated_by=user.username)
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
    return defect_out(defect, {project.id: project.name})


@router.delete("/defects/{defect_id}", status_code=204, response_model=None)
def delete_defect(defect_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db)) -> None:
    project, defect = _defect(db, user, defect_id)
    audit.record(db, request, "defect_deleted", user, f"project:{project.id}", {"title": defect.title})
    db.delete(defect)
    db.commit()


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
