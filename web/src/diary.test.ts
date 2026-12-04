import { describe, expect, it } from "vitest";
import { Config, addPersons, addWorklogText, fromWorklog, newForm, toPayload, weekLabel, workforce } from "./diary";

const config: Config = {
  order_no: "A-1", site1: "Nord", site2: "", default_hours: 8,
  persons: [{ first: "Anna", last: "Beispiel", function: "Meister" }, { first: "Bert", last: "Muster", function: "Leiharbeiter" }],
};

describe("Bautagebuch", () => {
  it("rechnet Eingaben mit Komma um und meldet Unsinn", () => {
    const form = { ...newForm("2026-12-04", 3, config), temp_from: "-1,5", devices: "Winde\n\n Bock ", persons: [{ ...config.persons[0], hours: "7,5" }] };
    const ok = toPayload(form);
    expect("data" in ok && [ok.number, ok.data.temp_from, ok.data.devices, ok.data.persons[0].hours]).toEqual([3, -1.5, ["Winde", "Bock"], 7.5]);
    expect(toPayload({ ...form, number: "0" })).toHaveProperty("error");
    expect(toPayload({ ...form, persons: [{ ...config.persons[0], hours: "25" }] })).toHaveProperty("error");
  });

  it("ordnet Tagesberichte der Personenliste zu und übernimmt nichts doppelt", () => {
    const people = fromWorklog([{ name: "Anna Beispiel", hours: 6 }, { name: "Muster", hours: null }, { name: "Carl Neu", hours: 2 }], config);
    expect(people.map((p) => [p.last, p.function, p.hours])).toEqual([["Beispiel", "Meister", "6"], ["Muster", "Leiharbeiter", "8"], ["Neu", "Leiharbeiter", "2"]]);
    expect(addPersons(people, [{ first: "anna", last: "BEISPIEL", function: "Meister", hours: "1" }])).toHaveLength(3);
    const text = addWorklogText("Trasse gebaut", [{ name: "a", text: "Trasse gebaut" }, { name: "b", text: "Kabel gezogen" }, { name: "c", text: "Kabel gezogen" }]);
    expect(text).toBe("Trasse gebaut\nKabel gezogen");
  });

  it("zählt die Belegschaft wie die Vorlage", () => {
    const row = (fn: string) => ({ first: "", last: fn, function: fn, hours: "8" });
    expect(workforce([row("Meister"), row("Auszubildender"), row("Sonstige")])).toEqual([
      { name: "Meister", count: 1, hours: 8 }, { name: "Azubi / Sonstige", count: 2, hours: 16 }]);
  });

  it("nennt die ISO-Kalenderwoche auch am Jahreswechsel", () => {
    expect(weekLabel("2026-12-04")).toBe("KW 49 · 2026");
    expect(weekLabel("2027-01-01")).toBe("KW 53 · 2026");
    expect(weekLabel("2024-12-30")).toBe("KW 1 · 2025");
  });
});
