import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCsv, parseOds, parseXlsx } from "./readTable";
import { buildXlsx } from "./xlsx";

const bytes = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

describe("CSV", () => {
  it("erkennt Semikolon, Anführungszeichen, Umbrüche und leere Kopfzellen", () => {
    const t = parseCsv('\ufeffNr;Name;;Name\r\nW1;"Pu;mpe ""X"""; a;b\r\nW2;"zwei\nzeilen";;\r\n');
    expect(t.columns).toEqual(["Nr", "Name", "Spalte 3", "Name (2)"]);
    expect(t.rows[0]).toEqual({ Nr: "W1", Name: 'Pu;mpe "X"', "Spalte 3": " a", "Name (2)": "b" });
    expect(t.rows[1].Name).toBe("zwei\nzeilen");
    expect(t.rows[1]["Spalte 3"]).toBeNull();
  });
  it("erkennt Komma und Tabulator", () => {
    expect(parseCsv("a,b\n1,2").rows).toEqual([{ a: "1", b: "2" }]);
    expect(parseCsv("a\tb\n1\t2").columns).toEqual(["a", "b"]);
  });
});

describe("XLSX lesen", () => {
  it("liest eine mit openpyxl erzeugte Datei (Deflate, sharedStrings, mehrere Blätter)", async () => {
    const buf = readFileSync(new URL("./fixtures/source.xlsx", import.meta.url));
    const t = await parseXlsx(bytes(new Uint8Array(buf)));
    expect(t.sheets).toEqual(["Quelle", "Zweites"]);
    expect(t.columns).toEqual(["Nr", "Bezeichnung", "Meter", "Notiz"]);
    expect(t.rows).toHaveLength(3); // leere Zeile wird übersprungen
    expect(t.rows[0]).toEqual({ Nr: "W10", Bezeichnung: "Pumpe ä&<", Meter: 12.5, Notiz: null });
    expect(t.rows[1]).toEqual({ Nr: "W11", Bezeichnung: "Lüfter", Meter: 3, Notiz: "x" });
    expect(t.rows[2]).toMatchObject({ Nr: "W12", Bezeichnung: "Heizung", Meter: 7 });    const second = await parseXlsx(bytes(new Uint8Array(buf)), "Zweites");
    expect(second.rows).toEqual([{ A: 1, B: 2 }]);
  });
  it("liest die vom eigenen Schreiber erzeugte Datei (gespeichert, inlineStr)", async () => {
    const out = buildXlsx([{ name: "T", columns: [{ name: "Kabel" }, { name: "Länge" }], rows: [{ values: ["W1", 12.5] }, { values: ["W2", null] }] }]);
    const t = await parseXlsx(bytes(out));
    expect(t.columns).toEqual(["Kabel", "Länge"]);
    expect(t.rows).toEqual([{ Kabel: "W1", Länge: 12.5 }, { Kabel: "W2", Länge: null }]);
  });
  it("meldet Nicht-Excel-Dateien verständlich", async () => {
    await expect(parseXlsx(new TextEncoder().encode("kein zip").buffer as ArrayBuffer)).rejects.toThrow(/Excel-Datei/);
  });
});

describe("ODS (LibreOffice)", () => {
  const raw = readFileSync(new URL("./fixtures/probe.ods", import.meta.url));
  const buf = () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;

  it("liest Werte, Formelergebnisse, Text mit = und Datum wie der Server", async () => {
    const t = await parseOds(buf());
    expect(t.sheets).toEqual(["Kabel", "Zweites Blatt"]);
    expect(t.rows).toHaveLength(3);
    expect(t.rows[0]).toMatchObject({ Kabel: "W-1", Länge: 20, Von: "=E05+SC15", Datum: 46085, Summe: 32.5, Bemerkung: "zwei  Leerzeichen\nzweite Zeile" });
    expect(t.rows[1]).toMatchObject({ Länge: 12.5, Datum: null, Bemerkung: "Müller & <Co>" });
    expect(t.rows[2]).toMatchObject({ Kabel: "W-3", Querschnitt: "12x1,5" });
  });

  it("liest das gewählte Blatt", async () => {
    expect((await parseOds(buf(), "Zweites Blatt")).rows).toEqual([{ Kabel: "W-1", Wert: "x" }]);
  });
});
