"""Personenvorschläge: Konten der App, LDAP/Active Directory und - für reine OIDC-Anmeldung - die Authentik-API.

OIDC selbst kennt keine Benutzerliste. Deshalb liest die App sie über LDAP oder über die Schnittstelle von Authentik."""
from __future__ import annotations

import logging
from dataclasses import dataclass

import httpx
from ldap3.core.exceptions import LDAPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import ldap_auth
from wtserver.accounts import unique_username
from wtserver.config import Settings
from wtserver.models import User
from wtserver.security import find_user_by_name

log = logging.getLogger("wtserver.directory")

TIMEOUT = httpx.Timeout(8, connect=4)
# "Subject mode" des OIDC-Providers in Authentik -> Feld der Benutzerliste, das als "sub" ankommt
SUBJECT_FIELDS = {"hashed_user_id": "uid", "user_id": "pk", "user_uuid": "uuid",
                  "user_username": "username", "user_email": "email"}


@dataclass(frozen=True)
class Person:
    username: str
    name: str
    first: str
    last: str
    source: str  # app | ldap | authentik
    provider: str  # local | ldap | oidc | oauth2
    external_id: str
    email: str = ""


class DirectoryError(RuntimeError):
    pass


def split_name(name: str) -> tuple[str, str]:
    """„Nachname, Vorname“ oder „Vorname Nachname“; ein einzelnes Wort gilt als Nachname."""
    name = " ".join(name.split())
    if "," in name:
        last, first = name.split(",", 1)
        return first.strip(), last.strip()
    first, _, last = name.rpartition(" ")
    return first, last


def authentik_enabled(settings: Settings) -> bool:
    return bool(settings.authentik_url and settings.authentik_token and settings.oidc_enabled)


def _from_authentik(settings: Settings, params: dict) -> list[Person]:
    field = SUBJECT_FIELDS.get(settings.authentik_subject.strip().lower())
    if field is None:
        raise DirectoryError("AUTHENTIK_SUBJECT hat einen unbekannten Wert.")
    query: dict = {"is_active": "true", "type": ["internal", "external"],
                   "include_groups": "false", "include_roles": "false", **params}
    if settings.authentik_group:
        query["groups_by_name"] = settings.authentik_group
    try:
        response = httpx.get(
            f"{settings.authentik_url.rstrip('/')}/api/v3/core/users/", params=query, timeout=TIMEOUT,
            headers={"Authorization": f"Bearer {settings.authentik_token}", "Accept": "application/json"},
        )
        response.raise_for_status()
        results = response.json()["results"]
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        log.error("Authentik-Benutzerliste nicht lesbar: %s", exc)
        raise DirectoryError("Authentik ist nicht erreichbar oder lehnt den Zugriff ab.") from exc
    people = []
    for entry in results:
        username, subject = str(entry.get("username") or ""), str(entry.get(field) or "")
        if not username or not subject:
            continue
        name = str(entry.get("name") or "")
        first, last = split_name(name)
        people.append(Person(username, name, first, last, "authentik", "oidc", subject, str(entry.get("email") or "")))
    return people


def _from_ldap(entries: list[ldap_auth.LdapPerson]) -> list[Person]:
    people = []
    for e in entries:
        first, last = (e.first, e.last) if e.last else split_name(e.display_name)
        people.append(Person(e.username, e.display_name, first, last, "ldap", "ldap", e.dn, e.email))
    return people


def _app_person(user: User) -> Person:
    first, last = split_name(user.display_name)
    return Person(user.username, user.display_name, first, last, "app", user.provider, user.external_id or "", user.email)


def search(db: Session, settings: Settings, query: str, limit: int = 12) -> tuple[list[Person], list[str]]:
    """Treffer (App-Konten zuerst) und Hinweise, welche Quelle gerade nicht geantwortet hat."""
    needle = query.strip().casefold()
    users = list(db.scalars(select(User).order_by(User.username)))
    found = [_app_person(u) for u in users
             if u.is_active and (needle in u.username.casefold() or needle in u.display_name.casefold())][:limit]

    external: list[Person] = []
    warnings: list[str] = []
    if authentik_enabled(settings):
        try:
            external += _from_authentik(settings, {"search": query.strip(), "page_size": limit})
        except DirectoryError as exc:
            warnings.append(str(exc))
    if settings.ldap_enabled:
        try:
            external += _from_ldap(ldap_auth.search_people(settings, query.strip(), limit))
        except LDAPException as exc:
            log.error("LDAP-Suche fehlgeschlagen: %s", exc)
            warnings.append("Das LDAP-Verzeichnis ist nicht erreichbar.")

    identities = {(u.provider, u.external_id): u for u in users if u.external_id}
    taken = {u.username.casefold() for u in users}
    seen = {p.username.casefold() for p in found}
    for person in external:
        known = identities.get((person.provider, person.external_id))
        if known is not None:  # schon angelegt, evtl. unter anderem Benutzernamen
            if not known.is_active:
                continue
            person = _app_person(known)
        elif person.username.casefold() in taken:
            continue  # der Name gehört in der App einem anderen Konto - sonst träfe die Auswahl die falsche Person
        if person.username.casefold() not in seen:
            seen.add(person.username.casefold())
            found.append(person)
    return found[:limit], warnings


def _exact(settings: Settings, username: str) -> Person | None:
    wanted = username.casefold()
    if authentik_enabled(settings):
        try:
            for person in _from_authentik(settings, {"username": username}):
                if person.username.casefold() == wanted:
                    return person
        except DirectoryError:
            pass
    if settings.ldap_enabled:
        try:
            entry = ldap_auth.find_person(settings, username)
        except LDAPException as exc:
            log.error("LDAP-Suche fehlgeschlagen: %s", exc)
            return None
        if entry is not None:
            return _from_ldap([entry])[0]
    return None


def provision(db: Session, settings: Settings, username: str) -> User | None:
    """Konto für eine Person aus dem Verzeichnis anlegen, die sich noch nie angemeldet hat. Die Daten kommen
    ausschließlich aus dem Verzeichnis; die erste Anmeldung findet das Konto über dieselbe Kennung wieder."""
    username = username.strip()
    if not username or not settings.auto_create_users:
        return None
    person = _exact(settings, username)
    if person is None:
        return None
    user = db.scalar(select(User).where(User.provider == person.provider, User.external_id == person.external_id))
    if user is not None:
        return user
    if find_user_by_name(db, person.username) is not None:
        return None
    user = User(username=unique_username(db, person.username), provider=person.provider,
                external_id=person.external_id, email=person.email, display_name=person.name, role="user")
    db.add(user)
    db.flush()
    return user
