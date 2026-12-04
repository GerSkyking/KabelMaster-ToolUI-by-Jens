"""Fehlende Bautagebücher: Werktage der letzten zwei Wochen ohne Bericht."""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from wtserver.models import DiaryConfig, DiaryReport, Project, User
from wtserver.scope import member_project_ids
from wtserver.security import SITE_MANAGER_ROLES, project_role

LOOKBACK_DAYS = 14


def missing_days(db: Session, project_id: int, today: date) -> list[str]:
    """Nur für Projekte, die ein Bautagebuch führen (mindestens ein Bericht). Heute zählt noch nicht."""
    config = db.get(DiaryConfig, project_id)
    if config is not None and not config.reminder:
        return []
    first = db.scalar(select(func.min(DiaryReport.day)).where(DiaryReport.project_id == project_id))
    if first is None:
        return []
    start = max(date.fromisoformat(first), today - timedelta(days=LOOKBACK_DAYS))
    have = set(db.scalars(select(DiaryReport.day).where(DiaryReport.project_id == project_id,
                                                        DiaryReport.day >= start.isoformat())))
    have |= set((config.skipped_days if config else None) or [])
    days = (start + timedelta(days=n) for n in range((today - start).days))
    return [d.isoformat() for d in days if d.weekday() < 5 and d.isoformat() not in have]


def for_user(db: Session, user: User, today: date) -> list[dict]:
    ids = member_project_ids(db, user)
    query = select(Project).where(Project.id.in_(select(DiaryReport.project_id))).order_by(Project.name)
    out = []
    for project in db.scalars(query):
        # Administratoren erinnert die App nur an Projekte, in denen sie selbst eingetragen sind
        if ids is not None and project.id not in ids:
            continue
        if user.role == "admin" and not any(m.user_id == user.id for m in project.members):
            continue
        if project_role(db, user, project) not in SITE_MANAGER_ROLES:
            continue
        days = missing_days(db, project.id, today)
        if days:
            out.append({"project_id": project.id, "project": project.name, "days": days})
    return out
