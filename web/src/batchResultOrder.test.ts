import { describe, expect, it } from "vitest";
import { batchPayload } from "./localTools";

const rows = [{ id: 1, data: { Nr: "W1", Ziel: "+01 Res" } }];
const columns = [
  { name: "Nr", search_enabled: false, output_enabled: true, output_order: 0, width_px: 100 },
  { name: "Ziel", search_enabled: true, output_enabled: true, output_order: 1, width_px: 100 },
];
const names = (batch: object) => batchPayload(rows, { columns, batch }, undefined, "liste.xlsx", "Res").columns.map((c) => c.name);

describe("Ergebnis-Spalte der Stapelsuche", () => {
  it("steht ohne Position hinten", () => {
    expect(names({ result_column_enabled: true })).toEqual(["Nr", "Ziel", "Ergebnis"]);
  });
  it("folgt der Position aus der Spaltentabelle", () => {
    expect(names({ result_column_enabled: true, result_column_order: 0.5 })).toEqual(["Nr", "Ergebnis", "Ziel"]);
  });
  it("fehlt, wenn die Ausgabe aus ist", () => {
    expect(names({ result_column_enabled: false, result_column_order: 0 })).toEqual(["Nr", "Ziel"]);
  });
});
