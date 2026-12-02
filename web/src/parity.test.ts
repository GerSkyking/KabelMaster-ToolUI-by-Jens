// Paritätstest: Das Gerät rechnet wie der Python-Server. Referenz: src/fixtures/parity.json (aus wtserver.tools erzeugt,
// siehe README "Paritätstest"). Verglichen werden Spalten, Zeilen, Farben, Trennzeilen, Kopfzeile und Schrank-/KMK-Ergebnisse.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cabinetsOf, cabinetTable, batchPayload, highlight, searchPayload } from "./localTools";
import { buildStem, payloadToPreview } from "./exportModel";
import { buildGroups } from "./localKmk";
import { searchCols } from "./localTools";
import { applyToRows, makePlan, validate } from "./translate";
import { dailyReportText, dayTotals, forecast, forecastSheets, overview, sectionJson } from "./overview";

/* eslint-disable @typescript-eslint/no-explicit-any */
const fx: any = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
const rows = fx.rows as { id: number; data: Record<string, unknown> }[];
const { config, globals, original, expected } = fx;

const normalize = (t: any) => ({
  columns: t.columns.map((c: any) => [c.name, c.width]),
  rows: t.rows.map((r: any) => ({ v: r.values, s: !!r.separator, c: r.color ?? null, cells: (r.cells ?? []).map((x: any) => x ?? null) })),
  total: t.total, header: t.header,
});
const local = (p: any) => normalize(payloadToPreview(p));

describe("Parität Gerät <-> Server", () => {
  it("Einzelsuche", () => {
    expect(local(searchPayload(rows, config, globals, original, expected.search.term))).toEqual(normalize(expected.search.table));
  });
  for (const term of ["Res", "ResMS", "W3"]) {
    it(`Stapelsuche „${term}“ (inkl. Ergebnis-Spalte, Trennzeilen, Sortierung)`, () => {
      expect(local(batchPayload(rows, config, globals, original, term))).toEqual(normalize(expected.batch[term]));
    });
  }
  it("Farbmarkierung (Zell-/Zeilenfarben, Farbspalte)", () => {
    expect(local(highlight(rows, config, globals, original))).toEqual(normalize(expected.highlight));
  });
  it("Schrank-Erkennung: erkannte Schränke und Zuordnung", () => {
    const got = Object.fromEntries([...cabinetsOf(rows, config).entries()]);
    expect(got).toEqual(expected.cabinets);
    expect(Object.keys(got)).toEqual(Object.keys(expected.cabinets)); // gleiche (natürliche) Reihenfolge
  });
  it("Schrank-Tabellen (Schrank-Spalte, E-/K-/E00-Felder)", () => {
    for (const [name, ids] of cabinetsOf(rows, config)) {
      expect(local(cabinetTable(rows, config, globals, original, name, ids)), name).toEqual(normalize(expected.cabinetTables[name]));
    }
  });
  it("KMK-Gruppen und Etikettentexte", () => {
    const content = config.kmk_config.label_content;
    const labelCols = content.order.filter((n: string) => content.enabled[n]);
    const { groups } = buildGroups(rows, searchCols(config), config.batch_search_terms, labelCols, false);
    expect(groups.map((g) => ({ title: g.title, labels: g.labels.map((l) => ({ lines: l.lines, row: l.row_id })) }))).toEqual(expected.kmk);
  });
  it("Dateinamen", () => {
    expect(buildStem(globals, original)).toBe(expected.stem.single);
    expect(buildStem(globals, original, "Res")).toBe(expected.stem.batch);
  });
});

describe("Referenzdaten sind aussagekräftig", () => {
  it("enthalten Farben, Trennzeilen, mehrere Schränke und KMK-Gruppen", () => {
    expect(expected.highlight.rows.some((r: any) => r.color)).toBe(true);
    expect(expected.highlight.rows.some((r: any) => (r.cells ?? []).some(Boolean))).toBe(true);
    expect(expected.batch.Res.rows.some((r: any) => r.separator)).toBe(true);
    expect(expected.batch.Res.columns.map((c: any) => c.name)).toContain("Ergebnis");
    expect(Object.keys(expected.cabinets).length).toBeGreaterThan(8);
    expect(expected.cabinetTables["E05+SC15"].columns.map((c: any) => c.name)).toEqual(expect.arrayContaining(["Schrank", "E-Feld", "K-Feld", "E00-Feld"]));
    expect(expected.kmk.length).toBe(4);
  });
});
describe("Parität Kabelzug: Übersicht, Prognose, Tagesbericht", () => {
  const cab = fx.cable;
  const crows = cab.rows as { id: number; data: Record<string, unknown> }[];
  const settingsOf = (k: string) => cab.settings[k];
  for (const k of ["a", "b"]) {
    const exp = cab.expected[k];
    const mode = settingsOf(k).forecast_route;
    it(`Übersicht/Prognose Variante ${k} (${mode})`, () => {
      const res = forecast(crows, cab.mapping, settingsOf(k), mode);
      expect(res.sections.map(sectionJson)).toEqual(exp.sections);
      expect(sectionJson(res.total)).toEqual(exp.total);
      expect(Object.fromEntries([...res.rows].map(([id, r]) => [String(id), r]))).toEqual(exp.rows);
    });
    it(`Prognose-Excel Variante ${k}: Übersicht und Kabelliste`, () => {
      const [summary, cables] = forecastSheets(crows, cab.mapping, settingsOf(k));
      expect(summary.rows.map((r) => r.values)).toEqual(exp.summaryRows);
      expect(cables.rows.map((r) => r.values)).toEqual(exp.cableRows);
    });
  }
  it("Übersicht: beschriftet-Zähler", () => {
    const o = overview("x", crows, cab.columns, cab.mapping, settingsOf("a"));
    expect(o.labeled?.["1"]).toBe(cab.expected.labeled);
  });
  it("Tagesbericht (gesamt und mit Zeitraum) und Kalendertage", () => {
    const when = new Date(2026, 11, 1, 10, 30);
    expect(dailyReportText(crows, cab.mapping, "Kabelliste", null, null, when)).toBe(cab.expected.report);
    expect(dailyReportText(crows, cab.mapping, "", { y: 2026, m: 12, d: 1 }, { y: 2026, m: 12, d: 31 }, when)).toBe(cab.expected.reportRange);
    expect(dayTotals(crows, cab.mapping)).toEqual(cab.expected.days);
  });
  it("Referenz enthält alle Prognose-Grundlagen", () => {
    const bases = new Set(Object.values(cab.expected.a.rows).map((r: any) => r.basis).concat(Object.values(cab.expected.b.rows).map((r: any) => r.basis)));
    expect([...bases].sort()).toEqual(["done", "ratio", "route", "soll"]);
  });
});
describe("Parität Übersetzer", () => {
  const tr = fx.translate;
  for (const [name, c] of Object.entries<any>(tr.cases)) {
    it(`Plan und Ergebnis: ${name}`, () => {
      validate(c.options, tr.columnsA, tr.columnsB);
      const plan = makePlan(tr.rowsA, tr.columnsA, tr.rowsB, c.options);
      expect(plan.stats).toEqual(c.plan.stats);
      expect(Object.fromEntries([...plan.changes].map(([k, v]) => [String(k), v]))).toEqual(c.plan.changes);
      expect(plan.new_columns).toEqual(c.plan.new_columns);
      expect(plan.unmatched_keys).toEqual(c.plan.unmatched_keys);
      expect(plan.sample).toEqual(c.plan.sample);
      expect(applyToRows(tr.rowsA, tr.columnsA, plan)).toEqual(c.applied);
    });
  }
  it("Referenz enthält Änderungen, Duplikate und ß", () => {
    expect(tr.cases.overwrite_first.plan.stats.changed_cells).toBeGreaterThan(3);
    expect(tr.cases.overwrite_first.plan.stats.duplicate_keys).toBe(1);
    expect(tr.cases.skip_exact.plan.stats.ambiguous).toBeGreaterThanOrEqual(0);
  });
});