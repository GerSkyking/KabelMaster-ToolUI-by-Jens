"""LDAP-/Active-Directory-Anmeldung: Dienstkonto sucht den Benutzer, anschließend Bind mit dessen Passwort."""
from __future__ import annotations

import logging
import ssl
from dataclasses import dataclass
from typing import Callable

from ldap3 import ALL, SUBTREE, Connection, Server, Tls
from ldap3.core.exceptions import LDAPException
from ldap3.utils.conv import escape_filter_chars

from wtserver.config import Settings

log = logging.getLogger("wtserver.ldap")


@dataclass
class LdapIdentity:
    dn: str
    username: str
    email: str
    display_name: str
    is_admin: bool


@dataclass
class LdapPerson:
    dn: str
    username: str
    email: str
    display_name: str
    first: str
    last: str


ConnectionFactory = Callable[[Settings, str | None, str | None], Connection]


def _first(value: object) -> str:
    if isinstance(value, (list, tuple)):
        return str(value[0]) if value else ""
    return "" if value in (None, "[]") else str(value)


def default_connection(settings: Settings, user_dn: str | None, password: str | None) -> Connection:
    encrypted = settings.ldap_start_tls or settings.ldap_server_uri.lower().startswith("ldaps:")
    tls = Tls(validate=ssl.CERT_REQUIRED if settings.ldap_tls_verify else ssl.CERT_NONE,
              ca_certs_file=settings.ldap_ca_file or None) if encrypted else None
    server = Server(settings.ldap_server_uri, get_info=ALL, tls=tls, connect_timeout=8)
    connection = Connection(server, user=user_dn, password=password, raise_exceptions=False, receive_timeout=15)
    if settings.ldap_start_tls:
        connection.start_tls()
    return connection


def _people(settings: Settings, search_filter: str, limit: int, connect: ConnectionFactory) -> list[LdapPerson]:
    """Suche mit dem Dienstkonto. LDAPException, wenn das Verzeichnis nicht antwortet."""
    connection = connect(settings, settings.ldap_bind_dn or None, settings.ldap_bind_password or None)
    if not connection.bind():
        raise LDAPException(f"LDAP-Dienstkonto konnte nicht binden: {connection.result}")
    connection.search(
        settings.ldap_user_base,
        search_filter,
        search_scope=SUBTREE,
        attributes=list(dict.fromkeys(
            [settings.ldap_attr_username, settings.ldap_attr_email, settings.ldap_attr_name, "givenName", "sn"])),
        size_limit=limit,
    )
    people = []
    for entry in connection.entries:
        attrs = entry.entry_attributes_as_dict
        username = _first(attrs.get(settings.ldap_attr_username))
        if username:
            people.append(LdapPerson(
                dn=entry.entry_dn, username=username, email=_first(attrs.get(settings.ldap_attr_email)),
                display_name=_first(attrs.get(settings.ldap_attr_name)),
                first=_first(attrs.get("givenName")), last=_first(attrs.get("sn")),
            ))
    connection.unbind()
    return people


def search_people(
    settings: Settings, query: str, limit: int = 12, connect: ConnectionFactory = default_connection
) -> list[LdapPerson]:
    """Teiltreffer in Benutzername und Namen. Der Anmeldefilter gilt mit: vorgeschlagen wird nur, wer sich anmelden darf."""
    term = escape_filter_chars(query)
    base = settings.ldap_user_filter.replace("{username}", "*")
    fields = dict.fromkeys([settings.ldap_attr_username, settings.ldap_attr_name, "givenName", "sn"])
    matches = "".join(f"({field}=*{term}*)" for field in fields)
    return _people(settings, f"(&{base}(|{matches}))", limit, connect)


def find_person(
    settings: Settings, username: str, connect: ConnectionFactory = default_connection
) -> LdapPerson | None:
    """Genau eine Person zum Benutzernamen, wie bei der Anmeldung."""
    people = _people(settings, settings.ldap_user_filter.format(username=escape_filter_chars(username)), 2, connect)
    return people[0] if len(people) == 1 else None


def authenticate(
    settings: Settings, username: str, password: str, connect: ConnectionFactory = default_connection
) -> LdapIdentity | None:
    """None bei falschen Zugangsdaten oder wenn der LDAP-Server nicht erreichbar ist."""
    if not settings.ldap_enabled or not username or not password:
        return None  # leeres Passwort würde bei vielen Servern als anonymer Bind "gelingen"
    try:
        search = connect(settings, settings.ldap_bind_dn or None, settings.ldap_bind_password or None)
        if not search.bind():
            log.error("LDAP-Dienstkonto konnte nicht binden: %s", search.result)
            return None
        wanted = [settings.ldap_attr_username, settings.ldap_attr_email, settings.ldap_attr_name, "memberOf"]
        search.search(
            settings.ldap_user_base,
            settings.ldap_user_filter.format(username=escape_filter_chars(username)),
            search_scope=SUBTREE,
            attributes=wanted,
            size_limit=2,
        )
        entries = list(search.entries)
        search.unbind()
        if len(entries) != 1:
            return None
        entry = entries[0]
        user_connection = connect(settings, entry.entry_dn, password)
        if not user_connection.bind():
            return None
        user_connection.unbind()
        attrs = entry.entry_attributes_as_dict
        groups = {str(g).lower() for g in attrs.get("memberOf", [])}
        return LdapIdentity(
            dn=entry.entry_dn,
            username=_first(attrs.get(settings.ldap_attr_username)) or username,
            email=_first(attrs.get(settings.ldap_attr_email)),
            display_name=_first(attrs.get(settings.ldap_attr_name)),
            is_admin=bool(settings.ldap_admin_group_dn) and settings.ldap_admin_group_dn.lower() in groups,
        )
    except LDAPException as exc:
        log.error("LDAP-Fehler: %s", exc)
        return None
