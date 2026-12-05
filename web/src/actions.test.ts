import { describe, expect, it } from "vitest";
import { validAction } from "./actions";
import { tableToCsv } from "./localEngine";

describe("vorgemerkte Aktionen aus Sicherungsdateien", () => {
  it("lässt nur Kennungen zu, die den Pfad nicht verändern", () => {
    expect(validAction({ type: "mark_run", payload: { runId: 5 } })).toBe(true);
    expect(validAction({ type: "mark_run", payload: { runId: "../../admin/users?" } })).toBe(false);
    expect(validAction({ type: "undo_batch", payload: { datasetId: 1, batch: ".." } })).toBe(false);
    expect(validAction({ type: "unbekannt", payload: {} })).toBe(false);
  });
});

describe("CSV-Export", () => {
  it("entschärft Formeln, lässt Zahlen und Kennzeichen in Ruhe", () => {
    const csv = tableToCsv({ columns: [{ name: "a" }], rows: [{ values: ["=1+1"] }, { values: ["-12,5"] }, { values: ["-X1"] }] } as never);
    expect(csv.split("\r\n").slice(1)).toEqual(["'=1+1", "-12,5", "-X1"]);
  });
});
