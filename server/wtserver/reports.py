"""Mängelliste und Prüfprotokoll als Excel und PDF zum Weitergeben."""
from __future__ import annotations

import io
from datetime import date
from pathlib import Path
from typing import Any, Sequence
from xml.sax.saxutils import escape

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.drawing.image import Image as SheetImage
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from PIL import Image
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Image as PdfImage
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def put(sheet, row: int, column: int, value: Any):
    """Zelle schreiben; Eingaben werden nie zur Formel."""
    if isinstance(value, str):
        value = ILLEGAL_CHARACTERS_RE.sub("", value)
    cell = sheet.cell(row=row, column=column, value=value)
    if isinstance(value, str):
        cell.data_type = "s"
    return cell


def table_xlsx(title: str, header: Sequence[str], rows: Sequence[Sequence[Any]], widths: Sequence[float],
               photos: Sequence[Sequence[Path]] | None = None) -> bytes:
    """Tabelle mit Kopfzeile; ``photos`` hängt je Zeile kleine Bilder rechts neben die letzte Spalte."""
    book = Workbook()
    sheet = book.active
    sheet.title = title[:31]
    for column, text in enumerate(header, 1):
        cell = put(sheet, 1, column, text)
        cell.font, cell.fill = Font(bold=True), PatternFill("solid", fgColor="DDDDDD")
        sheet.column_dimensions[get_column_letter(column)].width = widths[column - 1]
    most = max((len(p) for p in photos or []), default=0)
    for offset in range(most):
        column = len(header) + offset + 1
        put(sheet, 1, column, f"Foto {offset + 1}").font = Font(bold=True)
        sheet.column_dimensions[get_column_letter(column)].width = 24
    for number, values in enumerate(rows, 2):
        for column, value in enumerate(values, 1):
            put(sheet, number, column, value).alignment = Alignment(vertical="top", wrap_text=True)
        files = photos[number - 2] if photos else []
        for offset, file in enumerate(files):
            with Image.open(file) as picture:
                small = picture.copy()
            small.thumbnail((480, 360))
            data = io.BytesIO()
            small.save(data, "JPEG", quality=80)
            data.seek(0)
            image = SheetImage(data)
            scale = min(160 / image.width, 120 / image.height)
            image.width, image.height = int(image.width * scale), int(image.height * scale)
            sheet.add_image(image, f"{get_column_letter(len(header) + offset + 1)}{number}")
        if files:
            sheet.row_dimensions[number].height = 95
    sheet.freeze_panes = "A2"
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _text(value: Any) -> str:
    return escape("" if value is None else str(value)).replace("\n", "<br/>")


def _picture(file: Path, width: float, height: float) -> PdfImage:
    with Image.open(file) as picture:
        w, h = picture.size
    scale = min(width / w, height / h)
    return PdfImage(str(file), width=w * scale, height=h * scale)


def table_pdf(title: str, subtitle: str, header: Sequence[str], rows: Sequence[Sequence[Any]],
              widths: Sequence[float]) -> bytes:
    styles = getSampleStyleSheet()
    small = styles["BodyText"]
    small.fontSize, small.leading = 8.5, 10.5
    out = io.BytesIO()
    document = SimpleDocTemplate(out, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                                 topMargin=12 * mm, bottomMargin=12 * mm, title=title)
    total = landscape(A4)[0] - 24 * mm
    column_widths = [total * w / sum(widths) for w in widths]
    data = [[Paragraph(f"<b>{_text(h)}</b>", small) for h in header]]
    data += [[Paragraph(_text(v), small) for v in row] for row in rows]
    table = Table(data, colWidths=column_widths, repeatRows=1)
    table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#dddddd"))]))
    document.build([Paragraph(_text(title), styles["Title"]), Paragraph(_text(subtitle), small), Spacer(1, 4 * mm), table])
    return out.getvalue()


def defects_pdf(project: str, items: Sequence[dict[str, Any]]) -> bytes:
    """Je Mangel ein Block mit Angaben und den Fotos vorher/nachher."""
    styles = getSampleStyleSheet()
    out = io.BytesIO()
    document = SimpleDocTemplate(out, pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm,
                                 bottomMargin=15 * mm, title=f"Mängelliste {project}")
    story: list[Any] = [Paragraph(_text(f"Mängelliste – {project}"), styles["Title"]),
                        Paragraph(f"Stand {date.today():%d.%m.%Y} · {len(items)} Mängel", styles["BodyText"])]
    for number, item in enumerate(items, 1):
        facts = [f"{label}: {item[key]}" for key, label in
                 (("status", "Status"), ("place", "Ort"), ("assignee", "Zuständig"), ("due", "Termin")) if item[key]]
        block: list[Any] = [Spacer(1, 4 * mm), Paragraph(_text(f"{number}. {item['title']}"), styles["Heading3"]),
                            Paragraph(_text(" · ".join(facts)), styles["BodyText"])]
        if item["description"]:
            block.append(Paragraph(_text(item["description"]), styles["BodyText"]))
        block.append(Paragraph(_text(f"erfasst von {item['created_by']} am {item['created']}"), styles["Italic"]))
        head, rest = block, []
        for phase, label in (("vorher", "Vorher"), ("nachher", "Nachher")):
            files = item["photos"].get(phase, [])
            if not files:
                continue
            pictures = [_picture(f, 55 * mm, 45 * mm) for f in files]
            grid = [pictures[i:i + 3] + [""] * (3 - len(pictures[i:i + 3])) for i in range(0, len(pictures), 3)]
            table = Table(grid, colWidths=[60 * mm] * 3)
            table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP")]))
            rest += [Paragraph(f"<b>{label}</b>", styles["BodyText"]), table]
        story.append(KeepTogether(head))
        story += rest
    document.build(story)
    return out.getvalue()
