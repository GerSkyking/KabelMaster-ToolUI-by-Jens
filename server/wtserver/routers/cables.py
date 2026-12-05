"""Rund ums Kabel: suchen nach Nummer (auch per QR-Code), Prüfliste, Trommeln/Ringe/Restenden mit Materialübersicht
und Fotos an Kabel oder Schrank."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from wtserver import audit, photos
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import DEFAULT_TEST, Attachment, CableTest, Drum, DrumPull, Project, Row, User, utcnow
from wtserver.scope import tzinfo, valid_day
from wtserver.security import current_user, get_project

router = APIRouter(prefix="/api/cables", tags=["cables"])

MAX_PHOTOS_PER_REF = 20
# Fotoart -> Bezeichnung; "trommel" zeigt die Trommelnummer, "schein" den Bestellschein dazu
PHOTO_KINDS = {"kabel": "Kabel", "schrank": "Schrank", "trommel": "Trommel", "schein": "Bestellschein"}
DRUM_PHOTOS = ("trommel", "schein")
_CABLE_COLUMN = re.compile(r"^(w?nummer|kabel(nummer|nr|name|bezeichnung|id|kennzeichen|kennzeichnung)?)$")


def _plain(value: Any) -> str:
    return "" if value is None else str(value).strip()


def cable_column(columns: list[str], mapping: dict) -> str:
    """Spalte mit der Kabelnummer: die zugeordnete, sonst eine passend benannte, sonst die erste."""
    if mapping.get("cable_id") in columns:
        return mapping["cable_id"]
    named = next((c for c in columns if _CABLE_COLUMN.match(re.sub(r"[\W_]+", "", c.lower()))), None)
    return named or (columns[0] if columns else "")


def find_rows(db: Session, project: Project, numbers: set[str]) -> dict[str, list[dict[str, Any]]]:
    """Zeilen zu Kabelnummern (ohne Groß-/Kleinschreibung) über alle Listen des Projekts."""
    found: dict[str, list[dict[str, Any]]] = {}
    wanted = {n.casefold() for n in numbers}
    for dataset in project.datasets:
        column = cable_column(dataset.columns, dataset.settings.get("mapping") or {})
        if not column or not wanted:
            continue
        for row in db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False)).order_by(Row.idx)):
            key = _plain(row.data.get(column)).casefold()
            if key in wanted:
                found.setdefault(key, []).append(
                    {"dataset_id": dataset.id, "dataset": dataset.name, "row_id": row.id, "column": column,
                     "data": {c: row.data.get(c) for c in dataset.columns}})
    return found


@router.get("/{project_id}/find")
def find_cable(project_id: int, no: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    project = get_project(db, user, project_id)
    number = no.strip()
    return {"cable": number, "matches": find_rows(db, project, {number}).get(number.casefold(), [])}


@router.get("/{project_id}/numbers")
def cable_numbers(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    """Kabelnummern und Schränke je Liste, für die QR-Etiketten."""
    project = get_project(db, user, project_id)
    result = []
    for dataset in project.datasets:
        column = cable_column(dataset.columns, dataset.settings.get("mapping") or {})
        if not column:
            continue
        rows = db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False)).order_by(Row.idx))
        numbers = list(dict.fromkeys(n for n in (_plain(r.data.get(column)) for r in rows) if n))
        result.append({"dataset_id": dataset.id, "dataset": dataset.name, "column": column, "numbers": numbers})
    return result


# ---- Prüfliste ----

class TestsIn(BaseModel):
    numbers: str = Field(min_length=1, max_length=8000)  # eine oder mehrere, getrennt durch Zeile, Komma oder Semikolon
    kind: str = Field(default=DEFAULT_TEST, max_length=60)


class TestPatch(BaseModel):
    result: str | None = Field(default=None, pattern="^(offen|ok|fehler)$")
    note: str | None = Field(default=None, max_length=500)
    tested_on: str | None = None


def split_numbers(text: str) -> list[str]:
    parts = (p.strip()[:200] for p in re.split(r"[\n;,\t]+", text))
    return list({p.casefold(): p for p in parts if p}.values())


def _test_out(t: CableTest, matches: list[dict]) -> dict[str, Any]:
    return {"id": t.id, "cable_no": t.cable_no, "kind": t.kind, "result": t.result, "note": t.note, "tested_by": t.tested_by,
            "tested_on": t.tested_on, "known": bool(matches),
            "where": ", ".join(dict.fromkeys(m["dataset"] for m in matches))}


@router.get("/{project_id}/tests")
def list_tests(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    project = get_project(db, user, project_id)
    tests = list(db.scalars(select(CableTest).where(CableTest.project_id == project.id).order_by(CableTest.id)))
    found = find_rows(db, project, {t.cable_no for t in tests})
    return [_test_out(t, found.get(t.cable_no.casefold(), [])) for t in tests]


@router.post("/{project_id}/tests", status_code=201)
def add_tests(project_id: int, body: TestsIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    project = get_project(db, user, project_id, "editor")
    numbers = split_numbers(body.numbers)
    if len(numbers) > 500:
        raise HTTPException(422, "Höchstens 500 Kabel auf einmal.")
    kind = body.kind.strip() or DEFAULT_TEST
    # je Prüfungsart nur einmal; Vergleich in Python wegen der Umlaute
    have = {t.cable_no.casefold() for t in db.scalars(select(CableTest).where(CableTest.project_id == project.id))
            if t.kind.casefold() == kind.casefold()}
    found = find_rows(db, project, set(numbers))
    fresh = [n for n in numbers if n.casefold() not in have]
    db.add_all(CableTest(project_id=project.id, cable_no=n, kind=kind, created_by=user.username) for n in fresh)
    db.commit()
    return {"added": len(fresh), "already": [n for n in numbers if n.casefold() in have],
            "unknown": [n for n in fresh if n.casefold() not in found]}


def _test(db: Session, user: User, project_id: int, test_id: int) -> CableTest:
    get_project(db, user, project_id, "editor")
    test = db.get(CableTest, test_id)
    if test is None or test.project_id != project_id:
        raise HTTPException(404, "Eintrag nicht gefunden.")
    return test


@router.patch("/{project_id}/tests/{test_id}")
def update_test(project_id: int, test_id: int, body: TestPatch, request: Request, user: User = Depends(current_user),
                db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    test = _test(db, user, project_id, test_id)
    if body.note is not None:
        test.note = body.note.strip()
    if body.result is not None:
        test.result = body.result
        if body.result == "offen":
            test.tested_by, test.tested_on = "", ""
        else:
            from datetime import datetime

            test.tested_by = user.display_name or user.username
            test.tested_on = datetime.now(tzinfo(settings)).date().isoformat()
        audit.record(db, request, "cable_tested", user, f"project:{project_id}",
                     {"cable": test.cable_no, "kind": test.kind, "result": body.result})
    if body.tested_on:
        test.tested_on = valid_day(body.tested_on, "Prüfdatum")
    db.commit()
    return _test_out(test, find_rows(db, db.get(Project, project_id), {test.cable_no}).get(test.cable_no.casefold(), []))


@router.delete("/{project_id}/tests/{test_id}", status_code=204, response_model=None)
def delete_test(project_id: int, test_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> None:
    db.delete(_test(db, user, project_id, test_id))
    db.commit()


# ---- Kabeltrommeln ----

class DrumIn(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    cable_type: str = Field(default="", max_length=150)
    length: float = Field(ge=0, le=100_000)
    location: str = Field(default="baustelle", pattern="^(baustelle|lager|rest|bestellt|leer)$")
    note: str = Field(default="", max_length=500)
    kind: str = Field(default="trommel", pattern="^(trommel|ring|rest)$")
    start_mark: float = Field(default=0, ge=0, le=10_000_000)  # 0 = Kabel ohne Meterzahlen


class PullIn(BaseModel):
    cable_no: str = Field(default="", max_length=200)
    length: float = Field(gt=0, le=100_000)


class CablePullIn(BaseModel):
    """Buchung aus dem Kabelzug. Ohne Trommel oder mit Länge 0 wird die frühere Buchung des Kabels entfernt."""
    cable_no: str = Field(min_length=1, max_length=200)
    drum_id: int | None = None
    length: float = Field(default=0, ge=0, le=100_000)
    start: float = Field(default=0, ge=0, le=10_000_000)
    end: float = Field(default=0, ge=0, le=10_000_000)


def _drum_out(db: Session, d: Drum) -> dict[str, Any]:
    pulls = list(db.scalars(select(DrumPull).where(DrumPull.drum_id == d.id).order_by(DrumPull.id.desc())))
    used = round(sum(p.length for p in pulls), 2)
    # aktuelle Meterzahl: das "Bis" des letzten Abzugs aus dem Kabelzug; ohne Meterzahlen bleibt sie 0 ("0000")
    current = next((p.end_mark for p in pulls if p.end_mark), d.start_mark) if d.start_mark else 0.0
    return {"id": d.id, "label": d.label, "cable_type": d.cable_type, "length": d.length, "location": d.location,
            "note": d.note, "kind": d.kind, "start_mark": d.start_mark, "current_mark": current,
            "used": used, "rest": round(d.length - used, 2),
            "pulls": [{"id": p.id, "cable_no": p.cable_no, "length": p.length, "by": p.by, "at": p.at,
                       "start_mark": p.start_mark, "end_mark": p.end_mark, "from_cable": p.from_cable} for p in pulls]}


def _drum(db: Session, user: User, project_id: int, drum_id: int) -> Drum:
    get_project(db, user, project_id, "editor")
    drum = db.get(Drum, drum_id)
    if drum is None or drum.project_id != project_id:
        raise HTTPException(404, "Trommel nicht gefunden.")
    return drum


@router.get("/{project_id}/drums")
def list_drums(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    get_project(db, user, project_id)
    rows = db.scalars(select(Drum).where(Drum.project_id == project_id).order_by(Drum.cable_type, Drum.label))
    return [_drum_out(db, d) for d in rows]


def _unique_label(db: Session, project_id: int, label: str, own: int | None = None) -> str:
    label = label.strip()
    other = db.scalar(select(Drum.id).where(Drum.project_id == project_id, func.lower(Drum.label) == label.lower()))
    if other is not None and other != own:
        raise HTTPException(409, f"„{label}“ gibt es schon.")
    return label


@router.post("/{project_id}/drums", status_code=201)
def add_drum(project_id: int, body: DrumIn, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    get_project(db, user, project_id, "editor")
    drum = Drum(project_id=project_id, **{**body.model_dump(), "label": _unique_label(db, project_id, body.label)},
                created_by=user.username)
    db.add(drum)
    db.commit()
    return _drum_out(db, drum)


@router.put("/{project_id}/drums/{drum_id}")
def update_drum(project_id: int, drum_id: int, body: DrumIn, user: User = Depends(current_user),
                db: Session = Depends(get_db)) -> dict:
    drum = _drum(db, user, project_id, drum_id)
    old = drum.label
    for key, value in body.model_dump().items():
        setattr(drum, key, value)
    drum.label = _unique_label(db, project_id, body.label, drum.id)
    if drum.label != old:  # Fotos hängen an der Bezeichnung und ziehen mit um
        for photo in db.scalars(select(Attachment).where(Attachment.project_id == project_id,
                                                         Attachment.kind.in_(DRUM_PHOTOS))):
            if photo.ref.casefold() == old.casefold():
                photo.ref = drum.label
    db.commit()
    return _drum_out(db, drum)


@router.delete("/{project_id}/drums/{drum_id}", status_code=204, response_model=None)
def delete_drum(project_id: int, drum_id: int, request: Request, user: User = Depends(current_user),
                db: Session = Depends(get_db)) -> None:
    drum = _drum(db, user, project_id, drum_id)
    audit.record(db, request, "drum_deleted", user, f"project:{project_id}", {"label": drum.label})
    db.execute(delete(DrumPull).where(DrumPull.drum_id == drum.id))
    db.delete(drum)
    db.commit()


@router.post("/{project_id}/drums/{drum_id}/pulls", status_code=201)
def add_pull(project_id: int, drum_id: int, body: PullIn, user: User = Depends(current_user),
             db: Session = Depends(get_db)) -> dict:
    """Mehr abziehen als drauf ist wird angenommen (die Angabe auf der Trommel stimmt oft nicht genau) und angezeigt."""
    drum = _drum(db, user, project_id, drum_id)
    db.add(DrumPull(drum_id=drum.id, cable_no=body.cable_no.strip(), length=body.length,
                    by=user.display_name or user.username, at=utcnow()))
    db.commit()
    return _drum_out(db, drum)


@router.delete("/{project_id}/drums/{drum_id}/pulls/{pull_id}")
def delete_pull(project_id: int, drum_id: int, pull_id: int, user: User = Depends(current_user),
                db: Session = Depends(get_db)) -> dict:
    drum = _drum(db, user, project_id, drum_id)
    pull = db.get(DrumPull, pull_id)
    if pull is None or pull.drum_id != drum.id:
        raise HTTPException(404, "Eintrag nicht gefunden.")
    db.delete(pull)
    db.commit()
    return _drum_out(db, drum)


@router.post("/{project_id}/cable-pull")
def book_cable(project_id: int, body: CablePullIn, user: User = Depends(current_user),
               db: Session = Depends(get_db)) -> dict:
    """Je Kabel genau eine Buchung: Korrekturen im Kabelzug ersetzen sie (auch beim Wechsel der Trommel)."""
    get_project(db, user, project_id, "editor")
    number = body.cable_no.strip()
    drum = _drum(db, user, project_id, body.drum_id) if body.drum_id is not None else None
    own = select(Drum.id).where(Drum.project_id == project_id)
    for pull in db.scalars(select(DrumPull).where(DrumPull.drum_id.in_(own), DrumPull.from_cable.is_(True))):
        if pull.cable_no.casefold() == number.casefold():
            db.delete(pull)
    if drum is not None and body.length > 0:
        db.add(DrumPull(drum_id=drum.id, cable_no=number, length=body.length, start_mark=body.start,
                        end_mark=body.end, from_cable=True, by=user.display_name or user.username, at=utcnow()))
    db.commit()
    return {"drum": _drum_out(db, drum) if drum else None}


def _norm_type(text: str) -> str:
    return re.sub(r"\s+", "", text.lower().replace("×", "x").replace(",", "."))


def type_matches(cable_type: str, section: str) -> bool:
    """Passt der Kabeltyp einer Trommel zum Querschnitt? "3x1,5" steckt in "NYY 3x1,5", aber nicht in "13x1,5"."""
    wanted = _norm_type(section)
    return bool(wanted) and re.search(rf"(?<![\d.]){re.escape(wanted)}(?![\d]|\.\d)", _norm_type(cable_type)) is not None


def _number(value: Any) -> float:
    try:
        return float(_plain(value).lower().removesuffix("m").strip().replace(",", ".") or 0)
    except ValueError:
        return 0.0


def material_needs(project: Project, db: Session) -> tuple[dict[str, dict[str, float]], list[str]]:
    """Offene Kabel (noch nicht gezogen) je Querschnitt: Anzahl und Soll-Meter. Dazu die Listen ohne Zuordnung."""
    needs: dict[str, dict[str, float]] = {}
    unmapped: list[str] = []
    for dataset in project.datasets:
        mapping = dataset.settings.get("mapping") or {}
        section, target = mapping.get("cross_section"), mapping.get("target_length")
        if section not in dataset.columns or target not in dataset.columns:
            unmapped.append(dataset.name)
            continue
        pulled = mapping.get("pulled_length")
        shortest = dataset.settings.get("min_length", 2) if dataset.settings.get("ignore_short") else 0
        for row in db.scalars(select(Row).where(Row.dataset_id == dataset.id, Row.deleted.is_(False))):
            meters = _number(row.data.get(target))
            if meters <= 0 or meters < shortest or (pulled and _number(row.data.get(pulled)) > 0):
                continue
            entry = needs.setdefault(_plain(row.data.get(section)) or "ohne Angabe", {"cables": 0, "meters": 0.0})
            entry["cables"] += 1
            entry["meters"] += meters
    return needs, unmapped


@router.get("/{project_id}/material")
def material(project_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Benötigte Meter je Querschnitt gegen den Bestand (Trommeln, Ringe, Restenden auf Baustelle und im Lager)
    und gegen das, was schon bestellt ist. Resttrommeln zählen zur Baustelle."""
    project = get_project(db, user, project_id)
    needs, unmapped = material_needs(project, db)
    stock = [_drum_out(db, d) for d in db.scalars(select(Drum).where(Drum.project_id == project.id,
                                                                       Drum.location != "leer"))]
    rows = []
    for section, need in sorted(needs.items(), key=lambda item: _norm_type(item[0])):
        fitting = [d for d in stock if type_matches(d["cable_type"], section)]
        on_site, stored, ordered = (sum(max(d["rest"], 0) for d in fitting if d["location"] in places)
                                    for places in (("baustelle", "rest"), ("lager",), ("bestellt",)))
        rows.append({"section": section, "cables": int(need["cables"]), "needed": round(need["meters"], 2),
                     "on_site": round(on_site, 2), "stored": round(stored, 2), "ordered": round(ordered, 2),
                     "missing": round(max(need["meters"] - on_site - stored - ordered, 0), 2)})
    return {"rows": rows, "unmapped": unmapped}


# ---- Fotos an Kabel oder Schrank ----

def _folder(settings: Settings, project: Project) -> Path:
    return settings.projects_dir / project.slug / "anhaenge"


def _attachment_out(a: Attachment) -> dict[str, Any]:
    return {"id": a.id, "kind": a.kind, "ref": a.ref, "caption": a.caption, "by": a.created_by, "at": a.created_at,
            "url": f"/api/cables/{a.project_id}/photos/{a.id}"}


@router.get("/{project_id}/photos")
def list_photos(project_id: int, kind: str = "", ref: str = "", user: User = Depends(current_user),
                db: Session = Depends(get_db)) -> list[dict]:
    get_project(db, user, project_id)
    query = select(Attachment).where(Attachment.project_id == project_id)
    if kind:
        query = query.where(Attachment.kind == kind)
    rows = db.scalars(query.order_by(Attachment.kind, Attachment.ref, Attachment.id))
    # Vergleich in Python: SQLite kennt bei Umlauten keine Groß-/Kleinschreibung
    return [_attachment_out(a) for a in rows if not ref or a.ref.casefold() == ref.strip().casefold()]


@router.post("/{project_id}/photos", status_code=201)
def add_photo(project_id: int, file: UploadFile = File(...), kind: str = Form(...), ref: str = Form(...),
              caption: str = Form(""), user: User = Depends(current_user), db: Session = Depends(get_db),
              settings: Settings = Depends(get_settings)) -> dict:
    project = get_project(db, user, project_id, "editor")
    ref = ref.strip()[:200]
    if kind not in PHOTO_KINDS or not ref:
        raise HTTPException(422, "Bitte Kabel, Schrank oder Trommel angeben.")
    if len(list_photos(project_id, kind, ref, user, db)) >= MAX_PHOTOS_PER_REF:
        raise HTTPException(422, f"Höchstens {MAX_PHOTOS_PER_REF} Fotos je Eintrag ({PHOTO_KINDS[kind]}).")
    name = photos.store(file, _folder(settings, project))
    attachment = Attachment(project_id=project.id, kind=kind, ref=ref, filename=name, caption=caption.strip()[:200],
                            created_by=user.display_name or user.username)
    db.add(attachment)
    db.commit()
    return _attachment_out(attachment)


def _attachment(db: Session, project_id: int, attachment_id: int) -> Attachment:
    attachment = db.get(Attachment, attachment_id)
    if attachment is None or attachment.project_id != project_id:
        raise HTTPException(404, "Foto nicht gefunden.")
    return attachment


@router.get("/{project_id}/photos/{attachment_id}")
def get_photo(project_id: int, attachment_id: int, user: User = Depends(current_user), db: Session = Depends(get_db),
              settings: Settings = Depends(get_settings)) -> FileResponse:
    project = get_project(db, user, project_id)
    path = _folder(settings, project) / _attachment(db, project_id, attachment_id).filename
    if not path.is_file():
        raise HTTPException(404, "Foto nicht gefunden.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@router.delete("/{project_id}/photos/{attachment_id}", status_code=204, response_model=None)
def delete_photo(project_id: int, attachment_id: int, request: Request, user: User = Depends(current_user),
                 db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> None:
    project = get_project(db, user, project_id, "editor")
    attachment = _attachment(db, project_id, attachment_id)
    path = _folder(settings, project) / attachment.filename
    audit.record(db, request, "cable_photo_deleted", user, f"project:{project_id}", {"ref": attachment.ref})
    db.delete(attachment)
    db.commit()
    path.unlink(missing_ok=True)
