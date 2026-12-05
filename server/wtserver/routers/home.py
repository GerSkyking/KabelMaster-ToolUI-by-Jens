"""Startseite „Heute“, Suche über alle Projekte und die Anmeldung von Geräten für Benachrichtigungen."""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.orm import Session

from wtserver import push, reminders
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.excel_styles import STYLE_KEY
from wtserver.models import (Dataset, Defect, DiaryReport, Note, Project, PushSubscription, Row, ScheduleEvent,
                             ShopRequest, User, WorkLog)
from wtserver.routers.worklog import mentioned
from wtserver.scope import member_project_ids, project_names, tzinfo
from wtserver.security import SITE_MANAGER_ROLES, current_user, project_role

router = APIRouter(prefix="/api", tags=["home"])

LIMIT = 25  # Treffer je Art


def _events(db: Session, ids: list[int], names: dict[int, str], today: str, until: str) -> tuple[list, list]:
    rows = db.scalars(select(ScheduleEvent).where(
        or_(ScheduleEvent.project_id.in_(ids), ScheduleEvent.project_id.is_(None)),
        ScheduleEvent.done.is_(False), ScheduleEvent.start <= until).order_by(ScheduleEvent.start, ScheduleEvent.id))
    soon, overdue = [], []
    for e in rows:
        end = e.end or e.start
        item = {"id": e.id, "title": e.title, "start": e.start, "end": end, "kind": e.kind, "color": e.color,
                "project_id": e.project_id, "project": names.get(e.project_id, "")}
        if end >= today:
            soon.append(item)
        elif e.kind in ("phase", "meilenstein"):  # was fertig werden sollte und nicht abgehakt ist
            overdue.append(item)
    return soon[:20], overdue[:20]


@router.get("/home")
def home(user: User = Depends(current_user), db: Session = Depends(get_db),
         settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    today = datetime.now(tzinfo(settings)).date()
    closed = set(db.scalars(select(Project.id).where(Project.archived.is_(True))))
    ids = [i for i in member_project_ids(db, user) if i not in closed]
    names = project_names(db, ids)
    soon, overdue = _events(db, ids, names, today.isoformat(), (today + timedelta(days=7)).isoformat())
    defects = list(db.scalars(select(Defect).where(Defect.project_id.in_(ids), Defect.status != "erledigt")))
    mine = [d for d in defects if d.assignee == user.username
            or (d.due and d.due <= (today + timedelta(days=3)).isoformat())]
    mine.sort(key=lambda d: (d.due or "9999", d.id))
    since = (today - timedelta(days=7)).isoformat()
    logs = db.scalars(select(WorkLog).where(WorkLog.project_id.in_(ids), WorkLog.user_id != user.id,
                                            WorkLog.day >= since, WorkLog.text.contains("@"))
                      .order_by(WorkLog.day.desc(), WorkLog.id.desc()).limit(500))
    mentions = [{"id": w.id, "day": w.day, "project_id": w.project_id, "project": names.get(w.project_id, ""),
                 "text": w.text[:200]} for w in logs if mentioned(w.text, user.username)]
    shop = db.scalar(select(func.count()).select_from(ShopRequest).where(
        or_(ShopRequest.project_id.in_(ids), ShopRequest.project_id.is_(None)),
        ShopRequest.done_at.is_(None), ShopRequest.packed_at.is_(None))) or 0
    return {"today": today.isoformat(), "events": soon, "overdue": overdue, "mentions": mentions[:10],
            "defects": [{"id": d.id, "title": d.title, "due": d.due, "project_id": d.project_id,
                         "project": names.get(d.project_id, ""), "mine": d.assignee == user.username} for d in mine[:20]],
            "open_defects": len(defects), "shop_open": shop, "missing_reports": reminders.for_user(db, user, today)}


# ---- Suche ----

def _patterns(q: str) -> list[str]:
    """LIKE-Muster; SQLite speichert Umlaute in JSON-Spalten als \\uXXXX, deshalb auch diese Schreibweise."""
    variants = {q, json.dumps(q)[1:-1]}
    return ["%" + v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for v in variants]


def _like(q: str, *columns):
    return or_(*(column.ilike(p, escape="\\") for column in columns for p in _patterns(q)))


def _snip(text: str, q: str) -> str:
    flat = " ".join((text or "").split())
    at = flat.casefold().find(q.casefold())
    start = max(0, at - 40)
    return ("…" if start else "") + flat[start:start + 140]


@router.get("/search")
def search(q: str, user: User = Depends(current_user), db: Session = Depends(get_db),
           settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    q = q.strip()
    if len(q) < 2:
        raise HTTPException(422, "Bitte mindestens 2 Zeichen eingeben.")
    q = q[:100]
    needle = q.casefold()
    light = settings.edition.strip().lower() == "light"
    ids = member_project_ids(db, user)
    names = project_names(db, ids)
    hits: list[dict] = []

    def add(kind: str, title: str, text: str, url: str, project_id: int | None) -> None:
        hits.append({"kind": kind, "title": title, "text": text, "url": url, "project": names.get(project_id, "")})

    for p in db.scalars(select(Project).where(Project.id.in_(ids), _like(q, Project.name, Project.description)).limit(LIMIT)):
        add("Projekt", p.name, p.description, f"/projects/{p.id}", p.id)
    for d in db.scalars(select(Dataset).where(Dataset.project_id.in_(ids), _like(q, Dataset.name)).limit(LIMIT)):
        add("Liste", d.name, d.source_file, f"/datasets/{d.id}", d.project_id)

    rows = db.execute(select(Row, Dataset).join(Dataset, Dataset.id == Row.dataset_id).where(
        Dataset.project_id.in_(ids), Row.deleted.is_(False), _like(q, cast(Row.data, String)))
        .order_by(Dataset.id, Row.idx).limit(LIMIT * 8))
    found = 0
    for row, dataset in rows:
        values = [str(v) for c, v in row.data.items() if c != STYLE_KEY and v not in (None, "")]
        if not any(needle in v.casefold() for v in values):  # Treffer nur in Spaltennamen oder Farben
            continue
        add("Zeile", f"{dataset.name}, Zeile {row.idx + 1}", " | ".join(values)[:160],
            f"/datasets/{dataset.id}?q={quote(q, safe='')}", dataset.project_id)
        found += 1
        if found >= LIMIT:
            break

    for n in db.scalars(select(Note).where(Note.project_id.in_(ids), _like(q, Note.title, Note.body)).limit(LIMIT)):
        add("Notiz", n.title or "Notiz", _snip(n.body, q), f"/projects/{n.project_id}/notizen", n.project_id)
    if not light:
        for d in db.scalars(select(Defect).where(Defect.project_id.in_(ids),
                                                 _like(q, Defect.title, Defect.description, Defect.place)).limit(LIMIT)):
            add("Mangel", d.title, _snip(d.description or d.place, q), f"/projects/{d.project_id}/maengel", d.project_id)
        managed = [p.id for p in db.scalars(select(Project).where(Project.id.in_(ids)))
                   if project_role(db, user, p) in SITE_MANAGER_ROLES]
        reports = db.scalars(select(DiaryReport).where(DiaryReport.project_id.in_(managed),
                                                       _like(q, cast(DiaryReport.data, String)))
                             .order_by(DiaryReport.day.desc()).limit(LIMIT))
        for r in reports:
            texts = " ".join(str(r.data.get(k) or "") for k in ("work", "incidents", "hindrances", "defects",
                                                                "material", "foreign_firms", "site1"))
            if needle in texts.casefold():
                add("Bautagebuch", f"Nr. {r.number} vom {r.day}", _snip(texts, q),
                    f"/projects/{r.project_id}/worklog?view=team&bericht={r.id}", r.project_id)
        # Tagesberichte: die eigenen, als Bauleitung alle des Projekts
        logs = db.scalars(select(WorkLog).where(
            WorkLog.project_id.in_(ids), or_(WorkLog.user_id == user.id, WorkLog.project_id.in_(managed)),
            _like(q, WorkLog.text)).order_by(WorkLog.day.desc()).limit(LIMIT))
        for w in logs:
            add("Tagesbericht", w.day, _snip(w.text, q), f"/projects/{w.project_id}/worklog", w.project_id)
        for e in db.scalars(select(ScheduleEvent).where(
                or_(ScheduleEvent.project_id.in_(ids), ScheduleEvent.project_id.is_(None)),
                _like(q, ScheduleEvent.title, ScheduleEvent.note)).limit(LIMIT)):
            add("Termin", e.title, e.start, f"/projects/{e.project_id}/schedule" if e.project_id else "/schedule",
                e.project_id)
        for s in db.scalars(select(ShopRequest).where(
                or_(ShopRequest.project_id.in_(ids), ShopRequest.project_id.is_(None)),
                _like(q, ShopRequest.title, ShopRequest.article_no, ShopRequest.note)).limit(LIMIT)):
            add("Einkauf", s.title, s.article_no or s.note,
                f"/projects/{s.project_id}/shop" if s.project_id else "/shop", s.project_id)
    return {"query": q, "hits": hits}


# ---- Benachrichtigungen ----

class SubscriptionIn(BaseModel):
    endpoint: str = Field(max_length=1000)
    p256dh: str = Field(min_length=20, max_length=200)
    auth: str = Field(min_length=10, max_length=100)


class EndpointIn(BaseModel):
    endpoint: str = Field(max_length=1000)


@router.get("/push/key")
def push_key(user: User = Depends(current_user), db: Session = Depends(get_db),
             settings: Settings = Depends(get_settings)) -> dict:
    return {"key": push.vapid_keys(db, settings)[1],
            "devices": db.scalar(select(func.count()).select_from(PushSubscription)
                                 .where(PushSubscription.user_id == user.id))}


@router.post("/push/subscribe", status_code=201)
def subscribe(body: SubscriptionIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    if not push.allowed_endpoint(body.endpoint):
        raise HTTPException(422, "Dieser Push-Dienst wird nicht unterstützt.")
    try:
        if len(push.unb64(body.p256dh)) != 65 or len(push.unb64(body.auth)) != 16:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "Ungültige Geräteschlüssel.") from None
    sub = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == body.endpoint))
    if sub is None:
        sub = PushSubscription(endpoint=body.endpoint, user_id=user.id, p256dh=body.p256dh, auth=body.auth)
        db.add(sub)
    sub.user_id, sub.p256dh, sub.auth = user.id, body.p256dh, body.auth  # Gerät gehört dem zuletzt Angemeldeten
    db.commit()
    return {"ok": True}


@router.post("/push/unsubscribe")
def unsubscribe(body: EndpointIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    sub = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == body.endpoint,
                                                   PushSubscription.user_id == user.id))
    if sub:
        db.delete(sub)
        db.commit()
    return {"ok": True}


@router.post("/push/test")
def push_test(user: User = Depends(current_user), db: Session = Depends(get_db),
              settings: Settings = Depends(get_settings)) -> dict:
    sent = push.send(db, settings, [user.id], "UW Kabel-Master", "Benachrichtigungen funktionieren.", "/heute")
    return {"sent": sent}
