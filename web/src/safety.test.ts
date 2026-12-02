import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discardAction, enqueueAction, flushActions, listActions, pendingActions, retryAction } from "./actions";
import { _setMirrorHandleForTest, buildSnapshot, mirrorStatus, pendingSummary, restoreSnapshot, writeMirror } from "./backup";
import { DatasetState, editRow, getDb, loadRows } from "./db";
import { pruneJournal, restoreFromJournal, unackedJournal } from "./journal";
import { datasetBackend, syncDataset } from "./sync";

const KEY = "ds:1";
const state = (over: Partial<DatasetState> = {}): DatasetState => ({
  key: KEY, id: 1, projectId: 1, name: "Liste", columns: ["Kabel", "Länge"], settings: {}, canEdit: true, seq: 1,
  pendingColumns: [], settingsDirty: false, lastSync: null, ...over,
});

async function reset() {
  const db = await getDb();
  for (const s of ["datasets", "rows", "outbox", "journal", "actions", "kv"] as const) await db.clear(s);
  await db.put("datasets", state());
  for (const id of [1, 2, 3]) await db.put("rows", { dsKey: KEY, id, idx: id, rev: 1, data: { Kabel: `W${id}`, Länge: null } });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Server-Attrappe: nimmt Änderungen an und liefert die neue Zeile zurück. */
function serverOk() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/sync")) {
      const ops = JSON.parse(String(init?.body)).ops as { id: number; patch: Record<string, unknown> }[];
      return json({ results: ops.map((o) => ({ id: o.id, status: "ok", conflicts: [], row: { id: o.id, idx: o.id, rev: 2, deleted: false, data: { Kabel: `W${o.id}`, ...o.patch } } })) });
    }
    if (url.includes("/rows?since")) return json({ seq: 5, columns: ["Kabel", "Länge"], rows: [] });
    return json({ id: 1, project_id: 1, name: "Liste", columns: ["Kabel", "Länge"], settings: {}, role: "owner" });
  });
}

beforeEach(async () => { await reset(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Journal und Abgleich", () => {
  it("schreibt Outbox und Journal gemeinsam; erst der bestätigte Abgleich markiert als abgeglichen", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    await editRow(KEY, 2, { Länge: 20 });
    expect((await unackedJournal(KEY)).map((e) => e.rowId).sort()).toEqual([1, 2]);
    vi.stubGlobal("fetch", serverOk());
    const report = await syncDataset(datasetBackend(1));
    expect(report.pushed).toBe(2);
    expect(await unackedJournal(KEY)).toHaveLength(0);
    expect(await (await getDb()).count("outbox")).toBe(0);
    expect(await (await getDb()).count("journal")).toBe(2); // bleibt zur Sicherheit 30 Tage erhalten
  });

  it("Server nicht erreichbar: nichts geht verloren (Outbox und Journal bleiben)", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(syncDataset(datasetBackend(1))).rejects.toThrow();
    expect(await (await getDb()).count("outbox")).toBe(1);
    expect(await unackedJournal(KEY)).toHaveLength(1);
  });

  it("Serverfehler je Zeile: nur bestätigte Zeilen werden abgeglichen", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    await editRow(KEY, 2, { Länge: 20 });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/sync")) return json({ results: [
        { id: 1, status: "ok", conflicts: [], row: { id: 1, idx: 1, rev: 2, deleted: false, data: { Kabel: "W1", Länge: 10 } } },
        { id: 2, status: "error", conflicts: [], error: "gesperrt" },
      ] });
      return json({ seq: 5, columns: ["Kabel", "Länge"], rows: [], id: 1, project_id: 1, name: "Liste", settings: {}, role: "owner" });
    }));
    const r = await syncDataset(datasetBackend(1));
    expect(r.errors).toEqual(["gesperrt"]);
    expect((await unackedJournal(KEY)).map((e) => e.rowId)).toEqual([2]);
    expect(await (await getDb()).count("outbox")).toBe(1);
    expect((await (await getDb()).get("outbox", [KEY, 2]))!.error).toBe("gesperrt"); // sichtbar statt verschwunden
    expect((await loadRows(KEY)).find((x) => x.id === 2)!.data.Länge).toBe(20); // lokal erhalten
  });

  it("Änderung WÄHREND des Abgleichs bleibt im Journal offen", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync")) {
        await new Promise((r) => setTimeout(r, 5));
        await editRow(KEY, 1, { Länge: 99 }); // Nutzer tippt weiter, während der Server antwortet
        const ops = JSON.parse(String(init?.body)).ops;
        return json({ results: ops.map((o: { id: number }) => ({ id: o.id, status: "ok", conflicts: [], row: { id: o.id, idx: 1, rev: 2, deleted: false, data: { Kabel: "W1", Länge: 10 } } })) });
      }
      return json({ seq: 5, columns: ["Kabel", "Länge"], rows: [], id: 1, project_id: 1, name: "Liste", settings: {}, role: "owner" });
    }));
    await syncDataset(datasetBackend(1));
    const open = await unackedJournal(KEY);
    expect(open).toHaveLength(1);
    expect(open[0].patch).toEqual({ Länge: 99 });
    expect((await loadRows(KEY))[0].data.Länge).toBe(99);
  });

  it("Notfall: Outbox verloren -> Wiederherstellen aus dem Journal legt alles wieder in die Warteschlange", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    await editRow(KEY, 1, { Länge: 11 });
    await editRow(KEY, 3, { Länge: 30 });
    const db = await getDb();
    await db.clear("outbox"); // z. B. Fehler/Beschädigung
    await db.put("rows", { dsKey: KEY, id: 1, idx: 1, rev: 1, data: { Kabel: "W1", Länge: null } }); // lokale Werte zurückgesetzt
    const r = await restoreFromJournal(KEY);
    expect(r.rows).toBe(2);
    const rows = Object.fromEntries((await loadRows(KEY)).map((x) => [x.id, x.data.Länge]));
    expect(rows[1]).toBe(11); // letzter Stand
    expect(rows[3]).toBe(30);
    const box = await db.getAll("outbox");
    expect(box.find((e) => e.id === 1)!.base).toEqual({ Länge: null }); // Ausgangswert für Konflikterkennung bleibt der erste
    vi.stubGlobal("fetch", serverOk());
    await syncDataset(datasetBackend(1));
    expect(await unackedJournal(KEY)).toHaveLength(0);
  });

  it("Aufräumen: abgeglichene Einträge nach 30 Tagen, nicht abgeglichene nie", async () => {
    await editRow(KEY, 1, { Länge: 1 });
    await editRow(KEY, 2, { Länge: 2 });
    vi.stubGlobal("fetch", serverOk());
    await syncDataset(datasetBackend(1));
    await editRow(KEY, 3, { Länge: 3 }); // offen
    const later = Date.now() + 31 * 24 * 3600 * 1000;
    expect(await pruneJournal(later)).toBe(2);
    expect(await unackedJournal(KEY)).toHaveLength(1);
  });
});

describe("Aktions-Warteschlange", () => {
  const act = (n: number) => ({ dsKey: KEY, type: "resolve_conflict" as const, title: `Konflikt ${n}`, payload: { conflictId: n, choice: "proposed" } });

  it("bleibt ohne Verbindung vorgemerkt und läuft bei Verbindung der Reihe nach", async () => {
    await enqueueAction(act(1)); await enqueueAction(act(2));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await flushActions()).toMatchObject({ done: 0, stopped: true });
    expect(await pendingActions()).toHaveLength(2);
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push(`${url} ${init?.body}`); return json({ ok: true }); }));
    expect(await flushActions()).toMatchObject({ done: 2, failed: 0 });
    expect(calls).toEqual(['/api/conflicts/1/resolve {"choice":"proposed"}', '/api/conflicts/2/resolve {"choice":"proposed"}']);
    expect((await listActions()).every((a) => a.status === "done")).toBe(true);
  });

  it("Serverfehler 500/401 stoppen und lassen alles vorgemerkt; 404/409 markieren nur diese Aktion als fehlgeschlagen", async () => {
    await enqueueAction(act(1)); await enqueueAction(act(2)); await enqueueAction(act(3));
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "Kaputt" }, 500)));
    expect(await flushActions()).toMatchObject({ done: 0, stopped: true });
    expect((await pendingActions()).map((a) => a.attempts)).toEqual([1, 0, 0]);
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (++n === 1 ? json({ detail: "Konflikt nicht gefunden." }, 404) : json({ ok: true }))));
    expect(await flushActions()).toMatchObject({ done: 2, failed: 1 });
    const all = await listActions();
    expect(all[0]).toMatchObject({ status: "failed", error: "Konflikt nicht gefunden." });
    expect(all.slice(1).every((a) => a.status === "done")).toBe(true);
  });

  it("fehlgeschlagene Aktion lässt sich wiederholen oder bewusst verwerfen", async () => {
    const id = await enqueueAction(act(7));
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "nein" }, 409)));
    await flushActions();
    expect((await listActions())[0].status).toBe("failed");
    await retryAction(id);
    expect((await listActions())[0].status).toBe("pending");
    await discardAction(id);
    expect(await listActions()).toHaveLength(0);
  });

  it("Rückgängig- und KMK-Aktionen rufen die richtigen Endpunkte auf", async () => {
    await enqueueAction({ dsKey: KEY, type: "undo_batch", title: "Lauf", payload: { datasetId: 1, batch: "ab12" } });
    await enqueueAction({ dsKey: KEY, type: "revert_change", title: "Wert", payload: { datasetId: 1, changeId: 44 } });
    await enqueueAction({ dsKey: KEY, type: "mark_run", title: "Lauf abhaken", payload: { runId: 9, targets: ["1", "2"], unmark: false } });
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { urls.push(`${init?.method} ${url} ${init?.body ?? ""}`.trim()); return json({}); }));
    await flushActions();
    expect(urls).toEqual([
      "POST /api/datasets/1/history/batches/ab12/undo", "POST /api/datasets/1/history/changes/44/revert",
      'POST /api/kmk/runs/9/mark {"targets":["1","2"],"unmark":false}',
    ]);
  });
});

describe("Sicherung (Schnappschuss)", () => {
  it("enthält nur Offenes und lässt sich nach Totalverlust wieder einspielen – auch zweimal ohne Doppelungen", async () => {
    await editRow(KEY, 1, { Länge: 10 });
    await editRow(KEY, 2, { Länge: 20 });
    const db = await getDb();
    await db.put("datasets", { ...state(), pendingColumns: ["Neu"], columns: ["Kabel", "Länge", "Neu"], settingsDirty: true, settings: { mapping: { cable_id: "Kabel" } } });
    await enqueueAction({ dsKey: KEY, type: "resolve_conflict", title: "K", payload: { conflictId: 5, choice: "server" } });
    const snap = JSON.parse(JSON.stringify(await buildSnapshot())); // wie aus einer Datei gelesen
    expect(snap.outbox).toHaveLength(2);
    expect((await pendingSummary())).toMatchObject({ rows: 2, datasets: 1, actionsPending: 1, unackedJournal: 2 });

    // Totalverlust der Outbox/Aktionen/Einstellungen, Zeilen vom Server neu geladen (Originalwerte)
    for (const s of ["outbox", "journal", "actions"] as const) await db.clear(s);
    await db.put("datasets", state());
    for (const id of [1, 2, 3]) await db.put("rows", { dsKey: KEY, id, idx: id, rev: 1, data: { Kabel: `W${id}`, Länge: null } });
    const rep = await restoreSnapshot(snap);
    expect(rep).toMatchObject({ rows: 2, datasets: 1, actions: 1, journal: 2 });
    const rows = Object.fromEntries((await loadRows(KEY)).map((x) => [x.id, x.data.Länge]));
    expect(rows).toEqual({ 1: 10, 2: 20, 3: null });
    const st = (await db.get("datasets", KEY))!;
    expect(st.pendingColumns).toEqual(["Neu"]);
    expect(st.settingsDirty).toBe(true);
    const again = await restoreSnapshot(snap);
    expect(again).toMatchObject({ rows: 0, datasets: 0, actions: 0, journal: 0 });
    expect(await db.count("outbox")).toBe(2);
  });

  it("lehnt fremde Dateien ab und überspringt Zeilen, die lokal fehlen", async () => {
    await expect(restoreSnapshot({ hallo: 1 })).rejects.toThrow(/keine gültige Sicherungsdatei/);
    await editRow(KEY, 1, { Länge: 10 });
    const snap = JSON.parse(JSON.stringify(await buildSnapshot()));
    const db = await getDb();
    await db.clear("outbox"); await db.clear("rows");
    expect(await restoreSnapshot(snap)).toMatchObject({ rows: 0, skippedRows: 1 });
  });
});

describe("Sicherungsdatei außerhalb des Browsers", () => {
  const fakeHandle = (perm: string, fail = false) => {
    const written: string[] = [];
    return {
      written,
      h: {
        name: "UW-Kabelmaster-Sicherung.json",
        queryPermission: async () => perm,
        requestPermission: async () => perm,
        createWritable: async () => ({
          write: async (d: string) => { if (fail) throw new Error("Platte voll"); written.push(d); },
          close: async () => undefined,
        }),
      },
    };
  };
  afterEach(() => _setMirrorHandleForTest(undefined));

  it("schreibt den aktuellen Schnappschuss in die Datei; der Inhalt lässt sich wieder einspielen", async () => {
    vi.stubGlobal("window", { showSaveFilePicker: () => undefined });
    await editRow(KEY, 1, { Länge: 42 });
    await enqueueAction({ dsKey: KEY, type: "resolve_conflict", title: "K", payload: { conflictId: 3, choice: "proposed" } });
    const f = fakeHandle("granted");
    _setMirrorHandleForTest(f.h);
    expect(await writeMirror()).toBe(true);
    const snap = JSON.parse(f.written[0]);
    expect(snap.outbox).toHaveLength(1);
    expect(snap.actions[0].title).toBe("K");
    expect((await mirrorStatus()).state).toBe("ok");
    // Totalverlust und Wiederherstellung aus genau dieser Datei
    const db = await getDb();
    for (const s of ["outbox", "journal", "actions"] as const) await db.clear(s);
    await db.put("rows", { dsKey: KEY, id: 1, idx: 1, rev: 1, data: { Kabel: "W1", Länge: null } });
    expect(await restoreSnapshot(snap)).toMatchObject({ rows: 1, actions: 1 });
    expect((await loadRows(KEY)).find((r) => r.id === 1)!.data.Länge).toBe(42);
  });

  it("ohne Erlaubnis wird nichts geschrieben und der Status verlangt Erlaubnis; ein Schreibfehler wird gemeldet, nicht verschluckt", async () => {
    vi.stubGlobal("window", { showSaveFilePicker: () => undefined });
    const denied = fakeHandle("prompt");
    _setMirrorHandleForTest(denied.h);
    expect(await writeMirror()).toBe(false);
    expect(denied.written).toHaveLength(0);
    expect((await mirrorStatus()).state).toBe("needs-permission");
    const broken = fakeHandle("granted", true);
    _setMirrorHandleForTest(broken.h);
    expect(await writeMirror()).toBe(false);
    expect(await mirrorStatus()).toMatchObject({ state: "error", error: "Platte voll" });
  });
});