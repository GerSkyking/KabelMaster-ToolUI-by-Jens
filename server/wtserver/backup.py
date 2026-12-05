"""Sicherungen (ZIP mit JSON), Versionsvergleich und Wiederherstellung je Projekt.

Eine Sicherung enthält Projekte, Mitglieder (nach Benutzername), Listen mit allen Zeilen, Notizen, das Bautagebuch,
Mängel, Trommeln, Prüflisten, Textbausteine, Vorlagen, die Bautagebuch-Excel-Vorlage und optional die Excel-Dateien
der Projektordner samt Fotos. Zeilen werden beim Vergleich über (Projekt, Liste, Zeilennummer) zugeordnet.
"""
from __future__ import annotations

import json
import logging
import re
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.io.zip_limits import MAX_EXPANDED_BYTES, ZipTooLargeError, check_zip
from wtserver import alerts, backup_target, daily_reminders
from wtserver.config import Settings
from wtserver.excel_styles import STYLE_KEY
from wtserver.models import (DEFAULT_TEST, Attachment, Backup, CableTest, Dataset, Defect, DiaryConfig, DiaryPhoto, DiaryReport, Drum,
                             DrumPull, Note, Project, ProjectMember, ProtocolRecord, ProtocolTemplate, Row, RowChange,
                             Snippet, Template, User, utcnow)
from wtserver.security import find_user_by_name

log = logging.getLogger("wtserver.backup")
FORMAT_VERSION = 1
MAX_DIFF_ITEMS = 1000
DIARY_TEMPLATE = "bautagebuch_vorlage.xlsx"  # in DATA_DIR und im Archiv
PROTOCOL_DIR = "protokolle"  # Protokoll-Vorlagen, in DATA_DIR und im Archiv

# Spalten der einfachen Projekttabellen, wie sie gesichert werden
_PLACES = ("site_address", "hotel_name", "hotel_address")
_DEFECT = ("title", "description", "place", "assignee", "status", "due", "created_by", "updated_by", "uid")
_ATTACHMENT = ("kind", "ref", "filename", "caption", "created_by")
_DRUM = ("label", "cable_type", "length", "location", "note", "created_by", "kind", "start_mark")
_PULL = ("cable_no", "length", "by", "start_mark", "end_mark", "from_cable")
_TEST = ("cable_no", "kind", "result", "note", "tested_by", "tested_on", "created_by")


class BackupError(ValueError):
    pass


# ---- Erzeugen ----

def _diary_snapshot(db: Session, project_id: int) -> dict[str, Any]:
    config = db.get(DiaryConfig, project_id)
    reports = []
    for r in db.scalars(select(DiaryReport).where(DiaryReport.project_id == project_id).order_by(DiaryReport.number)):
        photos = db.scalars(select(DiaryPhoto).where(DiaryPhoto.report_id == r.id).order_by(DiaryPhoto.id))
        reports.append({"id": r.id, "signatures": r.signatures, "number": r.number, "day": r.day, "data": r.data, "closed": r.closed,
                        "closed_by": r.closed_by, "closed_at": r.closed_at.isoformat() if r.closed_at else None,
                        "by": r.updated_by, "photos": [{"file": p.filename, "caption": p.caption} for p in photos]})
    return {"config": None if config is None else {
        "order_no": config.order_no, "site1": config.site1, "site2": config.site2,
        "default_hours": config.default_hours, "persons": config.persons, "weather_place": config.weather_place,
        "reminder": config.reminder, "skipped_days": config.skipped_days}, "reports": reports}


def _values(item: Any, fields: tuple[str, ...]) -> dict[str, Any]:
    return {f: getattr(item, f) for f in fields}


def _of(db: Session, model, project_id: int) -> list[Any]:
    return list(db.scalars(select(model).where(model.project_id == project_id).order_by(model.id)))


def _extras_snapshot(db: Session, project_id: int) -> dict[str, Any]:
    drums = [{**_values(d, _DRUM), "pulls": [
        {**_values(p, _PULL), "at": p.at.isoformat()}
        for p in db.scalars(select(DrumPull).where(DrumPull.drum_id == d.id).order_by(DrumPull.id))]}
        for d in _of(db, Drum, project_id)]
    return {"defects": [_values(d, _DEFECT) for d in _of(db, Defect, project_id)], "drums": drums,
            "tests": [_values(t, _TEST) for t in _of(db, CableTest, project_id)],
            "attachments": [_values(a, _ATTACHMENT) for a in _of(db, Attachment, project_id)],
            "protocols": _protocol_snapshot(db, project_id)}


def _protocol_snapshot(db: Session, project_id: int) -> list[dict[str, Any]]:
    result = []
    for record in _of(db, ProtocolRecord, project_id):
        template = db.get(ProtocolTemplate, record.template_id)
        if template is not None:
            result.append({"template": template.filename, "template_name": template.name, "sheet": record.sheet,
                           "title": record.title, "values": record.values, "by": record.updated_by})
    return result


def snapshot(db: Session, project_ids: list[int] | None = None) -> dict[str, Any]:
    query = select(Project).order_by(Project.id)
    if project_ids is not None:
        query = query.where(Project.id.in_(project_ids))
    projects = []
    for project in db.scalars(query):
        members = db.execute(select(User.username, ProjectMember.role).join(
            ProjectMember, ProjectMember.user_id == User.id).where(ProjectMember.project_id == project.id)).all()
        datasets = []
        for dataset in project.datasets:
            rows = db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))
                              .order_by(Row.idx, Row.id))
            datasets.append({"name": dataset.name, "source_file": dataset.source_file, "columns": dataset.columns,
                             "settings": dataset.settings,
                             "rows": [{"idx": r.idx, "data": r.data} for r in rows]})
        projects.append({"slug": project.slug, "name": project.name, "description": project.description,
                         "places": _values(project, _PLACES), "archived": bool(project.archived),
                         "members": [{"username": u, "role": r} for u, r in members], "datasets": datasets,
                         "notes": [{"title": n.title, "body": n.body, "by": n.updated_by} for n in project.notes],
                         "diary": _diary_snapshot(db, project.id), "extras": _extras_snapshot(db, project.id)})
    templates = [{"owner": t.owner_name, "tab_id": t.tab_id, "name": t.name, "shared": t.shared, "data": t.data}
                 for t in db.scalars(select(Template).order_by(Template.id))] if project_ids is None else []
    snippets = [{"owner": s.owner_name, "text": s.text, "shared": s.shared}
                for s in db.scalars(select(Snippet).order_by(Snippet.id))] if project_ids is None else []
    protocol_templates = [{"name": t.name, "file": t.filename, "by": t.uploaded_by}
                          for t in db.scalars(select(ProtocolTemplate).order_by(ProtocolTemplate.id))]
    return {"projects": projects, "templates": templates, "snippets": snippets,
            "protocol_templates": protocol_templates}


def summarize(data: dict[str, Any]) -> dict[str, Any]:
    datasets = [d for p in data["projects"] for d in p["datasets"]]
    return {"projects": len(data["projects"]), "datasets": len(datasets),
            "rows": sum(len(d["rows"]) for d in datasets), "templates": len(data.get("templates", [])),
            "notes": sum(len(p.get("notes", [])) for p in data["projects"])}


def create_backup(db: Session, settings: Settings, kind: str, actor: str, include_files: bool | None = None,
                  project_ids: list[int] | None = None) -> Backup:
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    include_files = settings.backup_include_files if include_files is None else include_files
    data = snapshot(db, project_ids)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    filename = f"wt-backup-{stamp}-{kind}.zip"
    counter = 1
    while (settings.backups_dir / filename).exists():
        counter += 1
        filename = f"wt-backup-{stamp}-{kind}-{counter}.zip"
    path = settings.backups_dir / filename
    summary = summarize(data)
    manifest = {"format": FORMAT_VERSION, "created": utcnow().isoformat(), "kind": kind, "by": actor,
                "files_included": include_files, "summary": summary}
    with ZipFile(path, "w", ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        if (settings.data_dir / DIARY_TEMPLATE).is_file():  # immer: klein und sonst nirgends vorhanden
            archive.write(settings.data_dir / DIARY_TEMPLATE, DIARY_TEMPLATE)
        archive.writestr("data.json", json.dumps(data, ensure_ascii=False))
        for item in data["protocol_templates"]:  # wie die Bautagebuch-Vorlage immer dabei
            source = settings.data_dir / PROTOCOL_DIR / item["file"]
            if source.is_file():
                archive.write(source, f"{PROTOCOL_DIR}/{item['file']}")
        if include_files:
            for project in data["projects"]:
                folder = settings.projects_dir / project["slug"] / "files"
                if folder.is_dir():
                    for file in folder.iterdir():
                        if file.is_file():
                            archive.write(file, f"files/{project['slug']}/{file.name}")
                for report in project["diary"]["reports"]:
                    photos = settings.projects_dir / project["slug"] / "bautagebuch" / "fotos" / str(report["id"])
                    for photo in report["photos"]:
                        if (photos / photo["file"]).is_file():
                            archive.write(photos / photo["file"], f"diary/{project['slug']}/{report['number']}/{photo['file']}")
                for item in project["extras"]["attachments"]:
                    source = settings.projects_dir / project["slug"] / "anhaenge" / item["filename"]
                    if source.is_file():
                        archive.write(source, f"attachments/{project['slug']}/{item['filename']}")
    backup = Backup(filename=filename, kind=kind, created_by=actor, size=path.stat().st_size, summary=summary)
    db.add(backup)
    db.commit()
    log.info("backup_created", extra={"file": filename, "kind": kind, **summary})
    if kind in ("auto", "manual"):
        backup_target.copy(db, settings, path)
    return backup


def prune(db: Session, settings: Settings) -> int:
    old = list(db.scalars(select(Backup).where(Backup.kind == "auto").order_by(Backup.created_at.desc())))[settings.backup_keep:]
    target = backup_target.config(db)
    for backup in old:
        (settings.backups_dir / backup.filename).unlink(missing_ok=True)
        backup_target.remove(settings, target, backup.filename)
        db.delete(backup)
    db.commit()
    return len(old)


PRE_RESTORE_DAYS, PRE_RESTORE_KEEP, PRE_RESTORE_MAX = 30, 10, 200


def prune_pre_restore(db: Session, settings: Settings) -> int:
    """Sicherungen vor Wiederherstellungen: die neuesten bleiben immer, ältere als 30 Tage fallen weg,
    und mehr als 200 werden es nie."""
    items = list(db.scalars(select(Backup).where(Backup.kind == "pre-restore")
                            .order_by(Backup.created_at.desc(), Backup.id.desc())))
    limit = utcnow() - timedelta(days=PRE_RESTORE_DAYS)
    old = [b for i, b in enumerate(items) if i >= PRE_RESTORE_MAX
           or (i >= PRE_RESTORE_KEEP and (b.created_at if b.created_at.tzinfo
                                          else b.created_at.replace(tzinfo=timezone.utc)) < limit)]
    for backup in old:
        (settings.backups_dir / backup.filename).unlink(missing_ok=True)
        db.delete(backup)
    db.commit()
    return len(old)


def backup_path(settings: Settings, backup: Backup) -> Path:
    path = (settings.backups_dir / backup.filename).resolve()
    if settings.backups_dir.resolve() not in path.parents or not path.is_file():
        raise BackupError("Sicherungsdatei nicht gefunden.")
    return path


MAX_BACKUP_BYTES = 8 * 1024 * 1024 * 1024  # großzügig: Sicherungen mit Fotos und Dateien werden groß


def load_archive(path: Path) -> dict[str, Any]:
    try:
        check_zip(path, MAX_BACKUP_BYTES)
        with ZipFile(path) as archive:
            if any(archive.getinfo(n).file_size > MAX_EXPANDED_BYTES for n in ("manifest.json", "data.json")):
                raise ZipTooLargeError("Die Sicherung ist entpackt zu groß.")
            manifest = json.loads(archive.read("manifest.json"))
            data = json.loads(archive.read("data.json"))
    except ZipTooLargeError as exc:
        raise BackupError(str(exc)) from exc
    except (BadZipFile, KeyError, json.JSONDecodeError) as exc:
        raise BackupError("Keine gültige Sicherungsdatei.") from exc
    if manifest.get("format") != FORMAT_VERSION or "projects" not in data:
        raise BackupError("Unbekanntes Sicherungsformat.")
    return {"manifest": manifest, **data}


# ---- Vergleich ----

def _index(data: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    return {(p["slug"], d["name"]): d for p in data["projects"] for d in p["datasets"]}


def compare(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """Unterschiede zwischen zwei Ständen: neue/entfernte Listen, Zeilen und geänderte Zellen."""
    a, b = _index(old), _index(new)
    result: dict[str, Any] = {"datasets": [], "added_datasets": [], "removed_datasets": [], "truncated": False,
                              "totals": {"added": 0, "removed": 0, "changed_cells": 0}}
    result["added_datasets"] = [f"{p}/{n}" for p, n in b if (p, n) not in a]
    result["removed_datasets"] = [f"{p}/{n}" for p, n in a if (p, n) not in b]
    budget = MAX_DIFF_ITEMS
    for key in a.keys() & b.keys():
        before, after = {r["idx"]: r["data"] for r in a[key]["rows"]}, {r["idx"]: r["data"] for r in b[key]["rows"]}
        added = sorted(after.keys() - before.keys())
        removed = sorted(before.keys() - after.keys())
        changes: list[dict[str, Any]] = []
        count = 0
        for idx in sorted(before.keys() & after.keys()):
            for column in dict.fromkeys([*a[key]["columns"], *b[key]["columns"]]):
                x, y = before[idx].get(column), after[idx].get(column)
                if x != y and not (x in (None, "") and y in (None, "")):
                    count += 1
                    if budget > 0:
                        budget -= 1
                        changes.append({"row": idx + 1, "field": column, "old": x, "new": y})
                    else:
                        result["truncated"] = True
        cols_added = [c for c in b[key]["columns"] if c not in a[key]["columns"]]
        cols_removed = [c for c in a[key]["columns"] if c not in b[key]["columns"]]
        if added or removed or count or cols_added or cols_removed:
            result["datasets"].append({"project": key[0], "dataset": key[1], "rows_added": len(added),
                                       "rows_removed": len(removed), "changed_cells": count, "changes": changes,
                                       "columns_added": cols_added, "columns_removed": cols_removed})
        result["totals"]["added"] += len(added)
        result["totals"]["removed"] += len(removed)
        result["totals"]["changed_cells"] += count
    return result


# ---- Wiederherstellen ----

def _restore_rows(db: Session, dataset: Dataset, item: dict[str, Any], seq: int, actor: str) -> int:
    """Ersetzt den Inhalt einer Liste durch die gesicherten Zeilen (vorhandene werden als gelöscht markiert)."""
    for row in db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))):
        row.deleted, row.rev, row.seq, row.updated_by, row.updated_at = True, row.rev + 1, seq, actor, utcnow()
    dataset.columns, dataset.settings = item["columns"], item["settings"]
    db.add_all(Row(dataset_id=dataset.id, idx=r["idx"], data=r["data"], rev=1, seq=seq, updated_by=actor)
               for r in item["rows"])
    return len(item["rows"])


def find_dataset(data: dict[str, Any], slug: str, name: str, source: str = "") -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Liste in der Sicherung finden: gewählte Quelle ("Projekt/Liste"), sonst gleiche Projektkürzel und gleicher Name.
    Zweiter Rückgabewert: alle Listen der Sicherung zur Auswahl."""
    options = [{"ref": f"{p['slug']}/{d['name']}", "project": p["name"], "dataset": d["name"], "rows": len(d["rows"]),
                "columns": d["columns"], "_item": d} for p in data["projects"] for d in p["datasets"]]
    wanted = source or f"{slug}/{name}"
    chosen = next((o["_item"] for o in options if o["ref"] == wanted), None)
    return chosen, [{k: v for k, v in o.items() if k not in ("_item", "columns")} for o in options]


def diff_dataset(current_columns: list[str], current_rows: dict[int, dict[str, Any]], item: dict[str, Any],
                 only: list[str] | None = None, update: bool = True, add: bool = True, remove: bool = True,
                 only_rows: set[int] | None = None) -> dict[str, Any]:
    """Was eine Wiederherstellung dieser Liste ändern würde. Zeilen werden über ihre Nummer (idx) zugeordnet;
    `update` = Werte ändern, `add` = fehlende Zeilen ergänzen, `remove` = überzählige Zeilen entfernen."""
    after = {r["idx"]: r["data"] for r in item["rows"]}
    changed = 0
    items: list[dict[str, Any]] = []

    def label(data: dict[str, Any]) -> str:
        return " | ".join(str(v) for k, v in data.items() if k != STYLE_KEY and v not in (None, ""))[:80]

    if update:
        for idx in sorted(current_rows.keys() & after.keys()):
            cells = []
            for column in dict.fromkeys([*current_columns, *item["columns"]]):
                if only and column not in only:
                    continue
                x, y = current_rows[idx].get(column), after[idx].get(column)
                if x != y and not (x in (None, "") and y in (None, "")):
                    cells.append(column)
            if cells:
                items.append({"idx": idx, "kind": "changed", "label": label(after[idx]), "columns": cells})
    if add:
        items += [{"idx": i, "kind": "added", "label": label(after[i]), "columns": []} for i in sorted(after.keys() - current_rows.keys())]
    if remove:
        items += [{"idx": i, "kind": "removed", "label": label(current_rows[i]), "columns": []} for i in sorted(current_rows.keys() - after.keys())]
    if only_rows is not None:
        items = [i for i in items if i["idx"] in only_rows]
    changed = sum(len(i["columns"]) for i in items)
    added = sum(i["kind"] == "added" for i in items)
    removed = sum(i["kind"] == "removed" for i in items)
    wanted = [c for c in (only or item["columns"]) if c in item["columns"]]
    return {"rows_now": len(current_rows), "rows_backup": len(after), "changed_cells": changed,
            "added": added, "removed": removed, "items": items[:1000], "items_total": len(items),
            "columns_added": [c for c in wanted if c not in current_columns] if (update or add) else [],
            "columns_removed": [c for c in current_columns if c not in item["columns"]] if not only and update and add and remove else [],
            "only_columns": only or []}


def restore_dataset(db: Session, settings: Settings, project: Project, dataset: Dataset, item: dict[str, Any],
                    actor: str) -> dict[str, Any]:
    """Eine einzelne Liste aus einer Sicherung wiederherstellen (vorher wird das Projekt automatisch gesichert)."""
    create_backup(db, settings, "pre-restore", actor, project_ids=[project.id])
    project = db.scalar(select(Project).where(Project.id == project.id).with_for_update())
    seq = project.seq + 1
    dataset = db.get(Dataset, dataset.id)
    rows = _restore_rows(db, dataset, item, seq, actor)
    project.seq = seq
    dataset.updated_at = utcnow()
    db.commit()
    return {"dataset": dataset.name, "rows": rows}


def restore_merge(db: Session, settings: Settings, project: Project, dataset: Dataset, item: dict[str, Any],
                  columns: list[str] | None, update: bool, add: bool, remove: bool, actor: str,
                  only_rows: set[int] | None = None) -> dict[str, Any]:
    """Liste teilweise aus der Sicherung zurückholen. Zeilen werden über ihre Nummer zugeordnet.
    `update`: Werte der gewählten Spalten (leer = alle) in vorhandenen Zeilen zurücksetzen;
    `add`: Zeilen ergänzen, die es in der Sicherung gibt, aber jetzt nicht mehr;
    `remove`: Zeilen entfernen, die es in der Sicherung nicht gibt. Alles andere bleibt unverändert."""
    columns = [c for c in (columns or item["columns"]) if c in item["columns"]]
    create_backup(db, settings, "pre-restore", actor, project_ids=[project.id])
    project = db.scalar(select(Project).where(Project.id == project.id).with_for_update())
    dataset = db.get(Dataset, dataset.id)
    saved = {r["idx"]: r["data"] for r in item["rows"]}
    seq = project.seq
    batch = uuid.uuid4().hex[:16]
    counts = {"rows": 0, "added": 0, "removed": 0}
    live = list(db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))))
    present = {row.idx for row in live}
    for row in live:
        if only_rows is not None and row.idx not in only_rows:
            continue
        old = saved.get(row.idx)
        if old is None:
            if remove:
                seq += 1
                row.deleted, row.rev, row.seq, row.updated_by, row.updated_at = True, row.rev + 1, seq, actor, utcnow()
                counts["removed"] += 1
            continue
        if not update:
            continue
        data = dict(row.data)
        for column in columns:
            data[column] = old.get(column)
        if STYLE_KEY in old or STYLE_KEY in data:
            style = dict(data.get(STYLE_KEY) or {})
            for column in columns:
                if column in (old.get(STYLE_KEY) or {}):
                    style[column] = old[STYLE_KEY][column]
                else:
                    style.pop(column, None)
            data[STYLE_KEY] = style
        if data == row.data:
            continue
        for column in columns:
            if data.get(column) != row.data.get(column):
                db.add(RowChange(dataset_id=dataset.id, row_id=row.id, field=column, old=row.data.get(column),
                                 new=data.get(column), kind="restore", batch=batch, by=actor))
        seq += 1
        row.data, row.rev, row.seq, row.updated_by, row.updated_at = data, row.rev + 1, seq, actor, utcnow()
        counts["rows"] += 1
    if add:
        fresh = [r for r in item["rows"] if r["idx"] not in present and (only_rows is None or r["idx"] in only_rows)]
        if fresh:
            seq += 1
            db.add_all(Row(dataset_id=dataset.id, idx=r["idx"], data=r["data"], rev=1, seq=seq, updated_by=actor)
                       for r in fresh)
            counts["added"] = len(fresh)
    wanted = list(item["columns"]) if counts["added"] else (columns if update else [])
    missing = [c for c in wanted if c not in dataset.columns]
    if missing:
        dataset.columns = [*dataset.columns, *missing]
        seq += 1
    project.seq = max(project.seq, seq)
    dataset.updated_at = utcnow()
    db.commit()
    return {"dataset": dataset.name, **counts, "columns": columns}


def _restore_diary(db: Session, settings: Settings, project: Project, saved: dict[str, Any] | None,
                   archive_path: Path | None) -> None:
    """Nur Fehlendes zurückholen: vorhandene Berichte (gleiche Nummer) und Stammdaten bleiben unangetastet."""
    if not saved:  # Sicherung aus der Zeit vor dem Bautagebuch
        return
    if saved.get("config") and db.get(DiaryConfig, project.id) is None:
        db.add(DiaryConfig(project_id=project.id, **saved["config"]))
    have = set(db.scalars(select(DiaryReport.number).where(DiaryReport.project_id == project.id)))
    archive = ZipFile(archive_path) if archive_path is not None else None
    try:
        names = set(archive.namelist()) if archive else set()
        for item in saved.get("reports", []):
            if item["number"] in have:
                continue
            report = DiaryReport(project_id=project.id, number=item["number"], day=item["day"], data=item["data"],
                                 closed=item["closed"], closed_by=item["closed_by"], updated_by=item["by"],
                                 signatures=item.get("signatures"),
                                 created_by=item["by"],
                                 closed_at=datetime.fromisoformat(item["closed_at"]) if item["closed_at"] else None)
            db.add(report)
            db.flush()
            for photo in item["photos"]:
                member = f"diary/{project.slug}/{item['number']}/{photo['file']}"
                if member not in names or not re.fullmatch(r"[0-9a-f]+\.jpg", photo["file"]):
                    continue
                folder = settings.projects_dir / project.slug / "bautagebuch" / "fotos" / str(report.id)
                folder.mkdir(parents=True, exist_ok=True)
                (folder / photo["file"]).write_bytes(archive.read(member))
                db.add(DiaryPhoto(report_id=report.id, filename=photo["file"], caption=photo["caption"]))
    finally:
        if archive:
            archive.close()


def _restore_extras(db: Session, settings: Settings, project: Project, saved: dict[str, Any] | None,
                    archive_path: Path | None) -> None:
    """Nur Fehlendes zurückholen, vorhandene Einträge bleiben unangetastet."""
    if not saved:
        return

    def missing(model, fields: tuple[str, ...], items: list[dict], keys: tuple[str, ...]) -> list[dict]:
        have = {tuple(getattr(x, k) for k in keys) for x in _of(db, model, project.id)}
        # ältere Sicherungen kennen neue Felder nicht: dann gilt deren Standardwert
        return [{f: i[f] for f in fields if f in i} for i in items if tuple(i.get(k) for k in keys) not in have]

    for values in missing(Defect, _DEFECT, saved.get("defects", []), ("title", "place", "description")):
        db.add(Defect(project_id=project.id, **values))
    tests = [{"kind": DEFAULT_TEST, **t} for t in saved.get("tests", [])]  # ältere Sicherungen ohne Prüfungsart
    for values in missing(CableTest, _TEST, tests, ("cable_no", "kind")):
        db.add(CableTest(project_id=project.id, **values))
    have_drums = {d.label for d in _of(db, Drum, project.id)}
    for item in saved.get("drums", []):
        if item["label"] in have_drums:
            continue
        drum = Drum(project_id=project.id, **{f: item[f] for f in _DRUM if f in item})
        db.add(drum)
        db.flush()
        db.add_all(DrumPull(drum_id=drum.id, at=datetime.fromisoformat(p["at"]), **{f: p[f] for f in _PULL if f in p})
                   for p in item["pulls"])
    fresh = missing(Attachment, _ATTACHMENT, saved.get("attachments", []), ("filename",))
    if not fresh or archive_path is None:
        return
    folder = settings.projects_dir / project.slug / "anhaenge"
    with ZipFile(archive_path) as archive:
        names = set(archive.namelist())
        for values in fresh:
            member = f"attachments/{project.slug}/{values['filename']}"
            if member in names and re.fullmatch(r"[0-9a-f]+\.jpg", values["filename"]):
                folder.mkdir(parents=True, exist_ok=True)
                (folder / values["filename"]).write_bytes(archive.read(member))
                db.add(Attachment(project_id=project.id, **values))


def _restore_protocols(db: Session, settings: Settings, project: Project, saved: dict[str, Any] | None,
                       archive_path: Path | None) -> None:
    """Fehlende ausgefüllte Protokolle zurückholen, samt ihrer Vorlage, falls es sie nicht mehr gibt."""
    items = (saved or {}).get("protocols") or []
    if not items:
        return
    have = {(r.title, r.sheet) for r in _of(db, ProtocolRecord, project.id)}
    for item in items:
        if (item["title"], item["sheet"]) in have:
            continue
        filename = item["template"]
        if not re.fullmatch(r"[0-9a-f]+\.xlsx", filename):
            continue
        template = db.scalar(select(ProtocolTemplate).where(ProtocolTemplate.filename == filename))
        if template is None:
            target = settings.data_dir / PROTOCOL_DIR / filename
            if not target.is_file():
                if archive_path is None:
                    continue
                with ZipFile(archive_path) as archive:
                    if f"{PROTOCOL_DIR}/{filename}" not in archive.namelist():
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(archive.read(f"{PROTOCOL_DIR}/{filename}"))
            template = ProtocolTemplate(name=item["template_name"], filename=filename, uploaded_by=item["by"])
            db.add(template)
            db.flush()
        db.add(ProtocolRecord(project_id=project.id, template_id=template.id, sheet=item["sheet"],
                              title=item["title"], values=item["values"], updated_by=item["by"]))


def _recreate_project(db: Session, saved: dict[str, Any], actor: str) -> Project:
    """Ein gelöschtes Projekt unter seinem alten Kurznamen neu anlegen - mit den Mitgliedern, die es noch gibt."""
    project = Project(slug=saved["slug"], name=saved["name"], description=saved.get("description", ""),
                      archived=bool(saved.get("archived")))
    roles: dict[int, str] = {}
    for member in saved.get("members", []):
        user = find_user_by_name(db, member["username"])
        if user is not None:
            roles[user.id] = member["role"]
    restorer = find_user_by_name(db, actor)
    if restorer is not None and "owner" not in roles.values():
        roles[restorer.id] = "owner"
    project.members = [ProjectMember(user_id=uid, role=role) for uid, role in roles.items()]
    db.add(project)
    db.commit()
    db.refresh(project)
    return project


def restore_diary_template(settings: Settings, archive_path: Path, overwrite: bool = False) -> bool:
    """Excel-Vorlage des Bautagebuchs zurückholen; ohne ``overwrite`` nur, wenn keine vorhanden ist."""
    target = settings.data_dir / DIARY_TEMPLATE
    if target.is_file() and not overwrite:
        return False
    with ZipFile(archive_path) as archive:
        if DIARY_TEMPLATE not in archive.namelist():
            return False
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.read(DIARY_TEMPLATE))
    return True


def restore_project(db: Session, settings: Settings, data: dict[str, Any], slug: str, actor: str,
                    archive_path: Path | None = None) -> dict[str, Any]:
    """Stellt die Listen eines Projekts aus der Sicherung wieder her. Vorhandene Zeilen werden als gelöscht markiert
    (Clients entfernen sie beim nächsten Abgleich), die gesicherten Zeilen werden neu angelegt."""
    saved = next((p for p in data["projects"] if p["slug"] == slug), None)
    if saved is None:
        raise BackupError("Projekt ist in dieser Sicherung nicht enthalten.")
    project = db.scalar(select(Project).where(Project.slug == slug))
    created = project is None
    if created:  # gelöscht: unter demselben Kurznamen neu anlegen, damit Dateien und Fotos wieder passen
        if not re.fullmatch(r"[a-z0-9-]{1,80}", slug):
            raise BackupError("Ungültiger Kurzname in der Sicherung.")
        project = _recreate_project(db, saved, actor)
    else:
        create_backup(db, settings, "pre-restore", actor, project_ids=[project.id])
    project = db.scalar(select(Project).where(Project.id == project.id).with_for_update())
    seq = project.seq + 1
    restored = 0
    for item in saved["datasets"]:
        dataset = next((d for d in project.datasets if d.name == item["name"]), None)
        if dataset is None:
            dataset = Dataset(project_id=project.id, name=item["name"], source_file=item["source_file"],
                              columns=item["columns"], settings=item["settings"])
            db.add(dataset)
            db.flush()
        restored += _restore_rows(db, dataset, item, seq, actor)
    project.seq = seq
    for key, value in saved.get("places", {}).items():  # nur leere Felder füllen
        if key in _PLACES and not getattr(project, key):
            setattr(project, key, value)
    have = {(n.title, n.body) for n in project.notes}
    for note in saved.get("notes", []):  # nur fehlende Notizen zurückholen, vorhandene bleiben unangetastet
        if (note["title"], note["body"]) not in have:
            project.notes.append(Note(title=note["title"], body=note["body"], created_by=note.get("by", ""),
                                      updated_by=note.get("by", "")))
    if archive_path is not None:
        with ZipFile(archive_path) as archive:
            for name in archive.namelist():
                m = re.fullmatch(rf"files/{re.escape(slug)}/([^/\\]+)", name)
                if m:
                    target = settings.projects_dir / slug / "files" / m.group(1)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(archive.read(name))
    _restore_diary(db, settings, project, saved.get("diary"), archive_path)
    _restore_extras(db, settings, project, saved.get("extras"), archive_path)
    _restore_protocols(db, settings, project, saved.get("extras"), archive_path)
    if archive_path is not None:
        restore_diary_template(settings, archive_path)
    db.commit()
    return {"project": slug, "rows": restored, "created": created}


def current_snapshot(db: Session) -> dict[str, Any]:
    return snapshot(db)


# ---- Zeitplan ----

def due_for_auto(db: Session, settings: Settings, now: datetime) -> bool:
    if not settings.backup_enabled:
        return False
    try:
        hour, minute = (int(x) for x in settings.backup_time.split(":"))
    except ValueError:
        return False
    if now < now.replace(hour=hour, minute=minute, second=0, microsecond=0):
        return False
    last = db.scalar(select(Backup.created_at).where(Backup.kind == "auto").order_by(Backup.created_at.desc()).limit(1))
    return last is None or last.astimezone().date() < now.astimezone().date()


class BackupScheduler(threading.Thread):
    def __init__(self, session_factory, settings: Settings) -> None:
        super().__init__(daemon=True, name="backup-scheduler")
        self._factory, self._settings = session_factory, settings
        self._halt = threading.Event()

    def run(self) -> None:
        while not self._halt.wait(60):
            try:
                with self._factory() as db:
                    prune_pre_restore(db, self._settings)
                    if due_for_auto(db, self._settings, datetime.now().astimezone()):
                        create_backup(db, self._settings, "auto", "system")
                        prune(db, self._settings)
            except Exception as exc:  # noqa: BLE001 - der Zeitplan darf nie den Server beenden
                log.exception("Automatische Sicherung fehlgeschlagen")
                alerts.backup_failed(self._factory, self._settings, str(exc))
            try:
                with self._factory() as db:
                    alerts.check(db, self._settings)
            except Exception:  # noqa: BLE001
                log.exception("Prüfung der Sicherungen fehlgeschlagen")
            try:
                with self._factory() as db:
                    daily_reminders.run(db, self._settings)
            except Exception:  # noqa: BLE001
                log.exception("Erinnerungen fehlgeschlagen")

    def stop(self) -> None:
        self._halt.set()
