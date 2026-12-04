import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { allTemplates, copyTemplate, saveTemplate, updateTemplate } from "./localTemplates";
import { describeTemplate } from "./templateInfo";

const store = new Map<string, string>();
beforeAll(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });
});

describe("Vorlagen: Inhalt, Kopieren, Umbenennen", () => {
  it("beschreibt Spalten, Farben und Begriffe", () => {
    const lines = describeTemplate("highlight", {
      columns: [{ name: "B", output_order: 1, output_enabled: true }, { name: "A", output_order: 0, output_enabled: true }, { name: "C", output_order: 2, output_enabled: false }],
      colors: [{ id: 1, name: "Gelb", color_hex: "#FFFF00" }],
      color_search_terms: [{ term: "Res", color_id: 1, enabled: true }],
    });
    expect(lines.slice(0, 2).map((l) => l.text)).toEqual(["A, B", "C"]);
    expect(lines.find((l) => l.label === "Farben")!.colors).toEqual([{ hex: "#FFFF00", text: "Gelb: Res" }]);
  });

  it("nennt die Ergebnis-Spalte der Stapelsuche nur, wenn sie an ist", () => {
    const line = (batch: object) => describeTemplate("batch_search", { columns: [], batch }).find((l) => l.label === "Ergebnis-Spalte")?.text;
    expect(line({ result_column_enabled: true, result_column_name: "Treffer", separator: "/" })).toBe("Treffer (Trennzeichen „/“)");
    expect(line({ result_column_enabled: false })).toBeUndefined();
  });

  it("kopiert unter neuem Namen und lehnt doppelte Namen beim Umbenennen ab", () => {
    const a = saveTemplate("kmk", "A", { x: 1 }, 1);
    expect(copyTemplate(a.id, 2).name).toBe("A (Kopie)");
    const second = copyTemplate(a.id, 3);
    expect(second.name).toBe("A (Kopie 2)");
    expect(() => updateTemplate(second.id, second.data, undefined, 4, "A")).toThrow("bereits");
    expect(updateTemplate(second.id, { x: 2 }, undefined, 5, "B").data).toMatchObject({ x: 2, name: "B" });
    expect(allTemplates().map((t) => t.name).sort()).toEqual(["A", "A (Kopie)", "B"]);
  });
});
