import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { buildGroups, hideLabeled, kmkPreview, MAX_DUPLICATES } from "./localKmk";
import type { Row } from "./localEngine";
import { buildXlsx, columnLetter, crc32 } from "./xlsx";

const row = (id: number, data: Record<string, unknown>): Row => ({ id, data });
const T = (...t: string[]) => t.map((term) => ({ term, enabled: true }));

describe("KMK-Gruppen (Port von kmk_label_builder.py)", () => {
  const rows = [row(1, { A: "Res", N: "k1" }), row(2, { A: "ResMS", N: "k2" }), row(3, { A: "Res ResMS", N: "k3" }), row(4, { A: "x", N: "k4" })];

  it("trennt Res und ResMS; Doppeltreffer erscheint nur in den Gruppen, nicht in RESTE", () => {
    const { groups } = buildGroups(rows, ["A"], T("Res", "ResMS"), ["N"]);
    const by = Object.fromEntries(groups.map((g) => [g.title, g.labels.map((l) => l.lines[0])]));
    expect(by["Res"]).toEqual(["k1", "k3"]);
    expect(by["ResMS"]).toEqual(["k2", "k3"]);
    expect(by["RESTE"]).toEqual(["k1", "k2"]); // genau ein Begriff getroffen
  });

  it("bis zu 4 gleiche Etiketten, danach Warnung", () => {
    const many = Array.from({ length: 6 }, (_, i) => row(i + 1, { A: "x", N: "gleich" }));
    const { groups, duplicateWarnings } = buildGroups(many, ["A"], T("x"), ["N"]);
    expect(MAX_DUPLICATES).toBe(4);
    expect(groups.find((g) => g.title === "x")!.labels).toHaveLength(4);
    expect(duplicateWarnings[0]).toContain("gleich");
  });

  it("Exakt-Modus und leere Eingaben", () => {
    expect(buildGroups(rows, ["A"], T("Res"), ["N"], true).groups.find((g) => g.title === "Res")!.labels).toHaveLength(1);
    expect(buildGroups(rows, ["A"], [], ["N"]).groups).toEqual([]);
  });

  it("Vorschau ohne RESTE", () => {
    const p = kmkPreview(rows, ["A"], T("Res", "ResMS"), ["N"], { exact: false, includeReste: false });
    expect(p.groups.map((g) => g.title)).toEqual(["Res", "ResMS"]);
    expect(p.labels).toBe(4);
  });

  it("beschriftete ausblenden", () => {
    const r = [row(1, { L1: "10.01.26", L2: "" }), row(2, { L1: "", L2: "" })];
    const map = { "1": "L1", "2": "L2" };
    expect(hideLabeled(r, map, ["L1", "L2"], "1").map((x) => x.id)).toEqual([2]);
    expect(hideLabeled(r, map, ["L1", "L2"], "both").map((x) => x.id)).toEqual([1, 2]); // beide nur bei Ziel 1 gesetzt
  });

});

describe("xlsx-Schreiber", () => {
  it("Hilfsfunktionen", () => {
    expect(columnLetter(0)).toBe("A"); expect(columnLetter(25)).toBe("Z"); expect(columnLetter(26)).toBe("AA");
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("erzeugt ein gültiges ZIP-Archiv", () => {
    const bytes = buildXlsx([{ name: "Test", columns: [{ name: "A" }], rows: [{ values: ["ä&<>\u0001"] }] }]);
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    if (process.env.XLSX_OUT) writeFileSync(process.env.XLSX_OUT, bytes); // für die Gegenprüfung mit openpyxl
  });
});
