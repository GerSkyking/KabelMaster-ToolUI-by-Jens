"""Excel-Arbeitsmappe als OpenDocument-Tabelle (.ods) schreiben: Werte, Formeln, Farben, Schrift, Rahmen,
Spaltenbreiten, Zeilenhöhen und verbundene Zellen. Druckeinstellungen werden nicht übernommen."""
from __future__ import annotations

import io
import re
import zipfile
from datetime import date, datetime, time
from xml.sax.saxutils import escape, quoteattr

from openpyxl import load_workbook
from openpyxl.formula.tokenizer import Token, Tokenizer
from openpyxl.utils import get_column_letter

MIME = "application/vnd.oasis.opendocument.spreadsheet"
MAX_CELLS = 2_000_000
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff￾￿]")
_NS = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
       'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
       'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
       'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" '
       'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" '
       'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" '
       'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"')


def _reference(ref: str) -> str:
    """A1, A1:B2 oder Blatt!A1 in die OpenDocument-Schreibweise [.A1]; Namen bleiben, wie sie sind."""
    sheet = ""
    if "!" in ref:
        sheet, ref = ref.rsplit("!", 1)
        sheet = "$" + sheet
    parts = ref.split(":")
    if not all(re.fullmatch(r"\$?[A-Za-z]{1,3}\$?\d+", p) for p in parts):
        return ref
    return "[" + ":".join(f"{sheet if i == 0 else ''}.{p}" for i, p in enumerate(parts)) + "]"


def formula(text: str) -> str:
    out = []
    for token in Tokenizer(text).items:
        if token.type == Token.OPERAND and token.subtype == Token.RANGE:
            out.append(_reference(token.value))
        elif token.type == Token.SEP:
            out.append(";")
        else:
            out.append(token.value)
    return "of:=" + "".join(out)


def _color(color) -> str:
    rgb = getattr(color, "rgb", None) if color is not None else None
    return f"#{rgb[-6:]}" if isinstance(rgb, str) and re.fullmatch(r"[0-9A-Fa-f]{6,8}", rgb) else ""


def _cell_style(cell) -> tuple[str, str]:
    """(Eigenschaften der Zelle, Eigenschaften der Schrift) als XML-Attribute."""
    box, font = [], []
    if cell.fill is not None and cell.fill.fill_type == "solid" and _color(cell.fill.fgColor):
        box.append(f'fo:background-color="{_color(cell.fill.fgColor)}"')
    for side in ("left", "right", "top", "bottom"):
        edge = getattr(cell.border, side, None)
        if edge is not None and edge.style:
            box.append(f'fo:border-{side}="0.75pt solid {_color(edge.color) or "#000000"}"')
    if cell.alignment.wrap_text:
        box.append('fo:wrap-option="wrap"')
    if cell.alignment.vertical == "center":
        box.append('style:vertical-align="middle"')
    if cell.font.bold:
        font.append('fo:font-weight="bold"')
    if cell.font.italic:
        font.append('fo:font-style="italic"')
    if cell.font.sz and float(cell.font.sz) != 11:
        font.append(f'fo:font-size="{float(cell.font.sz):g}pt"')
    if _color(cell.font.color) and _color(cell.font.color) != "#000000":
        font.append(f'fo:color="{_color(cell.font.color)}"')
    return " ".join(box), " ".join(font)


def _paragraphs(value: str) -> str:
    out = []
    for line in _CONTROL.sub("", value).replace("\r", "").split("\n"):
        text = escape(line).replace("\t", "<text:tab/>")
        text = re.sub(r" {2,}", lambda m: f' <text:s text:c="{len(m.group()) - 1}"/>', text)
        if text.startswith(" "):
            text = "<text:s/>" + text[1:]
        out.append(f"<text:p>{text}</text:p>")
    return "".join(out)


def _value(value) -> tuple[str, str, str]:
    """(Attribute, Inhalt, Art) einer Zelle."""
    if value is None or value == "":
        return "", "", ""
    if isinstance(value, bool):
        return f' office:value-type="boolean" office:boolean-value="{str(value).lower()}"', _paragraphs("WAHR" if value else "FALSCH"), ""
    if isinstance(value, (int, float)):
        return f' office:value-type="float" office:value="{value!r}"', _paragraphs(f"{value:g}".replace(".", ",")), ""
    if isinstance(value, datetime) and (value.hour or value.minute or value.second):
        return (f' office:value-type="date" office:date-value="{value.isoformat(timespec="seconds")}"',
                _paragraphs(value.strftime("%d.%m.%Y %H:%M")), "datetime")
    if isinstance(value, date):
        return f' office:value-type="date" office:date-value="{value.strftime("%Y-%m-%d")}"', _paragraphs(value.strftime("%d.%m.%Y")), "date"
    if isinstance(value, time):
        return (f' office:value-type="time" office:time-value="PT{value.hour:02d}H{value.minute:02d}M{value.second:02d}S"',
                _paragraphs(value.strftime("%H:%M")), "time")
    return ' office:value-type="string"', _paragraphs(str(value)), ""


_DATA_STYLES = {
    "date": '<number:date-style style:name="Ndate"><number:day number:style="long"/><number:text>.</number:text><number:month number:style="long"/><number:text>.</number:text><number:year number:style="long"/></number:date-style>',
    "datetime": '<number:date-style style:name="Ndatetime"><number:day number:style="long"/><number:text>.</number:text><number:month number:style="long"/><number:text>.</number:text><number:year number:style="long"/><number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/></number:date-style>',
    "time": '<number:time-style style:name="Ntime"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/></number:time-style>',
}


def convert(xlsx: bytes) -> bytes:
    book = load_workbook(io.BytesIO(xlsx))
    styles: dict[tuple[str, str, str], str] = {}
    columns: dict[float, str] = {}
    rows: dict[float, str] = {}
    tables, budget = [], MAX_CELLS

    def style_name(cell, kind: str) -> str:
        key = (*_cell_style(cell), kind)
        if not any(key):
            return ""
        return styles.setdefault(key, f"c{len(styles) + 1}")

    for sheet in book.worksheets:
        budget -= sheet.max_row * sheet.max_column
        if budget < 0:
            raise ValueError("Die Tabelle ist für die Umwandlung zu groß.")
        covered, spans = set(), {}
        for area in sheet.merged_cells.ranges:
            spans[(area.min_row, area.min_col)] = (area.max_row - area.min_row + 1, area.max_col - area.min_col + 1)
            covered |= {(r, c) for r in range(area.min_row, area.max_row + 1) for c in range(area.min_col, area.max_col + 1)}
        parts = [f"<table:table table:name={quoteattr(sheet.title)}>"]
        widths: dict[int, float] = {}
        for dim in sheet.column_dimensions.values():  # openpyxl fasst gleiche Spalten zusammen (min..max)
            if dim.width and dim.min and dim.max:
                for index in range(dim.min, min(dim.max, sheet.max_column) + 1):
                    widths[index] = dim.width
        for index in range(1, sheet.max_column + 1):
            width = widths.get(index) or (sheet.column_dimensions.get(get_column_letter(index)) and
                                          sheet.column_dimensions[get_column_letter(index)].width) or 10.7
            name = columns.setdefault(round(float(width), 2), f"co{len(columns) + 1}")
            parts.append(f'<table:table-column table:style-name="{name}"/>')
        for row in sheet.iter_rows(min_row=1, max_row=sheet.max_row, max_col=sheet.max_column):
            height = sheet.row_dimensions[row[0].row].height
            attr = f' table:style-name="{rows.setdefault(round(float(height), 2), f"ro{len(rows) + 1}")}"' if height else ""
            parts.append(f"<table:table-row{attr}>")
            for cell in row:
                at = (cell.row, cell.column)
                if at in covered and at not in spans:
                    parts.append("<table:covered-table-cell/>")
                    continue
                if cell.data_type == "f" and isinstance(cell.value, str):
                    value_attr, content, kind = f" table:formula={quoteattr(formula(cell.value))}", "", ""
                else:
                    value_attr, content, kind = _value(cell.value)
                name = style_name(cell, kind)
                style_attr = f' table:style-name="{name}"' if name else ""
                span = (f' table:number-rows-spanned="{spans[at][0]}" table:number-columns-spanned="{spans[at][1]}"'
                        if at in spans else "")
                parts.append(f"<table:table-cell{style_attr}{span}{value_attr}>{content}</table:table-cell>")
            parts.append("</table:table-row>")
        parts.append("</table:table>")
        tables.append("".join(parts))

    auto = [_DATA_STYLES[k] for k in sorted({key[2] for key in styles if key[2]})]
    for width, name in columns.items():  # Excel-Breite in Zeichen -> Zentimeter
        auto.append(f'<style:style style:name="{name}" style:family="table-column"><style:table-column-properties style:column-width="{(width * 7 + 5) / 96 * 2.54:.3f}cm"/></style:style>')
    for height, name in rows.items():
        auto.append(f'<style:style style:name="{name}" style:family="table-row"><style:table-row-properties style:row-height="{height}pt" style:use-optimal-row-height="false"/></style:style>')
    for (box, font, kind), name in styles.items():
        data = f' style:data-style-name="N{kind}"' if kind else ""
        auto.append(f'<style:style style:name="{name}" style:family="table-cell"{data}>'
                    + (f"<style:table-cell-properties {box}/>" if box else "")
                    + (f"<style:text-properties {font}/>" if font else "") + "</style:style>")
    content = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {_NS} office:version="1.2">'
               f'<office:automatic-styles>{"".join(auto)}</office:automatic-styles>'
               f'<office:body><office:spreadsheet>{"".join(tables)}</office:spreadsheet></office:body></office:document-content>')
    manifest = ('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">'
                f'<manifest:file-entry manifest:full-path="/" manifest:media-type="{MIME}"/>'
                '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>')
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(zipfile.ZipInfo("mimetype"), MIME, compress_type=zipfile.ZIP_STORED)
        archive.writestr("content.xml", content)
        archive.writestr("META-INF/manifest.xml", manifest)
    return out.getvalue()
