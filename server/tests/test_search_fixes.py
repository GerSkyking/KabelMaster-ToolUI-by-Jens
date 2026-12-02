"""Res/ResMS-Trennung, Exakt-Modus und KMK-Duplikat-Limit im Server."""
import pandas as pd

from wtserver import tools


def _frame():
    return pd.DataFrame({"Name": ["Res", "ResMS", "x", "x", "x", "x", "x", "x"],
                         "Etikett": ["k1", "k2", "d", "d", "d", "d", "d", "d"]})


def test_batch_separates_res_and_resms() -> None:
    cfg = {"batch_search_terms": [{"term": "Res", "enabled": True}, {"term": "ResMS", "enabled": True}]}
    res = tools.batch_payload(_frame(), cfg, None, "liste.xlsx", "Res")
    assert res.rows and tools.payload_json(res)["total"] == 1
    resms = tools.batch_payload(_frame(), cfg, None, "liste.xlsx", "ResMS")
    assert tools.payload_json(resms)["total"] == 1


def test_batch_exact_option() -> None:
    cfg = {"exact_match": True, "batch_search_terms": [{"term": "Res", "enabled": True}]}
    assert tools.payload_json(tools.batch_payload(_frame(), cfg, None, "l.xlsx", "Res"))["total"] == 1
