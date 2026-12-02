// Konflikte: zwei Personen haben dasselbe Feld unterschiedlich geändert - hier wird entschieden.
import { useCallback, useEffect, useState } from "react";
import { OfflineError, api, errorText } from "../api";
import { cacheGet, cacheSet, enqueueAction, pendingActions } from "../actions";
import { syncDataset } from "../sync";
import type { Backend } from "../sync";

export interface ConflictItem {
  id: number; dataset_id: number; dataset_name: string; row_number: number | null; label: string; field: string;
  base_value: unknown; server_value: unknown; server_by: string; server_at: string | null;
  proposed_value: unknown; proposed_by: string; proposed_at: string;
}

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "leer" : String(v));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("de-DE") : "");

export function ConflictList({ items, onResolve, showDataset, queued }: {
  items: ConflictItem[]; onResolve: (c: ConflictItem, choice: "server" | "proposed") => void; showDataset?: boolean;
  /** Konflikt-IDs, deren Entscheidung schon vorgemerkt ist (wird bei Verbindung ausgeführt) */
  queued?: Set<number>;
}) {
  if (!items.length) return <p className="muted">Keine offenen Konflikte.</p>;
  return (
    <ul className="plain conflicts">
      {items.map((c) => (
        <li key={c.id} className="card">
          {queued?.has(c.id) && <span className="chip warn">Entscheidung vorgemerkt – wird bei Verbindung ausgeführt</span>}{" "}
          <b>{showDataset ? `${c.dataset_name} · ` : ""}{c.label || `Zeile ${c.row_number}`}</b> · Feld „{c.field}“ <span className="muted">(vorher: {show(c.base_value)})</span>
          <div className="choice">
            <div>
              <div className="muted">Aktuell im System – {c.server_by || "?"}, {when(c.server_at)}</div>
              <b className="value">{show(c.server_value)}</b>
              <button disabled={queued?.has(c.id)} onClick={() => onResolve(c, "server")}>Diesen Wert behalten</button>
            </div>
            <div>
              <div className="muted">Vorschlag von {c.proposed_by}, {when(c.proposed_at)}</div>
              <b className="value">{show(c.proposed_value)}</b>
              <button className="primary" disabled={queued?.has(c.id)} onClick={() => onResolve(c, "proposed")}>Diesen Wert übernehmen</button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ConflictsTab({ backend, datasetId }: { backend: Backend; datasetId: number }) {
  const [items, setItems] = useState<ConflictItem[]>([]);
  const [queued, setQueued] = useState<Set<number>>(new Set());
  const [cachedAt, setCachedAt] = useState<number | null>(null); // gesetzt: Stand aus dem Zwischenspeicher (offline)
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const refreshQueued = useCallback(async () => {
    const list = await pendingActions(backend.key);
    setQueued(new Set(list.filter((a) => a.type === "resolve_conflict").map((a) => Number(a.payload.conflictId))));
  }, [backend.key]);

  const load = useCallback(async () => {
    try {
      const list = await api<ConflictItem[]>(`/api/datasets/${datasetId}/conflicts`);
      setItems(list);
      setCachedAt(null);
      setError("");
      await cacheSet(`conflicts:${datasetId}`, list);
    } catch (e) {
      if (e instanceof OfflineError) {
        const cached = await cacheGet<ConflictItem[]>(`conflicts:${datasetId}`);
        setItems(cached?.value ?? []);
        setCachedAt(cached?.at ?? 0);
      } else setError(errorText(e));
    }
    await refreshQueued();
  }, [datasetId, refreshQueued]);
  useEffect(() => void load(), [load]);

  const resolve = async (c: ConflictItem, choice: "server" | "proposed") => {
    setError("");
    setMessage("");
    try {
      await api(`/api/conflicts/${c.id}/resolve`, { method: "POST", body: { choice } });
      await syncDataset(backend).catch(() => undefined);
      await load();
    } catch (e) {
      if (e instanceof OfflineError) {
        // Ohne Verbindung: dauerhaft vormerken (auch in der Sicherung), bei Verbindung wird es ausgeführt
        await enqueueAction({
          dsKey: backend.key, type: "resolve_conflict", payload: { conflictId: c.id, choice },
          title: `Konflikt ${c.label || `Zeile ${c.row_number}`} · ${c.field}: ${choice === "proposed" ? "Vorschlag übernehmen" : "aktuellen Wert behalten"}`,
        });
        await refreshQueued();
        setMessage("Entscheidung vorgemerkt. Sie wird bei Verbindung automatisch ausgeführt.");
      } else setError(errorText(e));
    }
  };
  return (
    <div className="tool">
      {error && <div className="banner error">{error}</div>}
      {message && <div className="banner">{message}</div>}
      {cachedAt !== null && (
        <div className="banner warn">Ohne Verbindung: Stand {cachedAt ? new Date(cachedAt).toLocaleString("de-DE") : "unbekannt"}. Entscheidungen werden vorgemerkt und bei Verbindung ausgeführt.</div>
      )}
      <p className="muted">Ändern zwei Personen dasselbe Feld, bleibt zunächst der Wert im System stehen. Hier entscheidet jemand, welcher Wert gilt.</p>
      <ConflictList items={items} queued={queued} onResolve={(c, ch) => void resolve(c, ch)} />
    </div>
  );
}