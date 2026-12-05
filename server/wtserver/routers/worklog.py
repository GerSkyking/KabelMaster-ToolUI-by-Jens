"""Tagesbericht je Projekt: was habe ich heute gemacht? Standardmäßig sieht man die eigenen Einträge; die Bauleitung
(Rolle Bauleiter oder Besitzer, Administratoren) sieht mit ``team=true`` die Einträge aller - als Grundlage für das
Bautagebuch. Die Bauleitung kann auch Einträge für andere Mitglieder anlegen; ``@benutzername`` erwähnt ein Mitglied,
das den Eintrag dann unter "An dich" sieht. Ändern und löschen kann jeder nur Eigenes (und die Bauleitung, was sie
selbst für andere angelegt hat). Die Auswertung zählt zusätzlich die eigenen Listen-Änderungen."""
from __future__ import annotations

import io
import re
from collections import defaultdict
from datetime import date

from fastapi import BackgroundTasks, APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from openpyxl import Workbook
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import push
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import Dataset, ProjectMember, RowChange, User, WorkLog
from wtserver.scope import day_end, day_start, member_project_ids, project_names, to_local, tzinfo, valid_day
from wtserver.security import SITE_MANAGER_ROLES, current_user, get_project, project_role

router = APIRouter(prefix="/api/worklog", tags=["worklog"])


class LogIn(BaseModel):
    project_id: int
    day: str
    text: str = Field(min_length=1, max_length=5000)
    hours: float | None = Field(default=None, ge=0, le=24)
    user_id: int | None = None  # für wen; leer = für mich
    author_id: int | None = None  # offline geschrieben von: wird nur unter diesem Konto angenommen
    once: bool = False  # aus der Offline-Warteschlange: denselben Eintrag bei einer Wiederholung nicht doppeln


class LogPatch(BaseModel):
    day: str | None = None
    text: str | None = Field(default=None, min_length=1, max_length=5000)
    hours: float | None = Field(default=None, ge=0, le=24)


def mentioned(text: str, username: str) -> bool:
    """``@name`` als ganzes Wort (nicht Teil einer Mailadresse oder eines längeren Namens), Groß/Klein egal."""
    return re.search(rf"(?<![\w@.-])@{re.escape(username)}(?![\w-]|\.\w)", text, re.IGNORECASE) is not None


def _members(db: Session, project_ids: set[int]) -> dict[int, list[str]]:
    out: dict[int, list[str]] = defaultdict(list)
    stmt = select(ProjectMember.project_id, User.username).join(User, User.id == ProjectMember.user_id)
    for project_id, username in db.execute(stmt.where(ProjectMember.project_id.in_(project_ids))):
        out[project_id].append(username)
    return out


def _out(db: Session, user: User, rows: list[WorkLog]) -> list[dict]:
    projects = {r.project_id for r in rows}
    names = project_names(db, list(projects))
    members = _members(db, projects)
    authors = _authors(db, rows)
    manages = {p: project_role(db, user, get_project(db, user, p)) in SITE_MANAGER_ROLES for p in projects}
    return [{
        "id": r.id, "project_id": r.project_id, "project": names.get(r.project_id, ""), "day": r.day,
        "text": r.text, "hours": r.hours, "author": authors.get(r.user_id, "?"), "mine": r.user_id == user.id,
        "entered_by": authors.get(r.entered_by) if r.entered_by else None,
        "mentions": [name for name in members.get(r.project_id, []) if mentioned(r.text, name)],
        "editable": r.user_id == user.id or (r.entered_by == user.id and manages[r.project_id]),
    } for r in rows]


def period_key(day: str, group: str) -> str:
    d = date.fromisoformat(day)
    if group == "week":
        iso = d.isocalendar()
        return f"{iso[0]}-W{iso[1]:02d}"
    return {"day": day, "month": day[:7], "year": day[:4]}[group]


def _entries(db: Session, user: User, project_id: int | None, date_from: str, date_to: str,
             team: bool = False) -> list[WorkLog]:
    if team:
        if project_id is None:
            raise HTTPException(422, "Für das Bautagebuch bitte ein Projekt wählen.")
        if project_role(db, user, get_project(db, user, project_id)) not in SITE_MANAGER_ROLES:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Alle Tagesberichte sieht nur die Bauleitung.")
        stmt = select(WorkLog).where(WorkLog.project_id == project_id)
    else:
        if project_id is not None:
            get_project(db, user, project_id)
            ids = [project_id]
        else:
            ids = member_project_ids(db, user)
        stmt = select(WorkLog).where(WorkLog.user_id == user.id, WorkLog.project_id.in_(ids))
    if date_from:
        stmt = stmt.where(WorkLog.day >= valid_day(date_from, "Von"))
    if date_to:
        stmt = stmt.where(WorkLog.day <= valid_day(date_to, "Bis"))
    return list(db.scalars(stmt.order_by(WorkLog.day.desc(), WorkLog.id.desc()).limit(5000)))


@router.get("")
def list_logs(project_id: int | None = None, date_from: str = "", date_to: str = "", team: bool = False,
              user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    return _out(db, user, _entries(db, user, project_id, date_from, date_to, team))


@router.get("/mentions")
def list_mentions(project_id: int | None = None, date_from: str = "", date_to: str = "",
                  user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    """Einträge anderer, in denen ich mit @benutzername erwähnt bin."""
    if project_id is not None:
        get_project(db, user, project_id)
        ids = [project_id]
    else:
        ids = member_project_ids(db, user)
    stmt = select(WorkLog).where(WorkLog.project_id.in_(ids), WorkLog.user_id != user.id,
                                 WorkLog.text.contains("@"))
    if date_from:
        stmt = stmt.where(WorkLog.day >= valid_day(date_from, "Von"))
    if date_to:
        stmt = stmt.where(WorkLog.day <= valid_day(date_to, "Bis"))
    found = db.scalars(stmt.order_by(WorkLog.day.desc(), WorkLog.id.desc()).limit(5000))
    return _out(db, user, [r for r in found if mentioned(r.text, user.username)])


def _authors(db: Session, rows: list[WorkLog]) -> dict[int, str]:
    ids = {i for r in rows for i in (r.user_id, r.entered_by) if i}
    return {u.id: u.display_name or u.username for u in db.scalars(select(User).where(User.id.in_(ids)))}


@router.post("", status_code=201)
def create_log(body: LogIn, tasks: BackgroundTasks, user: User = Depends(current_user),
               db: Session = Depends(get_db)) -> dict:
    if body.author_id is not None and body.author_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Diesen Eintrag hat ein anderes Konto geschrieben. Bitte damit anmelden.")
    project = get_project(db, user, body.project_id)  # jedes Mitglied darf für sich dokumentieren
    owner, entered_by = user.id, None
    if body.user_id is not None and body.user_id != user.id:
        if project_role(db, user, project) not in SITE_MANAGER_ROLES:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Für andere kann nur die Bauleitung eintragen.")
        if not any(m.user_id == body.user_id for m in project.members):
            raise HTTPException(422, "Diese Person ist kein Mitglied des Projekts.")
        owner, entered_by = body.user_id, user.id
    day, text = valid_day(body.day, "Tag"), body.text.strip()
    if body.once:
        same = db.scalar(select(WorkLog).where(
            WorkLog.project_id == body.project_id, WorkLog.user_id == owner, WorkLog.day == day, WorkLog.text == text,
            WorkLog.hours.is_(None) if body.hours is None else WorkLog.hours == body.hours).limit(1))
        if same is not None:
            return _out(db, user, [same])[0]
    entry = WorkLog(project_id=body.project_id, user_id=owner, entered_by=entered_by,
                    day=day, text=text, hours=body.hours)
    db.add(entry)
    db.commit()
    out = _out(db, user, [entry])[0]
    if out["mentions"]:
        targets = [u.id for u in db.scalars(select(User).where(User.username.in_(out["mentions"]))) if u.id != user.id]
        if targets:
            tasks.add_task(push.notify, targets, f"{user.display_name or user.username} hat dich erwähnt",
                           f"{project.name}: {text[:200]}", f"/projects/{project.id}/worklog")
    return out


def _mine(db: Session, user: User, log_id: int) -> WorkLog:
    entry = db.get(WorkLog, log_id)
    # fremde Einträge verraten wir nicht; _out prüft mit, ob die Bauleitung ihren Eintrag für andere ändern darf
    if entry is None or (entry.user_id != user.id and not (entry.entered_by == user.id and _out(db, user, [entry])[0]["editable"])):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Eintrag nicht gefunden.")
    if entry.project_id is not None:
        get_project(db, user, entry.project_id)  # wer aus dem Projekt raus ist, ändert dort nichts mehr
    return entry


@router.patch("/{log_id}")
def patch_log(log_id: int, body: LogPatch, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    entry = _mine(db, user, log_id)
    data = body.model_dump(exclude_unset=True)
    if data.get("day"):
        entry.day = valid_day(data["day"], "Tag")
    if data.get("text"):
        entry.text = data["text"].strip()
    if "hours" in data:
        entry.hours = data["hours"]
    db.commit()
    return _out(db, user, [entry])[0]


@router.delete("/{log_id}", status_code=204, response_model=None)
def delete_log(log_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> None:
    db.delete(_mine(db, user, log_id))
    db.commit()


def _edits_per_day(db: Session, user: User, project_id: int | None, date_from: str, date_to: str, tz) -> dict[str, int]:
    """Eigene Zelländerungen in den Listen (nur echte Eingaben, keine Rückgängig-Läufe) je Tag."""
    ids = [project_id] if project_id is not None else member_project_ids(db, user)
    dataset_ids = list(db.scalars(select(Dataset.id).where(Dataset.project_id.in_(ids))))
    if not dataset_ids:
        return {}
    stmt = select(RowChange.at).where(RowChange.dataset_id.in_(dataset_ids), RowChange.by == user.username,
                                      RowChange.kind.in_(("edit", "resolve", "label", "translate")))
    if date_from:
        stmt = stmt.where(RowChange.at >= day_start(date_from))
    if date_to:
        stmt = stmt.where(RowChange.at <= day_end(date_to))
    counts: dict[str, int] = defaultdict(int)
    for at in db.scalars(stmt):
        counts[to_local(at, tz).strftime("%Y-%m-%d")] += 1
    return counts


@router.get("/summary")
def summary(
    group: str = Query("week", pattern="^(day|week|month|year)$"), project_id: int | None = None,
    date_from: str = "", date_to: str = "",
    user: User = Depends(current_user), db: Session = Depends(get_db), settings: Settings = Depends(get_settings),
) -> list[dict]:
    rows = _entries(db, user, project_id, date_from, date_to)
    periods: dict[str, dict] = {}

    def slot(key: str) -> dict:
        return periods.setdefault(key, {"period": key, "entries": 0, "hours": 0.0, "days": set(), "edits": 0})

    for r in rows:
        s = slot(period_key(r.day, group))
        s["entries"] += 1
        s["hours"] += r.hours or 0
        s["days"].add(r.day)
    for day, count in _edits_per_day(db, user, project_id, date_from, date_to, tzinfo(settings)).items():
        slot(period_key(day, group))["edits"] += count
        slot(period_key(day, group))["days"].add(day)
    out = [{**p, "days": len(p["days"]), "hours": round(p["hours"], 2)} for p in periods.values()]
    return sorted(out, key=lambda p: p["period"], reverse=True)


@router.get("/export")
def export(project_id: int | None = None, date_from: str = "", date_to: str = "", team: bool = False,
           user: User = Depends(current_user), db: Session = Depends(get_db)) -> Response:
    rows = _entries(db, user, project_id, date_from, date_to, team)
    authors = _authors(db, rows) if team else {}
    names = project_names(db, list({r.project_id for r in rows}))
    wb = Workbook()
    ws = wb.active
    ws.title = "Bautagebuch" if team else "Tagesbericht"
    ws.append(["Tag", "Projekt", *(["Person"] if team else []), "Tätigkeit", "Stunden"])
    for r in sorted(rows, key=lambda r: (r.day, authors.get(r.user_id, ""), r.id)):
        person = [authors.get(r.user_id, "?") + (f" (eingetragen von {authors.get(r.entered_by, '?')})" if r.entered_by else "")]
        ws.append([r.day, names.get(r.project_id, ""), *(person if team else []), r.text, r.hours])
        for cell in ws[ws.max_row]:
            if isinstance(cell.value, str):
                cell.data_type = "s"  # Eingaben nie als Formel ausführen ("=...")
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{"bautagebuch" if team else "tagesbericht"}.xlsx"'})
