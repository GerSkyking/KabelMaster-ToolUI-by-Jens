"""OpenDocument-Tabellen (.ods: LibreOffice, OpenOffice) lesen – nur Standardbibliothek und openpyxl.

Die Mappe wird in eine openpyxl-Mappe übertragen, damit der übrige Excel-Weg (Import, Farben, Werkzeuge) unverändert
funktioniert. Übernommen werden Blätter, Werte (bei Formeln das zuletzt gespeicherte Ergebnis), Hintergrund- und
Schriftfarbe. Nicht übernommen: die Formeln selbst, Rahmen, Spaltenbreiten, verbundene Zellen, bedingte Formate.
"""
from __future__ import annotations

import re
import zipfile
from datetime import datetime, time
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Any, Iterator
from xml.etree import ElementTree as ET

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font, PatternFill

MAX_XML_BYTES = 200 * 1024 * 1024  # entpackte content.xml/styles.xml
MAX_CELLS = 3_000_000  # gefüllte Zellen je Datei

_NS = {
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    "table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
    "style": "urn:oasis:names:tc:opendocument:xmlns:style:1.0",
    "fo": "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0",
}


def _q(prefix: str, name: str) -> str:
    return f"{{{_NS[prefix]}}}{name}"


class OdsError(ValueError):
    pass


def is_ods(data: bytes) -> bool:
    """Erkennt eine .ods-Datei am Inhalt (ZIP mit passendem mimetype), unabhängig vom Namen."""
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            return archive.read("mimetype").startswith(b"application/vnd.oasis.opendocument.spreadsheet")
    except (zipfile.BadZipFile, KeyError, OSError):
        return False


def _xml(archive: zipfile.ZipFile, name: str) -> ET.Element | None:
    try:
        info = archive.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MAX_XML_BYTES:
        raise OdsError("Die Tabelle ist zu groß.")
    content = archive.read(info)
    if b"<!DOCTYPE" in content[:4096]:
        raise OdsError("Ungültige OpenDocument-Datei.")
    return ET.fromstring(content)


def _styles(roots: list[ET.Element]) -> dict[str, tuple[str, str]]:
    """Zellformat-Name -> (Hintergrund, Schrift) als RRGGBB; Vererbung über parent-style-name."""
    raw: dict[str, tuple[str | None, str | None, str | None]] = {}
    for root in roots:
        for style in root.iter(_q("style", "style")):
            if style.get(_q("style", "family")) != "table-cell":
                continue
            cell = style.find(_q("style", "table-cell-properties"))
            text = style.find(_q("style", "text-properties"))
            raw[style.get(_q("style", "name"), "")] = (
                None if cell is None else cell.get(_q("fo", "background-color")),
                None if text is None else text.get(_q("fo", "color")),
                style.get(_q("style", "parent-style-name")),
            )

    def color(value: str | None, ignore: str) -> str:
        match = re.fullmatch(r"#([0-9a-fA-F]{6})", value or "")
        return match.group(1).upper() if match and match.group(1).upper() != ignore else ""

    out: dict[str, tuple[str, str]] = {}
    for name in raw:
        background = foreground = None
        current: str | None = name
        for _ in range(10):  # Schutz gegen Kreise
            if current not in raw:
                break
            own_background, own_foreground, current = raw[current]
            background = background or own_background
            foreground = foreground or own_foreground
        pair = (color(background, "FFFFFF"), color(foreground, "000000"))
        if any(pair):
            out[name] = pair
    return out


def _paragraph(element: ET.Element) -> str:
    parts = [element.text or ""]
    for child in element:
        if child.tag == _q("text", "s"):
            parts.append(" " * min(int(child.get(_q("text", "c"), "1")), 1000))
        elif child.tag == _q("text", "tab"):
            parts.append("\t")
        elif child.tag == _q("text", "line-break"):
            parts.append("\n")
        elif child.tag != _q("office", "annotation"):
            parts.append(_paragraph(child))
        parts.append(child.tail or "")
    return "".join(parts)


def _value(cell: ET.Element) -> Any:
    kind = cell.get(_q("office", "value-type"))
    if kind in ("float", "percentage", "currency"):
        number = float(cell.get(_q("office", "value"), "0"))
        return int(number) if number.is_integer() and abs(number) < 1e15 else number
    if kind == "boolean":
        return cell.get(_q("office", "boolean-value")) == "true"
    if kind == "date":
        try:
            return datetime.fromisoformat(cell.get(_q("office", "date-value"), "")[:19])
        except ValueError:
            pass
    if kind == "time":
        match = re.fullmatch(r"PT(\d+)H(\d+)M(\d+)(?:\.\d+)?S", cell.get(_q("office", "time-value"), ""))
        if match and int(match.group(1)) < 24:
            return time(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    stored = cell.get(_q("office", "string-value"))
    if stored is not None:
        return stored
    return "\n".join(_paragraph(p) for p in cell.findall(_q("text", "p"))) or None


def _rows(table: ET.Element) -> Iterator[ET.Element]:
    """Zeilen in Reihenfolge, auch innerhalb von Kopfzeilen- und Gruppierungsblöcken."""
    for child in table:
        if child.tag == _q("table", "table-row"):
            yield child
        elif child.tag in (_q("table", "table-header-rows"), _q("table", "table-row-group"), _q("table", "table-rows")):
            yield from _rows(child)


def _column_styles(table: ET.Element) -> list[tuple[int, int, str]]:
    """(erste Spalte, Anzahl, Standard-Zellformat) je Spaltenblock."""
    out: list[tuple[int, int, str]] = []
    start = 1
    for column in table.iter(_q("table", "table-column")):
        repeat = int(column.get(_q("table", "number-columns-repeated"), "1"))
        name = column.get(_q("table", "default-cell-style-name"))
        if name:
            out.append((start, repeat, name))
        start += repeat
    return out


def ods_to_workbook(source: bytes | str | Path) -> Workbook:
    try:
        with zipfile.ZipFile(BytesIO(source) if isinstance(source, bytes) else source) as archive:
            content = _xml(archive, "content.xml")
            styles_xml = _xml(archive, "styles.xml")
    except OdsError:
        raise
    except Exception as exc:  # noqa: BLE001 - zip/xml-Fehler aller Art (auch passwortgeschützte Dateien)
        raise OdsError("Keine lesbare .ods-Datei (mit Passwort geschützte Dateien gehen nicht).") from exc
    if content is None:
        raise OdsError("Keine gültige .ods-Datei.")

    styles = _styles([root for root in (styles_xml, content) if root is not None])
    workbook = Workbook()
    workbook.remove(workbook.active)
    cells = 0
    for table in content.iter(_q("table", "table")):
        sheet = workbook.create_sheet(table.get(_q("table", "name")) or f"Tabelle{len(workbook.worksheets) + 1}")
        columns = _column_styles(table)
        row_number = 1
        for row in _rows(table):
            row_repeat = int(row.get(_q("table", "number-rows-repeated"), "1"))
            if row_repeat < 1:
                raise OdsError("Ungültige OpenDocument-Datei.")
            filled: list[tuple[int, int, Any, tuple[str, str] | None]] = []
            column = 1
            for cell in row:
                if cell.tag not in (_q("table", "table-cell"), _q("table", "covered-table-cell")):
                    continue
                repeat = int(cell.get(_q("table", "number-columns-repeated"), "1"))
                if repeat < 1:
                    raise OdsError("Ungültige OpenDocument-Datei.")
                value = None if cell.tag == _q("table", "covered-table-cell") else _value(cell)
                if value is not None:
                    name = cell.get(_q("table", "style-name")) or next(
                        (n for start, count, n in columns if start <= column < start + count), "")
                    filled.append((column, repeat, value, styles.get(name)))
                column += repeat
            # Leere Wiederholungen (LibreOffice füllt bis zur letzten möglichen Zeile) werden nur weitergezählt
            if filled:
                cells += row_repeat * sum(repeat for _, repeat, _, _ in filled)
                if cells > MAX_CELLS or row_number + row_repeat > 1_048_576 or max(c + r for c, r, _, _ in filled) > 16_385:
                    raise OdsError("Die Tabelle ist zu groß.")
                for target_row in range(row_number, row_number + row_repeat):
                    for first, repeat, value, style in filled:
                        for target_column in range(first, first + repeat):
                            _write(sheet.cell(target_row, target_column), value, style)
            row_number += row_repeat
    if not workbook.worksheets:
        raise OdsError("Die Datei enthält kein Tabellenblatt.")
    return workbook


def _write(target: Any, value: Any, style: tuple[str, str] | None) -> None:
    if isinstance(value, str):
        target.value = ILLEGAL_CHARACTERS_RE.sub("", value)
        target.data_type = "s"  # "=E05+SC15" ist hier Text, keine Formel
    else:
        target.value = value
        if isinstance(value, datetime):
            target.number_format = "DD.MM.YYYY"
    if style:
        background, foreground = style
        if background:
            target.fill = PatternFill("solid", fgColor=f"FF{background}")
        if foreground:
            target.font = Font(color=f"FF{foreground}")


@lru_cache(maxsize=4)
def _converted(path: str, modified: int, size: int) -> bytes:
    out = BytesIO()
    ods_to_workbook(path).save(out)
    return out.getvalue()


def as_xlsx(path: Path) -> BytesIO:
    """Die .ods-Datei als .xlsx im Speicher; das Original bleibt unverändert."""
    stat = path.stat()
    return BytesIO(_converted(str(path), stat.st_mtime_ns, stat.st_size))
