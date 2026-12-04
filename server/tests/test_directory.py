"""Personenvorschläge aus LDAP und Authentik und das Anlegen noch nie angemeldeter Personen."""
from types import SimpleNamespace

import httpx
import pytest
from ldap3 import MOCK_SYNC, Connection, Server

from wtserver import directory, ldap_auth
from wtserver.accounts import provision_external
from wtserver.config import get_settings
from wtserver.db import SessionLocal

BASE = "ou=people,dc=example,dc=org"


@pytest.fixture
def project(admin):
    return admin.post("/api/projects", json={"name": "Anlage Süd"}).json()


@pytest.fixture
def authentik(monkeypatch):
    settings = get_settings()
    for key, value in {"authentik_url": "https://auth.example.org/", "authentik_token": "test-token",
                       "oidc_issuer": "https://auth.example.org/application/o/app/", "oidc_client_id": "app"}.items():
        monkeypatch.setattr(settings, key, value)
    people = [{"pk": 7, "uid": "hash-7", "uuid": "u-7", "username": "mmuster", "name": "Mara Muster",
               "email": "mara@example.org"}]
    calls = []

    def get(url, params, headers, timeout):
        calls.append((url, params, headers))
        found = [p for p in people
                 if (p["username"] == params["username"] if "username" in params
                     else params["search"].lower() in f"{p['username']} {p['name']}".lower())]
        return httpx.Response(200, json={"results": found}, request=httpx.Request("GET", url))

    monkeypatch.setattr(directory.httpx, "get", get)
    return SimpleNamespace(people=people, calls=calls, settings=settings)


def search(client, project, q):
    return client.get(f"/api/projects/{project['id']}/people", params={"q": q})


def test_split_name():
    assert directory.split_name("Mara Muster") == ("Mara", "Muster")
    assert directory.split_name("Muster, Mara") == ("Mara", "Muster")
    assert directory.split_name("Anna Maria Beispiel") == ("Anna Maria", "Beispiel")
    assert directory.split_name("Muster") == ("", "Muster")


def test_app_accounts_are_suggested_without_directory(admin, project):
    admin.post("/api/admin/users", json={"username": "ben", "password": "ben-password-123", "display_name": "Ben Ölig"})
    found = search(admin, project, "ölig").json()
    assert found == {"people": [{"username": "ben", "name": "Ben Ölig", "first": "Ben", "last": "Ölig",
                                 "source": "app"}], "warnings": []}
    assert search(admin, project, "b").status_code == 422


def test_only_site_managers_may_search(admin, client, project):
    admin.post("/api/admin/users", json={"username": "eddi", "password": "eddi-password-123"})
    admin.put(f"/api/projects/{project['id']}/members", json={"username": "eddi", "role": "editor"})
    assert client.post("/api/auth/login", json={"username": "eddi", "password": "eddi-password-123"}).status_code == 200
    assert search(client, project, "ad").status_code == 403


def test_authentik_person_is_precreated_and_found_again_at_login(admin, project, authentik):
    found = search(admin, project, "muster").json()["people"]
    assert [(p["username"], p["first"], p["last"], p["source"]) for p in found] == [
        ("mmuster", "Mara", "Muster", "authentik")]
    assert "email" not in found[0]
    url, params, headers = authentik.calls[0]
    assert url == "https://auth.example.org/api/v3/core/users/"
    assert headers["Authorization"] == "Bearer test-token" and params["is_active"] == "true"

    added = admin.put(f"/api/projects/{project['id']}/members", json={"username": "mmuster", "role": "editor"})
    assert added.status_code == 200, added.text
    with SessionLocal() as db:
        user = provision_external(db, authentik.settings, "oidc", "hash-7", "mmuster")  # erste Anmeldung
        assert user.id == added.json()["user_id"]
        assert user.username == "mmuster" and user.display_name == "Mara Muster"
    assert [p["source"] for p in search(admin, project, "muster").json()["people"]] == ["app"]


def test_subject_mode_chooses_the_identifier(authentik, monkeypatch):
    monkeypatch.setattr(authentik.settings, "authentik_subject", "user_uuid")
    with SessionLocal() as db:
        assert directory.provision(db, authentik.settings, "mmuster").external_id == "u-7"


def test_unknown_person_stays_unknown(admin, project, authentik):
    response = admin.put(f"/api/projects/{project['id']}/members", json={"username": "niemand", "role": "editor"})
    assert response.status_code == 404


def test_local_account_with_the_same_name_wins(admin, project, authentik):
    admin.post("/api/admin/users", json={"username": "mmuster", "password": "other-password-123",
                                         "display_name": "Jemand Anderes"})
    assert search(admin, project, "mara").json()["people"] == []


def test_unreachable_directory_only_warns(admin, project, authentik, monkeypatch):
    def broken(url, **kwargs):
        raise httpx.ConnectError("aus")

    monkeypatch.setattr(directory.httpx, "get", broken)
    result = search(admin, project, "admin").json()
    assert [p["username"] for p in result["people"]] == ["admin"]
    assert result["warnings"] == ["Authentik ist nicht erreichbar oder lehnt den Zugriff ab."]


def test_ldap_search_and_exact_lookup(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "ldap_server_uri", "ldap://example")
    monkeypatch.setattr(settings, "ldap_user_base", BASE)
    server = Server("mock")

    def connect(_settings, _dn, _password):
        connection = Connection(server, client_strategy=MOCK_SYNC, raise_exceptions=False)
        for uid, given, sn in (("kk", "Kim", "Kabel"), ("pp", "Pia", "Probe")):
            connection.strategy.add_entry(f"uid={uid},{BASE}", {
                "uid": uid, "cn": f"{given} {sn}", "givenName": given, "sn": sn, "objectClass": "person",
                "userPassword": "x"})
        return connection

    found = ldap_auth.search_people(settings, "kab", connect=connect)
    assert [(p.username, p.first, p.last, p.dn) for p in found] == [("kk", "Kim", "Kabel", f"uid=kk,{BASE}")]
    assert ldap_auth.find_person(settings, "pp", connect=connect).display_name == "Pia Probe"


def test_ldap_input_is_escaped(monkeypatch):
    """Eingaben dürfen den Filter nicht verändern (der Mock-Server wertet Maskierungen nicht verlässlich aus)."""
    settings = get_settings()
    filters = []
    monkeypatch.setattr(ldap_auth, "_people", lambda _s, search_filter, _l, _c: filters.append(search_filter) or [])
    ldap_auth.search_people(settings, "*)(uid=*")
    ldap_auth.find_person(settings, "p*")
    assert filters[0].startswith(r"(&(uid=*)(|(uid=*\2a\29\28uid=\2a*)")
    assert filters[1] == r"(uid=p\2a)"
