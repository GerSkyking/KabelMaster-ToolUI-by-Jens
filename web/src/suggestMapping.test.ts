import { describe, expect, it } from "vitest";
import { suggestMapping } from "./cable";

describe("Kabelzug-Spalten automatisch zuordnen", () => {
  it("erkennt eine Kabelliste mit Länge als Text und als ganze Zahl", () => {
    const columns = ["Zeile", "Name", "Typbezeichnung", "Ziel 1", "Ziel 2", "Länge", "Länge (ganze Zahl ohne Einheit"];
    const rows = [{ Zeile: "1", Name: "-W101", "Typbezeichnung": "NYCY 2x4", "Ziel 1": "=E01 -R1", "Ziel 2": "=E02 -X3", "Länge": "55 m" }];
    expect(suggestMapping(columns, rows)).toEqual({
      cable_id: "Name", cross_section: "Typbezeichnung", target1: "Ziel 1", target2: "Ziel 2",
      target_length: "Länge (ganze Zahl ohne Einheit",
    });
  });

  it("unterscheidet Meterzahlen von Zielen bei Von/Bis", () => {
    expect(suggestMapping(["Von", "Bis"], [{ Von: "=E01 -X1", Bis: "=E02 -X2" }])).toEqual({ target1: "Von", target2: "Bis" });
    expect(suggestMapping(["Von", "Bis"], [{ Von: "100", Bis: "155,5" }])).toEqual({ start: "Von", end: "Bis" });
  });

  it("erkennt die selbst angelegten Spalten und lässt Zugeordnetes stehen", () => {
    const columns = ["Kabel", "Querschnitt", "Soll-Länge", "Von (m)", "Bis (m)", "Gezogen (m)", "Datum", "prognostizierte Länge"];
    expect(suggestMapping(columns, [], { cable_id: "Querschnitt" })).toEqual({
      target_length: "Soll-Länge", start: "Von (m)", end: "Bis (m)", pulled_length: "Gezogen (m)", date: "Datum",
      forecast: "prognostizierte Länge", cross_section: undefined,
    } as object);
  });
});
