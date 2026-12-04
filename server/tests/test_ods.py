"""OpenDocument-Tabellen (.ods): die Probe-Datei wurde mit LibreOffice aus erfundenen Daten erzeugt."""
import json
import zipfile
from io import BytesIO
from pathlib import Path

import pytest

from core.io.ods_reader import OdsError, ods_to_workbook

PROBE = Path(__file__).resolve().parents[2] / "web" / "src" / "fixtures" / "probe.ods"
ODS_TYPE = "application/vnd.oasis.opendocument.spreadsheet"


def test_ods_values_formulas_text_and_colors():
    wb = ods_to_workbook(PROBE.read_bytes())
    assert wb.sheetnames == ["Kabel", "Zweites Blatt"]
    ws = wb["Kabel"]
    assert (ws["C2"].value, ws["C3"].value, ws["F2"].value) == (20, 12.5, 32.5)  # Formel: gespeichertes Ergebnis
    assert (ws["D2"].value, ws["D2"].data_type) == ("=E05+SC15", "s")  # Anlagenkennzeichen bleibt Text
    assert ws["E2"].value.strftime("%d.%m.%Y") == "04.03.2026"
    assert ws["G2"].value == "zwei  Leerzeichen\nzweite Zeile"
    assert ws["A2"].fill.fgColor.rgb == "FFFFFF00" and ws["B3"].font.color.rgb == "FFFF0000"
    assert ws["A5"].value == "W-3"


def _ods(table_xml: str) -> bytes:
    out = BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("mimetype", ODS_TYPE)
        archive.writestr("content.xml", (
            '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
            'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>'
            f'<table:table table:name="A">{table_xml}</table:table></office:spreadsheet></office:body></office:document-content>'))
    return out.getvalue()


def test_ods_repeated_empty_rows_are_cheap_and_huge_filled_ones_refused():
    cell = '<table:table-cell office:value-type="string"><text:p>x</text:p></table:table-cell>'
    empty = '<table:table-row table:number-rows-repeated="1048500"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>'
    ws = ods_to_workbook(_ods(f"<table:table-row>{cell}</table:table-row>{empty}"))["A"]
    assert (ws.max_row, ws.max_column) == (1, 1)
    wide = cell.replace("<table:table-cell ", '<table:table-cell table:number-columns-repeated="1000" ')
    with pytest.raises(OdsError):
        ods_to_workbook(_ods(f'<table:table-row table:number-rows-repeated="100000">{wide}</table:table-row>'))
    with pytest.raises(OdsError):
        ods_to_workbook(b"kein zip")


def test_ods_upload_import_and_excel_tools(admin):
    client = admin
    pid = client.post("/api/projects", json={"name": "ODS"}).json()["id"]
    content = PROBE.read_bytes()
    assert client.post(f"/api/projects/{pid}/files", files={"file": ("Liste.ods", content, ODS_TYPE)}).status_code == 201
    assert client.get(f"/api/projects/{pid}/files/Liste.ods/sheets").json()["sheets"] == ["Kabel", "Zweites Blatt"]
    ds = client.post(f"/api/projects/{pid}/datasets", json={"file": "Liste.ods", "mode": "first", "sheet": ""})
    assert ds.status_code == 201, ds.text
    assert client.get(f"/api/projects/{pid}/files/Liste.ods").content == content  # Original bleibt unverändert

    cfg = {"source_sheet": "", "target_sheet": "", "source_header": 1, "target_header": 1,
           "source_key": "Kabel", "target_key": "Kabel", "pairs": [{"source": "Querschnitt", "target": "Querschnitt"}]}
    files = {"source": ("q.ods", content, ODS_TYPE), "target": ("z.ods", content, ODS_TYPE)}
    refused = client.post("/api/exceltools/transfer", files=files, data={"config": json.dumps(cfg)})
    assert refused.status_code >= 400 and "Formeln" in refused.text  # .ods nicht als Zieldatei
    xlsx = BytesIO()
    ods_to_workbook(content).save(xlsx)
    mixed = {"source": ("q.ods", content, ODS_TYPE), "target": ("z.xlsx", xlsx.getvalue(), "application/octet-stream")}
    preview = client.post("/api/exceltools/transfer", files=mixed, data={"config": json.dumps(cfg)})
    assert preview.status_code == 200, preview.text  # .ods als Quelle, .xlsx als Ziel
    inspected = client.post("/api/exceltools/inspect", files={"file": ("q.ods", content, ODS_TYPE)}, data={"header_row": "1"})
    assert [s["name"] for s in inspected.json()["sheets"]] == ["Kabel", "Zweites Blatt"]
