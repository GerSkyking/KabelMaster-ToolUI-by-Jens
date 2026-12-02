// Dateien ohne Projekt: eine Excel-/CSV-Datei vom Gerät wird als lokale Liste abgelegt. Sie bleibt nur hier,
// wird nie hochgeladen und funktioniert mit allen Reitern (auch offline).
import { DatasetState, getDb, loadRows, notifyLocalChange } from "./db";
import type { Table } from "./readTable";
import { isLocalKey } from "./sync";

export async function createLocalList(name: string, table: Table, now = Date.now()): Promise<string> {
  if (!table.columns.length) throw new Error("Die Datei enthält keine Spaltenüberschriften.");
  const db = await getDb();
  let id = now;
  while (await db.get("datasets", `local:${id}`)) id++;
  const key = `local:${id}`;
  const tx = db.transaction(["datasets", "rows"], "readwrite");
  await tx.objectStore("datasets").put({
    key, id: -id, name, columns: table.columns, settings: {}, canEdit: true, seq: 0, pendingColumns: [], settingsDirty: false, lastSync: now,
  });
  for (let i = 0; i < table.rows.length; i++) await tx.objectStore("rows").put({ dsKey: key, id: i + 1, idx: i + 1, rev: 1, data: table.rows[i] });
  await tx.done;
  notifyLocalChange(); // Sicherungsdatei aktualisieren
  return key;
}

export async function listLocalLists(): Promise<(DatasetState & { rowCount: number })[]> {
  const db = await getDb();
  const states = (await db.getAll("datasets")).filter((d) => isLocalKey(d.key));
  const out = [];
  for (const s of states) out.push({ ...s, rowCount: await db.countFromIndex("rows", "byDataset", s.key) });
  return out.sort((a, b) => a.id - b.id); // neueste zuerst (IDs sind negative Zeitstempel)
}

export async function deleteLocalList(key: string): Promise<void> {
  if (!isLocalKey(key)) throw new Error("Nur lokale Dateien können hier gelöscht werden.");
  const db = await getDb();
  const tx = db.transaction(["datasets", "rows"], "readwrite");
  for (const k of await tx.objectStore("rows").index("byDataset").getAllKeys(key)) await tx.objectStore("rows").delete(k);
  await tx.objectStore("datasets").delete(key);
  await tx.done;
  notifyLocalChange();
}

/** Aktueller Stand (inkl. Eintragungen) als Zeilen für den Excel-Download. */
export async function localListTable(key: string): Promise<{ name: string; columns: string[]; rows: (string | number | null)[][] } | null> {
  const state = await (await getDb()).get("datasets", key);
  if (!state) return null;
  const rows = (await loadRows(key)).map((r) => state.columns.map((c) => {
    const v = r.data[c];
    return v === null || v === undefined ? null : typeof v === "number" ? v : String(v);
  }));
  return { name: state.name, columns: state.columns, rows };
}
