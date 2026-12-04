// Projekt-Übersicht: Stand je Liste und Querschnitt, offene Konflikte, Tagesbericht.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { OfflineError, api, errorText, fetchGet, saveBlob } from "../api";
import { LocalList, localProjectLists } from "../localProject";
import { cableReady, dailyReportText, dayTotals, forecastSheetsProject, overview as computeOverview } from "../overview";
import { xlsxBlob } from "../xlsx";
import { ReportCalendar } from "../components/ReportCalendar";
import { ConflictItem, ConflictList } from "../tools/ConflictsTab";
import { DatasetOverview, OverviewTable } from "../tools/OverviewTab";

function localDaysOf(lists: LocalList[] | null) {
  if (!lists) return undefined;
  const merged = new Map<string, { day: string; count: number; meters: number }>();
  for (const l of lists.filter((x) => cableReady(x.mapping, x.columns))) {
    for (const d of dayTotals(l.rows, l.mapping)) {
      const m = merged.get(d.day) ?? { day: d.day, count: 0, meters: 0 };
      merged.set(d.day, { day: d.day, count: m.count + d.count, meters: Math.round((m.meters + d.meters) * 100) / 100 });
    }
  }
  return [...merged.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

export function ProjectOverview({ projectId, canEdit }: { projectId: number; canEdit: boolean }) {
  const [data, setData] = useState<{ datasets: DatasetOverview[]; conflicts: number } | null>(null);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [error, setError] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [local, setLocal] = useState<LocalList[] | null>(null); // gesetzt, wenn der Server nicht erreichbar ist
  const localDays = useMemo(() => localDaysOf(local), [local]);

  const load = useCallback(async () => {
    try {
      setData(await api(`/api/projects/${projectId}/overview`));
      setConflicts(await api<ConflictItem[]>(`/api/projects/${projectId}/conflicts`));
      setLocal(null);
      setError("");
    } catch (e) {
      if (e instanceof OfflineError) {
        // Ohne Verbindung: Stand aus den auf diesem Gerät gespeicherten Listen berechnen
        const lists = await localProjectLists(projectId);
        setLocal(lists);
        setData({ conflicts: 0, datasets: lists.map((l) => ({ id: l.id, conflicts: 0, ...computeOverview(l.name, l.rows, l.columns, l.mapping, l.settings) })) });
        setError("Offline: Stand der auf diesem Gerät gespeicherten Listen (Konflikte brauchen Verbindung).");
      } else setError(errorText(e));
    }
  }, [projectId]);
  useEffect(() => void load(), [load]);

  const resolve = async (c: ConflictItem, choice: "server" | "proposed") => {
    try {
      await api(`/api/conflicts/${c.id}/resolve`, { method: "POST", body: { choice } });
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const exportForecast = async () => {
    try {
      if (local) {
        const parts = local.filter((l) => cableReady(l.mapping, l.columns)).map((l) => ({ name: l.name, rows: l.rows, mapping: l.mapping, settings: l.settings }));
        saveBlob({ blob: xlsxBlob(forecastSheetsProject(parts)), filename: `Prognose_Projekt_${new Date().toISOString().slice(0, 10)}.xlsx` });
        return;
      }
      saveBlob(await fetchGet(`/api/projects/${projectId}/forecast.xlsx`, "Prognose.xlsx"));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const report = async () => {
    try {
      if (local) {
        const iso = (s: string) => { const [y, m, d] = s.split("-").map(Number); return y ? { y, m, d } : null; };
        const text = local.filter((l) => cableReady(l.mapping, l.columns))
          .map((l) => dailyReportText(l.rows, l.mapping, l.name, start ? iso(start) : null, end ? iso(end) : null)).join("\n");
        saveBlob({ blob: new Blob(["\ufeff" + text], { type: "text/plain;charset=utf-8" }), filename: `Tagesbericht_Projekt_${new Date().toISOString().slice(0, 10)}.txt` });
        return;
      }
      const query = new URLSearchParams({ ...(start ? { start } : {}), ...(end ? { end } : {}) }).toString();
      saveBlob(await fetchGet(`/api/projects/${projectId}/report.txt${query ? `?${query}` : ""}`, "Tagesbericht.txt"));
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!data) return error ? <p className="error">{error}</p> : null;
  return (
    <section className="card">
      <h2>Stand der Listen</h2>
      {error && <p className="error">{error}</p>}
      {data.datasets.map((d) => (
        <div key={d.id}>
          <h3><Link to={`/datasets/${d.id}?tab=overview`}>{d.name}</Link>{d.conflicts > 0 && <Link className="badge" to={`/datasets/${d.id}?tab=conflicts`}>{d.conflicts} Konflikt(e)</Link>}</h3>
          <OverviewTable overview={d} />
        </div>
      ))}
      {!data.datasets.length && <p className="muted">Noch keine Liste importiert.</p>}
      {data.datasets.some((d) => d.ready) && (
        <>
          <div className="inline-form">
            <button onClick={() => void exportForecast()}>Prognose als Excel (alle Listen)</button>
          </div>
          <h3>Kabelzug-Bericht</h3>
          <ReportCalendar daysUrl={`/api/projects/${projectId}/report/days`} localDays={localDays} start={start} end={end} reloadKey={data}
            onChange={(a, b) => { setStart(a); setEnd(b); }} />
          <div className="inline-form">
            <button className="primary" onClick={() => void report()}>TXT-Bericht (alle Listen)</button>
          </div>
        </>
      )}
      {conflicts.length > 0 && (
        <>
          <h3>Offene Konflikte ({conflicts.length})</h3>
          {canEdit ? <ConflictList showDataset items={conflicts} onResolve={(c, ch) => void resolve(c, ch)} />
            : <p className="muted">Zum Entscheiden wird die Rolle „Bearbeiter“ benötigt.</p>}
        </>
      )}
    </section>
  );
}
