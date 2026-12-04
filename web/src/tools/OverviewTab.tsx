// Übersicht: gezogene/fehlende Kabel je Querschnitt, Prognose, Tagesbericht, Konflikte.
import { useEffect, useMemo, useState } from "react";
import { errorText, saveBlob } from "../api";
import type { Mapping } from "../cable";
import { ReportCalendar } from "../components/ReportCalendar";
import { editRow, getDb } from "../db";
import { FORECAST_COLUMN, RouteMode, dailyReportText, dayTotals, forecastPatch, forecastSheets, overview as computeOverview } from "../overview";
import { syncDataset } from "../sync";
import { useLocalRows } from "../useLocalRows";
import { xlsxBlob } from "../xlsx";
import type { ToolProps } from "./types";

export interface Section {
  label: string; total: number; done: number; open: number; percent: number; planned_m: number; done_m: number;
  predicted_open_m: number; forecast_m: number; delta_m: number; delta_percent: number;
  basis: { route: number; ratio: number; soll: number };
}
export interface DatasetOverview {
  id: number; name: string; ready: boolean; conflicts: number; sections?: Section[]; total?: Section;
  has_routes?: boolean; route_mode?: RouteMode; labeled?: { "1": number; "2": number; rows: number };
}

const fmt = (n: number, digits = 1) => n.toLocaleString("de-DE", { maximumFractionDigits: digits });
const signed = (n: number) => `${n > 0 ? "+" : ""}${fmt(n)}`;

export function OverviewTable({ overview }: { overview: DatasetOverview }) {
  if (!overview.ready || !overview.sections || !overview.total) {
    return <p className="muted">Für „{overview.name}“ fehlt die Spaltenzuordnung (Liste öffnen → Kabelzug → Spalten).</p>;
  }
  const rows = [...overview.sections, overview.total];
  return (
    <div className="table-wrap">
      <table className="analysis">
        <thead>
          <tr>
            <th>Querschnitt</th><th>Gezogen</th><th>Fehlt</th><th>Stand</th><th>Soll (m)</th><th>Gezogen (m)</th>
            <th>Prognose offen (m)</th><th>Prognose gesamt (m)</th><th>Abweichung</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s, i) => (
            <tr key={s.label} className={i === rows.length - 1 ? "total" : ""}>
              <td>{s.label}</td>
              <td>{s.done} / {s.total}</td>
              <td>{s.open}</td>
              <td className="bar-cell"><div className="bar"><div style={{ width: `${s.percent}%` }} /></div>{fmt(s.percent)} %</td>
              <td>{fmt(s.planned_m)}</td>
              <td>{fmt(s.done_m)}</td>
              <td title={`Grundlage: ${s.basis.route} gleiche Strecke, ${s.basis.ratio} Verhältnis, ${s.basis.soll} Soll`}>{fmt(s.predicted_open_m)}</td>
              <td>{fmt(s.forecast_m)}</td>
              <td className={s.delta_m > 0 ? "warn" : ""}>{signed(s.delta_m)} m ({signed(s.delta_percent)} %)</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
const isoDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return y ? { y, m, d } : null; };
const today = () => new Date().toISOString().slice(0, 10);

export function OverviewTab({ backend, datasetId, name, columns, mapping, settings, hasRoutes }: ToolProps & { hasRoutes: boolean }) {
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const { rows } = useLocalRows(backend);
  const map = mapping as Mapping;
  const cs = (settings ?? {}) as Record<string, number | boolean | string>;

  // Alles rechnet im Gerät (offline-fähig): Zahlen, Prognose, Excel und Bericht
  const overview = useMemo<DatasetOverview>(
    () => ({ id: datasetId, conflicts: 0, ...computeOverview(name, rows, columns, map, cs) }),
    [datasetId, name, rows, columns, map, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const days = useMemo(() => dayTotals(rows, map), [rows, map]);
  useEffect(() => { void getDb().then((db) => db.get("datasets", backend.key)).then((s) => setCanEdit(!!s?.canEdit)); }, [backend.key]);

  const writeForecast = async () => {
    setMessage("");
    try {
      const db = await getDb();
      const state = await db.get("datasets", backend.key);
      if (!state) return;
      let column = state.settings.mapping?.forecast;
      if (!column || !state.columns.includes(column)) {
        column = FORECAST_COLUMN;
        await db.put("datasets", {
          ...state,
          columns: state.columns.includes(column) ? state.columns : [...state.columns, column],
          pendingColumns: state.columns.includes(column) ? state.pendingColumns : [...state.pendingColumns, column],
          settings: { ...state.settings, mapping: { ...state.settings.mapping, forecast: column } }, settingsDirty: true,
        });
      }
      const patch = forecastPatch(rows, map, cs, column, false);
      for (const [id, length] of patch) await editRow(backend.key, id, { [column]: length });
      setMessage(`${patch.size} Prognosewerte in die Spalte „${column}“ geschrieben.`);
      await syncDataset(backend).catch(() => undefined); // offline: bleibt vorgemerkt und wird später übertragen
    } catch (e) {
      setError(errorText(e));
    }
  };
  const setRouteMode = async (mode: RouteMode) => {
    setError("");
    try {
      const db = await getDb();
      const state = await db.get("datasets", backend.key);
      if (!state) return;
      await db.put("datasets", { ...state, settings: { ...state.settings, forecast_route: mode }, settingsDirty: true });
    } catch (e) {
      setError(errorText(e));
    }
  };
  const exportForecast = () => {
    setError("");
    saveBlob({ blob: xlsxBlob(forecastSheets(rows, map, cs)), filename: `Prognose_${name}_${today()}.xlsx` });
  };
  const report = () => {
    setError("");
    const text = dailyReportText(rows, map, name, start ? isoDay(start) : null, end ? isoDay(end) : null);
    saveBlob({ blob: new Blob(["\ufeff" + text], { type: "text/plain;charset=utf-8" }), filename: `Tagesbericht_${name}_${today()}.txt` });
  };

  return (
    <div className="tool">
      {error && <div className="banner error">{error}</div>}
      {message && <div className="banner">{message}</div>}
      <section className="card">
        <h3>Kabel je Querschnitt</h3>
        <OverviewTable overview={overview} />
        {!hasRoutes && <p className="muted">Hinweis: Ohne zugeordnete Spalten „Ziel 1/Ziel 2“ (Reiter Kabelzug → Spalten) nutzt die Prognose nur das Verhältnis Ist/Soll je Querschnitt.</p>}
        <p className="muted">
          Prognose: Kabel mit gleichem Querschnitt und gleicher Strecke sind gleich lang – Grundlage sind die ersten bis zu 3 gezogenen Kabel dieser Strecke.{" "}
          {(overview.route_mode ?? "cabinet") === "cabinet"
            ? <>Verglichen wird <b>von Schrank zu Schrank</b>; Klemmleiste und Klemme spielen keine Rolle (z. B. „=E05+SC15-X130:5“ zählt als „=E05+SC15“).</>
            : <>Verglichen wird der <b>exakte Zieltext</b> inklusive Klemmleiste.</>}
        </p>
        {hasRoutes && (
          <div className="filters">
            <span>Strecke vergleichen:</span>
            {([["cabinet", "Schrank zu Schrank"], ["exact", "Exakter Zieltext"]] as [RouteMode, string][]).map(([m, label]) => (
              <button key={m} disabled={!canEdit} className={(overview.route_mode ?? "cabinet") === m ? "active" : ""} onClick={() => void setRouteMode(m)}>{label}</button>
            ))}
          </div>
        )}
        {overview.labeled && <p>Beschriftet: Ziel 1 {overview.labeled["1"] ?? 0} von {overview.labeled.rows}, Ziel 2 {overview.labeled["2"] ?? 0} von {overview.labeled.rows}</p>}
        <div className="inline-form">
          <button onClick={exportForecast} disabled={!overview.ready}>Prognose als Excel</button>
          {canEdit && <button onClick={() => void writeForecast()} disabled={!overview.ready}>Prognose in Liste schreiben</button>}
        </div>
      </section>
      <section className="card">
        <h3>Kabelzug-Bericht (TXT)</h3>
        <p className="muted">Pro Tag: gezogene Kabel und Meter je Querschnitt, darunter jedes Kabel mit seiner Länge. Tag im Kalender antippen (markierte Tage: Anzahl gezogener Kabel).</p>
        <ReportCalendar localDays={days} start={start} end={end} reloadKey={days} onChange={(a, b) => { setStart(a); setEnd(b); }} />
        <div className="inline-form">
          <button className="primary" onClick={report} disabled={!overview.ready}>Bericht herunterladen</button>
        </div>
      </section>
    </div>
  );
}