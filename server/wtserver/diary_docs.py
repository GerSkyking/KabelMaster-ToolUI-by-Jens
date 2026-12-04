"""Bautagebuch als Excel (in die hochgeladene Firmenvorlage) und als PDF.

Unterschriften erscheinen nur im PDF.

Excel: Die Werte werden direkt in das XML der Vorlage geschrieben, damit Logo, Wetter-Kästchen, Formeln und Blattschutz
erhalten bleiben (openpyxl würde die Kästchen und Teile der Formatierung verlieren). Eingaben landen als reiner Text in
den Zellen, nie als Formel. Die Vorlage selbst gehört nicht ins Repository; sie wird in der App hochgeladen."""
from __future__ import annotations

import base64
import io
import posixpath
import re
import textwrap
import zipfile
from collections import Counter
from datetime import date
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfgen import canvas

WEATHER = {"sonne": "Sonne", "bedeckt": "Bedeckt", "regen": "Regen", "schnee": "Schnee", "frost": "Frost"}
FUNCTIONS = ("Facharbeiter", "Leiharbeiter", "Meister", "Auszubildender", "Sonstige")
MAX_PERSONS = 16
MAX_DEVICES = 5
SHEET = "Tagesbericht"
WORK_ROWS = range(26, 38)  # Beschreibung der Tagesleistung (A:H je Zeile verbunden)
INCIDENT_ROWS = range(39, 44)  # Besondere Vorkommnisse
LINE_CHARS = 100  # grobe Zeilenbreite der verbundenen Zellen A:H
CUT = "… (vollständig im PDF)"
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff￾￿]")


class TemplateError(Exception):
    pass


def clean(value: str) -> str:
    return _CONTROL.sub("", value or "").replace("\r\n", "\n").replace("\r", "\n")


def de_date(day: str) -> str:
    return date.fromisoformat(day).strftime("%d.%m.%Y")


def num_text(value: float | None) -> str:
    return "" if value is None else f"{value:g}".replace(".", ",")


def display_names(persons: list[dict], duplicates: set[str] = frozenset()) -> list[str]:
    """Nachname, bei doppelten Nachnamen „Nachname, V.“ (wie in der Vorlage)."""
    counts = Counter(p.get("last", "").casefold() for p in persons)
    out = []
    for p in persons:
        last, first = p.get("last", ""), p.get("first", "")
        twice = counts[last.casefold()] > 1 or last.casefold() in duplicates
        out.append(f"{last}, {first[0]}." if twice and first else last)
    return out


def workforce(persons: list[dict]) -> list[tuple[str, int, float]]:
    """Belegschaft wie in der Vorlage: drei Gruppen, der Rest ist „Azubi / Sonstige“, dazu die Summe."""
    groups = {name: [0, 0.0] for name in ("Facharbeiter", "Leiharbeiter", "Meister", "Azubi / Sonstige")}
    for p in persons:
        group = groups.get(p.get("function", ""), groups["Azubi / Sonstige"])
        group[0] += 1
        group[1] += p.get("hours") or 0
    rows = [(name, count, round(hours, 2)) for name, (count, hours) in groups.items()]
    rows.append(("Gesamt", sum(r[1] for r in rows), round(sum(r[2] for r in rows), 2)))
    return rows


def incident_text(data: dict) -> str:
    """Vorkommnisse samt der Angaben, für die die Vorlage keine eigenen Felder hat."""
    parts = [data.get("incidents", "").strip()]
    for key, label in (("hindrances", "Behinderungen"), ("defects", "Mängel"), ("material", "Material"),
                       ("foreign_firms", "Fremdfirmen")):
        if data.get(key, "").strip():
            parts.append(f"{label}: {data[key].strip()}")
    return "\n".join(p for p in parts if p)


def wrap_rows(text: str, rows: int, width: int = LINE_CHARS) -> tuple[list[str], bool]:
    """Text auf höchstens ``rows`` Zeilen umbrechen; zweiter Wert: es hat nicht alles gepasst."""
    lines: list[str] = []
    for paragraph in clean(text).strip().split("\n"):
        lines.extend(textwrap.wrap(paragraph, width) or ([""] if paragraph == "" and lines else []))
    if len(lines) > rows:
        lines = [line for line in lines if line]
    if len(lines) <= rows:
        return lines, False
    return [*lines[: rows - 1], CUT], True


def excel_overflow(data: dict) -> list[str]:
    """Welche Textfelder passen nicht vollständig in die Excel-Vorlage?"""
    out = []
    if wrap_rows(data.get("work", ""), len(WORK_ROWS))[1]:
        out.append("Tagesleistung")
    if wrap_rows(incident_text(data), len(INCIDENT_ROWS))[1]:
        out.append("Besondere Vorkommnisse")
    return out


# ---- Excel ----

def _set_cell(sheet: str, ref: str, value: str | float | int | None) -> str:
    pattern = re.compile(rf'<c r="{ref}"(?P<attrs>[^>]*?)(?:/>|>.*?</c>)', re.S)
    match = pattern.search(sheet)
    if match is None:
        raise TemplateError(f"Die Excel-Vorlage passt nicht: Zelle {ref} fehlt.")
    attrs = re.sub(r'\s+t="[^"]*"', "", match.group("attrs"))
    if value is None or value == "":
        cell = f'<c r="{ref}"{attrs}/>'
    elif isinstance(value, str):
        cell = f'<c r="{ref}"{attrs} t="inlineStr"><is><t xml:space="preserve">{escape(clean(value))}</t></is></c>'
    else:
        cell = f'<c r="{ref}"{attrs}><v>{value:g}</v></c>'
    return sheet[: match.start()] + cell + sheet[match.end():]


def _cache_formula(sheet: str, ref: str, value: str | float | int) -> str:
    """Formel behalten, aber das Ergebnis mitschreiben - Vorschauprogramme (Handy, Mail) rechnen nicht selbst."""
    pattern = re.compile(rf'<c r="{ref}"(?P<attrs>[^>]*?)>(?P<f><f[^>]*?/>|<f[^>]*>.*?</f>).*?</c>', re.S)
    match = pattern.search(sheet)
    if match is None:
        return sheet
    attrs = re.sub(r'\s+t="[^"]*"', "", match.group("attrs"))
    if isinstance(value, str):
        cell = f'<c r="{ref}"{attrs} t="str">{match.group("f")}<v>{escape(clean(value))}</v></c>'
    else:
        cell = f'<c r="{ref}"{attrs}>{match.group("f")}<v>{value:g}</v></c>'
    return sheet[: match.start()] + cell + sheet[match.end():]


def _number(sheet: str, ref: str) -> float | None:
    match = re.search(rf'<c r="{ref}"[^>]*?(?<!/)>(?:(?!</c>).)*?<v>([^<]*)</v>', sheet, re.S)
    try:
        return float(match.group(1)) if match else None
    except ValueError:
        return None


def _name_list(template: Path) -> tuple[dict[tuple[str, str], tuple[int, str, str]], Counter]:
    """Auswahlliste der Vorlage (Blatt „Daten“, Zeilen 2-101): (Nachname, Vorname) -> (Position, Auswahltext, Funktion),
    dazu die Anzahl je Nachname. Ohne dieses Blatt bleiben beide leer."""
    from openpyxl import load_workbook

    found: dict[tuple[str, str], tuple[int, str, str]] = {}
    lasts: Counter = Counter()
    try:
        book = load_workbook(template, read_only=True, data_only=True)
        rows = book["Daten"].iter_rows(min_row=2, max_row=101, max_col=3, values_only=True)
        for position, row in enumerate(rows, start=1):
            first, last, function = (str(v).strip() if v is not None else "" for v in (*row, None, None, None)[:3])
            if not last:
                continue
            lasts[last.casefold()] += 1
            # wie die Formel in Spalte D: GLÄTTEN(Vorname & " " & Nachname)
            found.setdefault((last.casefold(), first.casefold()), (position, " ".join(f"{first} {last}".split()), function))
        book.close()
    except Exception:  # noqa: BLE001 - ohne Namensliste wird jede Person wie ein eingetippter Name behandelt
        return {}, Counter()
    return found, lasts


def _fill_persons(sheet: str, template: Path, persons: list[dict], duplicates: set[str], default_hours: float | None) -> str:
    """Spalten K-M so ausfüllen, wie man es in Excel von Hand täte: Auswahl aus der Liste, „Funktion abweichend“ und
    „Std. abweichend“ nur bei Abweichung. Dazu die Formelergebnisse für Vorschauprogramme."""
    if default_hours is not None and re.search(r'<c r="L3"', sheet):
        sheet = _set_cell(sheet, "L3", default_hours)
    standard = _number(sheet, "L3")
    listed, lasts = _name_list(template)
    names = display_names(persons, duplicates)
    for slot in range(MAX_PERSONS):
        person = persons[slot] if slot < len(persons) else None
        row = 11 + slot
        choice = override_function = override_hours = None
        position: int | str = ""
        shown_name = shown_function = ""
        shown_hours: float | str = ""
        if person:
            last, first = person.get("last", ""), person.get("first", "")
            entry = listed.get((last.strip().casefold(), first.strip().casefold()))
            if entry:
                position, choice, expected = entry
                shown_name = last.strip()
                if lasts[shown_name.casefold()] > 1 and first.strip():
                    shown_name = f"{shown_name}, {first.strip()[0]}."
            else:
                choice = shown_name = names[slot]
                expected = "Leiharbeiter"
            shown_function = person["function"]
            if shown_function != expected:
                override_function = shown_function
            hours = person.get("hours")
            shown_hours = hours or 0
            if hours is None or standard is None or hours != standard:
                override_hours = shown_hours  # ohne Stunden: 0, sonst setzte die Formel den Standard ein
        sheet = _set_cell(sheet, f"K{row}", choice)
        sheet = _set_cell(sheet, f"L{row}", override_function)
        sheet = _set_cell(sheet, f"M{row}", override_hours)
        sheet = _cache_formula(sheet, f"N{row}", position)
        name_col, function_col, hours_col = ("B", "C", "D") if slot < 8 else ("F", "G", "H")
        shown = 11 + slot % 8
        sheet = _cache_formula(sheet, f"{name_col}{shown}", shown_name)
        sheet = _cache_formula(sheet, f"{function_col}{shown}", shown_function)
        sheet = _cache_formula(sheet, f"{hours_col}{shown}", shown_hours)
    return sheet


def _relations(files: dict[str, bytes], part: str) -> dict[str, str]:
    folder, name = posixpath.split(part)
    rels = files.get(posixpath.join(folder, "_rels", name + ".rels"), b"").decode("utf-8")
    out = {}
    for tag in re.findall(r"<Relationship\b[^>]*>", rels):
        rid, target = re.search(r'\bId="([^"]+)"', tag), re.search(r'\bTarget="([^"]+)"', tag)
        if rid and target:
            value = target.group(1)
            out[rid.group(1)] = value.lstrip("/") if value.startswith("/") else posixpath.normpath(posixpath.join(folder, value))
    return out


def _sheet_path(files: dict[str, bytes], name: str) -> str:
    book = files.get("xl/workbook.xml", b"").decode("utf-8")
    for tag in re.findall(r"<sheet\b[^>]*>", book):
        if re.search(rf'\bname="{name}"', tag):
            rid = re.search(r'\br:id="([^"]+)"', tag)
            path = _relations(files, "xl/workbook.xml").get(rid.group(1) if rid else "")
            if path in files:
                return path
    raise TemplateError(f"Die Excel-Vorlage passt nicht: Blatt „{name}“ fehlt.")


def _check_boxes(files: dict[str, bytes], sheet_path: str, checked: set[str]) -> None:
    sheet = files[sheet_path].decode("utf-8")
    relations = _relations(files, sheet_path)
    wanted = {f"Wetter_{WEATHER[key]}" for key in checked if key in WEATHER}
    for tag in re.findall(r"<control\b[^>]*>", sheet):
        name, rid = re.search(r'\bname="([^"]+)"', tag), re.search(r'\br:id="([^"]+)"', tag)
        if not name or not rid:
            continue
        part = relations.get(rid.group(1))
        if part not in files:
            continue
        xml = re.sub(r'\s+checked="[^"]*"', "", files[part].decode("utf-8"))
        if name.group(1) in wanted:
            xml = xml.replace("<formControlPr ", '<formControlPr checked="Checked" ', 1)
        files[part] = xml.encode("utf-8")
    for part in [p for p in files if p.endswith(".vml")]:
        vml = files[part].decode("utf-8")

        def shape(match: re.Match) -> str:
            block = re.sub(r"\s*<x:Checked>.*?</x:Checked>", "", match.group(0), flags=re.S)
            if match.group(1) in wanted:
                block = block.replace("</x:ClientData>", "<x:Checked>1</x:Checked></x:ClientData>")
            return block

        files[part] = re.sub(r'<v:shape id="(Wetter_\w+)".*?</v:shape>', shape, vml, flags=re.S).encode("utf-8")


def build_xlsx(template: Path, report: dict, duplicates: set[str] = frozenset(),
               default_hours: float | None = None) -> bytes:
    """``report``: number, day, closed_by, closed_day und die Formulardaten unter ``data``."""
    data = report["data"]
    try:
        with zipfile.ZipFile(template) as source:
            infos = source.infolist()
            files = {i.filename: source.read(i) for i in infos}
    except (OSError, zipfile.BadZipFile) as exc:
        raise TemplateError("Die Excel-Vorlage ist nicht lesbar.") from exc
    path = _sheet_path(files, SHEET)
    sheet = files[path].decode("utf-8")

    sheet = _set_cell(sheet, "D3", report["number"])
    sheet = _set_cell(sheet, "G3", (date.fromisoformat(report["day"]) - date(1899, 12, 30)).days)
    for ref, key in (("G2", "order_no"), ("C4", "site1"), ("C5", "site2")):
        if data.get(key):  # leer lassen heißt: Vorbelegung der Vorlage behalten
            sheet = _set_cell(sheet, ref, data[key])
    sheet = _set_cell(sheet, "D8", data.get("temp_from"))
    sheet = _set_cell(sheet, "F8", data.get("temp_to"))

    persons = data.get("persons", [])[:MAX_PERSONS]
    sheet = _fill_persons(sheet, template, persons, duplicates, default_hours)
    for row, (_, count, hours) in zip(range(20, 25), workforce(persons)):
        sheet = _cache_formula(sheet, f"C{row}", count)
        sheet = _cache_formula(sheet, f"D{row}", hours)

    devices = data.get("devices", [])
    for i, row in enumerate(range(20, 20 + MAX_DEVICES)):
        sheet = _set_cell(sheet, f"E{row}", devices[i] if i < len(devices) else None)
    for rows, text in ((WORK_ROWS, data.get("work", "")), (INCIDENT_ROWS, incident_text(data))):
        lines, _ = wrap_rows(text, len(rows))
        for i, row in enumerate(rows):
            sheet = _set_cell(sheet, f"A{row}", lines[i] if i < len(lines) else None)
    if report.get("closed_by"):
        sheet = _set_cell(sheet, "A45", f"{report['closed_by']}, {de_date(report['closed_day'])}")
    files[path] = sheet.encode("utf-8")

    _check_boxes(files, path, set(data.get("weather", [])))
    book = files["xl/workbook.xml"].decode("utf-8")
    book = re.sub(r'\s+fullCalcOnLoad="[^"]*"', "", book)
    files["xl/workbook.xml"] = book.replace("<calcPr", '<calcPr fullCalcOnLoad="1"', 1).encode("utf-8")

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for info in infos:
            target.writestr(info.filename, files[info.filename])
    return out.getvalue()


def template_logo(template: Path) -> bytes | None:
    try:
        with zipfile.ZipFile(template) as source:
            for name in sorted(source.namelist()):
                if re.fullmatch(r"xl/media/image\d+\.(png|jpe?g)", name):
                    return source.read(name)
    except (OSError, zipfile.BadZipFile):
        return None
    return None


def template_persons(template: Path) -> list[dict]:
    """Namensliste aus dem Blatt „Daten“ (Vorname, Nachname, Funktion)."""
    from openpyxl import load_workbook

    try:
        book = load_workbook(template, read_only=True, data_only=True)
        sheet = book["Daten"]
        out = []
        for row in sheet.iter_rows(min_row=2, max_row=500, max_col=3, values_only=True):
            first, last, function = (str(v).strip() if v is not None else "" for v in (*row, None, None, None)[:3])
            if last:
                out.append({"first": first[:80], "last": last[:80],
                            "function": function if function in FUNCTIONS else "Facharbeiter"})
        book.close()
        return out
    except KeyError as exc:
        raise TemplateError("In der Vorlage fehlt das Blatt „Daten“.") from exc
    except Exception as exc:  # noqa: BLE001 - defekte Datei verständlich melden
        raise TemplateError("Die Excel-Vorlage ist nicht lesbar.") from exc


# ---- PDF ----

_LEFT = 34
_WIDTH = A4[0] - 2 * _LEFT
_TOP = A4[1] - 34
_BOTTOM = 34
_FONT, _BOLD = "Helvetica", "Helvetica-Bold"


def _lines(text: str, width: float, size: float = 9.5) -> list[str]:
    out: list[str] = []
    for paragraph in clean(text).strip().split("\n"):
        out.extend(simpleSplit(paragraph, _FONT, size, width) or [""])
    return out if any(out) else []


def _fit(text: str, width: float, size: float, font: str = _FONT) -> str:
    c = canvas.Canvas(io.BytesIO())
    text = clean(text).replace("\n", " ")
    if c.stringWidth(text, font, size) <= width:
        return text
    while text and c.stringWidth(text + "…", font, size) > width:
        text = text[:-1]
    return text + "…"


class _Page:
    """Zeichnet von oben nach unten und beginnt bei Bedarf eine neue Seite."""

    def __init__(self, title: str) -> None:
        self.buffer = io.BytesIO()
        self.c = canvas.Canvas(self.buffer, pagesize=A4)
        self.c.setTitle(title)
        self.title = title
        self.y = _TOP

    def new_page(self) -> None:
        self.c.showPage()
        self.c.setFont(_BOLD, 10)
        self.c.drawString(_LEFT, _TOP - 8, f"{self.title} – Fortsetzung")
        self.y = _TOP - 20

    def room(self, height: float) -> None:
        if self.y - height < _BOTTOM:
            self.new_page()

    def box(self, x: float, y: float, w: float, h: float, label: str = "", value: str = "", size: float = 9.5) -> None:
        self.c.rect(x, y, w, h)
        if label:
            self.c.setFont(_FONT, 7)
            self.c.drawString(x + 3, y + h - 8, label)
        if value:
            self.c.setFont(_FONT, size)
            self.c.drawString(x + 3, y + 4, _fit(value, w - 6, size))

    def text_block(self, label: str, text: str, min_height: float) -> None:
        """Überschrift und umrandeter Text; lange Texte laufen auf der nächsten Seite weiter."""
        rest = _lines(text, _WIDTH - 10)
        first = True
        while first or rest:
            self.room(14 + min(min_height, 40))
            self.c.setFont(_BOLD, 9)
            self.c.drawString(_LEFT, self.y - 10, label if first else f"{label} (Fortsetzung)")
            self.y -= 14
            fits = max(1, int((self.y - _BOTTOM - 8) // 12))
            chunk, rest = rest[:fits], rest[fits:]
            height = max(min_height if first and not rest else 0, len(chunk) * 12 + 8)
            height = min(height, self.y - _BOTTOM)
            self.c.rect(_LEFT, self.y - height, _WIDTH, height)
            self.c.setFont(_FONT, 9.5)
            for i, line in enumerate(chunk):
                self.c.drawString(_LEFT + 5, self.y - 13 - i * 12, line)
            self.y -= height + 6
            first = False
            if rest:
                self.new_page()


def build_pdf(report: dict, logo: bytes | None = None, photos: list[tuple[Path, str]] = (),
              duplicates: set[str] = frozenset()) -> bytes:
    data = report["data"]
    title = f"Bautagebuch Nr. {report['number']} vom {de_date(report['day'])}"
    page = _Page(title)
    c = page.c

    # Kopf: Logo, Titel, Nummern
    head = 60
    y = page.y - head
    c.rect(_LEFT, y, 165, head)
    if logo:
        try:
            c.drawImage(ImageReader(io.BytesIO(logo)), _LEFT + 4, y + 4, 157, head - 8, preserveAspectRatio=True,
                        anchor="c", mask="auto")
        except Exception:  # noqa: BLE001 - ohne Logo ist besser als ohne PDF
            pass
    c.setFont(_BOLD, 18)
    c.drawString(_LEFT + 180, y + 36, "Bautagebuch")
    page.box(_LEFT + 180, y, 90, 28, "Bericht-Nr.", str(report["number"]), 11)
    page.box(_LEFT + 275, y, 100, 28, "Datum", de_date(report["day"]), 11)
    page.box(_LEFT + 380, y, _WIDTH - 380, 28, "Auftrags-Nr.", data.get("order_no", ""), 10)
    page.y = y - 6

    y = page.y - 32
    c.rect(_LEFT, y, _WIDTH, 32)
    c.setFont(_BOLD, 9)
    c.drawString(_LEFT + 5, y + 20, "Baustelle:")
    c.setFont(_FONT, 10)
    c.drawString(_LEFT + 65, y + 20, _fit(data.get("site1", ""), _WIDTH - 72, 10))
    c.drawString(_LEFT + 65, y + 6, _fit(data.get("site2", ""), _WIDTH - 72, 10))
    page.y = y - 6

    # Wetter
    y = page.y - 18
    c.rect(_LEFT, y, _WIDTH, 18)
    c.setFont(_BOLD, 9)
    c.drawString(_LEFT + 5, y + 6, "Wetter:")
    x = _LEFT + 50
    c.setFont(_FONT, 9)
    for key, label in WEATHER.items():
        c.rect(x, y + 5, 8, 8)
        if key in data.get("weather", []):
            c.line(x, y + 5, x + 8, y + 13)
            c.line(x, y + 13, x + 8, y + 5)
        c.drawString(x + 12, y + 6, label)
        x += 62
    low, high = num_text(data.get("temp_from")), num_text(data.get("temp_to"))
    if low or high:
        c.drawString(x + 8, y + 6, f"Temp. {low or '–'} bis {high or '–'} °C")
    page.y = y - 12

    # Personen, zweimal acht Zeilen
    persons = data.get("persons", [])[:MAX_PERSONS]
    names = display_names(persons, duplicates)
    c.setFont(_BOLD, 9)
    c.drawString(_LEFT, page.y, "Anwesende Personen")
    page.y -= 4
    half = _WIDTH / 2
    columns = (22, half - 22 - 82 - 30, 82, 30)
    for row in range(9):
        y = page.y - 14 * (row + 1)
        for side in range(2):
            x = _LEFT + side * half
            index = side * 8 + row - 1
            if row == 0:
                values = ("Nr.", "Name", "Funktion", "Std.")
            else:
                person = persons[index] if index < len(persons) else None
                values = (str(index + 1), names[index] if person else "", person["function"] if person else "",
                          num_text(person.get("hours")) if person else "")
            for width, value in zip(columns, values):
                c.rect(x, y, width, 14)
                c.setFont(_BOLD if row == 0 else _FONT, 8.5)
                c.drawString(x + 3, y + 4, _fit(value, width - 5, 8.5))
                x += width
    page.y -= 14 * 9 + 8

    # Belegschaft und Geräteaufbau
    top = page.y
    for row, values in enumerate((("Belegschaft", "Anzahl", "Std."), *[(n, str(a), num_text(h)) for n, a, h in workforce(persons)])):
        x, y = _LEFT, top - 14 * (row + 1)
        for width, value in zip((120, 45, 45), values):
            c.rect(x, y, width, 14)
            c.setFont(_BOLD if row in (0, 5) else _FONT, 8.5)
            c.drawString(x + 3, y + 4, value)
            x += width
    devices = data.get("devices", [])
    left, width = _LEFT + 220, _WIDTH - 220
    for row in range(6):
        y = top - 14 * (row + 1)
        c.rect(left, y, width, 14)
        c.setFont(_BOLD if row == 0 else _FONT, 8.5)
        value = "Geräteaufbau" if row == 0 else (devices[row - 1] if row - 1 < len(devices) else "")
        c.drawString(left + 3, y + 4, _fit(value, width - 6, 8.5))
    page.y = top - 14 * 6 - 8

    extras = [(key, label) for key, label in (("hindrances", "Behinderungen"), ("defects", "Mängel"),
                                              ("material", "Material"), ("foreign_firms", "Fremdfirmen"))
              if data.get(key, "").strip()]
    # je mehr Zusatzfelder, desto kleiner das leere Tagesleistungs-Feld - ein normaler Tag passt auf eine Seite
    page.text_block("Beschreibung der Tagesleistung", data.get("work", ""), max(48, 150 - 44 * len(extras)))
    page.text_block("Besondere Vorkommnisse (z. B. Störungen, Unfälle, Tagelohn, Zusatzleistungen, Besprechungen)",
                    data.get("incidents", ""), 40)
    for key, label in extras:
        page.text_block(label, data[key], 24)

    # Unterschriften
    page.room(66)
    y = page.y - 62
    signed = f"{report['closed_by']}, {de_date(report['closed_day'])}" if report.get("closed_by") else ""
    signatures = report.get("signatures") or {}
    for x, role, label, caption, value in ((_LEFT, "an", "Aufgestellt:", "Datum, Unterschrift Bauleiter/AN", signed),
                                           (_LEFT + half, "ag", "Erhalten:", "Datum, Unterschrift Bauleiter/AG", "")):
        c.rect(x, y, half, 62)
        c.setFont(_BOLD, 9)
        c.drawString(x + 5, y + 50, label)
        mark = signatures.get(role)
        if mark:
            value = f"{mark['name']}, {de_date(mark['day'])}"
            try:
                picture = ImageReader(io.BytesIO(base64.b64decode(mark["image"].split(",", 1)[1])))
                c.drawImage(picture, x + 70, y + 29, half - 80, 31, preserveAspectRatio=True, anchor="c", mask="auto")
            except Exception:  # noqa: BLE001 - der Name steht trotzdem da
                pass
        c.setFont(_FONT, 9.5)
        c.drawString(x + 5, y + 20, _fit(value, half - 10, 9.5))
        c.line(x + 5, y + 15, x + half - 5, y + 15)
        c.setFont(_FONT, 7)
        c.drawString(x + 5, y + 6, caption)

    # Fotos: zwei je Seite
    usable = [(path, caption) for path, caption in photos if path.is_file()]
    slot_height = (_TOP - _BOTTOM - 30) / 2
    for i, (path, caption) in enumerate(usable):
        if i % 2 == 0:
            c.showPage()
            c.setFont(_BOLD, 10)
            c.drawString(_LEFT, _TOP - 8, f"{title} – Fotos")
        y = _TOP - 24 - slot_height * (i % 2 + 1)
        try:
            c.drawImage(ImageReader(str(path)), _LEFT, y + 18, _WIDTH, slot_height - 26, preserveAspectRatio=True, anchor="c")
        except Exception:  # noqa: BLE001
            continue
        c.setFont(_FONT, 9)
        c.drawString(_LEFT, y + 6, _fit(f"Foto {i + 1}: {caption}" if caption else f"Foto {i + 1}", _WIDTH, 9))
    c.save()
    return page.buffer.getvalue()
