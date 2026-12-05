import { describe, expect, it } from "vitest";
import { markText, suggestDrums, typeMatches } from "./drums";

describe("Trommeln und Restenden", () => {
  it("erkennt den Querschnitt im Kabeltyp", () => {
    expect(typeMatches("NYY 3x1,5", "3x1,5")).toBe(true);
    expect(typeMatches("NYY-J 3 x 1.5 RE", "3x1,5")).toBe(true);
    expect(typeMatches("NYY 13x1,5", "3x1,5")).toBe(false);
    expect(typeMatches("NYY 3x1,50", "3x1,5")).toBe(false);
    expect(typeMatches("NYY 3x1,5", "")).toBe(false);
  });
  it("schlägt zuerst Restenden, dann Ringe, dann Trommeln vor", () => {
    const d = (kind: "trommel" | "ring" | "rest", rest: number, location: "baustelle" | "lager" = "baustelle") => ({ kind, rest, location, cable_type: "3x1,5" });
    const found = suggestDrums([d("trommel", 500), d("ring", 80), d("rest", 60), d("rest", 25), d("rest", 10), d("ring", 90, "lager")], "3x1,5", 20);
    expect(found.map((x) => x.rest)).toEqual([25, 60, 80, 500]);
  });
  it("zeigt Kabel ohne Meterzahlen als 0000", () => {
    expect(markText(0)).toBe("0000");
    expect(markText(1520.5)).toBe("1520,5");
  });
});
