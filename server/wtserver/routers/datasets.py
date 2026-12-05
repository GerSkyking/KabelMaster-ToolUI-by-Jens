"""Datensätze (importierte Excel-Listen): Metadaten, Zeilen, Synchronisation, Analyse, Export, Share-Links."""
from __future__ import annotations

import json
import shutil
import tempfile
import uuid
from pathlib import Path
from datetime import timedelta
from typing import Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from core.cable.cable_analysis import CableColumns, analyze
from core.cable.forecast import ROUTE_MODES
from core.io.excel_reader import ExcelImportError
from wtserver import audit, backup as backup_engine, tabular
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.excel_styles import STYLE_KEY
from wtserver.models import Dataset, Project, Row, RowChange, ShareLink, User, purge_datasets, utcnow
from wtserver.routers.projects import project_file
from wtserver.security import current_user, get_dataset, get_project, new_share_token, project_role, share_creator_entitled
from wtserver.sync import SyncRequest, apply_ops, row_out, rows_since

router = APIRouter(prefix="/api", tags=["datasets"])

_SETTING_KEYS = {"mapping", "ignore_short", "min_length", "auto_date", "ignore_no_target", "table_layout", "forecast_route"}


def _valid_layout(value: object) -> bool:
    """Gemeinsames Tabellenlayout: {order: [str], hidden: [str], widths: {str: Zahl}} in vernünftiger Größe."""
    if not isinstance(value, dict):
        return False
    order, hidden, widths = value.get("order", []), value.get("hidden", []), value.get("widths", {})
    return (
        isinstance(order, list) and isinstance(hidden, list) and isinstance(widths, dict)
        and len(order) <= 500 and len(hidden) <= 500 and len(widths) <= 500
        and all(isinstance(k, str) and len(k) <= 300 for k in [*order, *hidden, *widths])
        and all(isinstance(w, (int, float)) and not isinstance(w, bool) for w in widths.values())
    )


MAPPING_KEYS = ("cable_id", "cross_section", "target_length", "start", "end", "pulled_length", "date")


class ImportIn(BaseModel):
    file: str
    name: str = ""
    mode: Literal["first", "sheet", "all"] = "first"  # erstes Blatt | ein Blatt | alle Blätter zu einer Liste
    sheet: str = ""


class UpdateIn(BaseModel):
    """Liste aus einer (neu hochgeladenen) Datei aktualisieren."""
    file: str
    mode: Literal["first", "sheet", "all"] = "first"
    sheet: str = ""
    key: str = ""  # Spalte, an der Zeilen wiedererkannt werden; leer = Kabelnummer aus der Zuordnung, sonst Reihenfolge
    keep_inputs: bool = True  # in der App eingetragene Werte (Von/Bis/gezogen/Datum) nicht überschreiben
    remove_missing: bool = False  # Zeilen, die in der Datei fehlen, entfernen
    only_columns: list[str] = Field(default_factory=list)  # nur diese Spalten übernehmen; leer = alle
    dry_run: bool = False  # nur zählen, nichts ändern


class DatasetPatch(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    settings: dict[str, Any] | None = None
    add_columns: list[str] = Field(default_factory=list, max_length=50)


class ShareIn(BaseModel):
    label: str = ""
    mode: str = Field(default="view", pattern="^(view|edit)$")
    hours: int | None = Field(default=None, ge=1, le=24 * 365)


def dataset_out(db: Session, user: User, dataset: Dataset) -> dict:
    return {
        "id": dataset.id,
        "project_id": dataset.project_id,
        "name": dataset.name,
        "source_file": dataset.source_file,
        "columns": dataset.columns,
        "settings": dataset.settings,
        "seq": dataset.project.seq,
        "role": project_role(db, user, dataset.project),
        "updated_at": dataset.updated_at,
    }


@router.post("/projects/{project_id}/datasets", status_code=201)
def import_dataset(
    project_id: int, body: ImportIn, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    project = get_project(db, user, project_id, "editor")
    path = project_file(settings, project, body.file)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Datei nicht gefunden.")
    settings_json: dict[str, Any] = {}
    default_name = path.stem
    try:
        if body.mode == "all":
            columns, rows, sheets, sheet_column = tabular.read_workbook(path)
            settings_json = {"sheets": sheets, "sheet_column": sheet_column}
        elif body.mode == "sheet":
            columns, rows = tabular.read_rows(path, body.sheet)
            default_name = f"{path.stem} - {body.sheet}"
        else:
            columns, rows = tabular.read_rows(path)
    except ExcelImportError as exc:
        raise HTTPException(422, str(exc)) from exc

    dataset = Dataset(project_id=project.id, name=body.name.strip() or default_name, source_file=path.name,
                      columns=columns, settings=settings_json)
    db.add(dataset)
    db.flush()
    project.seq += 1
    now = utcnow()
    db.execute(insert(Row), [  # ein Bulk-INSERT statt tausender Einzelobjekte
        {"dataset_id": dataset.id, "idx": i, "data": row, "rev": 1, "seq": project.seq, "deleted": False,
         "updated_at": now, "updated_by": user.username}
        for i, row in enumerate(rows)
    ])
    audit.record(db, request, "dataset_imported", user, f"dataset:{dataset.id}", {"file": path.name, "rows": len(rows)})
    db.commit()
    return dataset_out(db, user, dataset)


@router.get("/datasets/{dataset_id}")
def read_dataset(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    return dataset_out(db, user, get_dataset(db, user, dataset_id))


@router.patch("/datasets/{dataset_id}")
def update_dataset(
    dataset_id: int, body: DatasetPatch, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> dict:
    dataset = get_dataset(db, user, dataset_id, "editor")
    if body.name:
        dataset.name = body.name.strip()
    if body.settings is not None:
        accepted = {k: v for k, v in body.settings.items() if k in _SETTING_KEYS}
        if "table_layout" in accepted and accepted["table_layout"] is not None and not _valid_layout(accepted["table_layout"]):
            del accepted["table_layout"]
        if "forecast_route" in accepted and accepted["forecast_route"] not in ROUTE_MODES:
            del accepted["forecast_route"]
        merged = {**dataset.settings, **accepted}
        dataset.settings = merged
    new = [c.strip() for c in body.add_columns if c.strip() and c.strip() not in dataset.columns]
    if new:
        dataset.columns = [*dataset.columns, *dict.fromkeys(new)]
        dataset.project.seq += 1  # Clients erkennen so die geänderte Spaltenliste
    audit.record(db, request, "dataset_updated", user, f"dataset:{dataset.id}", {"new_columns": new})
    db.commit()
    return dataset_out(db, user, dataset)


@router.delete("/datasets/{dataset_id}", status_code=204, response_model=None)
def delete_dataset(
    dataset_id: int, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> None:
    dataset = get_dataset(db, user, dataset_id, "owner")
    audit.record(db, request, "dataset_deleted", user, f"dataset:{dataset.id}", {"name": dataset.name})
    purge_datasets(db, [dataset.id])
    db.delete(dataset)
    db.commit()


@router.get("/datasets/{dataset_id}/rows")
def read_rows(
    dataset_id: int, since: int = 0, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> dict:
    dataset = get_dataset(db, user, dataset_id)
    return {"seq": dataset.project.seq, "columns": dataset.columns,
            "rows": [row_out(r) for r in rows_since(db, dataset, since)]}


@router.post("/datasets/{dataset_id}/sync")
def sync_dataset(
    dataset_id: int, body: SyncRequest, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> dict:
    dataset = get_dataset(db, user, dataset_id, "editor")
    outcome = apply_ops(db, dataset, body.ops, user.username)
    changed = sum(1 for r in outcome["results"] if r["status"] != "error")
    audit.record(db, request, "dataset_sync", user, f"dataset:{dataset.id}",
                 {"ops": len(body.ops), "ok": changed, "via": getattr(request.state, "auth_method", "")})
    db.commit()
    return outcome


def _empty(value: Any) -> bool:
    return value is None or str(value).strip() == ""


def _norm_key(value: Any) -> str:
    return "" if _empty(value) else str(value).strip().casefold()


@router.post("/datasets/{dataset_id}/update")
def update_from_file(
    dataset_id: int, body: UpdateIn, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    """Aktualisiert die Liste aus einer neuen Version der Excel-Datei: bestehende Zeilen bleiben erhalten (samt
    Fortschritt), geänderte Werte werden übernommen, neue Zeilen ergänzt, fehlende auf Wunsch entfernt."""
    dataset = get_dataset(db, user, dataset_id, "editor")
    path = project_file(settings, dataset.project, body.file)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Datei nicht gefunden.")
    extra_settings: dict[str, Any] = {}
    try:
        if body.mode == "all":
            columns, new_rows, sheets, sheet_column = tabular.read_workbook(path)
            extra_settings = {"sheets": sheets, "sheet_column": sheet_column}
        elif body.mode == "sheet":
            columns, new_rows = tabular.read_rows(path, body.sheet)
        else:
            columns, new_rows = tabular.read_rows(path)
    except ExcelImportError as exc:
        raise HTTPException(422, str(exc)) from exc

    mapping = dataset.settings.get("mapping") or {}
    key_column = body.key or mapping.get("cable_id") or ""
    if key_column and (key_column not in columns or key_column not in dataset.columns):
        raise HTTPException(422,
                            f"Die Schlüsselspalte „{key_column}“ fehlt in der Datei oder in der Liste.")
    selected = set(body.only_columns) or None
    keep_columns = {mapping.get(k) for k in ("start", "end", "pulled_length", "date")} - {None, ""} if body.keep_inputs else set()

    project = db.scalar(select(Project).where(Project.id == dataset.project_id).with_for_update())
    seq = project.seq
    now, actor = utcnow(), user.username
    batch = uuid.uuid4().hex[:16]
    existing = list(db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False)).order_by(Row.idx, Row.id)))
    pool: dict[str, list[Row]] = {}
    for row in existing:
        pool.setdefault(_norm_key(row.data.get(key_column)) if key_column else str(row.idx), []).append(row)

    counts = {"updated": 0, "unchanged": 0, "added": 0, "removed": 0, "kept_missing": 0, "unkeyed": 0}
    matched: set[int] = set()
    inserts: list[dict[str, Any]] = []
    for position, new in enumerate(new_rows):
        k = _norm_key(new.get(key_column)) if key_column else str(position)
        candidates = pool.get(k) if k else None
        old = candidates.pop(0) if candidates else None
        if old is None:
            if key_column and not k:
                counts["unkeyed"] += 1
            counts["added"] += 1
            inserts.append({"idx": position, "data": new})
            continue
        matched.add(old.id)
        data = dict(old.data)
        for column in columns:
            if selected is not None and column not in selected:
                continue  # Spalte nicht ausgewählt
            if column in keep_columns and not _empty(old.data.get(column)):
                continue  # Eintrag aus der App behalten
            data[column] = new.get(column)
        if selected is None:
            if STYLE_KEY in new:
                data[STYLE_KEY] = new[STYLE_KEY]
            else:
                data.pop(STYLE_KEY, None)
        elif STYLE_KEY in new:  # Farben nur der gewählten Spalten
            merged = dict(data.get(STYLE_KEY) or {})
            for column in selected:
                if column in new[STYLE_KEY]:
                    merged[column] = new[STYLE_KEY][column]
                else:
                    merged.pop(column, None)
            data[STYLE_KEY] = merged
        if data == old.data and old.idx == position:
            counts["unchanged"] += 1
            continue
        for column in columns:
            if data.get(column) != old.data.get(column):
                db.add(RowChange(dataset_id=dataset.id, row_id=old.id, field=column, old=old.data.get(column),
                                 new=data.get(column), kind="import", batch=batch, by=actor))
        seq += 1
        old.data, old.idx = data, position
        old.rev, old.seq, old.updated_by, old.updated_at = old.rev + 1, seq, actor, now
        counts["updated"] += 1

    for row in existing:
        if row.id in matched:
            continue
        if body.remove_missing:
            seq += 1
            row.deleted, row.rev, row.seq, row.updated_by, row.updated_at = True, row.rev + 1, seq, actor, now
            db.add(RowChange(dataset_id=dataset.id, row_id=row.id, field="*", old=None, new=None, kind="delete",
                             batch=batch, by=actor))
            counts["removed"] += 1
        else:
            counts["kept_missing"] += 1

    if inserts:
        seq += 1
        db.execute(insert(Row), [{"dataset_id": dataset.id, "idx": item["idx"], "data": item["data"], "rev": 1, "seq": seq,
                                  "deleted": False, "updated_at": now, "updated_by": actor} for item in inserts])
    added_columns = [c for c in columns if c not in dataset.columns and (selected is None or c in selected)]
    if added_columns:
        dataset.columns = [*dataset.columns, *added_columns]
        seq += 1
    counts["new_columns"] = added_columns  # type: ignore[assignment]
    counts["key"] = key_column  # type: ignore[assignment]

    if body.dry_run:
        db.rollback()
        db.refresh(user)  # nach dem Rollback abgelaufen; die Middleware liest ihn noch
        return {**counts, "dry_run": True}
    project.seq = max(project.seq, seq)
    dataset.source_file = path.name
    if extra_settings:
        dataset.settings = {**dataset.settings, **extra_settings}
    dataset.updated_at = now
    audit.record(db, request, "dataset_updated_from_file", user, f"dataset:{dataset.id}",
                 {"file": path.name, **{k: v for k, v in counts.items() if isinstance(v, int)}})
    db.commit()
    return {**counts, "dry_run": False}


@router.post("/datasets/{dataset_id}/restore")
def restore_from_backup(
    dataset_id: int, request: Request, file: UploadFile = File(...), source: str = Form(""), apply: bool = Form(False), only_columns: str = Form(""),
    update: bool = Form(True), add_rows: bool | None = Form(None), remove_rows: bool | None = Form(None),
    only_rows: str = Form(""),
    user: User = Depends(current_user), db: Session = Depends(get_db), settings: Settings = Depends(get_settings),
) -> dict:
    """Stellt diese eine Liste aus einem heruntergeladenen Backup (ZIP) wieder her. Ohne `apply` nur Vorschau.
    Gilt für Bearbeiter des Projekts, nicht nur für Administratoren; vorher wird das Projekt automatisch gesichert."""
    dataset = get_dataset(db, user, dataset_id, "editor")
    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp:
        shutil.copyfileobj(file.file, tmp)
    path = Path(tmp.name)
    try:
        try:
            data = backup_engine.load_archive(path)
        except backup_engine.BackupError as exc:
            raise HTTPException(422, str(exc)) from exc
        item, options = backup_engine.find_dataset(data, dataset.project.slug, dataset.name, source)
        out: dict[str, Any] = {"options": options, "source": f"{dataset.project.slug}/{dataset.name}" if not source else source,
                               "found": item is not None, "created": data["manifest"].get("created"), "applied": False}
        if item is None:
            return out
        current = {r.idx: r.data for r in db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))
                                                     .order_by(Row.idx, Row.id))}
        try:
            wanted = [str(c) for c in json.loads(only_columns)] if only_columns else []
        except ValueError as exc:
            raise HTTPException(422, "Ungültige Spaltenauswahl.") from exc
        try:
            rows_sel = {int(i) for i in json.loads(only_rows)} if only_rows else None
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, "Ungültige Zeilenauswahl.") from exc
        # Ohne Angabe: bei Spaltenauswahl keine Zeilen ergänzen/entfernen, sonst alles wie im Backup
        add = add_rows if add_rows is not None else not wanted
        remove = remove_rows if remove_rows is not None else not wanted
        out["columns"] = [c for c in item["columns"]]
        out["diff"] = backup_engine.diff_dataset(dataset.columns, current, item, wanted, update, add, remove, rows_sel)
        if apply:
            if wanted or rows_sel is not None or not (update and add and remove):
                out["result"] = backup_engine.restore_merge(db, settings, dataset.project, dataset, item, wanted, update,
                                                            add, remove, user.username, rows_sel)
            else:
                out["result"] = backup_engine.restore_dataset(db, settings, dataset.project, dataset, item, user.username)
            audit.record(db, request, "dataset_restored_from_backup", user, f"dataset:{dataset.id}", out["result"])
            db.commit()
            out["applied"] = True
        return out
    finally:
        path.unlink(missing_ok=True)


@router.post("/datasets/{dataset_id}/restore/export")
def export_backup_list(
    dataset_id: int, file: UploadFile = File(...), source: str = Form(""),
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> Response:
    """Die Liste aus dem hochgeladenen Backup (ZIP) direkt als Excel-Datei herunterladen."""
    dataset = get_dataset(db, user, dataset_id, "editor")
    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp:
        shutil.copyfileobj(file.file, tmp)
    path = Path(tmp.name)
    try:
        try:
            data = backup_engine.load_archive(path)
        except backup_engine.BackupError as exc:
            raise HTTPException(422, str(exc)) from exc
    finally:
        path.unlink(missing_ok=True)
    item, _ = backup_engine.find_dataset(data, dataset.project.slug, dataset.name, source)
    if item is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Diese Liste gibt es im Backup nicht.")
    rows = [r["data"] for r in sorted(item["rows"], key=lambda r: r["idx"])]
    content = tabular.to_workbook_bytes(item["columns"], rows, item["name"], item["settings"])
    return Response(
        content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(item['name'] + ' (Backup).xlsx')}"},
    )


def _live_rows(db: Session, dataset: Dataset) -> list[dict[str, Any]]:
    rows = db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False)).order_by(Row.idx, Row.id))
    return [r.data for r in rows]


@router.get("/datasets/{dataset_id}/export")
def export_dataset(
    dataset_id: int, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> Response:
    dataset = get_dataset(db, user, dataset_id)
    content = tabular.to_workbook_bytes(dataset.columns, _live_rows(db, dataset), dataset.name, dataset.settings)
    audit.record(db, request, "dataset_exported", user, f"dataset:{dataset.id}")
    db.commit()
    filename = quote(f"{dataset.name}.xlsx")
    return Response(
        content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )


@router.get("/datasets/{dataset_id}/analysis")
def dataset_analysis(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Kabelzug-Stand je Querschnitt, berechnet mit derselben Logik wie die Desktop-App (core/cable)."""
    dataset = get_dataset(db, user, dataset_id)
    mapping = dataset.settings.get("mapping") or {}
    required = [k for k in MAPPING_KEYS if k != "date"]
    if any(mapping.get(k) not in dataset.columns for k in required):
        raise HTTPException(status.HTTP_409_CONFLICT, "Spaltenzuordnung für den Kabelzug ist unvollständig.")
    frame = tabular.build_dataframe(dataset.columns, _live_rows(db, dataset))
    columns = CableColumns(**{k: mapping.get(k) or "" for k in MAPPING_KEYS})
    result = analyze(frame, columns, bool(dataset.settings.get("ignore_short")),
                     float(dataset.settings.get("min_length") or 0),
                     bool(dataset.settings.get("ignore_no_target")))

    def stats(g) -> dict:
        return {"label": g.label, "total": g.total, "done": g.done, "open": g.open,
                "percent": round(g.percent_count, 1), "meters_total": g.meters_total,
                "meters_done": g.meters_done, "meters_open": g.meters_open,
                "percent_meters": round(g.percent_meters, 1)}

    return {"groups": [stats(g) for g in result.groups], "total": stats(result.total), "ignored": result.ignored}


# ---- Share-Links (temporärer Zugriff für Externe) ----

@router.get("/datasets/{dataset_id}/shares")
def list_shares(dataset_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    dataset = get_dataset(db, user, dataset_id, "owner")
    links = db.scalars(select(ShareLink).where(ShareLink.dataset_id == dataset.id).order_by(ShareLink.id.desc()))
    result = []
    for s in links:
        creator = db.get(User, s.created_by) if s.created_by else None
        result.append({"id": s.id, "label": s.label, "mode": s.mode, "expires_at": s.expires_at,
                       "revoked": s.revoked, "created_at": s.created_at,
                       "created_by": creator.username if creator else "",
                       "inactive": not share_creator_entitled(db, s)})
    return result


@router.post("/datasets/{dataset_id}/shares", status_code=201)
def create_share(
    dataset_id: int, body: ShareIn, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    dataset = get_dataset(db, user, dataset_id, "owner")
    token, token_hash = new_share_token()
    hours = body.hours or settings.share_default_hours
    link = ShareLink(dataset_id=dataset.id, token_hash=token_hash, label=body.label, mode=body.mode,
                     created_by=user.id, expires_at=utcnow() + timedelta(hours=hours))
    db.add(link)
    db.flush()
    audit.record(db, request, "share_created", user, f"dataset:{dataset.id}", {"mode": body.mode, "hours": hours})
    db.commit()
    # Der Klartext-Token wird nur dieses eine Mal ausgegeben
    return {"id": link.id, "url": f"{settings.base_url.rstrip('/')}/s/{token}", "expires_at": link.expires_at,
            "mode": link.mode}


@router.delete("/datasets/{dataset_id}/shares/{share_id}", status_code=204, response_model=None)
def revoke_share(
    dataset_id: int, share_id: int, request: Request,
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> None:
    dataset = get_dataset(db, user, dataset_id, "owner")
    link = db.get(ShareLink, share_id)
    if link is None or link.dataset_id != dataset.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Link nicht gefunden.")
    link.revoked = True
    audit.record(db, request, "share_revoked", user, f"dataset:{dataset.id}", {"share": share_id})
    db.commit()
