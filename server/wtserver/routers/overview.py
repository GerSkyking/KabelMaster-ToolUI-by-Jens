"""Übersicht je Projekt/Liste: gezogene und fehlende Kabel je Querschnitt, Prognose (auch als Excel),
Tagesbericht (TXT) und die Kalenderansicht der Tage mit gezogenen Kabeln."""
from __future__ import annotations

import io
from datetime import date, datetime
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from core.export.safe_cells import as_text
from core.cable.cable_analysis import CableColumns, analyze, parse_number
from core.cable.forecast import ROUTE_CABINET, ROUTE_MODES, ForecastResult, SectionForecast, forecast
from core.cable.report import daily_report_text, day_totals
from wtserver import audit
from wtserver.db import get_db
from wtserver.models import Conflict, Dataset, User
from wtserver.routers.datasets import MAPPING_KEYS
from wtserver.routers.tools import label_columns, load_frame
from wtserver.security import current_user, get_dataset, get_project
from wtserver.sync import apply_values

router = APIRouter(prefix="/api", tags=["overview"])

FORECAST_COLUMN = "prognostizierte Länge"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
BASIS_TEXT = {"done": "gezogen", "route": "gleiche Strecke", "ratio": "Verhältnis Ist/Soll", "soll": "Soll-Länge"}


class ForecastWriteIn(BaseModel):
    only_empty: bool = True


def _mapping(dataset: Dataset) -> dict[str, str | None]:
    return dict(dataset.settings.get("mapping") or {})


def route_mode(dataset: Dataset) -> str:
    mode = dataset.settings.get("forecast_route")
    return mode if mode in ROUTE_MODES else ROUTE_CABINET


def run_forecast(dataset: Dataset, frame) -> ForecastResult:
    return forecast(frame, _mapping(dataset), bool(dataset.settings.get("ignore_short")),
                    float(dataset.settings.get("min_length") or 0), bool(dataset.settings.get("ignore_no_target")),
                    route_mode=route_mode(dataset))


def cable_ready(dataset: Dataset) -> bool:
    mapping = _mapping(dataset)
    return all(mapping.get(k) in dataset.columns for k in MAPPING_KEYS if k != "date")


def _section(s: SectionForecast) -> dict[str, Any]:
    return {"label": s.label, "total": s.total, "done": s.done, "open": s.open,
            "percent": round(100.0 * s.done / s.total, 1) if s.total else 0.0,
            "planned_m": round(s.planned_m, 2), "done_m": round(s.done_m, 2),
            "predicted_open_m": round(s.predicted_open_m, 2), "forecast_m": round(s.forecast_m, 2),
            "delta_m": round(s.delta_m, 2), "delta_percent": round(s.delta_percent, 1),
            "basis": s.basis_counts}


def dataset_overview(db: Session, dataset: Dataset) -> dict[str, Any]:
    out: dict[str, Any] = {"id": dataset.id, "name": dataset.name, "ready": cable_ready(dataset)}
    pending = db.scalars(select(Conflict.id).where(Conflict.dataset_id == dataset.id, Conflict.status == "pending")).all()
    out["conflicts"] = len(pending)
    if not out["ready"]:
        return out
    mapping = _mapping(dataset)
    frame = load_frame(db, dataset)
    ignore = bool(dataset.settings.get("ignore_short"))
    min_length = float(dataset.settings.get("min_length") or 0)
    no_target = bool(dataset.settings.get("ignore_no_target"))
    cols = CableColumns(**{k: mapping.get(k) or "" for k in MAPPING_KEYS})
    result = run_forecast(dataset, frame)
    out["route_mode"] = route_mode(dataset)
    out["sections"] = [_section(s) for s in result.sections]
    out["total"] = _section(result.total)
    out["has_routes"] = bool(mapping.get("target1") in dataset.columns or mapping.get("target2") in dataset.columns)
    analysis = analyze(frame, cols, ignore, min_length, no_target)
    out["ignored"] = analysis.ignored
    labeled = label_columns(dataset)
    if labeled:
        out["labeled"] = {t: int(frame[c].map(lambda v: v is not None and str(v).strip() != "").sum())
                          for t, c in labeled.items()}
        out["labeled"]["rows"] = len(frame)
    return out


@router.get("/projects/{project_id}/overview")
def project_overview(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    project = get_project(db, user, project_id)
    datasets = [dataset_overview(db, d) for d in project.datasets]
    return {"project": {"id": project.id, "name": project.name}, "datasets": datasets,
            "conflicts": sum(d["conflicts"] for d in datasets)}


@router.get("/datasets/{dataset_id}/overview")
def overview(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    return dataset_overview(db, get_dataset(db, user, dataset_id))


@router.get("/datasets/{dataset_id}/forecast")
def forecast_rows(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Prognose je offenem Kabel (Zeilen-ID -> Länge + Grundlage)."""
    dataset = get_dataset(db, user, dataset_id)
    if not cable_ready(dataset):
        raise HTTPException(status.HTTP_409_CONFLICT, "Spaltenzuordnung für den Kabelzug ist unvollständig.")
    result = run_forecast(dataset, load_frame(db, dataset))
    return {"rows": {str(i): {"length": r.length, "basis": r.basis, "route": r.route} for i, r in result.rows.items()}}


@router.post("/datasets/{dataset_id}/forecast/write")
def write_forecast(
    dataset_id: int, body: ForecastWriteIn, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> dict:
    """Schreibt die Prognose in die Spalte 'prognostizierte Länge' (wird bei Bedarf angelegt)."""
    dataset = get_dataset(db, user, dataset_id, "editor")
    if not cable_ready(dataset):
        raise HTTPException(status.HTTP_409_CONFLICT, "Spaltenzuordnung für den Kabelzug ist unvollständig.")
    mapping = _mapping(dataset)
    if mapping.get("forecast") not in dataset.columns:
        if FORECAST_COLUMN not in dataset.columns:
            dataset.columns = [*dataset.columns, FORECAST_COLUMN]
            dataset.project.seq += 1
        mapping["forecast"] = FORECAST_COLUMN
        dataset.settings = {**dataset.settings, "mapping": mapping}
    column = mapping["forecast"]
    frame = load_frame(db, dataset)
    result = run_forecast(dataset, frame)
    patch: dict[int, dict[str, Any]] = {}
    for row_id, item in result.rows.items():
        if item.basis == "done" or item.length is None:
            continue
        if body.only_empty and column in frame.columns and frame.at[row_id, column] not in (None, ""):
            continue
        patch[int(row_id)] = {column: item.length}
    touched = apply_values(db, dataset, patch, user.username, "forecast")
    audit.record(db, request, "forecast_written", user, f"dataset:{dataset.id}", {"rows": touched})
    db.commit()
    return {"changed": touched, "column": column, "seq": dataset.project.seq}


def _parse(value: str) -> date | None:
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(422, "Datum bitte als JJJJ-MM-TT angeben.") from exc


def _txt(text: str, name: str) -> Response:
    return Response(text.encode("utf-8-sig"), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


@router.get("/datasets/{dataset_id}/report.txt")
def dataset_report(
    dataset_id: int, request: Request, start: str = "", end: str = "",
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> Response:
    dataset = get_dataset(db, user, dataset_id)
    if not cable_ready(dataset):
        raise HTTPException(status.HTTP_409_CONFLICT, "Spaltenzuordnung für den Kabelzug ist unvollständig.")
    text = daily_report_text(load_frame(db, dataset), _mapping(dataset), dataset.name, _parse(start), _parse(end))
    audit.record(db, request, "report_created", user, f"dataset:{dataset.id}")
    db.commit()
    return _txt(text, f"Tagesbericht_{dataset.name}_{datetime.now():%Y-%m-%d}.txt")


@router.get("/projects/{project_id}/report.txt")
def project_report(
    project_id: int, request: Request, start: str = "", end: str = "",
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> Response:
    project = get_project(db, user, project_id)
    parts = [daily_report_text(load_frame(db, d), _mapping(d), f"{project.name} / {d.name}", _parse(start), _parse(end))
             for d in project.datasets if cable_ready(d)]
    if not parts:
        raise HTTPException(status.HTTP_409_CONFLICT, "Keine Liste mit vollständiger Kabelzug-Zuordnung im Projekt.")
    audit.record(db, request, "report_created", user, f"project:{project.id}")
    db.commit()
    return _txt("\n".join(parts), f"Tagesbericht_{project.name}_{datetime.now():%Y-%m-%d}.txt")


# ---- Prognose als Excel ----

_HEAD_FONT = Font(bold=True)
_HEAD_FILL = PatternFill("solid", fgColor="DDE7F3")
_TOTAL_FILL = PatternFill("solid", fgColor="F2F2F2")


def _sheet(ws, header: list[str], rows: list[list[Any]], total_rows: set[int] | None = None) -> None:
    ws.append(header)
    for cell in ws[1]:
        cell.font, cell.fill = _HEAD_FONT, _HEAD_FILL
    for i, row in enumerate(rows):
        ws.append(row)
        if total_rows and i in total_rows:
            for cell in ws[i + 2]:
                cell.font, cell.fill = _HEAD_FONT, _TOTAL_FILL
    as_text(ws)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for index, name in enumerate(header):
        width = max([len(str(name))] + [len(str(r[index])) for r in rows[:2000] if r[index] is not None])
        ws.column_dimensions[get_column_letter(index + 1)].width = min(max(width + 2, 8), 60)


def _section_row(s: SectionForecast, prefix: list[Any]) -> list[Any]:
    return [*prefix, s.label, s.total, s.done, s.open, round(100.0 * s.done / s.total, 1) if s.total else 0.0,
            round(s.planned_m, 2), round(s.done_m, 2), round(s.predicted_open_m, 2), round(s.forecast_m, 2),
            round(s.delta_m, 2), round(s.delta_percent, 1)]


_SECTION_HEAD = ["Querschnitt", "Kabel", "Gezogen", "Offen", "Stand %", "Soll (m)", "Gezogen (m)",
                 "Prognose offen (m)", "Prognose gesamt (m)", "Abweichung (m)", "Abweichung %"]
_CABLE_HEAD = ["Kabel", "Querschnitt", "Ziel 1", "Ziel 2", "Strecke (Vergleich)", "Soll (m)", "Gezogen (m)",
               "Prognose (m)", "Abweichung zu Soll (m)", "Grundlage", "Datum"]


def _cable_rows(dataset: Dataset, frame, result: ForecastResult, prefix: list[Any]) -> list[list[Any]]:
    mapping = _mapping(dataset)

    def cell(row, key: str) -> Any:
        column = mapping.get(key)
        if not column or column not in frame.columns:
            return None
        value = row[column]
        return None if value is None or (isinstance(value, float) and value != value) else value

    out = []
    for index, row in frame.iterrows():
        item = result.rows.get(index)
        if item is None:  # ignoriert (kurze Enden, ohne Soll)
            continue
        soll = parse_number(cell(row, "target_length"))
        pulled = parse_number(cell(row, "pulled_length"))
        delta = round(item.length - soll, 2) if item.length is not None and soll else None
        out.append([*prefix, cell(row, "cable_id"), cell(row, "cross_section"), cell(row, "target1"),
                    cell(row, "target2"), item.route, soll, pulled if pulled and pulled > 0 else None, item.length,
                    delta, BASIS_TEXT.get(item.basis, item.basis), cell(row, "date")])
    return out


def _xlsx(wb: Workbook, name: str) -> Response:
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type=XLSX,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


def _forecast_workbook(parts: list[tuple[Dataset, Any, ForecastResult]], with_list: bool) -> Workbook:
    wb = Workbook()
    summary = wb.active
    summary.title = "Übersicht"
    rows: list[list[Any]] = []
    totals: set[int] = set()
    for dataset, _, result in parts:
        prefix = [dataset.name] if with_list else []
        rows += [_section_row(s, prefix) for s in result.sections]
        totals.add(len(rows))
        rows.append(_section_row(result.total, prefix))
    _sheet(summary, (["Liste"] if with_list else []) + _SECTION_HEAD, rows, totals)
    cables = wb.create_sheet("Kabel")
    _sheet(cables, (["Liste"] if with_list else []) + _CABLE_HEAD,
           [r for d, f, res in parts for r in _cable_rows(d, f, res, [d.name] if with_list else [])])
    return wb


@router.get("/datasets/{dataset_id}/forecast.xlsx")
def forecast_xlsx(dataset_id: int, request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db)) -> Response:
    """Prognose-Tabelle als Excel: Blatt "Übersicht" je Querschnitt und Blatt "Kabel" mit jedem Kabel."""
    dataset = get_dataset(db, user, dataset_id)
    if not cable_ready(dataset):
        raise HTTPException(status.HTTP_409_CONFLICT, "Spaltenzuordnung für den Kabelzug ist unvollständig.")
    frame = load_frame(db, dataset)
    wb = _forecast_workbook([(dataset, frame, run_forecast(dataset, frame))], with_list=False)
    audit.record(db, request, "forecast_exported", user, f"dataset:{dataset.id}")
    db.commit()
    return _xlsx(wb, f"Prognose_{dataset.name}_{datetime.now():%Y-%m-%d}.xlsx")


@router.get("/projects/{project_id}/forecast.xlsx")
def project_forecast_xlsx(project_id: int, request: Request, user: User = Depends(current_user),
                          db: Session = Depends(get_db)) -> Response:
    project = get_project(db, user, project_id)
    parts = []
    for dataset in project.datasets:
        if cable_ready(dataset):
            frame = load_frame(db, dataset)
            parts.append((dataset, frame, run_forecast(dataset, frame)))
    if not parts:
        raise HTTPException(status.HTTP_409_CONFLICT, "Keine Liste mit vollständiger Kabelzug-Zuordnung im Projekt.")
    audit.record(db, request, "forecast_exported", user, f"project:{project.id}")
    db.commit()
    return _xlsx(_forecast_workbook(parts, with_list=True), f"Prognose_{project.name}_{datetime.now():%Y-%m-%d}.xlsx")


# ---- Kalender: Tage mit gezogenen Kabeln ----

def _days_out(totals: dict[date, tuple[int, float]]) -> list[dict[str, Any]]:
    return [{"day": d.isoformat(), "count": c, "meters": round(m, 2)} for d, (c, m) in sorted(totals.items())]


@router.get("/datasets/{dataset_id}/report/days")
def report_days(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    dataset = get_dataset(db, user, dataset_id)
    if not cable_ready(dataset):
        return []
    return _days_out(day_totals(load_frame(db, dataset), _mapping(dataset)))


@router.get("/projects/{project_id}/report/days")
def project_report_days(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    project = get_project(db, user, project_id)
    merged: dict[date, tuple[int, float]] = {}
    for dataset in project.datasets:
        if cable_ready(dataset):
            for d, (c, m) in day_totals(load_frame(db, dataset), _mapping(dataset)).items():
                pc, pm = merged.get(d, (0, 0.0))
                merged[d] = (pc + c, pm + m)
    return _days_out(merged)
