"""Minimaler iCalendar-Leser (ICS-Links von Nextcloud, Google, Outlook ...) und sicherer Abruf.

Unterstützt VEVENT mit DTSTART/DTEND (Datum oder Datum-Zeit), SUMMARY und einfache Wiederholungen
(RRULE: DAILY/WEEKLY/MONTHLY/YEARLY mit INTERVAL, COUNT, UNTIL, BYDAY bei WEEKLY; EXDATE). Komplexere Regeln
(BYSETPOS, Ausnahme-Instanzen mit RECURRENCE-ID ...) werden bewusst nicht ausgewertet."""
from __future__ import annotations

import http.client
import ipaddress
import re
import socket
import urllib.error
import time
import urllib.request
from datetime import date, datetime, timedelta
from urllib.parse import urlsplit

MAX_BYTES = 5 * 1024 * 1024
MAX_OCCURRENCES = 800
_WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


class FeedError(Exception):
    """Kalender nicht abrufbar oder ungültig (Text ist für Benutzer gedacht)."""


def _blocked(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return not ip.is_global or ip.is_multicast or ip.is_reserved


def check_url(url: str, allow_private: bool) -> str:
    """Nur http(s); ohne ``allow_private`` keine Ziele im internen Netz (Schutz vor Zugriffen auf Interna des Servers)."""
    if url.lower().startswith("webcal://"):
        url = "https://" + url[9:]
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise FeedError("Nur http(s)- oder webcal-Adressen sind erlaubt.")
    if not allow_private:
        try:
            infos = socket.getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80))
        except OSError:
            raise FeedError("Adresse nicht auflösbar.") from None
        if any(_blocked(info[4][0]) for info in infos):
            raise FeedError("Adressen im internen Netz sind nicht erlaubt (Einstellung CALENDAR_ALLOW_PRIVATE).")
    return url


def _connect_checked(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
    """Namen einmal auflösen, prüfen und genau diese Adresse verbinden (kein Umlenken per DNS dazwischen)."""
    host, port = address
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if any(_blocked(info[4][0]) for info in infos):
        raise FeedError("Adressen im internen Netz sind nicht erlaubt (Einstellung CALENDAR_ALLOW_PRIVATE).")
    error: OSError | None = None
    for info in infos:
        try:
            return socket.create_connection((info[4][0], port), timeout, source_address)
        except OSError as exc:
            error = exc
    raise error or OSError("Adresse nicht auflösbar.")


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_checked


class _PinnedHTTPS(http.client.HTTPSConnection):  # Zertifikat wird weiter gegen den Namen geprüft
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_checked


class _HTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_PinnedHTTP, req)


class _HTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_PinnedHTTPS, req, context=self._context)


def _opener(allow_private: bool, redirects: type) -> urllib.request.OpenerDirector:
    # mit eingestelltem Proxy löst dieser die Namen auf; dann bleibt es bei der Vorabprüfung
    if allow_private or urllib.request.getproxies():
        return urllib.request.build_opener(redirects)
    return urllib.request.build_opener(redirects, _HTTPHandler, _HTTPSHandler)


def fetch(url: str, allow_private: bool = False, timeout: float = 8.0, deadline_s: float = 20.0) -> str:
    class Redirects(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            check_url(newurl, allow_private)  # auch Weiterleitungen prüfen
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    url = check_url(url, allow_private)
    opener = _opener(allow_private, Redirects)
    try:
        with opener.open(urllib.request.Request(url, headers={"User-Agent": "KabelMaster-Kalender"}), timeout=timeout) as resp:
            # stückweise lesen: ein tröpfelnder Server darf den Abruf nicht beliebig lange offen halten
            end, chunks, size = time.monotonic() + deadline_s, [], 0
            while size <= MAX_BYTES:
                chunk = resp.read1(65536)
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
                if time.monotonic() > end:
                    raise FeedError("Der Kalender-Server antwortet zu langsam.")
            data = b"".join(chunks)
    except FeedError:
        raise
    except urllib.error.HTTPError as e:
        raise FeedError(f"Server antwortet mit Fehler {e.code}.") from None
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise FeedError(f"Abruf fehlgeschlagen: {getattr(e, 'reason', e)}") from None
    if len(data) > MAX_BYTES:
        raise FeedError("Kalenderdatei größer als 5 MB.")
    text = data.decode("utf-8", errors="replace")
    if "BEGIN:VCALENDAR" not in text:
        raise FeedError("Das ist keine iCal-Datei (BEGIN:VCALENDAR fehlt).")
    return text


def _unfold(text: str) -> list[str]:
    parts: list[list[str]] = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if line[:1] in (" ", "\t") and parts:
            parts[-1].append(line[1:])
        else:
            parts.append([line])
    return ["".join(p) for p in parts]


def _unescape(value: str) -> str:
    return re.sub(r"\\([,;nN\\])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), value)


def _parse_date(value: str) -> tuple[date, str] | None:
    """-> (Datum, Uhrzeit HH:MM oder ''). Zeitzonen werden nicht umgerechnet (Anzeige in der Zeit des Kalenders)."""
    m = re.match(r"^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?", value.strip())
    if not m:
        return None
    try:
        day = date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None
    return day, (f"{m[4]}:{m[5]}" if m[4] else "")


def _prop(line: str) -> tuple[str, dict[str, str], str]:
    head, _, value = line.partition(":")
    name, *params = head.split(";")
    return name.upper(), {k.upper(): v for k, _, v in (p.partition("=") for p in params)}, value


def _expand(start: date, rule: dict[str, str], exdates: set[date], lo: date, hi: date) -> list[date]:
    freq = rule.get("FREQ", "")
    if freq not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY"):
        return [start]
    interval = max(1, int(rule.get("INTERVAL", "1") or 1))
    count = int(rule["COUNT"]) if rule.get("COUNT", "").isdigit() else None
    until = (_parse_date(rule["UNTIL"]) or (None,))[0] if "UNTIL" in rule else None
    days = list(dict.fromkeys(d[-2:] for d in rule.get("BYDAY", "").split(",") if d[-2:] in _WEEKDAYS))
    out: list[date] = []
    produced = 0
    for step in range(0, 20000):
        if freq == "WEEKLY" and days:
            monday = start - timedelta(days=start.weekday()) + timedelta(weeks=step * interval)
            candidates = [c for c in sorted(monday + timedelta(days=_WEEKDAYS.index(d)) for d in days) if c >= start]
        else:
            candidates = [_nth(start, freq, step * interval)]
        if candidates and candidates[0] is not None and candidates[0] > hi:
            break
        for c in candidates:
            if c is None or (until is not None and c > until):
                continue
            produced += 1
            if count is not None and produced > count:
                return out
            if lo <= c <= hi and c not in exdates:
                out.append(c)
        if until is not None and candidates and candidates[-1] is not None and candidates[-1] > until:
            break
        if len(out) >= MAX_OCCURRENCES:
            break
    return out


def _nth(start: date, freq: str, n: int) -> date | None:
    """n-te Wiederholung (n Einheiten nach dem Start); None, wenn das Datum nicht existiert (z. B. 31. im Februar)."""
    if freq == "DAILY":
        return start + timedelta(days=n)
    if freq == "WEEKLY":
        return start + timedelta(weeks=n)
    try:
        if freq == "MONTHLY":
            month = start.month - 1 + n
            return start.replace(year=start.year + month // 12, month=month % 12 + 1)
        return start.replace(year=start.year + n)
    except ValueError:
        return None


MAX_EVENTS = 5000
MAX_PARSE_SECONDS = 5.0


def parse(text: str, lo: date, hi: date) -> list[dict]:
    """Termine im Zeitraum [lo, hi] als {title, start, end, time, all_day}; Datumsangaben JJJJ-MM-TT, Ende einschließlich."""
    events: list[dict] = []
    block: list[str] | None = None
    end = time.monotonic() + MAX_PARSE_SECONDS
    for line in _unfold(text):
        if line.upper() == "BEGIN:VEVENT":
            block = []
        elif line.upper() == "END:VEVENT" and block is not None:
            events.extend(_event(block, lo, hi))
            block = None
            if len(events) >= MAX_EVENTS * 4 or time.monotonic() > end:
                raise FeedError("Der Kalender ist zu umfangreich.")
        elif block is not None:
            block.append(line)
    events.sort(key=lambda e: (e["start"], e["time"], e["title"]))
    return events[:MAX_EVENTS]


def _event(lines: list[str], lo: date, hi: date) -> list[dict]:
    title, start, end, rrule, exdates, status, recurrence_id = "", None, None, "", set(), "", False
    for line in lines:
        name, params, value = _prop(line)
        if name == "SUMMARY":
            title = _unescape(value).strip()
        elif name == "DTSTART":
            start = _parse_date(value)
            all_day = params.get("VALUE") == "DATE" or len(value.strip()) == 8
        elif name == "DTEND":
            end = _parse_date(value)
        elif name == "RRULE":
            rrule = value
        elif name == "EXDATE":
            exdates |= {p[0] for p in (_parse_date(v) for v in value.split(",")) if p}
        elif name == "STATUS":
            status = value.upper()
        elif name == "RECURRENCE-ID":
            recurrence_id = True
    if start is None or status == "CANCELLED":
        return []
    first, time = start
    last = first
    if end is not None:
        last = end[0] - timedelta(days=1) if all_day and end[0] > first else end[0]
        last = max(first, last)
    span = last - first
    rule = dict(p.split("=", 1) for p in rrule.split(";") if "=" in p) if rrule and not recurrence_id else {}
    starts = _expand(first, rule, exdates, lo - span, hi) if rule else ([first] if lo - span <= first <= hi else [])
    return [{"title": title or "(ohne Titel)", "start": s.isoformat(), "end": (s + span).isoformat(), "time": time,
             "all_day": all_day} for s in starts[:MAX_OCCURRENCES]]
