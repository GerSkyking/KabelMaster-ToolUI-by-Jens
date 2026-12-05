"""Protokoll-Vorlagen aus Excel: erkennen, was auszufüllen ist, und ausgefüllt zurückgeben.

Die Vorlagen ändern sich noch, deshalb wird nichts fest verdrahtet. Erkannt werden
* Angaben: Beschriftungen mit Doppelpunkt oder übliche Wörter (Baustelle, Monteur, Datum …) mit freiem Feld daneben,
* eine Checkliste: Kopfzeile mit „Arbeitsschritt“/„Prüfpunkt“ und „Erledigt“, darunter nummerierte Schritte,
* ein Bereich unter „Bemerkungen“,
* Platzhalter ``{{name}}``.
Eine Vorlage mit ``{{kabel}}`` ist eine Prüfliste: Diese Zeile wird je geprüftem Kabel wiederholt.
"""
from __future__ import annotations

import io
import re
from copy import copy
from datetime import date
from pathlib import Path
from typing import Any

from openpyxl import load_workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.worksheet.worksheet import Worksheet

from core.io.zip_limits import check_zip

from wtserver.reports import put

_LABELS = re.compile(r"^(baustelle|auftrags?-?\s?nr\.?|auftrag|projekt|anlage|ort|feld( / phase)?|phase|klemmen-?nr\.?|"
                     r"leiter / rohr.*|drehm.*schlüssel.*|monteur|kontrolleur|prüfer|datum( \w+)?)$", re.IGNORECASE)
_STEP_HEAD = re.compile(r"^(arbeitsschritt|prüfpunkt|prüfschritt|tätigkeit)$", re.IGNORECASE)
_DONE_HEAD = re.compile(r"^(erledigt|ok|geprüft|i\.?o\.?)$", re.IGNORECASE)
_PLACEHOLDER = re.compile(r"\{\{\s*([\wäöüÄÖÜß]+)\s*\}\}")
LIST_FIELDS = ("nr", "kabel", "pruefung", "ergebnis", "bemerkung", "geprueft_von", "datum")  # je Zeile einer Prüfliste
MAX_ROWS, MAX_COLUMNS = 400, 30


def load(path: Path | io.BytesIO):
    check_zip(path)
    return load_workbook(path)


def _text(cell) -> str:
    return cell.value.strip() if isinstance(cell.value, str) else ""


def _spans(sheet: Worksheet) -> dict[tuple[int, int], int]:
    """Linke obere Zelle eines verbundenen Bereichs -> seine letzte Spalte."""
    return {(r.min_row, r.min_col): r.max_col for r in sheet.merged_cells.ranges}


def _cells(sheet: Worksheet):
    for row in sheet.iter_rows(max_row=min(sheet.max_row, MAX_ROWS), max_col=min(sheet.max_column, MAX_COLUMNS)):
        for cell in row:
            if not isinstance(cell, MergedCell):
                yield cell


def list_row(sheet: Worksheet) -> int | None:
    return next((c.row for c in _cells(sheet) if "kabel" in (m.lower() for m in _PLACEHOLDER.findall(_text(c)))), None)


def _step_header(sheet: Worksheet) -> tuple[int, int, int, int | None] | None:
    """(Zeile, Spalte Arbeitsschritt, Spalte Erledigt, Spalte Bemerkung)."""
    for cell in _cells(sheet):
        if not _STEP_HEAD.match(_text(cell)):
            continue
        done = remark = None
        for other in sheet[cell.row]:
            if _DONE_HEAD.match(_text(other)):
                done = other.column
            elif _text(other).lower().startswith("bemerkung"):
                remark = other.column
        if done:
            return cell.row, cell.column, done, remark
    return None


def form(sheet: Worksheet) -> dict[str, Any]:
    """Was auf diesem Blatt auszufüllen ist. Jede Angabe wird über ihre Zelle angesprochen."""
    if list_row(sheet) is not None:
        return {"kind": "liste", "fields": [], "steps": []}
    spans = _spans(sheet)
    last_column = min(sheet.max_column, MAX_COLUMNS)
    header = _step_header(sheet)
    fields: list[dict[str, Any]] = []
    steps: list[dict[str, Any]] = []
    used: set[str] = set()

    def add(cell: str, label: str, **extra: Any) -> None:
        if cell not in used:
            used.add(cell)
            fields.append({"cell": cell, "label": label, "multiline": False, **extra})

    for cell in _cells(sheet):
        text = _text(cell)
        names = _PLACEHOLDER.findall(text)
        if names:
            add(cell.coordinate, ", ".join(names), placeholder=True)
            continue
        if not text or (header and cell.row >= header[0]):
            continue
        label = text.rstrip(":").strip()
        if not (text.endswith(":") or _LABELS.match(label)):
            continue
        right = spans.get((cell.row, cell.column), cell.column) + 1
        target = sheet.cell(cell.row, right) if right <= last_column else None
        if target is not None and not isinstance(target, MergedCell) and target.value in (None, ""):
            add(target.coordinate, label)
        elif text.endswith(":"):  # daneben ist kein Platz: hinter die Beschriftung schreiben
            add(cell.coordinate, label, append=True)

    if header:
        head_row, step_column, done_column, remark_column = header
        section = ""
        for row in range(head_row + 1, min(sheet.max_row, MAX_ROWS) + 1):
            first = sheet.cell(row, 1)
            if isinstance(first, MergedCell):
                continue
            number, title = first.value, _text(first)
            if title.lower().startswith("bemerkung"):
                below = sheet.cell(row + 1, 1)
                if not isinstance(below, MergedCell) and below.value in (None, ""):
                    add(below.coordinate, title.rstrip(":"), multiline=True)
                break
            if isinstance(number, (int, float)) and not isinstance(number, bool):
                step_text = _text(sheet.cell(row, step_column))
                done = sheet.cell(row, done_column)
                if not step_text or isinstance(done, MergedCell):
                    continue
                remark = sheet.cell(row, remark_column) if remark_column else None
                steps.append({"nr": int(number), "section": section, "text": step_text, "done": done.coordinate,
                              "remark": None if remark is None or isinstance(remark, MergedCell) else remark.coordinate})
            elif title:
                section = title
    return {"kind": "formular", "fields": fields, "steps": steps}


def _only(book, name: str) -> Worksheet:
    sheet = book[name]
    for other in list(book.worksheets):
        if other is not sheet:
            book.remove(other)
    sheet.sheet_state = "visible"
    book.active = 0
    return sheet


def _save(book) -> bytes:
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def fill(path: Path, name: str, values: dict[str, Any]) -> bytes:
    """Das gewählte Blatt mit den Eingaben zurückgeben."""
    book = load(path)
    sheet = _only(book, name)
    layout = form(sheet)
    for step in layout["steps"]:
        box = put(sheet, *_position(sheet, step["done"]), "☒" if values.get(step["done"]) is True else "☐")
        # Excel-Kontrollkästchen gehen beim Speichern verloren; deren Zellen verstecken den Inhalt (";;;")
        box.number_format = "General"
        font = copy(box.font)
        font.size = max(font.size or 11, 13)
        box.font = font
        if step["remark"] and values.get(step["remark"]):
            put(sheet, *_position(sheet, step["remark"]), str(values[step["remark"]]))
    for field in layout["fields"]:
        value = str(values.get(field["cell"]) or "")
        cell = sheet[field["cell"]]
        if field.get("placeholder"):
            put(sheet, cell.row, cell.column, _PLACEHOLDER.sub(lambda _: value, cell.value))
        elif value:
            text = f"{str(cell.value).rstrip()} {value}" if field.get("append") else value
            put(sheet, cell.row, cell.column, text)
            if field["multiline"]:
                alignment = copy(cell.alignment)
                alignment.wrap_text, alignment.vertical = True, "top"
                cell.alignment = alignment
    return _save(book)


def _position(sheet: Worksheet, coordinate: str) -> tuple[int, int]:
    cell = sheet[coordinate]
    return cell.row, cell.column


def _insert_rows(sheet: Worksheet, after: int, count: int) -> None:
    """Zeilen einfügen und verbundene Bereiche sowie Zeilenhöhen darunter mitschieben (macht openpyxl nicht selbst)."""
    moved = [r.coord for r in sheet.merged_cells.ranges if r.min_row > after]
    ranges = []
    for coordinate in moved:
        area = next(r for r in sheet.merged_cells.ranges if r.coord == coordinate)
        ranges.append((area.min_row, area.min_col, area.max_row, area.max_col))
        sheet.unmerge_cells(coordinate)
    heights = {row: dim.height for row, dim in sheet.row_dimensions.items() if row > after and dim.height}
    sheet.insert_rows(after + 1, count)
    for row in heights:
        sheet.row_dimensions[row].height = None
    for row, height in heights.items():
        sheet.row_dimensions[row + count].height = height
    for min_row, min_col, max_row, max_col in ranges:
        sheet.merge_cells(start_row=min_row + count, start_column=min_col, end_row=max_row + count, end_column=max_col)


def fill_list(path: Path, project: str, rows: list[dict[str, str]]) -> bytes:
    """Prüfliste in die Vorlage schreiben: die Zeile mit {{kabel}} wird je Eintrag wiederholt."""
    book = load(path)
    name = next((s.title for s in book.worksheets if list_row(s) is not None), None)
    if name is None:
        raise ValueError("Die Vorlage enthält keinen Platzhalter {{kabel}}.")
    sheet = _only(book, name)
    first = list_row(sheet)
    template = [(c.column, c.value, copy(c._style)) for c in sheet[first] if not isinstance(c, MergedCell)]
    merged = [(r.min_col, r.max_col) for r in sheet.merged_cells.ranges if r.min_row == first == r.max_row]
    height = sheet.row_dimensions[first].height
    if len(rows) > 1:
        _insert_rows(sheet, first, len(rows) - 1)

    def replace(text: Any, values: dict[str, str]) -> Any:
        if not isinstance(text, str):
            return text
        return _PLACEHOLDER.sub(lambda m: values.get(m.group(1).lower(), m.group(0)), text)

    for offset, values in enumerate(rows or [dict.fromkeys(LIST_FIELDS, "")]):
        row = first + offset
        if offset:
            for min_col, max_col in merged:
                sheet.merge_cells(start_row=row, start_column=min_col, end_row=row, end_column=max_col)
            if height:
                sheet.row_dimensions[row].height = height
        for column, value, style in template:
            put(sheet, row, column, replace(value, values))._style = copy(style)
    general = {"projekt": project, "heute": f"{date.today():%d.%m.%Y}"}
    for cell in list(_cells(sheet)):
        if _PLACEHOLDER.search(_text(cell)):
            put(sheet, cell.row, cell.column, replace(cell.value, general))
    return _save(book)
