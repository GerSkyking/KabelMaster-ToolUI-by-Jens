import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { DatasetState, getDb, loadRows, pendingCount } from "./db";
import { markLabeledLocal } from "./localMark";

const KEY = "ds:1";
const state = (over: Partial<DatasetState> = {}): DatasetState => ({
  key: KEY, id: 1, projectId: 1, name: "Liste", columns: ["Kabel", "Name"], settings: { mapping: { cable_id: "Kabel" } },
  canEdit: true, seq: 1, pendingColumns: [], settingsDirty: false, lastSync: null, ...over,
});

async function seed(s: DatasetState) {
  const db = await getDb();
  await db.clear("datasets"); await db.clear("rows"); await db.clear("outbox");
  await db.put("datasets", s);
  for (const id of [1, 2, 3]) await db.put("rows", { dsKey: KEY, id, idx: id, rev: 1, data: { Kabel: `W${id}`, Name: "x" } });
}

describe("lokales Abhaken „beschriftet“", () => {
  beforeEach(async () => { await seed(state()); });

  it("legt fehlende Spalten an, trägt das Datum nur bei den gewählten Zeilen ein und merkt alles für den Abgleich vor", async () => {
    expect(await markLabeledLocal(KEY, [1, 3], "both", "01.12.26")).toBe(2);
    const db = await getDb();
    const st = (await db.get("datasets", KEY))!;
    expect(st.columns).toEqual(["Kabel", "Name", "beschriftet Ziel 1", "beschriftet Ziel 2"]);
    expect(st.pendingColumns).toEqual(["beschriftet Ziel 1", "beschriftet Ziel 2"]);
    expect(st.settings.mapping).toMatchObject({ labeled1: "beschriftet Ziel 1", labeled2: "beschriftet Ziel 2" });
    expect(st.settingsDirty).toBe(true);
    const rows = Object.fromEntries((await loadRows(KEY)).map((r) => [r.id, r.data]));
    expect(rows[1]["beschriftet Ziel 1"]).toBe("01.12.26");
    expect(rows[1]["beschriftet Ziel 2"]).toBe("01.12.26");
    expect(rows[2]["beschriftet Ziel 1"]).toBeUndefined();
    expect(await pendingCount(KEY)).toBe(2);
  });

  it("nur Ziel 1: Ziel 2 bleibt leer; vorhandene Zuordnung wird genutzt statt neue Spalte anzulegen", async () => {
    await seed(state({ columns: ["Kabel", "Name", "Etikett A"], settings: { mapping: { labeled1: "Etikett A" } } }));
    await markLabeledLocal(KEY, [2], "1", "02.12.26");
    const st = (await (await getDb()).get("datasets", KEY))!;
    expect(st.columns).toContain("Etikett A");
    expect(st.columns).not.toContain("beschriftet Ziel 1");
    const row = (await loadRows(KEY)).find((r) => r.id === 2)!;
    expect(row.data["Etikett A"]).toBe("02.12.26");
    expect(row.data["beschriftet Ziel 2"]).toBeUndefined();
  });

  it("ohne gespeicherte Liste passiert nichts", async () => {
    expect(await markLabeledLocal("ds:99", [1], "both", "01.12.26")).toBe(0);
  });
});
