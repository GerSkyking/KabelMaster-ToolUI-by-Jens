// Einzelsuche, Stapelsuche und Farbmarkierung.
import { useMemo, useState } from "react";
import { saveBlob } from "../api";
import { tableToCsv } from "../localEngine";
import { payloadToPreview } from "../exportModel";
import { renderEach, saveFiles } from "../exportFiles";
import { PreviewPane } from "../components/PreviewPane";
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
            <input type="search" className="wide" placeholder="Suchbegriff (mind. 3 Zeichen)" value={term} onChange={(e) => setTerm(e.target.value)} />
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
  const [picked, setPicked] = useState("");
  const batch = config.batch;
  // Zähler, Vorschau und Export rechnen im Gerät (offline-fähig); online liefert der Server die Dateien
  const counts = useMemo(() => Object.fromEntries(batchCounts(rows, config).map((t) => [t.term, t.count])), [rows, config]);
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
            <TermList terms={config.batch_search_terms} onChange={(t) => update({ batch_search_terms: t })} onPick={(t) => setPicked(t === picked ? "" : t)} picked={picked} counts={counts} />
            <div className="fields">
              <ExactToggle config={config} update={update} />
              <label className="check"><input type="checkbox" checked={batch.result_column_enabled}
                onChange={(e) => update({ batch: { ...batch, result_column_enabled: e.target.checked } })} />Ergebnis-Spalte (tatsächlich getroffene Werte)</label>
              <label>Spaltenname<input value={batch.result_column_name} onChange={(e) => update({ batch: { ...batch, result_column_name: e.target.value } })} /></label>
              <label>Trennzeichen<input value={batch.separator} onChange={(e) => update({ batch: { ...batch, separator: e.target.value } })} /></label>
            </div>
          </section>
          <ColumnPanel config={config} update={update} />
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
          <PreviewPane payload={pickedPayload} resize={columnResize(config, update)} empty="Begriff anklicken, um die Treffer zu sehen." />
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
  const colors: Config[] = config.colors;
  const ccols: Config[] = config.color_columns;
  const terms: Config[] = config.color_search_terms;

  const nextId = (list: Config[]) => Math.max(0, ...list.map((c) => c.id)) + 1;
  const setColor = (id: number, change: Config) => update({ colors: colors.map((c) => (c.id === id ? { ...c, ...change } : c)) });
  const setTerm = (i: number, change: Config) => update({ color_search_terms: terms.map((t, j) => (j === i ? { ...t, ...change } : t)) });
  const [bulk, setBulk] = useState("");
  const [bulkColor, setBulkColor] = useState(colors[0]?.id ?? 1);

  return (
    <div className="tool">
      <TemplateBar tabId="highlight" config={config} columns={props.columns} onApply={replace} />
      <GlobalFieldsPanel globals={globals} onChange={setGlobals} />
      <div className="tool-grid">
        <div>
          <section className="card">
            <h3>Farben</h3>
            {colors.map((c) => (
              <div className="color-row" key={c.id}>
                <input type="color" aria-label="Farbe" value={c.color_hex} onChange={(e) => setColor(c.id, { color_hex: e.target.value })} />
                <input value={c.name} onChange={(e) => setColor(c.id, { name: e.target.value })} />
                <label>Deckkraft<input type="range" min={0} max={100} value={100 - c.alpha} onChange={(e) => setColor(c.id, { alpha: 100 - Number(e.target.value) })} /></label>
                <select value={c.column_id ?? ""} onChange={(e) => setColor(c.id, { column_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">keine Spalte</option>
                  {ccols.map((cc) => <option key={cc.id} value={cc.id}>{cc.name}</option>)}
                </select>
                <button className="icon danger" aria-label="Farbe entfernen" onClick={() => update({ colors: colors.filter((x) => x.id !== c.id), color_search_terms: terms.filter((t) => t.color_id !== c.id) })}>✕</button>
              </div>
            ))}
            <button onClick={() => update({ colors: [...colors, { id: nextId(colors), name: `Farbe ${colors.length + 1}`, color_hex: "#00AAFF", alpha: 30, column_id: null }] })}>+ Farbe</button>
          </section>
          <section className="card">
            <h3>Farbspalten (zusätzliche Ausgabespalten mit dem Farbnamen)</h3>
            {ccols.map((cc) => (
              <div className="inline-form" key={cc.id}>
                <input value={cc.name} onChange={(e) => update({ color_columns: ccols.map((x) => (x.id === cc.id ? { ...x, name: e.target.value } : x)) })} />
                <button className="link" onClick={() => update({ color_columns: ccols.filter((x) => x.id !== cc.id), colors: colors.map((c) => (c.column_id === cc.id ? { ...c, column_id: null } : c)) })}>✕</button>
              </div>
            ))}
            <button onClick={() => update({ color_columns: [...ccols, { id: nextId(ccols), name: `Farbe ${ccols.length + 1}`, width_px: 100 }] })}>+ Farbspalte</button>
          </section>
          <section className="card">
            <h3>Suchbegriffe mit Farbe</h3>
            <div className="inline-form">
              <textarea rows={2} placeholder="Begriffe (eine Zeile pro Begriff)" value={bulk} onChange={(e) => setBulk(e.target.value)} />
              <select value={bulkColor} onChange={(e) => setBulkColor(Number(e.target.value))}>{colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              <button disabled={!bulk.trim()} onClick={() => {
                const add = bulk.split(/\r?\n/).map((t) => t.trim()).filter(Boolean).map((term) => ({ term, enabled: true, color_id: bulkColor }));
                update({ color_search_terms: [...terms, ...add] });
                setBulk("");
              }}>Hinzufügen</button>
            </div>
            <ul className="plain term-grid with-select">
              {terms.map((t, i) => (
                <li key={i}>
                  <label className="check"><input type="checkbox" checked={t.enabled} onChange={(e) => setTerm(i, { enabled: e.target.checked })} />
                    <span className="swatch-dot" style={{ background: colors.find((c) => c.id === t.color_id)?.color_hex }} /><span className="term-text">{t.term}</span></label>
                  <select value={t.color_id} onChange={(e) => setTerm(i, { color_id: Number(e.target.value) })}>{colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <button className="icon" aria-label={`${t.term} entfernen`} onClick={() => update({ color_search_terms: terms.filter((_, j) => j !== i) })}>✕</button>
                </li>
              ))}
            </ul>
            <label>Ganze Zeile färben ab Treffern gleicher Farbe
              <input type="number" min={1} className="narrow" value={config.color_min_matches} onChange={(e) => update({ color_min_matches: Number(e.target.value) })} />
            </label>
          </section>
          <ColumnPanel config={config} update={update} />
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
