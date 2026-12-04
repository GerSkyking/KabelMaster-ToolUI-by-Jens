// Werktage ohne Bautagebuch: nachtragen oder als „kein Arbeitstag“ abhaken.
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { deDay, parseDay } from "../planning";

export interface Missing { project_id: number; project: string; days: string[] }

const label = (day: string) => `${parseDay(day).toLocaleDateString("de-DE", { weekday: "short" })} ${deDay(day)}`;

export function MissingList({ item, onWrite, onChanged }: { item: Missing; onWrite: (day: string) => void; onChanged: () => void }) {
  const [error, setError] = useState("");
  const skip = async (day: string) => {
    try {
      await api(`/api/diary/${item.project_id}/skip-day`, { method: "POST", body: { day } });
      onChanged();
    } catch (e) { setError(errorText(e)); }
  };
  return (
    <>
      {error && <p className="error">{error}</p>}
      <div className="reminder-days">
        {item.days.map((day) => (
          <span key={day}>
            <button type="button" title="Bericht schreiben" onClick={() => onWrite(day)}>{label(day)}</button>
            <button type="button" className="icon remove" aria-label={`${label(day)}: kein Arbeitstag`} title="Kein Arbeitstag" onClick={() => void skip(day)}>✕</button>
          </span>
        ))}
      </div>
    </>
  );
}

export function MissingReports({ projectId, onWrite }: { projectId: number; onWrite: (day: string) => void }) {
  const [item, setItem] = useState<Missing | null>(null);
  const load = useCallback(() => {
    api<Missing[]>("/api/diary/reminders")
      .then((all) => setItem(all.find((m) => m.project_id === projectId) ?? null))
      .catch(() => setItem(null));
  }, [projectId]);
  useEffect(load, [load]);
  if (!item) return null;
  return (
    <div className="banner warn">
      <p><b>{item.days.length === 1 ? "Für einen Tag fehlt der Bericht." : `Für ${item.days.length} Tage fehlt der Bericht.`}</b> Datum antippen zum Nachtragen, ✕ = an dem Tag wurde nicht gearbeitet.</p>
      <MissingList item={item} onWrite={onWrite} onChanged={load} />
    </div>
  );
}
