import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSnapshot, restoreSnapshot } from "./backup";
import { editRow, getDb, loadRows } from "./db";
import { createLocalList, listLocalLists } from "./localFiles";
import { allTemplates, deleteTemplate, initialLocalConfig, listTemplates, matchingTemplate, rememberLastConfig, saveTemplate } from "./localTemplates";

const store = new Map<string, string>();
beforeAll(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });
});
beforeEach(async () => {
  store.clear();
  const db = await getDb();
  for (const s of ["datasets", "rows", "outbox", "journal", "actions", "kv"] as const) await db.clear(s);
});

const cfg = (columns: string[], term: string) => ({ column_names: columns, batch_search_terms: [{ term, enabled: true }] });

describe("Vorlagen auf dem Gerät", () => {
  it("speichert je Reiter, überschreibt gleichen Namen und löscht", () => {
    const a = saveTemplate("kmk", "Standard", cfg(["A", "B"], "Res"), 1);
    saveTemplate("kmk", " Standard ", cfg(["A", "B"], "ResMS"), 2);
    saveTemplate("batch_search", "Standard", cfg(["A"], "x"), 3);
    expect(listTemplates("kmk")).toHaveLength(1);
    expect(listTemplates("kmk")[0].data.batch_search_terms[0].term).toBe("ResMS");
    expect(listTemplates("kmk")[0].id).toBe(a.id);
    deleteTemplate(a.id);
    expect(listTemplates("kmk")).toHaveLength(0);
    expect(allTemplates()).toHaveLength(1);
    expect(() => saveTemplate("kmk", "  ", {})).toThrow(/Namen/);
  });

  it("neue Datei: passende Vorlage (Spalten gleich, Reihenfolge egal) vor zuletzt benutzten Einstellungen", () => {
    rememberLastConfig("kmk", { batch_search_terms: [{ term: "zuletzt", enabled: true }] });
    expect(initialLocalConfig("kmk", ["A", "B"]).from).toBe("zuletzt benutzte Einstellungen");
    saveTemplate("kmk", "Alt", cfg(["A", "B"], "alt"), 1);
    saveTemplate("kmk", "Neu", cfg(["B", "A"], "neu"), 2);
    saveTemplate("kmk", "Andere", cfg(["A", "C"], "c"), 3);
    expect(matchingTemplate("kmk", ["A", "B"])!.name).toBe("Neu");
    expect(initialLocalConfig("kmk", ["B", "A"])).toMatchObject({ from: "Neu" });
    expect(initialLocalConfig("highlight", ["A", "B"])).toEqual({ data: null, from: null });
  });
});

describe("Sicherung der Werkzeuge", () => {
  it("sichert Dateien samt Eintragungen und Vorlagen und stellt sie nach Totalverlust wieder her, ohne Vorhandenes zu überschreiben", async () => {
    const key = await createLocalList("Liste", { columns: ["A"], sheets: [], rows: [{ A: "1" }, { A: "2" }] }, 5000);
    await editRow(key, 2, { A: "geändert" });
    saveTemplate("kmk", "V1", cfg(["A"], "t"));
    const snap = JSON.parse(JSON.stringify(await buildSnapshot()));
    expect(snap.localLists).toHaveLength(1);
    expect(snap.localTemplates).toHaveLength(1);

    const db = await getDb();
    await db.clear("datasets"); await db.clear("rows"); store.clear();
    expect(await restoreSnapshot(snap)).toMatchObject({ localLists: 1, templates: 1 });
    expect((await listLocalLists())[0]).toMatchObject({ name: "Liste", rowCount: 2 });
    expect((await loadRows(key)).map((r) => r.data.A)).toEqual(["1", "geändert"]);

    await editRow(key, 1, { A: "neuer als die Sicherung" });
    expect(await restoreSnapshot(snap)).toMatchObject({ localLists: 0, templates: 0 });
    expect((await loadRows(key))[0].data.A).toBe("neuer als die Sicherung");
  });

  it("alte Sicherungen ohne diese Felder lassen sich weiter einspielen", async () => {
    expect(await restoreSnapshot({ format: 1, outbox: [], actions: [] })).toMatchObject({ localLists: 0, templates: 0 });
  });
});
