"""Export als .ods: Werte, Formeln, Farben, Verbund und Breiten kommen an und lassen sich wieder einlesen."""
from datetime import datetime
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

from core.io.ods_reader import ods_to_workbook
from wtserver import ods_writer


def _xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Kabel"
    ws.append(["Kabel", "Länge", "Rest", "Datum", "Text"])
    ws.append(["W-1", 20, 7.5, datetime(2026, 3, 4), "zwei  Leerzeichen\nzweite <Zeile> & mehr"])
    ws["F2"] = '=IF(OR(B2="",C2=""),"",ABS(B2-C2))'
    ws["A2"].fill = PatternFill("solid", fgColor="FFFFFF00")
    ws["B2"].font = Font(bold=True, color="FFFF0000")
    ws.column_dimensions["E"].width = 40
    ws["A3"] = "Verbund"
    ws.merge_cells("A3:C3")
    wb.create_sheet("Zwei")["A1"] = "='Kabel'!B2"
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def test_formula_translation():
    assert ods_writer.formula('=IF(OR(A2="",B2=""),"",ABS(A2-B2))') == 'of:=IF(OR([.A2]="";[.B2]="");"";ABS([.A2]-[.B2]))'
    assert ods_writer.formula("=SUM(A1:B3)+'Blatt 2'!$C$4") == "of:=SUM([.A1:.B3])+[$'Blatt 2'.$C$4]"


def test_roundtrip():
    book = ods_to_workbook(ods_writer.convert(_xlsx()))
    ws = book["Kabel"]
    assert (ws["A2"].value, ws["B2"].value, ws["C2"].value) == ("W-1", 20, 7.5)
    assert ws["D2"].value.strftime("%d.%m.%Y") == "04.03.2026"
    assert ws["E2"].value == "zwei  Leerzeichen\nzweite <Zeile> & mehr"
    assert ws["A2"].fill.fgColor.rgb == "FFFFFF00" and ws["B2"].font.color.rgb == "FFFF0000"
    assert book.sheetnames == ["Kabel", "Zwei"]


def test_endpoint(admin):
    ok = admin.post("/api/exceltools/to-ods", files={"file": ("Liste.xlsx", _xlsx())})
    assert ok.status_code == 200 and ok.content[30:38] == b"mimetype" and "Liste.ods" in ok.headers["content-disposition"]
    assert admin.post("/api/exceltools/to-ods", files={"file": ("x.xlsx", b"kein zip")}).status_code == 422
