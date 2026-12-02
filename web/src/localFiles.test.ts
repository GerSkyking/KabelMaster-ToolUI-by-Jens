import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { buildSnapshot, pendingSummary } from "./backup";
import { editRow, getDb, loadRows } from "./db";
import { createLocalList, deleteLocalList, listLocalLists, localListTable } from "./localFiles";
import { markLabeledLocal } from "./localMark";
import { keysWithPendingChanges, localBackend, syncDataset } from "./sync";

const table = { columns: ["Kabel", "Name"], sheets: [], rows: [{ Kabel: "W1", Name: "Res" }, { Kabel: "W2", Name: "ResMS" }] };

beforeEach(async () => {
  const db = await getDb();
  for (const s of ["datasets", "rows", "outbox", "journal", "actions", "kv"] as const) await db.clear(s);
});

describe("Dateien ohne Projekt", () => {
  it("legt eine lokale Liste an, listet sie und gibt sie als Tabelle zurück", async () => {
    const key = await createLocalList("Kabelliste", table, 1000);
    expect(key).toBe("local:1000");
    expect(await createLocalList("Zweite", table, 1000)).toBe("local:1001"); // keine Überschreibung
    const lists = await listLocalLists();
    expect(lists.map((l) => [l.name, l.rowCount])).toEqual([["Zweite", 2], ["Kabelliste", 2]]);
    expect((await localListTable(key))!.rows).toEqual([["W1", "Res"], ["W2", "ResMS"]]);
  });

  it("Eintragungen und Abhaken bleiben lokal: nichts wartet auf den Server und es wird nichts gesendet", async () => {
    const key = await createLocalList("Kabelliste", table, 2000);
    await editRow(key, 1, { Name: "neu" });
    await markLabeledLocal(key, [2], "both", "02.12.26");
    expect((await loadRows(key))[0].data.Name).toBe("neu");
    expect((await loadRows(key))[1].data["beschriftet Ziel 1"]).toBe("02.12.26");
    const db = await getDb();
    expect(await db.count("outbox")).toBe(0);
    expect(await db.count("journal")).toBe(0);
    expect(await keysWithPendingChanges()).toEqual([]);
    expect(await pendingSummary()).toMatchObject({ rows: 0, datasets: 0 });
    expect((await buildSnapshot()).datasets).toEqual([]);
    expect(await syncDataset(localBackend(key))).toEqual({ pushed: 0, conflicts: [], errors: [] }); // ohne fetch
  });

  it("entfernt nur lokale Dateien, samt Zeilen", async () => {
    const key = await createLocalList("Weg", table, 3000);
    await expect(deleteLocalList("ds:1")).rejects.toThrow(/Nur lokale/);
    await deleteLocalList(key);
    expect(await listLocalLists()).toEqual([]);
    expect(await loadRows(key)).toEqual([]);
  });

  it("lehnt Dateien ohne Überschriften ab", async () => {
    await expect(createLocalList("Leer", { columns: [], rows: [], sheets: [] })).rejects.toThrow(/Spaltenüberschriften/);
  });
});
