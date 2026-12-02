"""Referenzdaten für den Paritätstest: rechnet mit dem Python-Server (wtserver.tools) und legt Eingabe + Ergebnis ab.\n\nAufruf aus dem Projektordner:  python server/tools/make_parity_fixture.py .\nSchreibt web/src/fixtures/parity.json; danach in web/ `npm test` ausführen."""
import json, os, sys
os.environ.update(DATABASE_URL="sqlite:///:memory:", DATA_DIR=os.environ.get("TEMP", "."), SECRET_KEY="x"*40, LOG_TO_FILE="false")
root = sys.argv[1]; sys.path[:0] = [root, os.path.join(root, "server")]
from wtserver import tools

COLS = ["Kabel", "Name", "Querschnitt", "Von", "Bis", "Länge"]
ROWS = [
 (1, {"Kabel": "W10", "Name": "Res", "Querschnitt": "3x1,5", "Von": "=E05+SC15-X130", "Bis": "=E05+SC16-X1", "Länge": 10}),
 (2, {"Kabel": "W2", "Name": "ResMS", "Querschnitt": "3x1,5", "Von": "=E05+SC15-X131", "Bis": "-SC17", "Länge": 12.5}),
 (3, {"Kabel": "W1", "Name": "Res ResMS", "Querschnitt": "5x2,5", "Von": "E00+SC3", "Bis": "=J02+SC15-K1", "Länge": None}),
 (4, {"Kabel": "W11", "Name": "x", "Querschnitt": "5x2,5", "Von": None, "Bis": "+AB4", "Länge": 7}),
 (5, {"Kabel": "W3", "Name": "Res", "Querschnitt": "3x1,5", "Von": "=E05+SC2-X5", "Bis": "=E05+SC2-X6", "Länge": 9}),
 (6, {"Kabel": "W3", "Name": "Res", "Querschnitt": "3x1,5", "Von": "=E05+SC2-X5", "Bis": "=E05+SC2-X6", "Länge": 9}),
 (7, {"Kabel": "W9", "Name": "Rés ä&<", "Querschnitt": "5x2,5", "Von": "'=Text", "Bis": "=H01+K10-A1", "Länge": 3}),
]
def col(i, n, **k): return {"name": n, "search_enabled": k.get("s", True), "output_enabled": k.get("o", True), "output_order": i, "width_px": 120}
config = {
 "columns": [col(0,"Kabel"), col(1,"Name"), col(2,"Querschnitt"), col(3,"Von"), col(4,"Bis"), col(5,"Länge", s=False)],
 "sort": {"column": "Querschnitt", "ascending": False},
 "separator": {"enabled": True, "column": "Querschnitt", "height_px": 10},
 "display": {"font_size": 10, "alternate_row_colors": True, "landscape": False, "row_height_px": 20, "header_font_size": 10, "header_row_height_px": 20, "word_wrap": True, "min_font_size": 5},
 "exact_match": False,
 "batch_search_terms": [{"term": "Res", "enabled": True}, {"term": "ResMS", "enabled": True}, {"term": "W3", "enabled": True}],
 "batch": {"result_column_enabled": True, "result_column_name": "Ergebnis", "separator": "*"},
 "colors": [{"id":1,"name":"Gelb","color_hex":"#FFFF00","alpha":30,"column_id":1},{"id":2,"name":"Rot","color_hex":"#FF0000","alpha":50,"column_id":None},{"id":3,"name":"Grün","color_hex":"#00FF00","alpha":25,"column_id":1}],
 "color_columns": [{"id":1,"name":"Farbe","width_px":100}],
 "color_search_terms": [{"term":"Res","enabled":True,"color_id":1},{"term":"ResMS","enabled":True,"color_id":2},{"term":"SC15","enabled":True,"color_id":3},{"term":"E05","enabled":True,"color_id":3}],
 "color_min_matches": 2,
 "kmk_config": {"kmk_type":{"name":"KMK-2","height_mm":8,"width_mm":29},"font_size_pt":6,"frame_enabled":True,"frame_width_pt":0.5,"frame_color":"#000000","frame_padding_pt":2,"header_mode":"first_field","seamless":True,"include_reste":True,"auto_shrink":True,"min_font_size_pt":3,"label_content":{"order":["Kabel","Name"],"enabled":{"Kabel":True,"Name":True}}},
 "cabinet_config": {"formats":[{"pattern":"+XX","enabled":True,"with_field":False},{"pattern":"xx+XX","enabled":True,"with_field":True},{"pattern":"xx-XX","enabled":False,"with_field":True},{"pattern":"-XX","enabled":True,"with_field":False}],"cabinet_column":True,"fields":{"E":True,"J":False,"H":False},"custom_fields":"K, E00"},
}
globals_in = {"date":{"value":"2026-12-01","enabled":True},"creator":{"value":"Jens","enabled":True},"company":{"value":"UW","enabled":True},"project":{"value":"Proj","enabled":False},"location":{"value":"Musterstadt","enabled":True}}
original = "Kabelliste"
frame = tools.make_frame(COLS, [(i, d) for i, d in ROWS])
pj = tools.payload_json
out = {"columns": COLS, "rows": [{"id": i, "data": d} for i, d in ROWS], "config": config, "globals": globals_in, "original": original, "expected": {}}
e = out["expected"]
e["search"] = {"term": "Res", "table": pj(tools.search_payload(frame, config, globals_in, original, "Res", 3))}
e["batch"] = {t: pj(tools.batch_payload(frame, config, globals_in, original, t)) for t in ("Res", "ResMS", "W3")}
e["highlight"] = pj(tools.highlight_payload(frame, config, globals_in, original))
_, _, _, detected = tools.cabinet_setup(frame, config)
e["cabinets"] = {n: [int(i) for i in ix] for n, ix in detected.items()}
e["cabinetTables"] = {n: pj(tools.cabinet_payload(frame, config, globals_in, original, n, ix)) for n, ix in detected.items()}
groups, kcfg, _ = tools.kmk_groups(frame, config)
e["kmk"] = [{"title": g.title, "labels": [{"lines": l.lines, "row": l.source_index} for l in g.labels]} for g in groups]
e["kmkDup"] = list(getattr(tools.kmk_groups, "duplicate_warnings", []))
e["stem"] = {"single": tools._stem(__import__("core.models.global_fields", fromlist=["GlobalSettings"]).GlobalSettings.from_dict(globals_in), original),
             "batch": tools._stem(__import__("core.models.global_fields", fromlist=["GlobalSettings"]).GlobalSettings.from_dict(globals_in), original, "Res")}
# ---- Kabelzug: Übersicht, Prognose, Tagesbericht ----
from datetime import date, datetime
from core.cable.forecast import forecast as py_forecast
from core.cable.report import daily_report_text, day_totals
from wtserver.routers import overview as ov

CCOLS = ["Kabel", "Querschnitt", "Soll", "Von", "Bis", "Gezogen", "Datum", "Ziel1", "Ziel2", "beschriftet Ziel 1"]
CROWS = [
 (1, ["W1", "3x1,5", 100, 0, 98, 98, "01.12.26", "=E05+SC15-X130", "=E05+SC20-X1", "10.12.26"]),
 (2, ["W2", "3x1,5", 100, None, None, None, None, "=E05+SC15-X131:2", "=E05+SC20-X7", ""]),
 (3, ["W3", "3x1,5", 90, 5, 100, 95, "2026-11-30", "=E05+SC20-X2", "=E05+SC15-X5", ""]),
 (4, ["W4", "3x1,5", 80, None, None, None, None, "=E05+SC99-X1", "=E05+SC15-X1", ""]),
 (5, ["W5", "5x2,5", 50, 10, 70, 60, "01.12.26", "+SC1-X1", "+SC2-X1", ""]),
 (6, ["W6", "5x2,5", 55, None, None, None, None, "+SC1-X9", "+SC2-X3", ""]),
 (7, ["W7", "5x2,5", 1.5, None, None, None, None, "+SC1-X9", "+SC2-X3", ""]),
 (8, ["W10", "5x2,5", 0, None, None, None, None, None, None, ""]),
 (9, ["W20", "", 40, None, None, 41.5, "kein Datum", None, "SC5", ""]),
 (10, ["W21", "10", 30, None, None, None, None, "SC5", None, ""]),
 (11, ["W3", "3x1,5", 20, None, None, "12,5 m", "31.12.25", "x", "y", "x"]),
]
cmap = {"cable_id": "Kabel", "cross_section": "Querschnitt", "target_length": "Soll", "start": "Von", "end": "Bis", "pulled_length": "Gezogen",
        "date": "Datum", "target1": "Ziel1", "target2": "Ziel2", "labeled1": "beschriftet Ziel 1"}
cframe = tools.make_frame(CCOLS, [(i, dict(zip(CCOLS, v))) for i, v in CROWS])
class _DS:  # minimaler Ersatz für das Dataset-Modell
    def __init__(self, st): self.settings = {"mapping": cmap, **st}; self.name = "Kabelzug"; self.columns = CCOLS
def _res(st, mode):
    return py_forecast(cframe, cmap, bool(st.get("ignore_short")), float(st.get("min_length") or 0), bool(st.get("ignore_no_target")), route_mode=mode)
cab = {"columns": CCOLS, "rows": [{"id": i, "data": dict(zip(CCOLS, v))} for i, v in CROWS], "mapping": cmap, "expected": {}}
for name, st in (("a", {"ignore_short": True, "min_length": 2, "ignore_no_target": True, "forecast_route": "cabinet"}),
                 ("b", {"ignore_short": False, "min_length": 0, "ignore_no_target": False, "forecast_route": "exact"})):
    mode = st["forecast_route"]; res = _res(st, mode)
    cab.setdefault("settings", {})[name] = st
    cab["expected"][name] = {
        "sections": [ov._section(s) for s in res.sections], "total": ov._section(res.total),
        "rows": {str(i): {"length": r.length, "basis": r.basis, "route": r.route} for i, r in res.rows.items()},
        "summaryRows": [ov._section_row(s, []) for s in res.sections] + [ov._section_row(res.total, [])],
        "cableRows": ov._cable_rows(_DS(st), cframe, res, []),
    }
cab["expected"]["report"] = daily_report_text(cframe, cmap, "Kabelliste", None, None, datetime(2026, 12, 1, 10, 30))
cab["expected"]["reportRange"] = daily_report_text(cframe, cmap, "", date(2026, 12, 1), date(2026, 12, 31), datetime(2026, 12, 1, 10, 30))
cab["expected"]["days"] = ov._days_out(day_totals(cframe, cmap))
cab["expected"]["labeled"] = int(cframe["beschriftet Ziel 1"].map(lambda v: v is not None and str(v).strip() != "").sum())
out["cable"] = cab
# ---- Übersetzer ----
from wtserver import translate as tr
TA_COLS = ["W-Nummer", "Name", "Länge", "Notiz"]
TA = [(1, {"W-Nummer": "W 10", "Name": "alt", "Länge": None, "Notiz": "behalten"}),
      (2, {"W-Nummer": "w-11", "Name": "", "Länge": 5, "Notiz": None}),
      (3, {"W-Nummer": "STRASSE.1", "Name": "x", "Länge": None, "Notiz": None}),
      (4, {"W-Nummer": None, "Name": "leer", "Länge": 1, "Notiz": None}),
      (5, {"W-Nummer": "W99", "Name": "kein", "Länge": 2, "Notiz": None}),
      (6, {"W-Nummer": "dup", "Name": None, "Länge": None, "Notiz": None}),
      (7, {"W-Nummer": "W12", "Name": "gleich", "Länge": 7, "Notiz": None})]
TB_COLS = ["Nr", "Bezeichnung", "Meter", "Bemerkung"]
TB = [{"Nr": "W10", "Bezeichnung": "Pumpe", "Meter": 12.5, "Bemerkung": "neu"},
      {"Nr": "W11", "Bezeichnung": "Lüfter", "Meter": None, "Bemerkung": ""},
      {"Nr": "straße.1", "Bezeichnung": "Sonder", "Meter": 3, "Bemerkung": "ß"},
      {"Nr": "dup", "Bezeichnung": "erste", "Meter": 1, "Bemerkung": "a"},
      {"Nr": "DUP", "Bezeichnung": "zweite", "Meter": 2, "Bemerkung": "b"},
      {"Nr": "W12", "Bezeichnung": "gleich", "Meter": 7, "Bemerkung": None}]
def plan_json(p):
    return {"stats": p.stats, "changes": {str(k): v for k, v in p.changes.items()}, "new_columns": p.new_columns, "sample": p.sample, "unmatched_keys": p.unmatched_keys}
tcases = {}
for name, o in {
  "overwrite_first": tr.Options("W-Nummer", "Nr", True, True, "first", [tr.Mapping("Bezeichnung", "Name", "overwrite"), tr.Mapping("Meter", "Länge", "overwrite"), tr.Mapping("Bemerkung", "Notiz", "overwrite")]),
  "empty_last": tr.Options("W-Nummer", "Nr", True, True, "last", [tr.Mapping("Bezeichnung", "Name", "empty"), tr.Mapping("Bemerkung", "Neue Spalte", "overwrite")]),
  "skip_exact": tr.Options("W-Nummer", "Nr", False, False, "skip", [tr.Mapping("Bezeichnung", "Name", "overwrite")]),
}.items():
    tr.validate(o, TA_COLS, TB_COLS)
    plan = tr.make_plan(TA, TA_COLS, TB, o)
    cols, rows = tr.apply_to_rows(TA, TA_COLS, plan)
    tcases[name] = {"options": {"key_a": o.key_a, "key_b": o.key_b, "ignore_case": o.ignore_case, "ignore_separators": o.ignore_separators, "duplicates": o.duplicates,
                    "mappings": [{"source": m.source, "target": m.target, "mode": m.mode} for m in o.mappings]},
                    "plan": plan_json(plan), "applied": {"columns": cols, "rows": rows}}
out["translate"] = {"columnsA": TA_COLS, "rowsA": [{"id": i, "data": d} for i, d in TA], "columnsB": TB_COLS, "rowsB": TB, "cases": tcases}
dest = os.path.join(root, "web", "src", "fixtures"); os.makedirs(dest, exist_ok=True)
json.dump(out, open(os.path.join(dest, "parity.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1, default=str)
print("cabinets:", list(detected)[:12], "| kmk groups:", [(g.title, len(g.labels)) for g in groups])
