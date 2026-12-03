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
