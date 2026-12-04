// Gemeinsame Bausteine der Werkzeug-Reiter (Konfiguration, Vorlagen, Tabellenvorschau, Export).
import { RemoveButton } from "../components/Controls";
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnResize } from "../components/PreviewPane";
import { OfflineError, api, errorText, fetchFile, saveBlob } from "../api";
import { Backend, syncDataset } from "../sync";
import { TemplateBar } from "./TemplateBar";

export { TemplateBar };
import { initialLocalConfig, rememberLastConfig } from "../localTemplates";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Config = Record<string, any>;

export interface ColumnCfg {
  name: string;
  search_enabled: boolean;
  output_enabled: boolean;
  output_order: number;
  width_px: number;
}

export const DISPLAY_DEFAULTS = {
  font_size: 10, alternate_row_colors: false, landscape: false, row_height_px: 20, header_font_size: 10,
  header_row_height_px: 20, word_wrap: true, min_font_size: 5,
};

export const TOOL_OF_TAB: Record<string, string> = {
  single_search: "search", batch_search: "batch", highlight: "highlight", kmk: "kmk", cabinet: "cabinet",
};

export function defaults(columns: string[]): Config {
  return {
    columns: columns.map((name, i) => ({ name, search_enabled: true, output_enabled: true, output_order: i, width_px: 120 })),
    sort: { column: null, ascending: true },
    separator: { enabled: false, column: null, height_px: 10 },
    display: { ...DISPLAY_DEFAULTS },
    batch_search_terms: [],
    batch: { result_column_enabled: false, result_column_name: "Ergebnis", separator: "*" },
    colors: [
      { id: 1, name: "Gelb", color_hex: "#FFFF00", alpha: 30, column_id: null },
      { id: 2, name: "Rot", color_hex: "#FF0000", alpha: 50, column_id: null },
      { id: 3, name: "Grün", color_hex: "#00FF00", alpha: 20, column_id: null },
    ],
    color_columns: [],
    color_search_terms: [],
    color_min_matches: 2,
    kmk_config: {
      kmk_type: { name: "KMK-2", height_mm: 8, width_mm: 29 }, font_size_pt: 6, frame_enabled: true, frame_width_pt: 0.5,
      frame_color: "#000000", frame_padding_pt: 2, header_mode: "first_field", seamless: true, include_reste: true,
      auto_shrink: true, min_font_size_pt: 3, label_content: {},
    },
    cabinet_config: {
      formats: [
        { pattern: "+XX", enabled: true, with_field: false }, { pattern: "xx+XX", enabled: false, with_field: true },
        { pattern: "xx-XX", enabled: false, with_field: true }, { pattern: "-XX", enabled: false, with_field: false },
      ],
      cabinet_column: true, fields: { E: false, J: false, H: false }, custom_fields: "",
    },
  };
}

/** Fügt neue Dataset-Spalten hinzu und entfernt verschwundene, ohne die übrige Konfiguration anzufassen. */
export function reconcile(config: Config, columns: string[]): Config {
  const known = new Map<string, ColumnCfg>((config.columns ?? []).map((c: ColumnCfg) => [c.name, c]));
  let order = Math.max(-1, ...[...known.values()].map((c) => c.output_order)) + 1;
  const merged = columns.map((name) => known.get(name) ?? { name, search_enabled: true, output_enabled: true, output_order: order++, width_px: 120 });
  return { ...config, columns: merged };
}

const storageKey = (datasetId: number, tab: string) => `uwkm:cfg:${datasetId}:${tab}`;

function readStorage<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Speicher nicht verfügbar - die Einstellung gilt dann nur für diese Sitzung */
  }
}

export function useToolConfig(datasetId: number, tab: string, columns: string[]) {
  const [config, setConfig] = useState<Config>(() => {
    let stored = readStorage<Config>(storageKey(datasetId, tab));
    if (!stored && datasetId < 0) { // Datei ohne Projekt, erstes Öffnen: passende Vorlage bzw. zuletzt benutzte Einstellungen
      const start = initialLocalConfig(tab, columns);
      stored = start.data;
      if (start.from) writeStorage(`uwkm:applied:${datasetId}:${tab}`, start.from);
    }
    return reconcile({ ...defaults(columns), ...(stored ?? {}) }, columns);
  });
  const columnsKey = columns.join("\u0001");
  useEffect(() => setConfig((c) => reconcile(c, columns)), [columnsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    writeStorage(storageKey(datasetId, tab), config);
    if (datasetId < 0) rememberLastConfig(tab, config);
  }, [config, datasetId, tab]);
  const update = useCallback((partial: Config) => setConfig((c) => ({ ...c, ...partial })), []);
  const replace = useCallback((next: Config) => setConfig(reconcile({ ...defaults(columns), ...next }, columns)), [columns]);
  return { config, update, replace };
}

// ---- Globale Felder (Datum, Ersteller, ...) ----

export interface GlobalField { value: string; enabled: boolean }
export type Globals = Record<"date" | "creator" | "company" | "project" | "location", GlobalField>;
const GLOBAL_KEY = "uwkm:globals";

export function useGlobals(creator: string) {
  const [globals, setGlobals] = useState<Globals>(() => {
    const saved = readStorage<Globals>(GLOBAL_KEY);
    const base: Globals = {
      date: { value: new Date().toISOString().slice(0, 10), enabled: true },
      creator: { value: creator, enabled: true }, company: { value: "", enabled: true },
      project: { value: "", enabled: true }, location: { value: "", enabled: true },
    };
    return saved ? { ...base, ...saved, date: { value: new Date().toISOString().slice(0, 10), enabled: saved.date?.enabled ?? true } } : base;
  });
  useEffect(() => writeStorage(GLOBAL_KEY, globals), [globals]);
  return [globals, setGlobals] as const;
}

const GLOBAL_LABELS: Record<keyof Globals, string> = {
  date: "Datum", creator: "Ersteller", company: "Firma", project: "Projekt / Funktion", location: "Ort",
};

export function GlobalFieldsPanel({ globals, onChange }: { globals: Globals; onChange: (g: Globals) => void }) {
  return (
    <details className="card">
      <summary>Kopfzeile und Dateiname (Datum, Ersteller, Firma …)</summary>
      <div className="fields">
        {(Object.keys(GLOBAL_LABELS) as (keyof Globals)[]).map((key) => (
          <label key={key}>
            {GLOBAL_LABELS[key]}
            <span className="field-with-check">
              <input aria-label={GLOBAL_LABELS[key]} value={globals[key].value} onChange={(e) => onChange({ ...globals, [key]: { ...globals[key], value: e.target.value } })} />
              <input aria-label={`${GLOBAL_LABELS[key]} in Export übernehmen`} type="checkbox" title="in Export übernehmen" checked={globals[key].enabled}
                onChange={(e) => onChange({ ...globals, [key]: { ...globals[key], enabled: e.target.checked } })} />
            </span>
          </label>
        ))}
      </div>
    </details>
  );
}

// ---- Spaltenbreiten per Ziehen in der Vorschau ----

/** Ordnet die Überschrift der Vorschau der Daten- bzw. Farbspalte zu; deren `width_px` gilt auch für Excel und PDF. */
export function columnResize(config: Config, update: (c: Config) => void): ColumnResize {
  const cols: (ColumnCfg & { display_name?: string })[] = config.columns ?? [];
  const colorCols: { name: string }[] = config.color_columns ?? [];
  const isData = (c: ColumnCfg & { display_name?: string }, label: string) => (c.display_name || c.name) === label;
  return {
    can: () => true,
    set: (label, width) => update(
      cols.some((c) => isData(c, label)) ? { columns: cols.map((c) => (isData(c, label) ? { ...c, width_px: width } : c)) }
      : colorCols.some((c) => c.name === label) ? { color_columns: colorCols.map((c) => (c.name === label ? { ...c, width_px: width } : c)) }
      // erzeugte Spalten (Ergebnis, Schrank, X-Feld) stehen nicht in der Spaltenliste
      : { generated_widths: { ...config.generated_widths, [label]: width } }),
  };
}

// ---- Spalten und Ausgabe ----

/** Eine Zeile der Spaltentabelle: Datenspalte der Liste oder (Farbmarkierung) Zusatzspalte. */
interface PanelRow { key: string; label: string; extra?: string; search?: boolean; output: boolean; order: number }

const EXTRA_KIND: Record<string, string> = { color: "Farbname", empty: "Zusatzspalte", len: "Autosumme", from: "Autosumme Von", to: "Autosumme Bis" };

const RESULT_KEY = "result:";

/**
 * extras: auch die Zusatzspalten der Farbmarkierung (config.color_columns) zeigen - Ausgabe und Reihenfolge, keine Suche.
 * result: auch die Ergebnis-Spalte der Stapelsuche (config.batch) - Ausgabe schaltet sie an/aus, Position in result_column_order.
 */
export function ColumnPanel({ config, update, search = true, extras = false, result = false }: {
  config: Config; update: (c: Config) => void; search?: boolean; extras?: boolean; result?: boolean;
}) {
  const cols: ColumnCfg[] = config.columns;
  const ccols: Config[] = extras ? (config.color_columns ?? []) : [];
  const batch: Config = config.batch ?? {};
  const resultName = String(batch.result_column_name || "Ergebnis");
  // Heißt eine Datenspalte schon so, nutzen beide Export-Wege diese Spalte und hängen keine neue an
  const withResult = result && !cols.some((c) => c.name === resultName);
  // Zusatzspalten ohne eigene Position stehen hinter den Datenspalten (wie beim Export)
  const nextOrder = Math.max(-1, ...cols.filter((c) => c.output_enabled).map((c) => c.output_order)) + 1;
  const rows: PanelRow[] = [
    ...cols.map((c) => ({ key: c.name, label: c.name, search: c.search_enabled, output: c.output_enabled, order: c.output_order })),
    ...ccols.map((cc, i) => ({ key: `extra:${cc.id}`, label: cc.name, extra: EXTRA_KIND[cc.kind ?? "color"] ?? "Zusatzspalte",
      output: cc.output_enabled !== false, order: cc.output_order ?? nextOrder + i })),
    ...(withResult ? [{ key: RESULT_KEY, label: resultName, extra: "Ergebnis-Spalte", output: !!batch.result_column_enabled,
      // ohne eigene Position hinter allen Datenspalten (wie beim Export)
      order: batch.result_column_order ?? Math.max(-1, ...cols.map((c) => c.output_order)) + 1 }] : []),
  ];
  const ordered = [...rows].sort((a, b) => a.order - b.order);
  const ccId = (key: string) => (key.startsWith("extra:") ? Number(key.slice(6)) : null);

  /** Änderungen für Daten- und Zusatzspalten in einem Schritt übernehmen. */
  const apply = (change: (r: PanelRow) => Partial<Pick<PanelRow, "search" | "output" | "order">>) => {
    const next: Config = {
      columns: cols.map((c) => {
        const ch = change(rows.find((r) => r.key === c.name)!);
        return { ...c, ...(ch.search !== undefined && { search_enabled: ch.search }), ...(ch.output !== undefined && { output_enabled: ch.output }), ...(ch.order !== undefined && { output_order: ch.order }) };
      }),
    };
    if (ccols.length) next.color_columns = ccols.map((cc) => {
      const ch = change(rows.find((r) => ccId(r.key) === cc.id)!);
      return { ...cc, ...(ch.output !== undefined && { output_enabled: ch.output }), ...(ch.order !== undefined && { output_order: ch.order }) };
    });
    if (withResult) {
      const ch = change(rows.find((r) => r.key === RESULT_KEY)!);
      if (ch.output !== undefined || ch.order !== undefined) next.batch = {
        ...batch, ...(ch.output !== undefined && { result_column_enabled: ch.output }), ...(ch.order !== undefined && { result_column_order: ch.order }) };
    }
    update(next);
  };
  const move = (key: string, dir: -1 | 1) => {
    const list = ordered.map((r) => r.key);
    const i = list.indexOf(key), j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    apply((r) => ({ order: list.indexOf(r.key) }));
  };
  const set = (key: string, change: Partial<Pick<PanelRow, "search" | "output">>) => apply((r) => (r.key === key ? change : {}));
  const all = (field: "search" | "output", value: boolean) => apply((r) => (field === "search" && r.extra ? {} : { [field]: value }));
  return (
    <details className="card" open>
      <summary>Spalten ({rows.filter((r) => r.output).length} von {rows.length} in der Ausgabe)</summary>
      <div className="table-wrap tall">
        <table className="column-table">
          <thead>
            <tr>
              <th>Spalte</th>
              {search && <th>Suche<span className="head-links"><button className="link" onClick={() => all("search", true)}>alle</button><button className="link" onClick={() => all("search", false)}>keine</button></span></th>}
              <th>Ausgabe<span className="head-links"><button className="link" onClick={() => all("output", true)}>alle</button><button className="link" onClick={() => all("output", false)}>keine</button></span></th>
              <th>Reihenfolge</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((r) => (
              <tr key={r.key}>
                <td>{r.label}{r.extra && <> <span className="chip">{r.extra}</span></>}</td>
                {search && <td>{r.extra ? <span className="muted" aria-label="nicht durchsuchbar">–</span>
                  : <input aria-label={`${r.label} durchsuchen`} type="checkbox" checked={!!r.search} onChange={(e) => set(r.key, { search: e.target.checked })} />}</td>}
                <td><input aria-label={`${r.label} ausgeben`} type="checkbox" checked={r.output} onChange={(e) => set(r.key, { output: e.target.checked })} /></td>
                <td className="move"><button className="icon" aria-label={`${r.label} nach oben`} onClick={() => move(r.key, -1)}>↑</button><button className="icon" aria-label={`${r.label} nach unten`} onClick={() => move(r.key, 1)}>↓</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function OutputPanel({ config, update }: { config: Config; update: (c: Config) => void }) {
  const names: string[] = config.columns.map((c: ColumnCfg) => c.name);
  const sort = config.sort, sep = config.separator, d = config.display;
  const setDisplay = (change: Config) => update({ display: { ...d, ...change } });
  return (
    <details className="card">
      <summary>Sortierung, Trennzeilen und Darstellung</summary>
      <div className="fields">
        <label>Sortieren nach
          <span className="inline">
            <select value={sort.column ?? ""} onChange={(e) => update({ sort: { ...sort, column: e.target.value || null } })}>
              <option value="">– keine –</option>{names.map((n) => <option key={n}>{n}</option>)}
            </select>
            <select value={sort.ascending ? "asc" : "desc"} onChange={(e) => update({ sort: { ...sort, ascending: e.target.value === "asc" } })}>
              <option value="asc">aufsteigend</option><option value="desc">absteigend</option>
            </select>
          </span>
        </label>
        <label>Trennzeile bei Wechsel in
          <span className="inline">
            <input type="checkbox" checked={sep.enabled} onChange={(e) => update({ separator: { ...sep, enabled: e.target.checked } })} />
            <select value={sep.column ?? ""} onChange={(e) => update({ separator: { ...sep, column: e.target.value || null } })}>
              <option value="">– Spalte –</option>{names.map((n) => <option key={n}>{n}</option>)}
            </select>
          </span>
        </label>
        <label>Schriftgröße<input type="number" min={4} max={30} value={d.font_size} onChange={(e) => setDisplay({ font_size: Number(e.target.value) })} /></label>
        <label className="check"><input type="checkbox" checked={d.landscape} onChange={(e) => setDisplay({ landscape: e.target.checked })} />Querformat</label>
        <label className="check"><input type="checkbox" checked={d.alternate_row_colors} onChange={(e) => setDisplay({ alternate_row_colors: e.target.checked })} />Zeilen abwechselnd färben</label>
        <label className="check"><input type="checkbox" checked={d.word_wrap} onChange={(e) => setDisplay({ word_wrap: e.target.checked })} />Zeilenumbruch</label>
      </div>
    </details>
  );
}

// ---- Vorschau-Tabelle ----

export interface TablePayload {
  columns: { name: string; width: number }[];
  rows: { values: string[]; separator: boolean; color: string | null; cells: (string | null)[] }[];
  total: number;
  truncated: boolean;
  header: { left: string[]; center: string[]; right: string[] };
}

// ---- Server-Aufrufe (vorher lokale Änderungen übertragen) ----

export function useToolApi(backend: Backend, datasetId: number, tool: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const flush = useCallback(async () => {
    await syncDataset(backend); // OfflineError bleibt erhalten: der Export kann dann im Gerät erzeugt werden
  }, [backend]);
  const offlineText = "Die Werkzeuge brauchen eine Verbindung zum Server.";

  const preview = useCallback(async <T,>(body: object): Promise<T | null> => {
    if (backend.local) return null; // Datei ohne Projekt: Vorschau rechnet nur im Gerät
    setBusy(true);
    setError("");
    try {
      await flush();
      return await api<T>(`/api/datasets/${datasetId}/tools/${tool}/preview`, { method: "POST", body });
    } catch (e) {
      setError(e instanceof OfflineError ? offlineText : errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [backend, datasetId, tool, flush]);

  /** Online: Export vom Server. Offline (oder Server nicht erreichbar): `local` erzeugt die Datei im Gerät. */
  const exportFile = useCallback(async (body: object, fallback: string, local?: () => Promise<void> | void) => {
    setBusy(true);
    setError("");
    try {
      if (local && (backend.local || !navigator.onLine)) { await local(); return null; }
      await flush();
      const file = await fetchFile(`/api/datasets/${datasetId}/tools/${tool}/export`, body, fallback);
      saveBlob(file);
      return file;
    } catch (e) {
      if (e instanceof OfflineError && local) {
        try { await local(); } catch (inner) { setError(inner instanceof Error ? inner.message : String(inner)); }
        return null;
      }
      setError(e instanceof OfflineError ? offlineText : errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [backend, datasetId, tool, flush]);

  return { busy, error, setError, preview, exportFile };
}

/** Führt `run` verzögert aus, sobald sich `deps` ändern (Live-Vorschau). */
export function useDebounced(run: () => void, deps: unknown[], delay = 500) {
  const fn = useRef(run);
  fn.current = run;
  useEffect(() => {
    const t = window.setTimeout(() => fn.current(), delay);
    return () => window.clearTimeout(t);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

export function FormatChoice({ formats, onChange }: { formats: string[]; onChange: (f: string[]) => void }) {
  const toggle = (f: string) => onChange(formats.includes(f) ? formats.filter((x) => x !== f) : [...formats, f]);
  return (
    <span className="format-choice">
      <label className="check"><input type="checkbox" checked={formats.includes("xlsx")} onChange={() => toggle("xlsx")} />Excel</label>
      <label className="check"><input type="checkbox" checked={formats.includes("pdf")} onChange={() => toggle("pdf")} />PDF</label>
    </span>
  );
}

export function Notice({ error, children }: { error?: string; children?: ReactNode }) {
  return <>{error && <div className="banner error">{error}</div>}{children}</>;
}

/** Suchbegriffe als Liste mit Aktiv-Haken; Mehrfach-Einfügen (eine Zeile pro Begriff) möglich. */
export function TermList({ terms, onChange, onPick, picked, counts }: {
  terms: { term: string; enabled: boolean }[]; onChange: (t: { term: string; enabled: boolean }[]) => void;
  onPick?: (term: string) => void; picked?: string; counts?: Record<string, number>;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const incoming = text.split(/\r?\n/).map((t) => t.trim()).filter(Boolean);
    if (!incoming.length) return;
    const have = new Set(terms.map((t) => t.term));
    onChange([...terms, ...incoming.filter((t) => !have.has(t)).map((term) => ({ term, enabled: true }))]);
    setText("");
  };
  return (
    <div>
      <div className="inline-form">
        <textarea rows={2} aria-label="Neue Suchbegriffe" placeholder="Suchbegriffe (eine Zeile pro Begriff)" value={text} onChange={(e) => setText(e.target.value)} />
        <button onClick={add} disabled={!text.trim()}>Hinzufügen</button>
        <button onClick={() => onChange([])} disabled={!terms.length}>Alle entfernen</button>
      </div>
      {terms.length > 6 && <p className="muted small">{terms.filter((t) => t.enabled).length} von {terms.length} aktiv</p>}
      <ul className="plain term-grid">
        {terms.map((t, i) => (
          <li key={t.term} className={picked === t.term ? "picked" : ""}>
            <input type="checkbox" aria-label={`${t.term} aktiv`} checked={t.enabled} onChange={(e) => onChange(terms.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))} />
            <button className="link term-text" title={t.term} onClick={() => onPick?.(t.term)}>{t.term}</button>
            {counts && <span className="chip" title="Treffer">{counts[t.term] ?? 0}</span>}
            <RemoveButton label={`${t.term} entfernen`} onClick={() => onChange(terms.filter((_, j) => j !== i))} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ergebnis-Spalte der Stapelsuche: an/aus, Name, Trennzeichen (Werkzeug und Vorlagen-Editor). */
export function ResultColumnFields({ config, update }: { config: Config; update: (c: Config) => void }) {
  const batch: Config = config.batch ?? {};
  const set = (change: Config) => update({ batch: { ...batch, ...change } });
  return (
    <>
      <label className="check"><input type="checkbox" checked={!!batch.result_column_enabled}
        onChange={(e) => set({ result_column_enabled: e.target.checked })} />Ergebnis-Spalte (tatsächlich getroffene Werte)</label>
      <label>Spaltenname<input value={batch.result_column_name ?? "Ergebnis"} onChange={(e) => set({ result_column_name: e.target.value })} /></label>
      <label>Trennzeichen<input value={batch.separator ?? "*"} onChange={(e) => set({ separator: e.target.value })} /></label>
    </>
  );
}

export const requestBody = (config: Config, globals: Globals, extra: object = {}) => ({ config, globals, ...extra });

export function useRequestKey(...parts: unknown[]): string {
  return useMemo(() => JSON.stringify(parts), [JSON.stringify(parts)]); // eslint-disable-line react-hooks/exhaustive-deps
}
