// Sicherung der noch nicht abgeglichenen Daten: Schnappschuss (JSON), Wiederherstellen und eine automatisch aktuell gehaltene
// Sicherungsdatei außerhalb des Browsers (File System Access API: Chrome/Edge/Windows-App). Wo das nicht geht, bleibt der
// manuelle Download/Upload.
import { JournalEntry, OutboxEntry, QueuedAction, getDb, notifyLocalChange, onLocalChange } from "./db";
import { unackedJournal } from "./journal";
import { listActions, validAction } from "./actions";
import { LocalTemplate, allTemplates, importTemplates, pendingTemplates } from "./localTemplates";
import type { DatasetState, LocalRow } from "./db";

export const SNAPSHOT_FORMAT = 1;

export interface PendingDataset { key: string; id: number; name: string; columns: string[]; pendingColumns: string[]; settings: Record<string, unknown>; settingsDirty: boolean }
export interface Snapshot {
  format: number; createdAt: string; app: string;
  outbox: OutboxEntry[]; datasets: PendingDataset[]; actions: QueuedAction[]; journal: JournalEntry[];
  /** Dateien ohne Projekt (Werkzeuge) – sie existieren nur auf dem Gerät und werden deshalb vollständig gesichert */
  localLists?: { state: DatasetState; rows: LocalRow[] }[];
  localTemplates?: LocalTemplate[];
}

export interface PendingSummary { rows: number; datasets: number; actionsPending: number; actionsFailed: number; unackedJournal: number; templates: number }

export async function pendingSummary(): Promise<PendingSummary> {
  const db = await getDb();
  const outbox = await db.getAll("outbox");
  const datasets = (await db.getAll("datasets")).filter((d) => !d.key.startsWith("local:") && (d.settingsDirty || d.pendingColumns.length));
  const actions = await listActions();
  return {
    rows: outbox.length, datasets: datasets.length,
    actionsPending: actions.filter((a) => a.status === "pending").length, actionsFailed: actions.filter((a) => a.status === "failed").length,
    unackedJournal: (await unackedJournal()).length,
    templates: pendingTemplates(),
  };
}

export async function buildSnapshot(now = new Date()): Promise<Snapshot> {
  const db = await getDb();
  const datasets = (await db.getAll("datasets")).filter((d) => !d.key.startsWith("local:") && (d.settingsDirty || d.pendingColumns.length))
    .map((d) => ({ key: d.key, id: d.id, name: d.name, columns: d.columns, pendingColumns: d.pendingColumns, settings: d.settings as Record<string, unknown>, settingsDirty: d.settingsDirty }));
  const localLists = [];
  for (const state of (await db.getAll("datasets")).filter((d) => d.key.startsWith("local:"))) {
    localLists.push({ state, rows: await db.getAllFromIndex("rows", "byDataset", state.key) });
  }
  return {
    localLists, localTemplates: allTemplates(),
    format: SNAPSHOT_FORMAT, createdAt: now.toISOString(), app: "UW Kabel-Master ToolUI",
    outbox: await db.getAll("outbox"), datasets,
    actions: (await listActions()).filter((a) => a.status !== "done"), journal: await unackedJournal(),
  };
}

export interface RestoreReport { rows: number; skippedRows: number; datasets: number; actions: number; journal: number; localLists: number; templates: number }

/** Schnappschuss einspielen: ergänzt nur, überschreibt nichts Neueres. Zeilen, die lokal fehlen, werden übersprungen (zuerst abgleichen). */
export async function restoreSnapshot(input: unknown): Promise<RestoreReport> {
  const s = input as Partial<Snapshot>;
  if (!s || s.format !== SNAPSHOT_FORMAT || !Array.isArray(s.outbox) || !Array.isArray(s.actions)) throw new Error("Das ist keine gültige Sicherungsdatei dieser App.");
  const db = await getDb();
  const rep: RestoreReport = { rows: 0, skippedRows: 0, datasets: 0, actions: 0, journal: 0, localLists: 0, templates: 0 };
  for (const l of s.localLists ?? []) {
    if (!l?.state?.key?.startsWith("local:") || (await db.get("datasets", l.state.key))) continue; // vorhandene nie überschreiben
    const tx = db.transaction(["datasets", "rows"], "readwrite");
    await tx.objectStore("datasets").put(l.state);
    for (const r of l.rows) await tx.objectStore("rows").put({ ...r, dsKey: l.state.key });
    await tx.done;
    rep.localLists++;
  }
  rep.templates = importTemplates(s.localTemplates ?? []);
  for (const e of s.outbox) {
    const tx = db.transaction(["rows", "outbox"], "readwrite");
    const row = await tx.objectStore("rows").get([e.dsKey, e.id]);
    if (!row) { rep.skippedRows++; await tx.done; continue; }
    const cur = await tx.objectStore("outbox").get([e.dsKey, e.id]);
    const entry: OutboxEntry = cur ?? { ...e, base_rev: row.rev, base: {}, patch: {}, ver: 0 };
    let changed = false;
    for (const [f, v] of Object.entries(e.patch)) {
      if (f in entry.patch && entry.patch[f] === v) continue;
      if (cur && f in cur.patch) continue; // lokal bereits neuer
      if (!(f in entry.base)) entry.base[f] = e.base[f] ?? null;
      entry.patch[f] = v; changed = true;
    }
    if (changed) {
      entry.ver += 1;
      await tx.objectStore("outbox").put(entry);
      await tx.objectStore("rows").put({ ...row, data: { ...row.data, ...entry.patch } });
      rep.rows++;
    }
    await tx.done;
  }
  for (const d of s.datasets ?? []) {
    const st = await db.get("datasets", d.key);
    if (!st) continue;
    const add = d.pendingColumns.filter((c) => !st.pendingColumns.includes(c));
    const columns = [...st.columns, ...add.filter((c) => !st.columns.includes(c))];
    const next = { ...st, columns, pendingColumns: [...st.pendingColumns, ...add] };
    if (d.settingsDirty && !st.settingsDirty) { next.settings = d.settings as typeof st.settings; next.settingsDirty = true; }
    if (add.length || next.settingsDirty !== st.settingsDirty) { await db.put("datasets", next); rep.datasets++; }
  }
  const have = new Set((await listActions()).map((a) => `${a.type}|${JSON.stringify(a.payload)}`));
  for (const a of s.actions) {
    if (!validAction(a) || have.has(`${a.type}|${JSON.stringify(a.payload)}`)) continue;
    await db.add("actions", { dsKey: a.dsKey, type: a.type, title: a.title, payload: a.payload, ts: a.ts, by: a.by, status: "pending", attempts: 0 });
    rep.actions++;
  }
  const seen = new Set((await db.getAll("journal")).map((j) => `${j.dsKey}|${j.rowId}|${j.ts}`));
  for (const j of s.journal ?? []) {
    if (seen.has(`${j.dsKey}|${j.rowId}|${j.ts}`)) continue;
    await db.add("journal", { ts: j.ts, dsKey: j.dsKey, kind: "row", rowId: j.rowId, patch: j.patch, base: j.base, acked: 0 });
    rep.journal++;
  }
  notifyLocalChange();
  return rep;
}

// ---- Sicherungsdatei außerhalb des Browsers ----

interface FileHandleLike {
  name: string;
  createWritable: () => Promise<{ write: (d: string) => Promise<void>; close: () => Promise<void> }>;
  queryPermission?: (o: { mode: string }) => Promise<string>;
  requestPermission?: (o: { mode: string }) => Promise<string>;
}

export const mirrorSupported = (): boolean => typeof window !== "undefined" && "showSaveFilePicker" in window;
export type { FileHandleLike };
const HANDLE_KEY = "backupMirrorHandle";
const LAST_KEY = "backupMirrorLast";

export type MirrorState = "unsupported" | "none" | "ok" | "needs-permission" | "error";
export interface MirrorStatus { state: MirrorState; name?: string; lastWrite?: number; error?: string }

let testHandle: FileHandleLike | undefined; // nur für Tests: Datei-Handles lassen sich in der Test-Datenbank nicht ablegen
export function _setMirrorHandleForTest(h: FileHandleLike | undefined): void { testHandle = h; }

async function handle(): Promise<FileHandleLike | undefined> {
  return testHandle ?? ((await (await getDb()).get("kv", HANDLE_KEY)) as FileHandleLike | undefined);
}

export async function mirrorStatus(): Promise<MirrorStatus> {
  if (!mirrorSupported()) return { state: "unsupported" };
  const h = await handle();
  if (!h) return { state: "none" };
  const last = (await (await getDb()).get("kv", LAST_KEY)) as { at: number; error?: string } | undefined;
  const perm = (await h.queryPermission?.({ mode: "readwrite" })) ?? "granted";
  if (perm !== "granted") return { state: "needs-permission", name: h.name, lastWrite: last?.at };
  return last?.error ? { state: "error", name: h.name, lastWrite: last.at, error: last.error } : { state: "ok", name: h.name, lastWrite: last?.at };
}

export async function connectMirror(): Promise<MirrorStatus> {
  const picker = (window as unknown as { showSaveFilePicker: (o: object) => Promise<FileHandleLike> }).showSaveFilePicker;
  const h = await picker({ suggestedName: "UW-Kabelmaster-Sicherung.json", types: [{ description: "Sicherung (JSON)", accept: { "application/json": [".json"] } }] });
  await (await getDb()).put("kv", h, HANDLE_KEY);
  await writeMirror();
  return mirrorStatus();
}

export async function renewMirrorPermission(): Promise<MirrorStatus> {
  const h = await handle();
  if (h?.requestPermission) await h.requestPermission({ mode: "readwrite" });
  await writeMirror();
  return mirrorStatus();
}

export async function disconnectMirror(): Promise<void> {
  const db = await getDb();
  await db.delete("kv", HANDLE_KEY);
  await db.delete("kv", LAST_KEY);
}

/** Schreibt den aktuellen Schnappschuss in die Sicherungsdatei (still, ohne Fehlerabbruch der App). */
export async function writeMirror(): Promise<boolean> {
  const db = await getDb();
  const h = await handle();
  if (!h) return false;
  try {
    if (((await h.queryPermission?.({ mode: "readwrite" })) ?? "granted") !== "granted") return false;
    const w = await h.createWritable();
    await w.write(JSON.stringify(await buildSnapshot(), null, 1));
    await w.close();
    await db.put("kv", { at: Date.now() }, LAST_KEY);
    return true;
  } catch (e) {
    await db.put("kv", { at: Date.now(), error: e instanceof Error ? e.message : String(e) }, LAST_KEY);
    return false;
  }
}

/** Hält die Sicherungsdatei aktuell: bei jeder lokalen Änderung (gebündelt), regelmäßig und beim Verlassen der Seite. */
export function startMirror(): () => void {
  let timer: number | undefined;
  const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void writeMirror(), 1500); };
  const off = onLocalChange(soon);
  const interval = window.setInterval(() => void writeMirror(), 60_000);
  const hide = () => { if (document.visibilityState === "hidden") void writeMirror(); };
  document.addEventListener("visibilitychange", hide);
  return () => { off(); window.clearInterval(interval); window.clearTimeout(timer); document.removeEventListener("visibilitychange", hide); };
}
