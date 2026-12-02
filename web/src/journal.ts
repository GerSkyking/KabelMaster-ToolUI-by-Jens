// Sicherheitsjournal: Abgleich bestätigen, aufräumen und im Notfall aus dem Journal wiederherstellen.
import { JournalEntry, OutboxEntry, getDb, notifyLocalChange } from "./db";

export const JOURNAL_KEEP_MS = 30 * 24 * 3600 * 1000;

/** Nach bestätigtem Abgleich: Einträge dieser Zeilen (bis zum Start des Abgleichs) als abgeglichen markieren. */
export async function ackRows(dsKey: string, rowIds: number[], upTo: number): Promise<void> {
  if (!rowIds.length) return;
  const db = await getDb();
  const ids = new Set(rowIds);
  const tx = db.transaction("journal", "readwrite");
  for (const e of await tx.store.index("byDataset").getAll(dsKey)) {
    if (e.acked === 0 && ids.has(e.rowId) && e.ts <= upTo) await tx.store.put({ ...e, acked: 1 });
  }
  await tx.done;
}

export async function unackedJournal(dsKey?: string): Promise<JournalEntry[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex("journal", "byAcked", 0);
  return dsKey ? all.filter((e) => e.dsKey === dsKey) : all;
}

/** Abgeglichene Einträge nach 30 Tagen löschen; nicht abgeglichene bleiben immer. */
export async function pruneJournal(now = Date.now(), keepMs = JOURNAL_KEEP_MS): Promise<number> {
  const db = await getDb();
  const tx = db.transaction("journal", "readwrite");
  let removed = 0;
  for (const e of await tx.store.index("byAcked").getAll(1)) {
    if (now - e.ts > keepMs && e.jid !== undefined) { await tx.store.delete(e.jid); removed++; }
  }
  await tx.done;
  return removed;
}

/** Nicht abgeglichene Journal-Einträge wieder in die Outbox legen (und in die lokale Zeile), falls dort etwas fehlt. */
export async function restoreFromJournal(dsKey?: string): Promise<{ rows: number; skipped: number }> {
  const entries = (await unackedJournal(dsKey)).sort((a, b) => a.ts - b.ts);
  const db = await getDb();
  const merged = new Map<string, { dsKey: string; rowId: number; patch: Record<string, unknown>; base: Record<string, unknown> }>();
  for (const e of entries) {
    const k = `${e.dsKey}\u0001${e.rowId}`;
    const m = merged.get(k) ?? { dsKey: e.dsKey, rowId: e.rowId, patch: {}, base: {} };
    for (const f of Object.keys(e.patch)) { if (!(f in m.base)) m.base[f] = e.base[f] ?? null; m.patch[f] = e.patch[f]; }
    merged.set(k, m);
  }
  let rows = 0, skipped = 0;
  for (const m of merged.values()) {
    const tx = db.transaction(["rows", "outbox"], "readwrite");
    const row = await tx.objectStore("rows").get([m.dsKey, m.rowId]);
    if (!row) { skipped++; await tx.done; continue; }
    const existing = await tx.objectStore("outbox").get([m.dsKey, m.rowId]);
    const entry: OutboxEntry = existing ?? { dsKey: m.dsKey, id: m.rowId, base_rev: row.rev, base: {}, patch: {}, ver: 0 };
    let touched = false;
    for (const [f, v] of Object.entries(m.patch)) {
      if (entry.patch[f] === v && f in entry.patch) continue;
      if (!(f in entry.base)) entry.base[f] = m.base[f] ?? null;
      entry.patch[f] = v;
      touched = true;
    }
    if (touched) {
      entry.ver += 1;
      await tx.objectStore("outbox").put(entry);
      await tx.objectStore("rows").put({ ...row, data: { ...row.data, ...entry.patch } });
      rows++;
    }
    await tx.done;
  }
  if (rows) notifyLocalChange();
  return { rows, skipped };
}

/** Abgelehnte Eingabe bewusst verwerfen: lokale Zeile auf den Ausgangswert zurücksetzen und aus der Warteschlange nehmen. */
export async function discardOutboxEntry(dsKey: string, rowId: number): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(["rows", "outbox"], "readwrite");
  const entry = await tx.objectStore("outbox").get([dsKey, rowId]);
  const row = await tx.objectStore("rows").get([dsKey, rowId]);
  if (entry && row) await tx.objectStore("rows").put({ ...row, data: { ...row.data, ...entry.base } });
  if (entry) await tx.objectStore("outbox").delete([dsKey, rowId]);
  await tx.done;
  notifyLocalChange();
}