"""Ein Projekt als ZIP zum Ablegen: Dateien, Listen, Bautagebuch, Fotos, Mängel, Prüfungen, Protokolle, Notizen."""
from __future__ import annotations

import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import protocols, reports
from wtserver.backup import PROTOCOL_DIR
from wtserver.config import Settings
from wtserver.models import (Attachment, Drum, DrumPull, Project, ProtocolRecord, ProtocolTemplate, Row, User,
                             WorkLog)


PHOTO_FOLDERS = {"kabel": "kabel", "schrank": "schrank", "trommel": "trommel", "schein": "bestellschein"}


def _name(text: str, used: set[str]) -> str:
    base = re.sub(r"[^\w .()+-]+", "_", text).strip(" .")[:100] or "ohne Namen"
    name, number = base, 1
    while name.casefold() in used:
        number += 1
        name = f"{base} ({number})"
    used.add(name.casefold())
    return name


def build(db: Session, settings: Settings, user: User, project: Project, target: Path) -> None:
    from wtserver.routers.defects import export_defects
    from wtserver.routers.protocols import TEST_HEADER, TEST_WIDTHS, test_rows

    folder = settings.projects_dir / project.slug
    light = settings.edition.strip().lower() == "light"
    with ZipFile(target, "w", ZIP_DEFLATED) as archive:
        # Arbeitsverzeichnis und abgelegtes Bautagebuch (ohne Papierkorb)
        for part, inside in (("files", "dateien"), ("bautagebuch", "bautagebuch")):
            if (folder / part).is_dir():
                for file in sorted((folder / part).rglob("*")):
                    if file.is_file():
                        archive.write(file, f"{inside}/{file.relative_to(folder / part).as_posix()}")
        used: set[str] = set()
        for dataset in project.datasets:
            rows = db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))
                              .order_by(Row.idx, Row.id))
            table = [[row.data.get(c) for c in dataset.columns] for row in rows]
            archive.writestr(f"listen/{_name(dataset.name, used)}.xlsx", reports.table_xlsx(
                "Liste", dataset.columns or ["leer"], table, [18] * max(len(dataset.columns), 1)))
        used = set()
        for note in project.notes:
            archive.writestr(f"notizen/{_name(note.title or 'Notiz', used)}.md", note.body)
        logs = list(db.execute(select(WorkLog, User).join(User, User.id == WorkLog.user_id)
                               .where(WorkLog.project_id == project.id).order_by(WorkLog.day, WorkLog.id)))
        if logs:
            archive.writestr("tagesberichte.xlsx", reports.table_xlsx(
                "Tagesberichte", ["Tag", "Person", "Stunden", "Text"],
                [[w.day, u.display_name or u.username, w.hours, w.text] for w, u in logs], [12, 24, 9, 80]))
        if light:
            return
        used = set()
        for item in db.scalars(select(Attachment).where(Attachment.project_id == project.id,
                                                        Attachment.kind.in_(tuple(PHOTO_FOLDERS)))
                               .order_by(Attachment.id)):
            file = folder / "anhaenge" / item.filename
            if file.is_file():
                archive.write(file, f"fotos/{PHOTO_FOLDERS[item.kind]}/{_name(item.ref, used)}.jpg")
        for fmt in ("pdf", "xlsx"):  # Mängel samt erledigter, mit Fotos
            response = export_defects(project.id, fmt, True, user, db, settings)
            archive.writestr(f"maengel.{fmt}", response.body)
        tests = test_rows(db, project.id)
        if tests:
            archive.writestr("pruefprotokoll.xlsx", reports.table_xlsx(
                "Prüfprotokoll", TEST_HEADER, [list(t.values()) for t in tests], TEST_WIDTHS))
        drums = list(db.scalars(select(Drum).where(Drum.project_id == project.id).order_by(Drum.id)))
        if drums:
            table = []
            for drum in drums:
                pulls = list(db.scalars(select(DrumPull).where(DrumPull.drum_id == drum.id).order_by(DrumPull.id)))
                table.append([drum.kind, drum.label, drum.cable_type, drum.length, round(sum(p.length for p in pulls), 2),
                              ", ".join(f"{p.cable_no or '?'}: {p.length:g} m" for p in pulls)])
            archive.writestr("material.xlsx", reports.table_xlsx(
                "Material", ["Art", "Bezeichnung", "Kabeltyp", "Meter gesamt", "verbraucht", "Abzüge"], table,
                [10, 18, 24, 13, 12, 70]))
        used = set()
        for record in db.scalars(select(ProtocolRecord).where(ProtocolRecord.project_id == project.id)
                                 .order_by(ProtocolRecord.id)):
            template = db.get(ProtocolTemplate, record.template_id)
            source = template and settings.data_dir / PROTOCOL_DIR / template.filename
            if source and source.is_file():
                try:
                    content = protocols.fill(source, record.sheet, record.values)
                except KeyError:  # Blatt gibt es in der Vorlage nicht mehr
                    continue
                archive.writestr(f"protokolle/{_name(record.title, used)}.xlsx", content)
