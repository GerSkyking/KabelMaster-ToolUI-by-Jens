import pandas as pd

from wtserver import tools


def test_generated_columns_use_dragged_width():
    frame = pd.DataFrame({"Ziel": ["+01 Res"]})
    config = {"batch": {"result_column_enabled": True, "result_column_name": "Ergebnis"},
              "generated_widths": {"Ergebnis": 220, "Schrank": 55}}
    batch = tools.batch_payload(frame, config, None, "liste.xlsx", "Res")
    assert {c.name: c.width_px for c in batch.columns}["Ergebnis"] == 220
    cabinet = tools.cabinet_payload(frame, config, None, "liste.xlsx", "01", [0])
    assert {c.name: c.width_px for c in cabinet.columns}["Schrank"] == 55


def test_generated_width_ignores_nonsense():
    assert tools.generated_width({"generated_widths": {"Ergebnis": "breit"}}, "Ergebnis", 140) == 140


def test_result_column_follows_stored_order():
    frame = pd.DataFrame({"Nr": ["W1"], "Ziel": ["+01 Res"]})
    cols = [{"name": "Nr", "search_enabled": False, "output_enabled": True, "output_order": 0},
            {"name": "Ziel", "search_enabled": True, "output_enabled": True, "output_order": 2}]
    names = lambda batch: [c.name for c in tools.batch_payload(frame, {"columns": cols, "batch": batch}, None, "l.xlsx", "Res").columns]
    assert names({"result_column_enabled": True}) == ["Nr", "Ziel", "Ergebnis"]
    assert names({"result_column_enabled": True, "result_column_order": 1}) == ["Nr", "Ergebnis", "Ziel"]
