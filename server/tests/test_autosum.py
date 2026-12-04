"""Farbmarkierung: leere Zusatzspalten und Autosumme (Gezogene Länge = |Von - Bis| nur in Excel)."""
from pathlib import Path

import pandas as pd
from openpyxl import load_workbook

from core.export.xlsx_exporter import XlsxExporter
from core.models.color_models import ColorColumn
from wtserver import tools

CONFIG = {
    "columns": [
        {"name": "Kabel", "search_enabled": True, "output_enabled": True, "output_order": 0, "width_px": 80},
        {"name": "Typ", "search_enabled": True, "output_enabled": True, "output_order": 1, "width_px": 80},
    ],
    "colors": [{"id": 1, "name": "Gelb", "color_hex": "#FFFF00", "alpha": 30, "column_id": 9}],
    "color_search_terms": [{"term": "NYM", "enabled": True, "color_id": 1}],
    "color_min_matches": 2,
    "color_columns": [
        {"id": 4, "name": "Notiz", "width_px": 100, "kind": "empty"},
        {"id": 5, "name": "Gezogene Länge", "width_px": 110, "kind": "len", "group": 1},
        {"id": 6, "name": "Von", "width_px": 70, "kind": "from", "group": 1},
        {"id": 7, "name": "Bis", "width_px": 70, "kind": "to", "group": 1},
        {"id": 9, "name": "Farbe", "width_px": 90},
    ],
}


def test_column_kind_round_trip():
    col = ColorColumn.from_dict({"id": 5, "name": "Gezogene Länge", "kind": "len", "group": 1})
    assert col.to_dict() == {"id": 5, "name": "Gezogene Länge", "width_px": 100, "kind": "len", "group": 1}
    assert ColorColumn.from_dict({"id": 1, "name": "Alt"}).to_dict() == {"id": 1, "name": "Alt", "width_px": 100}


def test_autosum_empty_in_payload_formula_in_excel(tmp_path: Path):
    frame = pd.DataFrame({"Kabel": ["W1", "W2"], "Typ": ["NYM", "LiYCY"]})
    payload = tools.highlight_payload(frame, CONFIG, None, "liste.xlsx")
    assert [c.name for c in payload.columns] == ["Kabel", "Typ", "Notiz", "Gezogene Länge", "Von", "Bis", "Farbe"]
    assert payload.rows[0].values == ["W1", "NYM", "", "", "", "", "Gelb"]
    assert payload.columns[3].abs_diff == (4, 5)

    target = tmp_path / "out.xlsx"
    XlsxExporter().export(payload, target)
    sheet = load_workbook(target).active
    assert sheet["D2"].value == '=IF(OR(E2="",F2=""),"",ABS(E2-F2))'
    assert sheet["D3"].value == '=IF(OR(E3="",F3=""),"",ABS(E3-F3))'
    assert sheet["E2"].value in (None, "")


def test_output_settings_survive_round_trip():
    from core.models.color_models import ColorColumn
    cc = ColorColumn.from_dict({"id": 3, "name": "Von", "kind": "from", "group": 1, "output_enabled": False, "output_order": 2})
    data = cc.to_dict()
    assert data["output_enabled"] is False and data["output_order"] == 2
    assert ColorColumn.from_dict(data) == cc
    assert "output_enabled" not in ColorColumn.from_dict({"id": 1, "name": "x"}).to_dict()
