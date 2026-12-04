import { describe, expect, it } from "vitest";
import { payloadToSheet } from "./exportFiles";
import { highlightPayload } from "./highlight";
import { buildXlsx } from "./xlsx";

const rows = [
  { id: 1, idx: 0, data: { Kabel: "W1", Typ: "NYM" } },
  { id: 2, idx: 1, data: { Kabel: "W2", Typ: "LiYCY" } },
] as never[];

const config = {
  columns: [
    { name: "Kabel", search_enabled: true, output_enabled: true, output_order: 0, width_px: 80 },
    { name: "Typ", search_enabled: true, output_enabled: true, output_order: 1, width_px: 80 },
  ],
  colors: [{ id: 1, name: "Gelb", color_hex: "#FFFF00", alpha: 30, column_id: 9 }],
  color_search_terms: [{ term: "NYM", enabled: true, color_id: 1 }],
  color_min_matches: 2,
  color_columns: [
    { id: 4, name: "Notiz", width_px: 100, kind: "empty" },
    { id: 5, name: "Gezogene Länge", width_px: 110, kind: "len", group: 1 },
    { id: 6, name: "Von", width_px: 70, kind: "from", group: 1 },
    { id: 7, name: "Bis", width_px: 70, kind: "to", group: 1 },
    { id: 9, name: "Farbe", width_px: 90 }, // alte Vorlage: Farbname
  ],
};

describe("Zusatzspalten der Farbmarkierung", () => {
  const p = highlightPayload(rows, config, undefined, "liste.xlsx")!;

  it("hängt leere Spalten und die Autosumme hinter die Daten", () => {
    expect(p.columns.map((c) => c.name)).toEqual(["Kabel", "Typ", "Notiz", "Gezogene Länge", "Von", "Bis", "Farbe"]);
    expect(p.rows[0].values).toEqual(["W1", "NYM", "", "", "", "", "Gelb"]); // Vorschau/PDF: leer; alte Farbspalte bleibt
    expect(p.columns[3].absDiff).toEqual([4, 5]);
    expect(p.columns.filter((c) => c.absDiff)).toHaveLength(1);
  });

  it("schreibt in Excel =ABS(Von-Bis) je Zeile", () => {
    const xml = new TextDecoder().decode(buildXlsx([payloadToSheet("Export", p)]));
    expect(xml).toContain('<f>IF(OR(E2="",F2=""),"",ABS(E2-F2))</f>');
    expect(xml).toContain('<f>IF(OR(E3="",F3=""),"",ABS(E3-F3))</f>');
    expect(xml).toContain('fullCalcOnLoad="1"');
  });

  it("lässt die Formel weg, wenn Von oder Bis nicht ausgegeben wird", () => {
    const off = { ...config, color_columns: config.color_columns.map((c) => (c.id === 7 ? { ...c, output_enabled: false } : c)) };
    expect(highlightPayload(rows, off, undefined, "liste.xlsx")!.columns.some((c) => c.absDiff)).toBe(false);
  });
});
