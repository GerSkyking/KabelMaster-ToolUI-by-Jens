"""Wiederherstellungstest in einem Wegwerf-Container (``docker compose --profile restoretest``).

Die neueste Sicherung wird in eine leere Datenbank zurückgespielt und danach gezählt: Listen, Zeilen, Notizen,
Berichte, Mängel, Trommeln, Prüfungen, Protokolle. Weicht etwas ab, steht das im Ergebnis, das die App unter
*Verwaltung* anzeigt. Der Test rührt die echten Daten nicht an: Er bricht ab, wenn die Datenbank nicht leer ist.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any
from zipfile import ZipFile

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from wtserver import backup
from wtserver.config import Settings, get_settings
from wtserver.db import SessionLocal
from wtserver.models import Project, User, utcnow


def counts(project: dict[str, Any]) -> dict[str, int]:
    diary, extras = project.get("diary") or {}, project.get("extras") or {}
    drums = extras.get("drums", [])
    return {"Listen": len(project["datasets"]), "Zeilen": sum(len(d["rows"]) for d in project["datasets"]),
            "Notizen": len(project.get("notes", [])), "Berichte": len(diary.get("reports", [])),
            "Mängel": len(extras.get("defects", [])), "Trommeln": len(drums),
            "Abzüge": sum(len(d.get("pulls", [])) for d in drums), "Prüfungen": len(extras.get("tests", [])),
            "Protokolle": len(extras.get("protocols", []))}


def latest_backup(folder: Path) -> Path | None:
    """Neueste vollständige Sicherung; die "vor Wiederherstellung"-Sicherungen enthalten nur ein Projekt."""
    files = [f for f in folder.glob("*.zip") if "pre-restore" not in f.name]
    return max(files, key=lambda f: f.stat().st_mtime, default=None)


def run(db: Session, settings: Settings, archive: Path) -> dict[str, Any]:
    if db.scalar(select(func.count()).select_from(Project)) or db.scalar(select(func.count()).select_from(User)):
        raise backup.BackupError("Die Test-Datenbank ist nicht leer - Abbruch, damit keine echten Daten berührt werden.")
    with ZipFile(archive) as handle:
        broken = handle.testzip()
    if broken:
        raise backup.BackupError(f"Die Sicherungsdatei ist beschädigt ({broken}).")
    data = backup.load_archive(archive)
    for project in data["projects"]:
        backup.restore_project(db, settings, data, project["slug"], "restore-test", archive)
    db.expire_all()
    restored = {p["slug"]: counts(p) for p in backup.snapshot(db)["projects"]}
    differences = []
    for project in data["projects"]:
        got = restored.get(project["slug"])
        if got is None:
            differences.append(f"{project['name']}: Projekt fehlt")
            continue
        differences += [f"{project['name']}: {name} {got[name]} statt {expected}"
                        for name, expected in counts(project).items() if got[name] != expected]
    return {"ok": not differences, "projects": len(data["projects"]), "differences": differences[:50]}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backups", type=Path, required=True, help="Ordner mit den Sicherungen (nur lesend)")
    parser.add_argument("--result", type=Path, required=True, help="Ordner für result.json")
    args = parser.parse_args(argv)
    settings = get_settings()
    archive = latest_backup(args.backups)
    result: dict[str, Any] = {"checked_at": utcnow().isoformat(), "backup": archive.name if archive else ""}
    try:
        if archive is None:
            raise backup.BackupError("Es gibt noch keine Sicherung.")
        with SessionLocal() as db:
            result.update(run(db, settings, archive))
    except Exception as exc:  # noqa: BLE001 - jeder Fehler ist ein nicht bestandener Test
        result.update(ok=False, error=f"{type(exc).__name__}: {exc}"[:500])
    args.result.mkdir(parents=True, exist_ok=True)
    (args.result / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
