// Lokaler Speicher (IndexedDB): Datensätze, Zeilen und die Warteschlange noch nicht übertragener Änderungen.
import { DBSchema, IDBPDatabase, openDB } from "idb";
import type { Mapping, RouteMode } from "./cable";

export interface DatasetState {
  key: string; // "ds:<id>" oder "share:<token>"
  id: number;
  projectId?: number;
  name: string;
  columns: string[];
  settings: { mapping?: Mapping; ignore_short?: boolean; min_length?: number; ignore_no_target?: boolean;
    table_layout?: { order: string[]; hidden: string[]; widths: Record<string, number> } | null; auto_date?: boolean;
    forecast_route?: RouteMode };
  canEdit: boolean;
  seq: number; // bis hierhin ist der Server-Stand lokal vorhanden
  pendingColumns: string[];
  settingsDirty: boolean;
  lastSync: number | null;
  by?: number; // wartende Einstellungen eines anderen Kontos (siehe owner.ts)
}

export interface LocalRow {
  dsKey: string;
  id: number;
  idx: number;
  rev: number;
  data: Record<string, unknown>;
}

export interface OutboxEntry {
  dsKey: string;
  id: number;
  base_rev: number;
  base: Record<string, unknown>;
  patch: Record<string, unknown>;
  ver: number; // zählt Änderungen, damit Edits während einer laufenden Synchronisation nicht verloren gehen
  error?: string; // vom Server abgelehnt: bleibt in der Warteschlange und wird angezeigt, statt still zu verschwinden
  by?: number;
}

/** Sicherheitsjournal: jede lokale Eintragung zusätzlich und unabhängig von der Outbox. Wird erst nach bestätigtem Abgleich als
 * abgeglichen markiert und frühestens nach 30 Tagen gelöscht - so lässt sich auch nach einem Fehler in der Outbox nichts verlieren. */
export interface JournalEntry {
  jid?: number;
  ts: number;
  dsKey: string;
  kind: "row";
  rowId: number;
  patch: Record<string, unknown>;
  base: Record<string, unknown>;
  acked: 0 | 1;
}

export type ActionType = "resolve_conflict" | "undo_batch" | "revert_change" | "mark_run" | "worklog_create" | "cable_pull";
/** Aktionen, die nur der Server ausführen kann (Konflikt entscheiden, Rückgängig, KMK-Lauf abhaken, offline geschriebener
 * Tagesbericht): dauerhaft vorgemerkt. */
export interface QueuedAction {
  aid?: number;
  ts: number;
  dsKey: string;
  type: ActionType;
  title: string; // Anzeige, z. B. "Konflikt W12 · Länge: Wert übernehmen"
  payload: Record<string, unknown>;
  status: "pending" | "done" | "failed";
  attempts: number;
  error?: string;
  doneAt?: number;
  by?: number;
}

interface Schema extends DBSchema {
  datasets: { key: string; value: DatasetState };
  rows: { key: [string, number]; value: LocalRow; indexes: { byDataset: string } };
  outbox: { key: [string, number]; value: OutboxEntry; indexes: { byDataset: string } };
  kv: { key: string; value: unknown };
  journal: { key: number; value: JournalEntry; indexes: { byDataset: string; byAcked: number } };
  actions: { key: number; value: QueuedAction; indexes: { byStatus: string } };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;

export function getDb(): Promise<IDBPDatabase<Schema>> {
  dbPromise ??= openDB<Schema>("wt-listentool", 2, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore("datasets", { keyPath: "key" });
        db.createObjectStore("rows", { keyPath: ["dsKey", "id"] }).createIndex("byDataset", "dsKey");
        db.createObjectStore("outbox", { keyPath: ["dsKey", "id"] }).createIndex("byDataset", "dsKey");
        db.createObjectStore("kv");
      }
      if (oldVersion < 2) {
        const journal = db.createObjectStore("journal", { keyPath: "jid", autoIncrement: true });
        journal.createIndex("byDataset", "dsKey");
        journal.createIndex("byAcked", "acked");
        db.createObjectStore("actions", { keyPath: "aid", autoIncrement: true }).createIndex("byStatus", "status");
      }
    },
  });
  return dbPromise;
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await (await getDb()).get("kv", key)) as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await (await getDb()).put("kv", value, key);
}

export async function loadRows(dsKey: string): Promise<LocalRow[]> {
  const rows = await (await getDb()).getAllFromIndex("rows", "byDataset", dsKey);
  return rows.sort((a, b) => a.idx - b.idx || a.id - b.id);
}

export async function pendingCount(dsKey: string): Promise<number> {
  return (await getDb()).countFromIndex("outbox", "byDataset", dsKey);
}

/** Lokale Änderung an einer Zeile: sofort sichtbar und für die nächste Synchronisation vorgemerkt. */
export async function editRow(dsKey: string, rowId: number, patch: Record<string, unknown>): Promise<LocalRow> {
  const db = await getDb();
  const tx = db.transaction(["rows", "outbox", "journal"], "readwrite");
  const row = await tx.objectStore("rows").get([dsKey, rowId]);
  if (!row) throw new Error("Zeile nicht gefunden");
  if (dsKey.startsWith("local:")) { // Datei ohne Projekt: nur die Zeile ändern, nichts zum Abgleich vormerken
    const changed: LocalRow = { ...row, data: { ...row.data, ...patch } };
    await tx.objectStore("rows").put(changed);
    await tx.done;
    notifyLocalChange();
    return changed;
  }
  const entry: OutboxEntry =
    (await tx.objectStore("outbox").get([dsKey, rowId])) ??
    { dsKey, id: rowId, base_rev: row.rev, base: {}, patch: {}, ver: 0 };
  for (const [field, value] of Object.entries(patch)) {
    if (!(field in entry.base)) entry.base[field] = row.data[field] ?? null; // Wert vor der ersten Änderung
    entry.patch[field] = value;
  }
  entry.ver += 1;
  entry.error = undefined; // neue Eingabe: erneut versuchen
  const updated: LocalRow = { ...row, data: { ...row.data, ...patch } };
  const before = Object.fromEntries(Object.keys(patch).map((f) => [f, row.data[f] ?? null]));
  await tx.objectStore("rows").put(updated);
  await tx.objectStore("outbox").put(entry);
  await tx.objectStore("journal").add({ ts: Date.now(), dsKey, kind: "row", rowId, patch: { ...patch }, base: before, acked: 0 }); // gleiche Transaktion: alles oder nichts
  await tx.done;
  notifyLocalChange();
  return updated;
}

// ---- Änderungsmeldung (für Sicherungsdatei und Anzeige "n Änderungen warten") ----

const changeListeners = new Set<() => void>();
export const onLocalChange = (fn: () => void) => { changeListeners.add(fn); return () => { changeListeners.delete(fn); }; };
export const notifyLocalChange = () => changeListeners.forEach((fn) => fn());