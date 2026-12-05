// Dauerhafte Aktions-Warteschlange für Dinge, die nur der Server ausführen kann (Konflikt entscheiden, Rückgängig,
// KMK-Lauf abhaken, Tagesbericht anlegen). Offline wird vorgemerkt; bei Verbindung wird der Reihe nach ausgeführt. Nichts geht still verloren:
// Fehlgeschlagene Aktionen bleiben mit Fehlertext sichtbar und lassen sich wiederholen oder bewusst verwerfen.
import { ApiError, OfflineError, api } from "./api";
import { isMine } from "./owner";
import { ActionType, QueuedAction, getDb, notifyLocalChange } from "./db";

export interface ActionInput { dsKey: string; type: ActionType; title: string; payload: Record<string, unknown> }

export async function enqueueAction(a: ActionInput): Promise<number> {
  const db = await getDb();
  const aid = await db.add("actions", { ...a, ts: Date.now(), status: "pending", attempts: 0 });
  notifyLocalChange();
  return aid as number;
}

export async function listActions(): Promise<QueuedAction[]> {
  return ((await (await getDb()).getAll("actions")) as QueuedAction[]).sort((a, b) => (a.aid ?? 0) - (b.aid ?? 0));
}

export async function pendingActions(dsKey?: string): Promise<QueuedAction[]> {
  const all = (await listActions()).filter((a) => a.status === "pending");
  return dsKey ? all.filter((a) => a.dsKey === dsKey) : all;
}

/** IDs und Kennungen landen im Pfad der Anfrage. Die Warteschlange kann aus einer Sicherungsdatei stammen,
 * deshalb nur ganze Zahlen bzw. Kennungen, die den Pfad nicht verändern können. */
const PATH_FIELDS: Record<ActionType, string[]> = {
  resolve_conflict: ["conflictId"], undo_batch: ["datasetId"], revert_change: ["datasetId", "changeId"],
  mark_run: ["runId"], worklog_create: [], cable_pull: ["projectId"],
};

export function validAction(a: { type?: unknown; payload?: unknown }): boolean {
  const fields = PATH_FIELDS[a.type as ActionType];
  const p = a.payload as Record<string, unknown> | undefined;
  if (!fields || !p || typeof p !== "object") return false;
  if (!fields.every((f) => /^[1-9]\d*$/.test(String(p[f])))) return false;
  return a.type !== "undo_batch" || (typeof p.batch === "string" && !/^\.{0,2}$/.test(p.batch));
}

export function endpointFor(a: QueuedAction): { path: string; body?: unknown } {
  const p = a.payload as Record<string, unknown>;
  if (!validAction(a)) throw new Error("Ungültige vorgemerkte Aktion.");
  switch (a.type) {
    case "resolve_conflict": return { path: `/api/conflicts/${p.conflictId}/resolve`, body: { choice: p.choice } };
    case "undo_batch": return { path: `/api/datasets/${p.datasetId}/history/batches/${encodeURIComponent(String(p.batch))}/undo` };
    case "revert_change": return { path: `/api/datasets/${p.datasetId}/history/changes/${p.changeId}/revert` };
    case "mark_run": return { path: `/api/kmk/runs/${p.runId}/mark`, body: { targets: p.targets, unmark: !!p.unmark } };
    case "worklog_create": return { path: "/api/worklog", body: { ...p, once: true } };
    case "cable_pull": {
      const { projectId, ...body } = p;
      return { path: `/api/cables/${projectId}/cable-pull`, body };
    }
  }
}

export interface FlushResult { done: number; failed: number; stopped: boolean }
let flushing: Promise<FlushResult> | null = null;

/** Führt vorgemerkte Aktionen der Reihe nach aus. Bei fehlender Verbindung/Anmeldung wird abgebrochen (nichts geht verloren). */
export function flushActions(): Promise<FlushResult> {
  flushing ??= runFlush().finally(() => { flushing = null; });
  return flushing;
}

async function runFlush(): Promise<FlushResult> {
  const result: FlushResult = { done: 0, failed: 0, stopped: false };
  const db = await getDb();
  for (const a of (await pendingActions()).filter(isMine)) {
    try {
      const { path, body } = endpointFor(a);
      await api(path, { method: "POST", ...(body !== undefined ? { body } : {}) });
      await db.put("actions", { ...a, status: "done", doneAt: Date.now(), attempts: a.attempts + 1, error: undefined });
      result.done++;
    } catch (e) {
      if (e instanceof OfflineError) { result.stopped = true; break; }
      if (e instanceof ApiError && (e.status === 401 || e.status >= 500)) {
        await db.put("actions", { ...a, attempts: a.attempts + 1, error: e.message }); // bleibt vorgemerkt
        result.stopped = true;
        break;
      }
      const message = e instanceof Error ? e.message : String(e);
      await db.put("actions", { ...a, status: "failed", attempts: a.attempts + 1, error: message });
      result.failed++;
    }
  }
  if (result.done || result.failed) notifyLocalChange();
  return result;
}

export async function retryAction(aid: number): Promise<void> {
  const db = await getDb();
  const a = await db.get("actions", aid);
  if (a) { await db.put("actions", { ...a, status: "pending", error: undefined }); notifyLocalChange(); }
}

export async function discardAction(aid: number): Promise<void> {
  await (await getDb()).delete("actions", aid);
  notifyLocalChange();
}

/** Erledigte Aktionen nach 7 Tagen entfernen. */
export async function pruneActions(now = Date.now(), keepMs = 7 * 24 * 3600 * 1000): Promise<void> {
  const db = await getDb();
  for (const a of await listActions()) if (a.status === "done" && a.doneAt && now - a.doneAt > keepMs && a.aid !== undefined) await db.delete("actions", a.aid);
}

// ---- Zwischenspeicher für Serverlisten (Konflikte, Verlauf, Exportläufe), damit sie offline lesbar sind ----

export interface Cached<T> { at: number; value: T }
export async function cacheSet<T>(key: string, value: T): Promise<void> {
  await (await getDb()).put("kv", { at: Date.now(), value } satisfies Cached<T>, `cache:${key}`);
}
export async function cacheGet<T>(key: string): Promise<Cached<T> | undefined> {
  return (await (await getDb()).get("kv", `cache:${key}`)) as Cached<T> | undefined;
}
