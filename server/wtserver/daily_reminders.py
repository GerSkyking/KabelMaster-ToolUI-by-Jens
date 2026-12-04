"""Einmal am Tag (werktags ab REMINDER_TIME) an fehlende Bautagebücher und fällige Mängel erinnern."""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import push, reminders, store
from wtserver.config import Settings
from wtserver.models import Defect, PushSubscription, User
from wtserver.scope import tzinfo

KEY = "reminders_sent_on"


def run(db: Session, settings: Settings, now: datetime | None = None) -> int:
    now = now or datetime.now(tzinfo(settings))
    today = now.date().isoformat()
    if settings.edition.strip().lower() == "light" or now.weekday() >= 5 or now.strftime("%H:%M") < settings.reminder_time:
        return 0
    if store.get(db, KEY) == today:
        return 0
    store.put(db, KEY, today)
    db.commit()
    sent = 0
    users = db.scalars(select(User).where(User.is_active.is_(True),
                                          User.id.in_(select(PushSubscription.user_id))))
    for user in list(users):
        parts = []
        missing = reminders.for_user(db, user, now.date())
        if missing:
            parts.append("Bautagebuch fehlt: " + ", ".join(f"{m['project']} ({len(m['days'])})" for m in missing[:4]))
        due = list(db.scalars(select(Defect.title).where(Defect.assignee == user.username, Defect.status != "erledigt",
                                                         Defect.due != "", Defect.due <= today)))
        if due:
            parts.append(f"{len(due)} fällige Mängel")
        if parts:
            sent += push.send(db, settings, [user.id], "Heute zu erledigen", " · ".join(parts), "/heute")
    return sent
