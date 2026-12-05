"""Wiederherstellen gelöschter Projekte, Wiederherstellungstest, Trommeln aus dem Kabelzug, Mängelfotos und -ausgabe,
Prüfprotokolle, Abschließen/Kopieren, Systemstatus, Geräte und Favoriten."""
import io
import os
import subprocess
import sys
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook

from tests.test_api import make_user
from tests.test_extensions import _png
from wtserver.config import get_settings
from wtserver.main import app


def _project(admin, name="Anlage") -> int:
    return admin.post("/api/projects", json={"name": name}).json()["id"]


def test_deleted_project_comes_back_and_restore_test_passes(admin, tmp_path):
    pid = _project(admin, "Weg & wieder")
    admin.post("/api/defects", json={"project_id": pid, "title": "Riss"})
    admin.post(f"/api/cables/{pid}/drums", json={"label": "R1", "length": 30, "kind": "ring", "start_mark": 100})
    slug = admin.get(f"/api/projects/{pid}").json()["slug"]
    made = admin.post("/api/admin/backups", json={}).json()
    assert admin.delete(f"/api/projects/{pid}").status_code in (200, 204)
    assert admin.get(f"/api/admin/backups/{made['id']}/projects").json() == [
        {"slug": slug, "name": "Weg & wieder", "exists": False}]
    restored = admin.post(f"/api/admin/backups/{made['id']}/restore", json={"project": slug})
    assert restored.status_code == 200 and restored.json()["created"] is True, restored.text
    new = next(p for p in admin.get("/api/projects").json() if p["slug"] == slug)["id"]
    assert [d["title"] for d in admin.get(f"/api/defects?project_id={new}").json()] == ["Riss"]
    drum = admin.get(f"/api/cables/{new}/drums").json()[0]
    assert (drum["kind"], drum["start_mark"]) == ("ring", 100)

    # in eine leere Datenbank zurückspielen wie im zweiten Container
    admin.post("/api/admin/backups", json={})
    result = tmp_path / "result"
    env = os.environ | {"DATABASE_URL": f"sqlite:///{(tmp_path / 'probe.db').as_posix()}", "DATA_DIR": str(tmp_path / "data"),
                        "PYTHONPATH": os.pathsep.join(sys.path)}
    here = Path(__file__).parents[1]
    migrate = subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, cwd=here,
                             capture_output=True, text=True)
    assert migrate.returncode == 0, migrate.stdout + migrate.stderr
    run = subprocess.run([sys.executable, "-m", "wtserver.restore_test", "--backups",
                          str(get_settings().backups_dir), "--result", str(result)],
                         env=env, cwd=here, capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr
    assert '"ok": true' in (result / "result.json").read_text(encoding="utf-8")


def test_cable_pull_books_once_per_cable_and_counts_material(admin, dataset):
    pid = dataset["project_id"]
    mapping = {"cross_section": "Querschnitt", "target_length": "Länge", "pulled_length": "Ist"}
    assert admin.patch(f"/api/datasets/{dataset['id']}", json={"settings": {"mapping": mapping}}).status_code == 200
    drum = admin.post(f"/api/cables/{pid}/drums", json={"label": "T1", "cable_type": "3x1,5", "length": 100,
                                                        "start_mark": 500}).json()
    blank = admin.post(f"/api/cables/{pid}/drums", json={"label": "Rest", "length": 20, "kind": "rest"}).json()
    url = f"/api/cables/{pid}/cable-pull"
    body = {"cable_no": "W1", "drum_id": drum["id"], "length": 10, "start": 500, "end": 510}
    assert admin.post(url, json=body).status_code == 200
    assert admin.post(url, json=body | {"length": 12, "end": 512}).status_code == 200
    first, second = sorted(admin.get(f"/api/cables/{pid}/drums").json(), key=lambda d: d["id"])
    assert len(first["pulls"]) == 1 and first["current_mark"] == 512
    # Wechsel auf das Restende ohne Meterzahlen: alte Buchung verschwindet, Stand bleibt 0000
    assert admin.post(url, json=body | {"drum_id": blank["id"], "start": 0, "end": 12, "length": 12}).status_code == 200
    first, second = sorted(admin.get(f"/api/cables/{pid}/drums").json(), key=lambda d: d["id"])
    assert not first["pulls"] and len(second["pulls"]) == 1 and second["current_mark"] == 0
    assert admin.post(url, json={"cable_no": "w1", "drum_id": None}).status_code == 200
    assert not any(d["pulls"] for d in admin.get(f"/api/cables/{pid}/drums").json())
    material = admin.get(f"/api/cables/{pid}/material")
    assert material.status_code == 200 and "3x1,5" in material.text


def test_defect_photos_and_export(admin):
    pid = _project(admin)
    defect = admin.post("/api/defects", json={"project_id": pid, "title": "=1+1"}).json()
    url = f"/api/defects/{defect['id']}/photos"
    for phase in ("vorher", "nachher"):
        up = admin.post(url, files={"file": ("a.png", _png(), "image/png")}, data={"phase": phase})
        assert up.status_code == 201, up.text
    photos = admin.get(f"/api/defects?project_id={pid}").json()[0]["photos"]
    assert len(photos) == 2
    pdf = admin.get(f"/api/defects/export?project_id={pid}&format=pdf")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    excel = admin.get(f"/api/defects/export?project_id={pid}&format=xlsx")
    assert excel.status_code == 200
    sheet = load_workbook(io.BytesIO(excel.content)).active
    cells = [c for row in sheet.iter_rows() for c in row if c.value == "=1+1"]
    assert cells and all(c.data_type != "f" for c in cells)
    assert admin.delete(f"/api/defects/{defect['id']}").status_code in (200, 204)


def _template() -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.title = "Prüfung"
    sheet["A1"] = "Baustelle:"
    sheet["A3"], sheet["B3"], sheet["C3"], sheet["D3"] = "Nr.", "Arbeitsschritt", "Erledigt", "Bemerkung"
    sheet["A4"], sheet["B4"] = 1, "Sichtprüfung"
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def test_protocol_template_fill_and_export(admin):
    pid = _project(admin)
    up = admin.post("/api/protocols/templates", files={"file": ("Muster.xlsx", _template())})
    assert up.status_code == 201, up.text
    tid = up.json()["id"]
    layout = admin.get(f"/api/protocols/templates/{tid}/form", params={"sheet": "Prüfung"}).json()
    assert layout["fields"] and layout["steps"]
    values = {layout["fields"][0]["cell"]: "Umspannwerk", layout["steps"][0]["done"]: True, "Z99": "fremd"}
    record = admin.post(f"/api/protocols/{pid}/records",
                        json={"template_id": tid, "sheet": "Prüfung", "title": "Feld 1", "values": values}).json()
    assert "Z99" not in record["values"]
    filled = load_workbook(io.BytesIO(admin.get(f"/api/protocols/{pid}/records/{record['id']}/xlsx").content)).active
    text = " ".join(str(c.value) for row in filled.iter_rows() for c in row if c.value)
    assert "Umspannwerk" in text and "☒" in text
    assert admin.delete(f"/api/protocols/templates/{tid}").status_code == 409
    for fmt in ("xlsx", "pdf"):
        assert admin.get(f"/api/protocols/{pid}/tests-export?format={fmt}").status_code == 200
    assert admin.post("/api/protocols/templates", files={"file": ("x.xlsx", b"nix")}).status_code == 422


def test_close_copy_and_package(admin):
    pid = _project(admin, "Alt")
    make_user(admin, "leser")
    admin.put(f"/api/projects/{pid}/members", json={"username": "leser", "role": "viewer"})
    assert admin.post(f"/api/projects/{pid}/archive", json={"archived": True}).status_code == 200
    assert admin.get(f"/api/projects/{pid}").json()["archived"] is True
    made = admin.post(f"/api/projects/{pid}/copy", json={"name": "Neu"})
    assert made.status_code == 201, made.text
    members = admin.get(f"/api/projects/{made.json()['id']}/members").json()
    assert {m["username"] for m in members} == {"admin", "leser"}
    assert made.json()["archived"] is False
    package = admin.get(f"/api/projects/{pid}/package")
    assert package.status_code == 200
    assert zipfile.ZipFile(io.BytesIO(package.content)).testzip() is None
    viewer = TestClient(app)
    viewer.post("/api/auth/login", json={"username": "leser", "password": "bob-password-1"})
    assert viewer.get(f"/api/projects/{pid}/package").status_code == 403
    assert viewer.post(f"/api/projects/{pid}/archive", json={"archived": False}).status_code == 403
    assert viewer.get("/api/admin/system").status_code == 403


def test_system_status_devices_and_favorites(admin, dataset):
    status = admin.get("/api/admin/system")
    assert status.status_code == 200, status.text
    assert status.json()["disk"]["total"] > 0

    other = TestClient(app)
    other.post("/api/auth/login", json={"username": "admin", "password": "admin-password-123"})
    sessions = admin.get("/api/account/sessions").json()
    assert len(sessions) == 2 and sum(s["current"] for s in sessions) == 1
    foreign = next(s for s in sessions if not s["current"])
    assert admin.delete(f"/api/account/sessions/{foreign['id']}").status_code in (200, 204)
    assert other.get("/api/auth/me").status_code == 401
    assert admin.get("/api/auth/me").status_code == 200

    pid = dataset["project_id"]
    assert admin.put(f"/api/favorites/project/{pid}").status_code in (200, 201, 204)
    assert admin.put(f"/api/favorites/dataset/{dataset['id']}").status_code in (200, 201, 204)
    assert [f["kind"] for f in admin.get("/api/favorites").json()] == ["project", "dataset"]
    admin.delete(f"/api/favorites/project/{pid}")
    assert [f["kind"] for f in admin.get("/api/favorites").json()] == ["dataset"]
