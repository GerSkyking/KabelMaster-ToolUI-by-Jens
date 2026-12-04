// Einzelsuche, Stapelsuche und Farbmarkierung.
import { useMemo, useState } from "react";
import { saveBlob } from "../api";
import { tableToCsv } from "../localEngine";
import { payloadToPreview } from "../exportModel";
import { renderEach, saveFiles } from "../exportFiles";
import { PreviewPane } from "../components/PreviewPane";
import { HighlightPanels } from "./HighlightPanels";
import { batchCounts, batchPayload, batchTerms, highlight, searchPayload } from "../localTools";
import { useLocalRows } from "../useLocalRows";
import {
  ColumnPanel, Config, FormatChoice, GlobalFieldsPanel, Notice, OutputPanel, TablePayload, TemplateBar,
  TermList, columnResize, requestBody, useGlobals, useToolApi, useToolConfig,
} from "./common";
import type { ToolProps } from "./types";

function useSetup({ datasetId, columns, creator }: ToolProps, tab: string) {
  const cfg = useToolConfig(datasetId, tab, columns);
  const [globals, setGlobals] = useGlobals(creator);
  return { ...cfg, globals, setGlobals };
}

function ExactToggle({ config, update }: { config: Config; update: (p: Config) => void }) {
  return (
    <label className="check" title="Aus: Teiltreffer, aber „ResMS“ zählt nicht bei „Res“. An: die ganze Zelle muss gleich sein.">
      <input type="checkbox" checked={!!config.exact_match} onChange={(e) => update({ exact_match: e.target.checked })} />
      Exakter Treffer (ganze Zelle)
    </label>
  );
}

function CsvButton({ table, name }: { table: TablePayload | null; name: string }) {
  return (
    <button disabled={!table || !table.rows.length} title="Funktioniert auch ohne Verbindung"
      onClick={() => table && saveBlob({ blob: new Blob([tableToCsv(table)], { type: "text/csv;charset=utf-8" }), filename: `${name}.csv` })}>
      CSV
    </button>
  );
}
export function SearchTool(props: ToolProps) {
  const { config, update, replace, globals, setGlobals } = useSetup(props, "single_search");
  const api = useToolApi(props.backend, props.datasetId, "search");
  const { rows } = useLocalRows(props.backend);
  const [term, setTerm] = useState("");
  const [formats, setFormats] = useState(["xlsx"]);
  // Vorschau und Export rechnen im Gerät (offline-fähig); online liefert der Server die Dateien
  const payload = useMemo(() => searchPayload(rows, config, globals, props.name, term), [rows, config, globals, props.name, term]);
  const table = useMemo<TablePayload | null>(() => (payload ? payloadToPreview(payload) : null), [payload]);

  return (
    <div className="tool">
      <TemplateBar tabId="single_search" config={config} columns={props.columns} onApply={replace} />
      <GlobalFieldsPanel globals={globals} onChange={setGlobals} />
      <div className="tool-grid">
        <div>
          <ColumnPanel config={config} update={update} />
          <OutputPanel config={config} update={update} />
        </div>
        <section className="card">
          <div className="inline-form">
            <input type="search" className="wide" aria-label="Suchbegriff" placeholder="Suchbegriff (mind. 3 Zeichen)" value={term} onChange={(e) => setTerm(e.target.value)} />
            <ExactToggle config={config} update={update} />
            <CsvButton table={table} name="Suche" />
            <FormatChoice formats={formats} onChange={setFormats} />
            <button className="primary" disabled={api.busy || term.trim().length < 3 || !formats.length}
              onClick={() => void api.exportFile(requestBody(config, globals, { term, formats }), "Suche",
                () => (payload ? saveFiles(renderEach([{ name: term, payload }], formats), "Suche") : undefined))}>Exportieren</button>
          </div>
          <Notice error={api.error} />
          <PreviewPane payload={payload} resize={columnResize(config, update)} empty="Mindestens 3 Zeichen eingeben, dann erscheinen die Treffer." />
        </section>
      </div>
    </div>
  );
}

export function BatchTool(props: ToolProps) {
  const { config, update, replace, globals, setGlobals } = useSetup(props, "batch_search");
  const api = useToolApi(props.backend, props.datasetId, "batch");
  const { rows } = useLocalRows(props.backend);
  const [formats, setFormats] = useState(["xlsx"]);
  const [chosen, setChosen] = useState("");
  const batch = config.batch;
  // Zähler, Vorschau und Export rechnen im Gerät (offline-fähig); online liefert der Server die Dateien
  const counts = useMemo(() => Object.fromEntries(batchCounts(rows, config).map((t) => [t.term, t.count])), [rows, config]);
  const terms = useMemo(() => batchTerms(config), [config]);
  // Wie bei der Farbmarkierung ist die Vorschau sofort da: ohne Auswahl der erste Begriff mit Treffern
  const picked = terms.includes(chosen) ? chosen : (terms.find((t) => counts[t]) ?? terms[0] ?? "");
  const pickedPayload = useMemo(() => (picked ? batchPayload(rows, config, globals, props.name, picked) : null), [rows, config, globals, props.name, picked]);
  const table = useMemo<TablePayload | null>(() => (pickedPayload ? payloadToPreview(pickedPayload) : null), [pickedPayload]);
  const exportLocal = (terms: string[], zipName: string) => () =>
    saveFiles(renderEach(terms.map((t) => ({ name: t, payload: batchPayload(rows, config, globals, props.name, t) })), formats), zipName);

  const active = (config.batch_search_terms as { enabled: boolean }[]).filter((t) => t.enabled).length;
  return (
    <div className="tool">
      <TemplateBar tabId="batch_search" config={config} columns={props.columns} onApply={replace} />
      <GlobalFieldsPanel globals={globals} onChange={setGlobals} />
      <div className="tool-grid">
        <div>
          <section className="card">
            <h3>Suchbegriffe</h3>
            <TermList terms={config.batch_search_terms} onChange={(t) => update({ batch_search_terms: t })} onPick={setChosen} picked={picked} counts={counts} />
            <div className="fields">
              <ExactToggle config={config} update={update} />
              <label className="check"><input type="checkbox" checked={batch.result_column_enabled}
                onChange={(e) => update({ batch: { ...batch, result_column_enabled: e.target.checked } })} />Ergebnis-Spalte (tatsächlich getroffene Werte)</label>
              <label>Spaltenname<input value={batch.result_column_name} onChange={(e) => update({ batch: { ...batch, result_column_name: e.target.value } })} /></label>
              <label>Trennzeichen<input value={batch.separator} onChange={(e) => update({ batch: { ...batch, separator: e.target.value } })} /></label>
            </div>
          </section>
          <ColumnPanel config={config} update={update} result />
          <OutputPanel config={config} update={update} />
        </div>
        <section className="card">
          <div className="inline-form">
            <FormatChoice formats={formats} onChange={setFormats} />
            <button className="primary" disabled={api.busy || !active || !formats.length}
              onClick={() => void api.exportFile(requestBody(config, globals, { formats }), "Stapelsuche", exportLocal(batchTerms(config), "Stapelsuche"))}>Alle {active} Begriffe exportieren (ZIP)</button>
            {picked && <CsvButton table={table} name={picked} />}
            {picked && <button disabled={api.busy || !formats.length}
              onClick={() => void api.exportFile(requestBody(config, globals, { formats, term: picked }), picked, exportLocal([picked], picked))}>Nur „{picked}“</button>}
          </div>
          <Notice error={api.error} />
          {terms.length > 0 && (
            <div className="term-picker" role="group" aria-label="Vorschau für Suchbegriff">
              {terms.map((t) => (
                <button key={t} className={`${t === picked ? "active" : ""}${counts[t] ? "" : " empty"}`} aria-pressed={t === picked}
                  title={`${counts[t] ?? 0} Treffer`} onClick={() => setChosen(t)}>
                  <span className="term-text">{t}</span><span className="chip">{counts[t] ?? 0}</span>
                </button>
              ))}
            </div>
          )}
          <PreviewPane payload={pickedPayload} resize={columnResize(config, update)}
            empty={terms.length ? `Keine Treffer für „${picked}“.` : "Suchbegriffe hinzufügen, dann erscheint hier die Vorschau."} />
        </section>
      </div>
    </div>
  );
}

export function HighlightTool(props: ToolProps) {
  const { config, update, replace, globals, setGlobals } = useSetup(props, "highlight");
  const api = useToolApi(props.backend, props.datasetId, "highlight");
  const [formats, setFormats] = useState(["xlsx"]);
  const { rows } = useLocalRows(props.backend);
  const payload = useMemo(() => highlight(rows, config, globals, props.name), [rows, config, globals, props.name]);
  return (
    <div className="tool">
      <TemplateBar tabId="highlight" config={config} columns={props.columns} onApply={replace} />
      <GlobalFieldsPanel globals={globals} onChange={setGlobals} />
      <div className="tool-grid">
        <div>
          <HighlightPanels config={config} update={update} />
          <ColumnPanel config={config} update={update} extras />
          <OutputPanel config={config} update={update} />
        </div>
        <section className="card">
          <div className="inline-form">
            <FormatChoice formats={formats} onChange={setFormats} />
            <button className="primary" disabled={api.busy || !formats.length}
              onClick={() => void api.exportFile(requestBody(config, globals, { formats }), "Farbmarkierung",
                () => (payload ? saveFiles(renderEach([{ name: "Farbmarkierung", payload }], formats), "Farbmarkierung") : undefined))}>Exportieren</button>
          </div>
          <Notice error={api.error} />
          <PreviewPane payload={payload} resize={columnResize(config, update)} />
        </section>
      </div>
    </div>
  );
}
