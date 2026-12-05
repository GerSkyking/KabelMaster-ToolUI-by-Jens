"""Regressionstests zu den Funden aus dem Sicherheitsaudit (Stand 1.2.0)."""
from __future__ import annotations

import io
import zipfile
from datetime import date

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from core.io.ods_reader import OdsError, ods_to_workbook
from core.io.zip_limits import ZipTooLargeError, check_zip
from wtserver import ics, push
from wtserver.audit import client_ip
from wtserver.config import Settings
from wtserver.main import app
from wtserver.routers.auth import _group_names
from wtserver.security import LoginThrottle
from wtserver.sync import clean_text
from wtserver.tabular import to_xlsx_bytes


class _Request:
    def __init__(self, forwarded: str) -> None:
        self.headers = {"x-forwarded-for": forwarded}
        self.client = None


def test_client_ip_ignores_client_supplied_entries():
    assert client_ip(_Request("1.2.3.4, 10.0.0.9")) == "10.0.0.9"


def test_throttle_counts_per_account_across_addresses():
    throttle = LoginThrottle(max_failures=3, max_per_user=5)
    for i in range(5):
        throttle.fail(f"10.0.0.{i}", "Anna")
    assert throttle.blocked("10.0.0.99", "anna")
    assert not throttle.blocked("10.0.0.99", "bert")


def test_placeholder_secret_rejected_in_production():
    with pytest.raises(ValueError):
        Settings(environment="production", secret_key="BITTE_ersetzen_durch_einen_langen_zufallswert")


def test_group_claim_only_matches_whole_names():
    assert "admin" not in _group_names("not-admins")
    assert "admins" in _group_names(["admins", "x"])
    assert _group_names({"admins": 1}) == []


def test_export_never_creates_formulas():
    data = to_xlsx_bytes(["=Spalte"], [{"=Spalte": '=HYPERLINK("http://x","y")'}])
    sheet = load_workbook(io.BytesIO(data)).active
    assert [c.data_type for row in sheet.iter_rows() for c in row] == ["s", "s"]


def test_control_characters_removed():
    assert clean_text("a\x00b\tc\nd") == "ab\tc\nd"
    assert clean_text(5) == 5


def test_zip_expanded_size_limit():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("big", b"0" * 10_000)
    buffer.seek(0)
    check_zip(buffer, 20_000)
    with pytest.raises(ZipTooLargeError):
        check_zip(buffer, 5_000)


def test_ods_negative_repeat_rejected():
    ns = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"')
    xml = (f'<office:document-content {ns}><office:body><office:spreadsheet><table:table table:name="a">'
           '<table:table-row><table:table-cell table:number-columns-repeated="-5"/></table:table-row>'
           '</table:table></office:spreadsheet></office:body></office:document-content>')
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("content.xml", xml)
    with pytest.raises(OdsError):
        ods_to_workbook(buffer.getvalue())


def test_calendar_repeated_weekdays_and_blocked_addresses():
    text = ("BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:x\nDTSTART:20260105\n"
            "RRULE:FREQ=WEEKLY;COUNT=2;BYDAY=" + ",".join(["MO"] * 500) + "\nEND:VEVENT\nEND:VCALENDAR")
    events = ics.parse(text, date(2026, 1, 1), date(2026, 12, 31))
    assert [e["start"] for e in events] == ["2026-01-05", "2026-01-12"]
    assert ics._blocked("100.64.0.1") and ics._blocked("127.0.0.1") and not ics._blocked("93.184.216.34")


def test_push_endpoint_rejects_whitespace():
    assert not push.allowed_endpoint("https://fcm.googleapis.com/x\r\ny")


def test_password_change_ends_other_sessions(admin):
    other = TestClient(app)
    login = {"username": "admin", "password": "admin-password-123"}
    assert other.post("/api/auth/login", json=login).status_code == 200
    changed = admin.post("/api/auth/password",
                         json={"current_password": "admin-password-123", "new_password": "neues-passwort-123"})
    assert changed.status_code == 200, changed.text
    assert admin.get("/api/auth/me").status_code == 200
    assert other.get("/api/auth/me").status_code == 401


def test_api_key_cannot_manage_users(admin):
    key = admin.post("/api/api-keys", json={"name": "skript"})
    assert key.status_code == 201, key.text
    secret = key.json()["key"]
    response = TestClient(app).post("/api/admin/users", headers={"X-API-Key": secret},
                                    json={"username": "neu", "password": "passwort-12345", "role": "admin"})
    assert response.status_code == 403, response.text
