"""Trommel-Fotos, Standorte "Resttrommel"/"In Bestellung" und Prüfungsarten."""
from __future__ import annotations

import io

from PIL import Image


def _project(admin) -> int:
    return admin.post("/api/projects", json={"name": "Trommel-Test"}).json()["id"]


def _jpg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(buffer, "JPEG")
    return buffer.getvalue()


def test_drum_locations_and_photos_follow_rename(admin):
    pid = _project(admin)
    base = f"/api/cables/{pid}"
    for label, location in (("T-1", "rest"), ("T-2", "bestellt")):
        created = admin.post(f"{base}/drums", json={"label": label, "length": 100, "location": location})
        assert created.status_code == 201 and created.json()["location"] == location

    for kind in ("trommel", "schein"):
        sent = admin.post(f"{base}/photos", data={"kind": kind, "ref": "T-1"}, files={"file": ("a.jpg", _jpg(), "image/jpeg")})
        assert sent.status_code == 201, sent.text

    drum = next(d for d in admin.get(f"{base}/drums").json() if d["label"] == "T-1")
    admin.put(f"{base}/drums/{drum['id']}", json={"label": "T-1a", "length": 100, "location": "rest"})
    assert sorted(p["kind"] for p in admin.get(f"{base}/photos", params={"ref": "T-1a"}).json()) == ["schein", "trommel"]


def test_same_cable_per_test_kind(admin):
    pid = _project(admin)
    base = f"/api/cables/{pid}/tests"
    assert admin.post(base, json={"numbers": "W1"}).json()["added"] == 1
    assert admin.post(base, json={"numbers": "w1"}).json()["added"] == 0
    assert admin.post(base, json={"numbers": "W1", "kind": "Sichtprüfung"}).json()["added"] == 1
    assert admin.post(base, json={"numbers": "W1", "kind": "SICHTPRÜFUNG"}).json()["added"] == 0
    assert [t["kind"] for t in admin.get(base).json()] == ["ISO-Prüfung", "Sichtprüfung"]


def test_material_counts_leftover_and_ordered_drums(admin, dataset):
    pid = dataset["project_id"]
    mapping = {"cross_section": "Querschnitt", "target_length": "Länge", "pulled_length": "Ist"}
    assert admin.patch(f"/api/datasets/{dataset['id']}", json={"settings": {"mapping": mapping}}).status_code == 200
    for label, location, length in (("A", "rest", 4), ("B", "bestellt", 5), ("C", "leer", 99)):
        admin.post(f"/api/cables/{pid}/drums", json={"label": label, "cable_type": "3x1,5", "length": length, "location": location})
    row = next(r for r in admin.get(f"/api/cables/{pid}/material").json()["rows"] if r["section"] == "3x1,5")
    assert (row["on_site"], row["stored"], row["ordered"]) == (4, 0, 5)
    assert row["missing"] == max(row["needed"] - 9, 0)
