"""Bautagebuch je Projekt: Stammdaten, Tagesblätter mit Fotos, Abschluss und Ausgabe als Excel, PDF oder ZIP.

Alles hier ist Sache der Bauleitung (Rolle Bauleiter oder Besitzer, Administratoren) - die Blätter enthalten Namen und
Stunden. Beim Speichern werden PDF und (mit Vorlage) Excel zusätzlich im Projektordner unter
``bautagebuch/<Jahr>/KW<ww>/`` abgelegt."""
from __future__ import annotations

import base64
import io
import logging
import secrets
import shutil
import zipfile
from datetime import date, datetime
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse, Response
from PIL import Image
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from wtserver import audit, diary_docs, photos, reminders, weather
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import DiaryConfig, DiaryPhoto, DiaryReport, Project, User, WorkLog, utcnow
from wtserver.scope import to_local, tzinfo, valid_day
from wtserver.security import SITE_MANAGER_ROLES, current_user, get_project, project_role, require_admin

log = logging.getLogger("wtserver")
router = APIRouter(prefix="/api/diary", tags=["diary"])

MAX_PHOTOS = 12
SIGNATURE_ROLES = ("an", "ag")  # Auftragnehmer (aufgestellt), Auftraggeber (erhalten)
MAX_TEMPLATE_MB = 5
MAX_ZIP_REPORTS = 400
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FunctionName = Field(default="Facharbeiter", pattern="^(" + "|".join(diary_docs.FUNCTIONS) + ")$")


class Person(BaseModel):
    first: str = Field(default="", max_length=80)
    last: str = Field(min_length=1, max_length=80)
    function: str = FunctionName

    @field_validator("first", "last")
    @classmethod
    def strip(cls, value: str) -> str:
        return diary_docs.clean(value).replace("\n", " ").strip()


class PresentPerson(Person):
    hours: float | None = Field(default=None, ge=0, le=24)


class ConfigIn(BaseModel):
    order_no: str = Field(default="", max_length=100)
    site1: str = Field(default="", max_length=200)
    site2: str = Field(default="", max_length=200)
    default_hours: float = Field(default=8, ge=0, le=24)
    persons: list[Person] = Field(default_factory=list, max_length=200)
    weather_place: str = Field(default="", max_length=120)
    reminder: bool = True


class SignatureIn(BaseModel):
    role: str = Field(pattern="^(an|ag)$")
    name: str = Field(min_length=1, max_length=120)
    image: str = Field(min_length=30, max_length=400_000)  # data:image/png;base64,…


class DayIn(BaseModel):
    day: str


class ReportData(BaseModel):
    order_no: str = Field(default="", max_length=100)
    site1: str = Field(default="", max_length=200)
    site2: str = Field(default="", max_length=200)
    weather: list[str] = Field(default_factory=list, max_length=len(diary_docs.WEATHER))
    temp_from: float | None = Field(default=None, ge=-60, le=60)
    temp_to: float | None = Field(default=None, ge=-60, le=60)
    persons: list[PresentPerson] = Field(default_factory=list, max_length=diary_docs.MAX_PERSONS)
    devices: list[str] = Field(default_factory=list, max_length=diary_docs.MAX_DEVICES)
    work: str = Field(default="", max_length=8000)
    incidents: str = Field(default="", max_length=3000)
    hindrances: str = Field(default="", max_length=2000)
    defects: str = Field(default="", max_length=2000)
    material: str = Field(default="", max_length=2000)
    foreign_firms: str = Field(default="", max_length=2000)

    @field_validator("weather")
    @classmethod
    def known_weather(cls, value: list[str]) -> list[str]:
        return [key for key in diary_docs.WEATHER if key in value]


class ReportIn(BaseModel):
    number: int = Field(ge=1, le=999_999)
    day: str
    data: ReportData
    version: int | None = None  # beim Ändern Pflicht


def _manager(db: Session, user: User, project_id: int) -> Project:
    project = get_project(db, user, project_id)
    if project_role(db, user, project) not in SITE_MANAGER_ROLES:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Das Bautagebuch führt nur die Bauleitung.")
    return project


def _who(user: User) -> str:
    return user.display_name or user.username


def _config(db: Session, project_id: int) -> dict:
    row = db.get(DiaryConfig, project_id)
    if row is None:
        return ConfigIn().model_dump()
    return {"order_no": row.order_no, "site1": row.site1, "site2": row.site2,
            "default_hours": row.default_hours, "persons": row.persons or [],
            "weather_place": row.weather_place or "", "reminder": row.reminder is not False}


def _duplicates(db: Session, project_id: int) -> set[str]:
    """Nachnamen, die in der Personenliste mehrfach vorkommen."""
    lasts = [p["last"].casefold() for p in _config(db, project_id)["persons"]]
    return {name for name in lasts if lasts.count(name) > 1}


# ---- Vorlage (eine je Server) ----

def template_path(settings: Settings) -> Path:
    return settings.data_dir / "bautagebuch_vorlage.xlsx"


@router.get("/template")
def template_info(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    path = template_path(settings)
    return {"present": path.is_file(), "can_upload": user.role == "admin",
            "modified": path.stat().st_mtime if path.is_file() else None}


@router.put("/template")
def upload_template(request: Request, file: UploadFile = File(...), user: User = Depends(require_admin),
                          db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    content = file.file.read(MAX_TEMPLATE_MB * 1024 * 1024 + 1)
    if len(content) > MAX_TEMPLATE_MB * 1024 * 1024:
        raise HTTPException(413, f"Vorlage größer als {MAX_TEMPLATE_MB} MB.")
    target = template_path(settings)
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix(f".{secrets.token_hex(4)}.part")
    try:
        part.write_bytes(content)
        try:  # nur annehmen, was sich auch ausfüllen lässt
            with zipfile.ZipFile(part) as archive:
                if sum(i.file_size for i in archive.infolist()) > 40 * 1024 * 1024:
                    raise diary_docs.TemplateError("Die Vorlage ist entpackt zu groß.")
            diary_docs.build_xlsx(part, {"number": 1, "day": date.today().isoformat(), "closed_by": "",
                                         "closed_day": "", "data": ReportData().model_dump()})
        except zipfile.BadZipFile:
            raise HTTPException(422, "Das ist keine Excel-Datei (.xlsx).") from None
        except diary_docs.TemplateError as exc:
            raise HTTPException(422, str(exc)) from None
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    audit.record(db, request, "diary_template_uploaded", user, "diary", {"bytes": len(content)})
    db.commit()
    return template_info(user, settings)


# ---- Stammdaten ----

@router.get("/{project_id}/config")
def get_config(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    _manager(db, user, project_id)
    return _config(db, project_id)


@router.put("/{project_id}/config")
def put_config(project_id: int, body: ConfigIn, request: Request, user: User = Depends(current_user),
               db: Session = Depends(get_db)) -> dict:
    _manager(db, user, project_id)
    row = db.get(DiaryConfig, project_id)
    if row is None:
        row = DiaryConfig(project_id=project_id)
        db.add(row)
    row.order_no, row.site1, row.site2 = body.order_no.strip(), body.site1.strip(), body.site2.strip()
    row.default_hours = body.default_hours
    row.persons = [p.model_dump() for p in body.persons]
    row.weather_place, row.reminder = body.weather_place.strip(), body.reminder
    audit.record(db, request, "diary_config_saved", user, f"project:{project_id}", {"persons": len(body.persons)})
    db.commit()
    return _config(db, project_id)


@router.get("/{project_id}/template-persons")
def persons_from_template(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db),
                          settings: Settings = Depends(get_settings)) -> list[dict]:
    _manager(db, user, project_id)
    path = template_path(settings)
    if not path.is_file():
        raise HTTPException(404, "Es ist noch keine Excel-Vorlage hochgeladen.")
    try:
        return diary_docs.template_persons(path)
    except diary_docs.TemplateError as exc:
        raise HTTPException(422, str(exc)) from None


# ---- Erinnerung und Wetter ----

def _today(settings: Settings) -> date:
    return datetime.now(tzinfo(settings)).date()


@router.get("/reminders")
def list_reminders(user: User = Depends(current_user), db: Session = Depends(get_db),
                   settings: Settings = Depends(get_settings)) -> list[dict]:
    return reminders.for_user(db, user, _today(settings))


@router.post("/{project_id}/skip-day")
def skip_day(project_id: int, body: DayIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """„An diesem Tag war niemand auf der Baustelle“ - dann wird nicht mehr daran erinnert."""
    _manager(db, user, project_id)
    day = valid_day(body.day, "Datum")
    row = db.get(DiaryConfig, project_id)
    if row is None:
        row = DiaryConfig(project_id=project_id)
        db.add(row)
    row.skipped_days = sorted({*(row.skipped_days or []), day})[-400:]
    db.commit()
    return {"ok": True}


@router.get("/{project_id}/weather")
def weather_suggestion(project_id: int, day: str, user: User = Depends(current_user), db: Session = Depends(get_db),
                       settings: Settings = Depends(get_settings)) -> dict:
    _manager(db, user, project_id)
    day = valid_day(day, "Datum")
    place = _config(db, project_id).get("weather_place", "") or db.get(Project, project_id).site_address
    if not place:
        raise HTTPException(409, "Zuerst die Adresse der Baustelle (oder unter Stammdaten den Ort) eintragen.")
    try:
        return weather.suggest(place, day, settings.timezone)
    except weather.WeatherError as exc:
        raise HTTPException(502, str(exc)) from None


# ---- Ablage im Projektordner ----

def _project_folder(settings: Settings, project: Project) -> Path:
    return settings.projects_dir / project.slug / "bautagebuch"


def _week_folder(day: str) -> str:
    iso = date.fromisoformat(day).isocalendar()
    return f"{iso[0]}/KW{iso[1]:02d}"


def _stem(report: DiaryReport) -> str:
    return f"Bautagebuch_Nr.{report.number}"


def _photo_folder(settings: Settings, project: Project, report_id: int) -> Path:
    return _project_folder(settings, project) / "fotos" / str(report_id)


def _photos(db: Session, report_id: int) -> list[DiaryPhoto]:
    return list(db.scalars(select(DiaryPhoto).where(DiaryPhoto.report_id == report_id).order_by(DiaryPhoto.id)))


def _as_dict(settings: Settings, report: DiaryReport) -> dict:
    closed_day = to_local(report.closed_at, tzinfo(settings)).strftime("%Y-%m-%d") if report.closed_at else ""
    return {"number": report.number, "day": report.day, "data": report.data, "closed_day": closed_day,
            "signatures": report.signatures or {},
            "closed_by": report.closed_by if report.closed else ""}


def _render(db: Session, settings: Settings, project: Project, report: DiaryReport, kind: str) -> bytes:
    template = template_path(settings)
    duplicates = _duplicates(db, project.id)
    if kind == "xlsx":
        if not template.is_file():
            raise HTTPException(409, "Für Excel zuerst die Vorlage hochladen (Administrator, unter Stammdaten).")
        try:
            return diary_docs.build_xlsx(template, _as_dict(settings, report), duplicates,
                                         _config(db, project.id)["default_hours"])
        except diary_docs.TemplateError as exc:
            raise HTTPException(422, str(exc)) from None
    folder = _photo_folder(settings, project, report.id)
    photos = [(folder / p.filename, p.caption) for p in _photos(db, report.id)]
    logo = diary_docs.template_logo(template) if template.is_file() else None
    return diary_docs.build_pdf(_as_dict(settings, report), logo, photos, duplicates)


def _remove_copies(settings: Settings, project: Project, day: str, number: int) -> None:
    folder = _project_folder(settings, project) / _week_folder(day)
    for kind in ("pdf", "xlsx"):
        (folder / f"Bautagebuch_Nr.{number}.{kind}").unlink(missing_ok=True)


def _store(db: Session, settings: Settings, project: Project, report: DiaryReport) -> bool:
    """Kopien im Projektordner erneuern. Ein Fehler hier darf das Speichern nicht scheitern lassen."""
    try:
        folder = _project_folder(settings, project) / _week_folder(report.day)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{_stem(report)}.pdf").write_bytes(_render(db, settings, project, report, "pdf"))
        if template_path(settings).is_file():
            (folder / f"{_stem(report)}.xlsx").write_bytes(_render(db, settings, project, report, "xlsx"))
        return True
    except Exception:  # noqa: BLE001 - z. B. volle Platte, Datei in Benutzung, geänderte Vorlage
        log.exception("Bautagebuch-Ablage fehlgeschlagen", extra={"report": report.id})
        return False


# ---- Berichte ----

def _summary(report: DiaryReport, photos: int) -> dict:
    data = report.data or {}
    persons = data.get("persons", [])
    return {"id": report.id, "number": report.number, "day": report.day, "closed": report.closed,
            "closed_by": report.closed_by if report.closed else "", "persons": len(persons),
            "hours": round(sum(p.get("hours") or 0 for p in persons), 2), "photos": photos,
            "preview": (data.get("work") or "").strip().split("\n")[0][:160], "updated_by": report.updated_by,
            "week": _week_folder(report.day).replace("/", " · ")}


def _full(db: Session, settings: Settings, report: DiaryReport, stored: bool = True) -> dict:
    photos = _photos(db, report.id)
    return {**_summary(report, len(photos)), "data": report.data, "version": report.version,
            "closed_at": report.closed_at.isoformat() if report.closed_at else None,
            "photo_list": [{"id": p.id, "caption": p.caption,
                            "url": f"/api/diary/{report.project_id}/reports/{report.id}/photos/{p.id}"} for p in photos],
            "excel_cut": diary_docs.excel_overflow(report.data) if template_path(settings).is_file() else [],
            "signatures": report.signatures or {}, "stored": stored}


def _report(db: Session, user: User, project_id: int, report_id: int) -> tuple[Project, DiaryReport]:
    project = _manager(db, user, project_id)
    report = db.get(DiaryReport, report_id)
    if report is None or report.project_id != project.id:
        raise HTTPException(404, "Bericht nicht gefunden.")
    return project, report


def _open(report: DiaryReport) -> None:
    if report.closed:
        raise HTTPException(409, "Der Bericht ist abgeschlossen. Zum Ändern muss ihn ein Besitzer wieder öffnen.")


def _check_number(db: Session, project_id: int, number: int, own_id: int | None = None) -> None:
    other = db.scalar(select(DiaryReport.id).where(DiaryReport.project_id == project_id, DiaryReport.number == number))
    if other is not None and other != own_id:
        raise HTTPException(409, f"Bericht-Nr. {number} gibt es schon.")


def _next_number(db: Session, project_id: int) -> int:
    return (db.scalar(select(func.max(DiaryReport.number)).where(DiaryReport.project_id == project_id)) or 0) + 1


def _range(db: Session, project_id: int, date_from: str, date_to: str) -> list[DiaryReport]:
    stmt = select(DiaryReport).where(DiaryReport.project_id == project_id)
    if date_from:
        stmt = stmt.where(DiaryReport.day >= valid_day(date_from, "Von"))
    if date_to:
        stmt = stmt.where(DiaryReport.day <= valid_day(date_to, "Bis"))
    return list(db.scalars(stmt.order_by(DiaryReport.day.desc(), DiaryReport.number.desc()).limit(2000)))


@router.get("/{project_id}/reports")
def list_reports(project_id: int, date_from: str = "", date_to: str = "", user: User = Depends(current_user),
                 db: Session = Depends(get_db)) -> list[dict]:
    _manager(db, user, project_id)
    rows = _range(db, project_id, date_from, date_to)
    counts = dict(db.execute(select(DiaryPhoto.report_id, func.count()).where(
        DiaryPhoto.report_id.in_([r.id for r in rows])).group_by(DiaryPhoto.report_id)).all())
    return [_summary(r, counts.get(r.id, 0)) for r in rows]


@router.get("/{project_id}/suggest")
def suggest(project_id: int, day: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Vorbelegung für ein neues Blatt: Nummer, Stammdaten, Personen des letzten Berichts und die Tagesberichte."""
    _manager(db, user, project_id)
    day = valid_day(day, "Datum")
    config = _config(db, project_id)
    previous = db.scalar(select(DiaryReport).where(DiaryReport.project_id == project_id, DiaryReport.day < day)
                         .order_by(DiaryReport.day.desc(), DiaryReport.number.desc()).limit(1))
    same_day = db.scalar(select(DiaryReport.id).where(DiaryReport.project_id == project_id, DiaryReport.day == day)
                         .limit(1))
    entries = db.execute(select(WorkLog, User).join(User, User.id == WorkLog.user_id)
                         .where(WorkLog.project_id == project_id, WorkLog.day == day)
                         .order_by(WorkLog.id)).all()
    hours: dict[str, float] = {}
    for entry, author in entries:
        hours[_who(author)] = hours.get(_who(author), 0) + (entry.hours or 0)
    return {
        "number": _next_number(db, project_id), "day": day, "existing_id": same_day, "config": config,
        "previous": None if previous is None else {
            "day": previous.day, "persons": previous.data.get("persons", []),
            "devices": previous.data.get("devices", [])},
        "worklog": [{"name": _who(author), "text": entry.text} for entry, author in entries],
        "worklog_persons": [{"name": name, "hours": round(value, 2) or None} for name, value in hours.items()],
    }


@router.post("/{project_id}/reports", status_code=201)
def create_report(project_id: int, body: ReportIn, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project = _manager(db, user, project_id)
    _check_number(db, project_id, body.number)
    report = DiaryReport(project_id=project_id, number=body.number, day=valid_day(body.day, "Datum"),
                         data=body.data.model_dump(), created_by=_who(user), updated_by=_who(user))
    db.add(report)
    audit.record(db, request, "diary_report_created", user, f"project:{project_id}",
                 {"number": body.number, "day": body.day})
    try:
        db.commit()
    except IntegrityError:  # zwei Geräte gleichzeitig
        db.rollback()
        raise HTTPException(409, f"Bericht-Nr. {body.number} gibt es schon.") from None
    return _full(db, settings, report, _store(db, settings, project, report))


@router.get("/{project_id}/reports/{report_id}")
def get_report(project_id: int, report_id: int, user: User = Depends(current_user), db: Session = Depends(get_db),
               settings: Settings = Depends(get_settings)) -> dict:
    return _full(db, settings, _report(db, user, project_id, report_id)[1])


@router.put("/{project_id}/reports/{report_id}")
def update_report(project_id: int, report_id: int, body: ReportIn, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    if body.version != report.version:
        raise HTTPException(409, f"Inzwischen von {report.updated_by} geändert. Bitte den Bericht neu öffnen.")
    _check_number(db, project_id, body.number, report.id)
    old = (report.day, report.number)
    report.number, report.day = body.number, valid_day(body.day, "Datum")
    data = body.data.model_dump()
    if report.signatures and (data != report.data or report.day != old[0] or report.number != old[1]):
        report.signatures = None  # Unterschriften gelten nur für den unterschriebenen Stand
    report.data = data
    report.version += 1
    report.updated_by = _who(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, f"Bericht-Nr. {body.number} gibt es schon.") from None
    if old != (report.day, report.number):
        _remove_copies(settings, project, *old)
    return _full(db, settings, report, _store(db, settings, project, report))


@router.delete("/{project_id}/reports/{report_id}", status_code=204, response_model=None)
def delete_report(project_id: int, report_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> None:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    audit.record(db, request, "diary_report_deleted", user, f"project:{project_id}",
                 {"number": report.number, "day": report.day})
    day, number, rid = report.day, report.number, report.id
    db.execute(delete(DiaryPhoto).where(DiaryPhoto.report_id == rid))
    db.delete(report)
    db.commit()
    _remove_copies(settings, project, day, number)
    shutil.rmtree(_photo_folder(settings, project, rid), ignore_errors=True)


@router.post("/{project_id}/reports/{report_id}/close")
def close_report(project_id: int, report_id: int, request: Request, user: User = Depends(current_user),
                 db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    report.closed, report.closed_by, report.closed_at = True, _who(user), utcnow()
    report.version += 1
    audit.record(db, request, "diary_report_closed", user, f"project:{project_id}", {"number": report.number})
    db.commit()
    return _full(db, settings, report, _store(db, settings, project, report))


@router.post("/{project_id}/reports/{report_id}/reopen")
def reopen_report(project_id: int, report_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    get_project(db, user, project_id, "owner")
    if report.closed:
        report.closed, report.closed_by, report.closed_at = False, "", None
        report.version += 1
        audit.record(db, request, "diary_report_reopened", user, f"project:{project_id}", {"number": report.number})
        db.commit()
    return _full(db, settings, report, _store(db, settings, project, report))


# ---- Fotos ----

@router.post("/{project_id}/reports/{report_id}/photos", status_code=201)
def add_photo(project_id: int, report_id: int, file: UploadFile = File(...), caption: str = Form(""),
                    user: User = Depends(current_user), db: Session = Depends(get_db),
                    settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    if len(_photos(db, report.id)) >= MAX_PHOTOS:
        raise HTTPException(422, f"Höchstens {MAX_PHOTOS} Fotos je Bericht.")
    name = photos.store(file, _photo_folder(settings, project, report.id))
    db.add(DiaryPhoto(report_id=report.id, filename=name, caption=diary_docs.clean(caption).strip()[:200]))
    db.commit()
    return _full(db, settings, report, _store(db, settings, project, report))


def _photo(db: Session, report: DiaryReport, photo_id: int) -> DiaryPhoto:
    photo = db.get(DiaryPhoto, photo_id)
    if photo is None or photo.report_id != report.id:
        raise HTTPException(404, "Foto nicht gefunden.")
    return photo


@router.get("/{project_id}/reports/{report_id}/photos/{photo_id}")
def get_photo(project_id: int, report_id: int, photo_id: int, user: User = Depends(current_user),
              db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> FileResponse:
    project, report = _report(db, user, project_id, report_id)
    path = _photo_folder(settings, project, report.id) / _photo(db, report, photo_id).filename
    if not path.is_file():
        raise HTTPException(404, "Foto nicht gefunden.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@router.delete("/{project_id}/reports/{report_id}/photos/{photo_id}")
def delete_photo(project_id: int, report_id: int, photo_id: int, user: User = Depends(current_user),
                 db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    photo = _photo(db, report, photo_id)
    path = _photo_folder(settings, project, report.id) / photo.filename
    db.delete(photo)
    db.commit()
    path.unlink(missing_ok=True)
    return _full(db, settings, report, _store(db, settings, project, report))


# ---- Unterschriften ----

def _signature_image(data_url: str) -> str:
    """Nur ein echtes PNG annehmen und neu schreiben (klein, ohne Beiwerk)."""
    try:
        prefix, encoded = data_url.split(",", 1)
        if prefix != "data:image/png;base64":
            raise ValueError
        with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True)), formats=("PNG",)) as image:
            if image.width * image.height > 4_000_000:
                raise ValueError
            picture = image.convert("RGBA")
        picture.thumbnail((600, 200))
        out = io.BytesIO()
        picture.save(out, "PNG", optimize=True)
    except Exception:  # noqa: BLE001
        raise HTTPException(422, "Die Unterschrift konnte nicht gelesen werden.") from None
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode()


@router.post("/{project_id}/reports/{report_id}/signatures")
def sign(project_id: int, report_id: int, body: SignatureIn, request: Request, user: User = Depends(current_user),
         db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    """Einfache Unterschrift mit Finger oder Maus (keine qualifizierte elektronische Signatur). Auch nach dem
    Abschließen möglich, solange für die Seite noch niemand unterschrieben hat."""
    project, report = _report(db, user, project_id, report_id)
    signatures = dict(report.signatures or {})
    if report.closed and body.role in signatures:
        raise HTTPException(409, "Hier ist bereits unterschrieben.")
    signatures[body.role] = {"name": diary_docs.clean(body.name).replace("\n", " ").strip(),
                             "image": _signature_image(body.image), "day": _today(settings).isoformat()}
    report.signatures = signatures
    report.version += 1
    audit.record(db, request, "diary_report_signed", user, f"project:{project_id}",
                 {"number": report.number, "role": body.role, "name": signatures[body.role]["name"]})
    db.commit()
    return _full(db, settings, report, _store(db, settings, project, report))


@router.delete("/{project_id}/reports/{report_id}/signatures/{role}")
def unsign(project_id: int, report_id: int, role: str, request: Request, user: User = Depends(current_user),
           db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    project, report = _report(db, user, project_id, report_id)
    _open(report)
    signatures = {k: v for k, v in (report.signatures or {}).items() if k != role}
    report.signatures = signatures or None
    report.version += 1
    audit.record(db, request, "diary_signature_removed", user, f"project:{project_id}",
                 {"number": report.number, "role": role})
    db.commit()
    return _full(db, settings, report, _store(db, settings, project, report))


# ---- Herunterladen ----

def _attachment(content: bytes, media_type: str, filename: str) -> Response:
    return Response(content, media_type=media_type,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"})


@router.get("/{project_id}/reports/{report_id}/file")
def report_file(project_id: int, report_id: int, kind: str = Query("pdf", pattern="^(pdf|xlsx)$", alias="format"),
                user: User = Depends(current_user), db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings)) -> Response:
    project, report = _report(db, user, project_id, report_id)
    return _attachment(_render(db, settings, project, report, kind), "application/pdf" if kind == "pdf" else XLSX,
                       f"{_stem(report)}.{kind}")


@router.get("/{project_id}/zip")
def zip_reports(project_id: int, date_from: str = "", date_to: str = "",
                kind: str = Query("pdf", pattern="^(pdf|xlsx|both)$", alias="format"),
                user: User = Depends(current_user), db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings)) -> Response:
    project = _manager(db, user, project_id)
    rows = _range(db, project_id, date_from, date_to)
    if not rows:
        raise HTTPException(404, "In diesem Zeitraum gibt es keine Berichte.")
    if len(rows) > MAX_ZIP_REPORTS:
        raise HTTPException(422, f"Mehr als {MAX_ZIP_REPORTS} Berichte - bitte den Zeitraum eingrenzen.")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for report in rows:
            for ext in (("pdf", "xlsx") if kind == "both" else (kind,)):
                archive.writestr(f"{_week_folder(report.day)}/{_stem(report)}.{ext}",
                                 _render(db, settings, project, report, ext))
    span = f"_{date_from or rows[-1].day}_bis_{date_to or rows[0].day}"
    return _attachment(buffer.getvalue(), "application/zip", f"Bautagebuch{span}.zip")
