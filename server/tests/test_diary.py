"""Bautagebuch: Stammdaten, Berichte, Vorlage, Excel/PDF/ZIP, Abschluss, Fotos und Rechte."""
import io
import zipfile

import pytest
from openpyxl import Workbook, load_workbook
from PIL import Image
from sqlalchemy import select

from tests.test_api import login
from wtserver import backup, diary_docs
from wtserver.config import get_settings
from wtserver.db import SessionLocal
from wtserver.models import DiaryConfig, DiaryReport, Project

WEATHER_XML = '<formControlPr xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" objectType="CheckBox"/>'


@pytest.fixture(autouse=True)
def no_template():
    """Das Datenverzeichnis bleibt zwischen den Tests bestehen - jeder Test beginnt ohne Vorlage."""
    (get_settings().data_dir / "bautagebuch_vorlage.xlsx").unlink(missing_ok=True)


def _template() -> bytes:
    """Künstliche Vorlage mit denselben Zellen wie die echte (die Firmenvorlage gehört nicht ins Repository)."""
    book = Workbook()
    sheet = book.active
    sheet.title = diary_docs.SHEET
    cells = ["D3", "G3", "G2", "C4", "C5", "D8", "F8", "A45", "L3"]
    cells += [f"{c}{r}" for c in "KLM" for r in range(11, 27)]
    cells += [f"E{r}" for r in range(20, 25)] + [f"A{r}" for r in [*range(26, 38), *range(39, 44)]]
    for ref in cells:
        sheet[ref].style = "Normal"
        sheet[ref] = "x"
    for row in range(11, 19):
        for col in "BCDFGH":
            sheet[f"{col}{row}"] = f'=IF($K${row}="","",$K${row})'
    for row in range(20, 25):
        sheet[f"C{row}"] = "=COUNTA(B11:B18)"
        sheet[f"D{row}"] = "=SUM(D11:D18)"
    data = book.create_sheet("Daten")
    data.append(["Vorname", "Nachname", "Funktion"])
    data.append(["Anna", "Beispiel", "Meister"])
    data.append(["Bert", "Muster", "Unbekannt"])
    buf = io.BytesIO()
    book.save(buf)
    return buf.getvalue()


def _project(admin) -> int:
    return admin.post("/api/projects", json={"name": "Tagebuch-Test"}).json()["id"]


def _report(number=1, day="2026-11-30", **data):
    base = {"order_no": "A-1", "site1": "Baustelle Test", "weather": ["regen"], "temp_from": 3, "temp_to": 7.5,
            "persons": [{"first": "Anna", "last": "Beispiel", "function": "Meister", "hours": 8},
                        {"first": "Bert", "last": "Muster", "function": "Auszubildender", "hours": 6.5}],
            "devices": ["Winde"], "work": "=1+1\nKabel <gezogen> & geprüft", "material": "20 m Rohr"}
    return {"number": number, "day": day, "data": {**base, **data}}


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (2400, 1200), "orange").save(buf, "PNG")
    return buf.getvalue()


def _upload_template(admin):
    response = admin.put("/api/diary/template", files={"file": ("v.xlsx", _template())})
    assert response.status_code == 200, response.text


def _folder(admin, pid):
    with SessionLocal() as db:
        return get_settings().projects_dir / db.get(Project, pid).slug / "bautagebuch"


def test_config_suggest_and_worklog(admin):
    pid = _project(admin)
    assert admin.get(f"/api/diary/{pid}/config").json()["default_hours"] == 8
    saved = admin.put(f"/api/diary/{pid}/config", json={
        "order_no": "A-1", "site1": "Nord", "default_hours": 10,
        "persons": [{"first": "Anna", "last": " Beispiel ", "function": "Meister"}]}).json()
    assert saved["persons"][0]["last"] == "Beispiel" and saved["default_hours"] == 10
    admin.post("/api/worklog", json={"project_id": pid, "day": "2026-12-01", "text": "Trasse gebaut", "hours": 7})
    first = admin.get(f"/api/diary/{pid}/suggest", params={"day": "2026-12-01"}).json()
    assert first["number"] == 1 and first["previous"] is None and first["existing_id"] is None
    assert first["worklog"][0]["text"] == "Trasse gebaut" and first["worklog_persons"][0]["hours"] == 7
    assert admin.post(f"/api/diary/{pid}/reports", json=_report(day="2026-11-30")).status_code == 201
    second = admin.get(f"/api/diary/{pid}/suggest", params={"day": "2026-12-01"}).json()
    assert second["number"] == 2 and [p["last"] for p in second["previous"]["persons"]] == ["Beispiel", "Muster"]


def test_report_storage_version_and_close(admin):
    pid = _project(admin)
    created = admin.post(f"/api/diary/{pid}/reports", json=_report())
    assert created.status_code == 201, created.text
    report = created.json()
    rid = report["id"]
    assert report["stored"] and report["persons"] == 2 and report["hours"] == 14.5
    assert (_folder(admin, pid) / "2026/KW49/Bautagebuch_Nr.1.pdf").is_file()
    assert admin.post(f"/api/diary/{pid}/reports", json=_report()).status_code == 409  # Nummer vergeben

    url = f"/api/diary/{pid}/reports/{rid}"
    assert admin.put(url, json={**_report(), "version": 99}).status_code == 409
    moved = admin.put(url, json={**_report(day="2026-12-07", number=5), "version": 1}).json()
    assert moved["version"] == 2 and (_folder(admin, pid) / "2026/KW50/Bautagebuch_Nr.5.pdf").is_file()
    assert not (_folder(admin, pid) / "2026/KW49/Bautagebuch_Nr.1.pdf").exists()

    closed = admin.post(f"{url}/close").json()
    assert closed["closed"] and closed["closed_by"]
    assert admin.put(url, json={**_report(), "version": closed["version"]}).status_code == 409
    assert admin.delete(url).status_code == 409
    assert admin.post(f"{url}/photos", files={"file": ("a.png", _png())}).status_code == 409
    assert admin.post(f"{url}/reopen").json()["closed"] is False
    assert admin.delete(url).status_code == 204
    assert not (_folder(admin, pid) / "2026/KW50/Bautagebuch_Nr.5.pdf").exists()


def test_excel_pdf_zip_and_template(admin):
    pid = _project(admin)
    rid = admin.post(f"/api/diary/{pid}/reports", json=_report()).json()["id"]
    url = f"/api/diary/{pid}/reports/{rid}/file"
    assert admin.get(url, params={"format": "xlsx"}).status_code == 409  # noch keine Vorlage
    assert admin.put("/api/diary/template", files={"file": ("v.xlsx", b"kein zip")}).status_code == 422
    _upload_template(admin)
    persons = admin.get(f"/api/diary/{pid}/template-persons").json()
    assert persons == [{"first": "Anna", "last": "Beispiel", "function": "Meister"},
                       {"first": "Bert", "last": "Muster", "function": "Facharbeiter"}]

    response = admin.get(url, params={"format": "xlsx"})
    assert response.status_code == 200, response.text
    sheet = load_workbook(io.BytesIO(response.content))[diary_docs.SHEET]
    assert sheet["D3"].value == 1 and sheet["G2"].value == "A-1" and sheet["F8"].value == 7.5
    # Person aus der Liste: Auswahltext wie in „Daten“, nichts Abweichendes eintragen
    assert (sheet["K11"].value, sheet["L11"].value, sheet["M11"].value) == ("Anna Beispiel", None, None)
    assert sheet["L3"].value == 8
    assert sheet["L12"].value == "Auszubildender" and sheet["M12"].value == 6.5
    assert sheet["K13"].value is None
    assert sheet["A26"].value == "=1+1" and sheet["A26"].data_type != "f"  # Eingaben sind nie Formeln
    assert sheet["A27"].value == "Kabel <gezogen> & geprüft"
    assert sheet["A39"].value == "Material: 20 m Rohr"
    assert sheet["B11"].value.startswith("=")  # Formeln der Vorlage bleiben

    pdf = admin.get(url, params={"format": "pdf"})
    assert pdf.content[:4] == b"%PDF" and "Bautagebuch_Nr.1.pdf" in pdf.headers["content-disposition"]
    admin.post(f"/api/diary/{pid}/reports", json=_report(number=2, day="2026-12-01", work="lang " * 1500))
    zipped = admin.get(f"/api/diary/{pid}/zip", params={"format": "both", "date_from": "2026-11-01"})
    assert sorted(zipfile.ZipFile(io.BytesIO(zipped.content)).namelist()) == [
        "2026/KW49/Bautagebuch_Nr.1.pdf", "2026/KW49/Bautagebuch_Nr.1.xlsx",
        "2026/KW49/Bautagebuch_Nr.2.pdf", "2026/KW49/Bautagebuch_Nr.2.xlsx"]
    assert admin.get(f"/api/diary/{pid}/zip", params={"date_from": "2030-01-01"}).status_code == 404
    listed = admin.get(f"/api/diary/{pid}/reports").json()
    assert [r["number"] for r in listed] == [2, 1]
    long = admin.get(f"/api/diary/{pid}/reports/{listed[0]['id']}").json()
    assert long["excel_cut"] == ["Tagesleistung"]


def test_photos(admin):
    pid = _project(admin)
    rid = admin.post(f"/api/diary/{pid}/reports", json=_report()).json()["id"]
    url = f"/api/diary/{pid}/reports/{rid}/photos"
    assert admin.post(url, files={"file": ("x.png", b"<svg/>")}).status_code == 422
    report = admin.post(url, files={"file": ("a.png", _png())}, data={"caption": "Trasse"}).json()
    photo = report["photo_list"][0]
    assert report["photos"] == 1 and photo["caption"] == "Trasse"
    got = admin.get(photo["url"])
    assert got.headers["content-type"] == "image/jpeg"
    assert max(Image.open(io.BytesIO(got.content)).size) == 1600
    assert admin.delete(photo["url"]).json()["photo_list"] == []
    assert admin.get(photo["url"]).status_code == 404


def test_only_site_managers(admin):
    pid = _project(admin)
    rid = admin.post(f"/api/diary/{pid}/reports", json=_report()).json()["id"]
    for name, role in (("schreiber", "editor"), ("leiter", "bauleiter")):
        admin.post("/api/admin/users", json={"username": name, "password": "lese-passwort-123", "role": "user"})
        admin.put(f"/api/projects/{pid}/members", json={"username": name, "role": role})
    editor = login("schreiber", "lese-passwort-123")
    for path in ("config", "reports", f"reports/{rid}", f"reports/{rid}/file", "zip", "template-persons"):
        assert editor.get(f"/api/diary/{pid}/{path}").status_code == 403, path
    assert editor.post(f"/api/diary/{pid}/reports", json=_report(number=2)).status_code == 403
    foreman = login("leiter", "lese-passwort-123")
    assert foreman.get(f"/api/diary/{pid}/reports").status_code == 200
    assert foreman.put("/api/diary/template", files={"file": ("v.xlsx", _template())}).status_code == 403
    foreman.post(f"/api/diary/{pid}/reports/{rid}/close")
    assert foreman.post(f"/api/diary/{pid}/reports/{rid}/reopen").status_code == 403  # nur Besitzer
    other = _project(admin)
    assert admin.get(f"/api/diary/{other}/reports/{rid}").status_code == 404


def test_backup_restores_missing_reports(admin):
    pid = _project(admin)
    admin.put(f"/api/diary/{pid}/config", json={"order_no": "A-1"})
    report = admin.post(f"/api/diary/{pid}/reports", json=_report()).json()
    admin.post(f"/api/diary/{pid}/reports/{report['id']}/photos", files={"file": ("a.png", _png())})
    settings = get_settings()
    with SessionLocal() as db:
        saved = backup.create_backup(db, settings, "manual", "admin", include_files=True)
        path = backup.backup_path(settings, saved)
        data = backup.load_archive(path)
    admin.delete(f"/api/diary/{pid}/reports/{report['id']}")
    with SessionLocal() as db:
        slug = data["projects"][0]["slug"]
        backup.restore_project(db, settings, data, slug, "admin", archive_path=path)
    restored = admin.get(f"/api/diary/{pid}/reports").json()
    assert [(r["number"], r["photos"]) for r in restored] == [(1, 1)]
    photo = admin.get(f"/api/diary/{pid}/reports/{restored[0]['id']}").json()["photo_list"][0]
    assert admin.get(photo["url"]).status_code == 200


def test_delete_project_removes_diary(admin):
    pid = _project(admin)
    admin.put(f"/api/diary/{pid}/config", json={"order_no": "A-1"})
    admin.post(f"/api/diary/{pid}/reports", json=_report())
    assert admin.delete(f"/api/projects/{pid}").status_code == 204
    with SessionLocal() as db:
        assert db.scalar(select(DiaryReport.id)) is None and db.scalar(select(DiaryConfig.project_id)) is None
