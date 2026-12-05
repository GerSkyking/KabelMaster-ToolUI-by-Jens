"""Mängel, Kabel (Prüfliste, Trommeln, Fotos), Heute/Suche, Adressen, Zwei-Faktor, Push, Wetter, Unterschrift,
Erinnerung und die neuen Teile der Sicherung."""
import base64
import io
from datetime import date, timedelta

import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from PIL import Image

from tests.test_api import login, make_user
from wtserver import push, totp, weather
from wtserver.config import get_settings


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (40, 20), "white").save(out, "PNG")
    return out.getvalue()


@pytest.fixture(autouse=True)
def no_diary_template():
    (get_settings().data_dir / "bautagebuch_vorlage.xlsx").unlink(missing_ok=True)
    yield
    (get_settings().data_dir / "bautagebuch_vorlage.xlsx").unlink(missing_ok=True)


def test_defects_with_assignee_and_rights(admin):
    pid = admin.post("/api/projects", json={"name": "M"}).json()["id"]
    make_user(admin, "bob")
    bob = login("bob", "bob-password-1")
    assert bob.get(f"/api/defects?project_id={pid}").status_code in (403, 404)
    body = {"project_id": pid, "title": "Kabel beschädigt", "assignee": "bob", "due": "2026-01-05"}
    assert admin.post("/api/defects", json=body).status_code == 422  # noch kein Mitglied
    admin.put(f"/api/projects/{pid}/members", json={"username": "bob", "role": "viewer"})
    created = admin.post("/api/defects", json=body).json()
    assert created["status"] == "offen" and created["assignee"] == "bob"
    assert [d["title"] for d in bob.get("/api/defects").json()] == ["Kabel beschädigt"]
    assert bob.patch(f"/api/defects/{created['id']}", json={"status": "erledigt"}).status_code == 403
    home = bob.get("/api/home").json()
    assert home["open_defects"] == 1 and home["defects"][0]["mine"] is True
    assert admin.patch(f"/api/defects/{created['id']}", json={"status": "erledigt"}).json()["status"] == "erledigt"
    assert bob.get("/api/home").json()["open_defects"] == 0


def test_cable_checks_drums_photos_and_numbers(admin, dataset):
    pid = dataset["project_id"] if "project_id" in dataset else admin.get("/api/projects").json()[0]["id"]
    base = f"/api/cables/{pid}"
    assert admin.get(f"{base}/numbers").json()[0]["numbers"] == ["W1", "W2", "W3", "W4"]
    assert admin.get(f"{base}/find?no=w2").json()["matches"][0]["data"]["Querschnitt"] == "3x1,5"

    added = admin.post(f"{base}/tests", json={"numbers": "w1, W9\nW1;W2"}).json()
    assert added["added"] == 3 and added["unknown"] == ["W9"]
    assert admin.post(f"{base}/tests", json={"numbers": "W1"}).json()["added"] == 0
    first = admin.get(f"{base}/tests").json()[0]
    done = admin.patch(f"{base}/tests/{first['id']}", json={"result": "ok"}).json()
    assert done["tested_on"] and done["tested_by"] and done["known"]
    assert admin.patch(f"{base}/tests/{first['id']}", json={"result": "offen"}).json()["tested_on"] == ""

    drum = admin.post(f"{base}/drums", json={"label": "T1", "cable_type": "NYY", "length": 100}).json()
    assert admin.post(f"{base}/drums", json={"label": "t1", "length": 5}).status_code == 409
    after = admin.post(f"{base}/drums/{drum['id']}/pulls", json={"cable_no": "W1", "length": 30.5}).json()
    assert (after["used"], after["rest"]) == (30.5, 69.5)
    assert admin.delete(f"{base}/drums/{drum['id']}/pulls/{after['pulls'][0]['id']}").json()["rest"] == 100

    up = admin.post(f"{base}/photos", files={"file": ("a.png", _png(), "image/png")}, data={"kind": "schrank", "ref": "Ä1"})
    assert up.status_code == 201, up.text
    listed = admin.get(f"{base}/photos?kind=schrank&ref=ä1").json()
    assert len(listed) == 1 and admin.get(listed[0]["url"]).headers["content-type"] == "image/jpeg"
    bad = admin.post(f"{base}/photos", files={"file": ("a.png", b"kein bild", "image/png")}, data={"kind": "kabel", "ref": "W1"})
    assert bad.status_code == 422
    assert admin.delete(f"{base}/photos/{listed[0]['id']}").status_code == 204
    assert admin.delete(f"/api/projects/{pid}").status_code in (200, 204)  # mit allem, was daran hängt


def test_search_places_and_umlauts(admin, dataset):
    pid = admin.get("/api/projects").json()[0]["id"]
    saved = admin.put(f"/api/projects/{pid}/places", json={"site_address": "Hauptstr. 1, Ort", "hotel_name": "Post", "hotel_address": "Weg 2"})
    assert saved.status_code == 200, saved.text
    assert admin.get(f"/api/projects/{pid}").json()["site_address"] == "Hauptstr. 1, Ort"
    admin.post("/api/defects", json={"project_id": pid, "title": "Brandschott öffnen"})
    kinds = {h["kind"] for h in admin.get("/api/search?q=brandschott").json()["hits"]}
    assert kinds == {"Mangel"}
    assert any(h["kind"] == "Zeile" for h in admin.get("/api/search?q=5x2,5").json()["hits"])
    assert admin.get("/api/search?q=Querschnitt").json()["hits"] == []  # Spaltennamen sind keine Treffer
    assert admin.get("/api/search?q=a").status_code == 422


def test_totp_rfc_vectors():
    secret = base64.b32encode(b"12345678901234567890").decode()
    assert totp.code_at(secret, 59 // 30) == "287082"
    assert totp.code_at(secret, 1111111109 // 30) == "081804"
    assert totp.verify(secret, "287082", now=59) == 1
    assert totp.verify(secret, "287082", last=1, now=59) is None  # kein zweites Mal


def test_two_factor_login(admin, client):
    make_user(admin, "carla")
    carla = login("carla", "bob-password-1")
    secret = carla.post("/api/auth/2fa/setup", json={"password": "bob-password-1"}).json()["secret"]
    assert carla.post("/api/auth/2fa/enable", json={"code": "000000x"}).status_code == 400
    import time
    now = int(time.time() // 30)
    codes = carla.post("/api/auth/2fa/enable", json={"code": totp.code_at(secret, now - 1)}).json()["recovery_codes"]
    credentials = {"username": "carla", "password": "bob-password-1"}
    step = client.__class__(client.app)
    first = step.post("/api/auth/login", json=credentials)
    assert first.json() == {"totp_required": True} and "set-cookie" not in first.headers
    assert step.post("/api/auth/login", json={**credentials, "code": "123"}).status_code == 401
    assert step.post("/api/auth/login", json={**credentials, "code": totp.code_at(secret, now)}).json()["totp"] is True
    assert step.post("/api/auth/login", json={**credentials, "code": codes[0]}).status_code == 200
    assert step.post("/api/auth/login", json={**credentials, "code": codes[0]}).status_code == 401  # verbraucht
    uid = next(u["id"] for u in admin.get("/api/admin/users").json() if u["username"] == "carla")
    admin.patch(f"/api/admin/users/{uid}", json={"reset_totp": True})
    assert step.post("/api/auth/login", json=credentials).json()["username"] == "carla"


def test_push_encryption_matches_rfc8291():
    sender = ec.derive_private_key(
        int.from_bytes(push.unb64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"), ec.SECP256R1())
    sealed = push.encrypt(
        b"When I grow up, I want to be a watermelon",
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        "BTBZMqHH6r4Tts7J_aSIgg", sender, push.unb64("DGv6ra1nlYgDCS1FRnbzlw"))
    assert push.b64(sealed) == (
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A"
        "_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")


def test_push_only_to_known_services(admin):
    assert push.allowed_endpoint("https://fcm.googleapis.com/fcm/send/x")
    assert push.allowed_endpoint("https://web.push.apple.com/x")
    for url in ("http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://127.0.0.1/x",
                "https://fcm.googleapis.com:8443/x"):
        assert not push.allowed_endpoint(url)
    key = admin.get("/api/push/key").json()["key"]
    assert len(push.unb64(key)) == 65 and admin.get("/api/push/key").json()["key"] == key
    body = {"endpoint": "https://10.0.0.1/x", "p256dh": "A" * 87, "auth": "B" * 22}
    assert admin.post("/api/push/subscribe", json=body).status_code == 422


def test_weather_summary():
    hours = [{"timestamp": f"2026-12-01T{h:02d}:00:00+01:00", "temperature": -1 + h * 0.5, "cloud_cover": 90,
              "precipitation": 0.2, "condition": "rain"} for h in range(24)]
    result = weather.summarize(hours)
    assert result == {"weather": ["bedeckt", "regen"], "temp_from": 2, "temp_to": 8}
    with pytest.raises(weather.WeatherError):
        weather.summarize([])


def test_signature_and_missing_report_reminder(admin):
    pid = admin.post("/api/projects", json={"name": "T"}).json()["id"]
    start = date.today() - timedelta(days=8)
    made = admin.post(f"/api/diary/{pid}/reports", json={"number": 1, "day": start.isoformat(), "data": {"work": "x"}})
    assert made.status_code == 201, made.text
    report = made.json()
    missing = admin.get("/api/diary/reminders").json()[0]["days"]
    assert missing and all(date.fromisoformat(d).weekday() < 5 for d in missing)
    admin.post(f"/api/diary/{pid}/skip-day", json={"day": missing[0]})
    after = admin.get("/api/diary/reminders").json()
    assert missing[0] not in (after[0]["days"] if after else [])

    image = "data:image/png;base64," + base64.b64encode(_png()).decode()
    url = f"/api/diary/{pid}/reports/{report['id']}/signatures"
    signed = admin.post(url, json={"role": "an", "name": "Anna", "image": image})
    assert signed.status_code == 200, signed.text
    assert signed.json()["signatures"]["an"]["name"] == "Anna"
    assert admin.post(url, json={"role": "ag", "name": "A", "image": "data:image/png;base64,AAAA"}).status_code == 422
    assert not admin.delete(f"{url}/an").json()["signatures"]


def test_backup_carries_template_extras_and_second_target(admin, tmp_path):
    pid = admin.post("/api/projects", json={"name": "S"}).json()["id"]
    admin.post("/api/defects", json={"project_id": pid, "title": "Offen"})
    admin.post(f"/api/cables/{pid}/drums", json={"label": "T9", "length": 50})
    template = get_settings().data_dir / "bautagebuch_vorlage.xlsx"
    template.write_bytes(b"vorlage")
    assert admin.put("/api/admin/backups/target", json={"type": "folder", "path": "relativ"}).status_code == 422
    assert admin.put("/api/admin/backups/target", json={"type": "folder", "path": str(tmp_path)}).status_code == 200
    made = admin.post("/api/admin/backups", json={}).json()
    assert (tmp_path / made["filename"]).is_file()
    assert admin.get("/api/admin/backups").json()["target"]["status"]["ok"] is True

    template.unlink()
    assert admin.post(f"/api/admin/backups/{made['id']}/restore-template").status_code == 200
    assert template.read_bytes() == b"vorlage"

    slug = admin.get(f"/api/projects/{pid}").json()["slug"]
    admin.delete(f"/api/defects/{admin.get(f'/api/defects?project_id={pid}').json()[0]['id']}")
    admin.delete(f"/api/cables/{pid}/drums/{admin.get(f'/api/cables/{pid}/drums').json()[0]['id']}")
    restored = admin.post(f"/api/admin/backups/{made['id']}/restore", json={"project": slug})
    assert restored.status_code == 200, restored.text
    assert [d["title"] for d in admin.get(f"/api/defects?project_id={pid}").json()] == ["Offen"]
    assert admin.get(f"/api/cables/{pid}/drums").json()[0]["label"] == "T9"


def test_ods_preference_converts_only_real_workbooks(admin):
    assert admin.post("/api/exceltools/to-ods", files={"file": ("x.xlsx", b"nix", "application/octet-stream")}).status_code >= 400
