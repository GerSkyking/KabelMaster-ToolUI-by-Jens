import { describe, expect, it } from "vitest";
import { cabinetPayload } from "./cabinet";
import { batchPayload } from "./localTools";

const rows = [{ id: 1, data: { Ziel: "+01 Res" } }];
const config = {
  columns: [{ name: "Ziel", search_enabled: true, output_enabled: true, output_order: 0, width_px: 100 }],
  batch: { result_column_enabled: true, result_column_name: "Ergebnis" },
};
const widths = (p: { columns: { name: string; width: number }[] }) => Object.fromEntries(p.columns.map((c) => [c.name, c.width]));

describe("Breite erzeugter Spalten", () => {
  it("nutzt ohne Angabe den Standard", () => {
    expect(widths(batchPayload(rows, config, undefined, "liste.xlsx", "Res")).Ergebnis).toBe(140);
  });
  it("übernimmt die in der Vorschau gezogene Breite", () => {
    const set = { ...config, generated_widths: { Ergebnis: 220, Schrank: 55 } };
    expect(widths(batchPayload(rows, set, undefined, "liste.xlsx", "Res")).Ergebnis).toBe(220);
    expect(widths(cabinetPayload(rows, set, undefined, "liste.xlsx", "01", [1], ["Ziel"])).Schrank).toBe(55);
  });
});
