import { describe, expect, it } from "vitest";
import { batchPreview, buildTable, cellMatches, longerTermsContaining, searchPreview, tableToCsv, type Row } from "./localEngine";

const rows: Row[] = [
  { id: 1, data: { Name: "Res", Ziel: "A" } },
  { id: 2, data: { Name: "ResMS", Ziel: "B" } },
  { id: 3, data: { Name: "Res ResMS", Ziel: "C" } },
  { id: 4, data: { Name: "x", Ziel: "D" } },
];
const cfg = (extra: Record<string, unknown> = {}) => ({
  columns: [
    { name: "Name", search_enabled: true, output_enabled: true, output_order: 0, width_px: 100 },
    { name: "Ziel", search_enabled: false, output_enabled: true, output_order: 1, width_px: 100 },
  ],
  sort: { column: null, ascending: true },
  batch: { result_column_enabled: true, result_column_name: "Ergebnis", separator: "*" },
  batch_search_terms: [{ term: "Res", enabled: true }, { term: "ResMS", enabled: true }],
  ...extra,
});

describe("cellMatches", () => {
  it("zählt ResMS nicht bei Res, wenn der längere Begriff ausgeschlossen ist", () => {
    expect(cellMatches("ResMS", "Res")).toBe(true);
    expect(cellMatches("ResMS", "Res", { exclude: ["ResMS"] })).toBe(false);
    expect(cellMatches("Res ResMS", "Res", { exclude: ["ResMS"] })).toBe(true);
  });
  it("exakt vergleicht die ganze Zelle ohne Randleerzeichen und Groß/Klein", () => {
    expect(cellMatches(" res ", "Res", { exact: true })).toBe(true);
    expect(cellMatches("ResMS", "Res", { exact: true })).toBe(false);
  });
  it("findet längere Begriffe", () => {
    expect(longerTermsContaining("Res", ["Res", "ResMS", "Abc"])).toEqual(["ResMS"]);
  });
});

describe("batchPreview", () => {
  it("trennt Res und ResMS und zählt je Begriff", () => {
    const r = batchPreview(rows, cfg(), "Res");
    expect(Object.fromEntries(r.terms.map((t) => [t.term, t.count]))).toEqual({ Res: 2, ResMS: 2 });
    expect(r.table?.rows.map((x) => x.values[0])).toEqual(["Res", "Res ResMS"]);
    expect(r.table?.rows[1].values[2]).toBe("Res ResMS"); // Ergebnis-Spalte
  });
  it("Exakt-Modus: nur ganze Zellen", () => {
    const r = batchPreview(rows, cfg({ exact_match: true }), "Res");
    expect(r.terms.find((t) => t.term === "Res")?.count).toBe(1);
  });
});

describe("searchPreview und CSV", () => {
  it("braucht mindestens 3 Zeichen", () => {
    expect(searchPreview(rows, cfg(), "Re")).toBeNull();
    expect(searchPreview(rows, cfg(), "Res")?.total).toBe(3);
  });
  it("CSV hat BOM, Semikolon und maskiert Anführungszeichen", () => {
    const t = buildTable([{ id: 9, data: { Name: 'a"b;c', Ziel: "z" } }], cfg(), "h");
    const csv = tableToCsv(t);
    expect(csv.startsWith("﻿Name;Ziel")).toBe(true);
    expect(csv).toContain('"a""b;c";z');
  });
});
