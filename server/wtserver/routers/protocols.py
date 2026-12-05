"""Protokolle: Excel-Vorlagen hochladen (Administratoren), je Projekt ausfüllen und die Prüfliste ausgeben."""
from __future__ import annotations

import io
import re
import secrets
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from wtserver import audit, protocols, reports
from wtserver.backup import PROTOCOL_DIR
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import CableTest, ProtocolRecord, ProtocolTemplate, User, utcnow
from wtserver.security import current_user, get_project, require_admin

router = APIRouter(prefix="/api/protocols", tags=["protocols"])

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_TEMPLATE_MB = 8
RESULT = {"offen": "offen", "ok": "in Ordnung", "fehler": "Fehler"}


class RecordIn(BaseModel):
    template_id: int
    sheet: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=200)
    values: dict[str, bool | str] = Field(default_factory=dict, max_length=600)


def _path(settings: Settings, template: ProtocolTemplate) -> Path:
    path = settings.data_dir / PROTOCOL_DIR / template.filename
    if not path.is_file():
        raise HTTPException(404, "Die Datei dieser Vorlage fehlt. Bitte neu hochladen.")
    return path


def _template(db: Session, template_id: int) -> ProtocolTemplate:
    template = db.get(ProtocolTemplate, template_id)
    if template is None:
        raise HTTPException(404, "Vorlage nicht gefunden.")
    return template


def _file(content: bytes, name: str, media: str = XLSX) -> Response:
    safe = re.sub(r"[^\w .()-]+", "_", name).strip() or "Protokoll.xlsx"
    return Response(content, media_type=media,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(safe)}"})


def _template_out(settings: Settings, t: ProtocolTemplate) -> dict[str, Any]:
    try:
        book = protocols.load(_path(settings, t))
        sheets = [{"name": s.title, "kind": "liste" if protocols.list_row(s) is not None else "formular"}
                  for s in book.worksheets]
    except Exception:  # noqa: BLE001 - fehlende oder unlesbare Datei: Vorlage bleibt sichtbar, ohne Blätter
        sheets = []
    return {"id": t.id, "name": t.name, "sheets": sheets, "uploaded_by": t.uploaded_by, "created_at": t.created_at}


@router.get("/templates")
def list_templates(_: User = Depends(current_user), db: Session = Depends(get_db),
                   settings: Settings = Depends(get_settings)) -> list[dict]:
    return [_template_out(settings, t) for t in db.scalars(select(ProtocolTemplate).order_by(ProtocolTemplate.name))]


@router.post("/templates", status_code=201)
def upload_template(request: Request, file: UploadFile = File(...), name: str = Form(""),
                    user: User = Depends(require_admin), db: Session = Depends(get_db),
                    settings: Settings = Depends(get_settings)) -> dict:
    content = file.file.read(MAX_TEMPLATE_MB * 1024 * 1024 + 1)
    if len(content) > MAX_TEMPLATE_MB * 1024 * 1024:
        raise HTTPException(413, f"Vorlage größer als {MAX_TEMPLATE_MB} MB.")
    try:
        if not (file.filename or "").lower().endswith(".xlsx"):
            raise ValueError
        protocols.load(io.BytesIO(content))
    except Exception:  # noqa: BLE001 - jede Art unlesbarer Datei
        raise HTTPException(422, "Die Vorlage muss eine lesbare .xlsx-Datei sein.") from None
    folder = settings.data_dir / PROTOCOL_DIR
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{secrets.token_hex(8)}.xlsx"
    (folder / filename).write_bytes(content)
    title = (name.strip() or Path(file.filename).stem)[:200]
    template = ProtocolTemplate(name=title, filename=filename, uploaded_by=user.username)
    db.add(template)
    audit.record(db, request, "protocol_template_uploaded", user, "protocols", {"name": title})
    db.commit()
    return _template_out(settings, template)


@router.delete("/templates/{template_id}", status_code=204, response_model=None)
def delete_template(template_id: int, request: Request, user: User = Depends(require_admin),
                    db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> None:
    template = _template(db, template_id)
    used = db.scalar(select(func.count()).select_from(ProtocolRecord).where(ProtocolRecord.template_id == template.id))
    if used:
        raise HTTPException(409, f"Mit dieser Vorlage sind noch {used} Protokolle ausgefüllt. Bitte erst diese löschen "
                                 "oder die neue Fassung zusätzlich hochladen.")
    audit.record(db, request, "protocol_template_deleted", user, "protocols", {"name": template.name})
    (settings.data_dir / PROTOCOL_DIR / template.filename).unlink(missing_ok=True)
    db.delete(template)
    db.commit()


@router.get("/templates/{template_id}/download")
def download_template(template_id: int, _: User = Depends(current_user), db: Session = Depends(get_db),
                      settings: Settings = Depends(get_settings)) -> Response:
    template = _template(db, template_id)
    return _file(_path(settings, template).read_bytes(), f"{template.name}.xlsx")


def _form(settings: Settings, template: ProtocolTemplate, sheet: str) -> dict[str, Any]:
    book = protocols.load(_path(settings, template))
    if sheet not in book.sheetnames:
        raise HTTPException(404, f"Die Vorlage hat kein Blatt „{sheet}“.")
    return protocols.form(book[sheet])


@router.get("/templates/{template_id}/form")
def template_form(template_id: int, sheet: str, _: User = Depends(current_user), db: Session = Depends(get_db),
                  settings: Settings = Depends(get_settings)) -> dict:
    return _form(settings, _template(db, template_id), sheet)


def _record_out(r: ProtocolRecord, names: dict[int, str]) -> dict[str, Any]:
    return {"id": r.id, "template_id": r.template_id, "template": names.get(r.template_id, ""), "sheet": r.sheet,
            "title": r.title, "values": r.values, "updated_by": r.updated_by, "updated_at": r.updated_at}


def _names(db: Session) -> dict[int, str]:
    return {t.id: t.name for t in db.scalars(select(ProtocolTemplate))}


def _checked(settings: Settings, db: Session, body: RecordIn) -> dict[str, Any]:
    """Nur Zellen annehmen, die das Blatt zum Ausfüllen vorsieht (die Vorlage kann sich geändert haben)."""
    layout = _form(settings, _template(db, body.template_id), body.sheet)
    allowed = {f["cell"] for f in layout["fields"]}
    for step in layout["steps"]:
        allowed |= {step["done"], step["remark"]}
    return {cell: (value if isinstance(value, bool) else value[:2000]) for cell, value in body.values.items()
            if cell in allowed}


@router.get("/{project_id}/records")
def list_records(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    get_project(db, user, project_id)
    rows = db.scalars(select(ProtocolRecord).where(ProtocolRecord.project_id == project_id)
                      .order_by(ProtocolRecord.updated_at.desc(), ProtocolRecord.id.desc()))
    names = _names(db)
    return [_record_out(r, names) for r in rows]


@router.post("/{project_id}/records", status_code=201)
def create_record(project_id: int, body: RecordIn, user: User = Depends(current_user), db: Session = Depends(get_db),
                  settings: Settings = Depends(get_settings)) -> dict:
    get_project(db, user, project_id, "editor")
    record = ProtocolRecord(project_id=project_id, template_id=body.template_id, sheet=body.sheet,
                            title=body.title.strip(), values=_checked(settings, db, body),
                            updated_by=user.display_name or user.username)
    db.add(record)
    db.commit()
    return _record_out(record, _names(db))


def _record(db: Session, project_id: int, record_id: int) -> ProtocolRecord:
    record = db.get(ProtocolRecord, record_id)
    if record is None or record.project_id != project_id:
        raise HTTPException(404, "Protokoll nicht gefunden.")
    return record


@router.put("/{project_id}/records/{record_id}")
def update_record(project_id: int, record_id: int, body: RecordIn, user: User = Depends(current_user),
                  db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    get_project(db, user, project_id, "editor")
    record = _record(db, project_id, record_id)
    record.values = _checked(settings, db, body)
    record.template_id, record.sheet, record.title = body.template_id, body.sheet, body.title.strip()
    record.updated_by, record.updated_at = user.display_name or user.username, utcnow()
    db.commit()
    return _record_out(record, _names(db))


@router.delete("/{project_id}/records/{record_id}", status_code=204, response_model=None)
def delete_record(project_id: int, record_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db)) -> None:
    get_project(db, user, project_id, "editor")
    record = _record(db, project_id, record_id)
    audit.record(db, request, "protocol_deleted", user, f"project:{project_id}", {"title": record.title})
    db.delete(record)
    db.commit()


@router.get("/{project_id}/records/{record_id}/xlsx")
def record_xlsx(project_id: int, record_id: int, user: User = Depends(current_user), db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings)) -> Response:
    get_project(db, user, project_id)
    record = _record(db, project_id, record_id)
    path = _path(settings, _template(db, record.template_id))
    try:
        content = protocols.fill(path, record.sheet, record.values)
    except KeyError:
        raise HTTPException(409, f"Das Blatt „{record.sheet}“ gibt es in der Vorlage nicht mehr.") from None
    return _file(content, f"{record.title}.xlsx")


def test_rows(db: Session, project_id: int) -> list[dict[str, str]]:
    """Die Prüfliste: wer, wann, mit welchem Ergebnis."""
    tests = db.scalars(select(CableTest).where(CableTest.project_id == project_id).order_by(CableTest.id))
    return [{"nr": str(n), "kabel": t.cable_no, "pruefung": t.kind, "ergebnis": RESULT.get(t.result, t.result), "bemerkung": t.note,
             "geprueft_von": t.tested_by, "datum": ".".join(reversed(t.tested_on.split("-"))) if t.tested_on else ""}
            for n, t in enumerate(tests, 1)]


TEST_HEADER = ["Nr.", "Kabel", "Prüfung", "Ergebnis", "Bemerkung", "Geprüft von", "Datum"]
TEST_WIDTHS = [6, 22, 16, 13, 40, 22, 12]


@router.get("/{project_id}/tests-export")
def export_tests(project_id: int, format: str = "xlsx", template_id: int | None = None,
                 user: User = Depends(current_user), db: Session = Depends(get_db),
                 settings: Settings = Depends(get_settings)) -> Response:
    project = get_project(db, user, project_id)
    rows = test_rows(db, project.id)
    name = f"Pruefprotokoll_{project.slug}"
    if template_id is not None:
        try:
            content = protocols.fill_list(_path(settings, _template(db, template_id)), project.name, rows)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return _file(content, f"{name}.xlsx")
    table = [list(row.values()) for row in rows]
    if format == "pdf":
        done = sum(r["ergebnis"] != "offen" for r in rows)
        content = reports.table_pdf(f"Prüfprotokoll – {project.name}", f"{done} von {len(rows)} Prüfungen erledigt",
                                    TEST_HEADER, table, TEST_WIDTHS)
        return _file(content, f"{name}.pdf", "application/pdf")
    return _file(reports.table_xlsx("Prüfprotokoll", TEST_HEADER, table, TEST_WIDTHS), f"{name}.xlsx")
