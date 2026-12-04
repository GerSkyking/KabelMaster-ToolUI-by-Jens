// Alle Reiter-Berechnungen im Gerät an einer Stelle (spiegelt server/wtserver/tools.py): Einzelsuche, Stapelsuche,
// Farbmarkierung, Schrank-Erkennung und KMK liefern dasselbe Export-Modell wie der Server.
import { CabFormat, DEFAULT_FORMATS, cabinetPayload, detect } from "./cabinet";
import { ColCfg, ExportPayloadM, GlobalsM, buildHeader, buildPayload, buildStem } from "./exportModel";
import { highlightPayload } from "./highlight";
import { MatchOptions, Row, generatedWidth, longerTermsContaining, matchedValues, searchRows, stringify } from "./localEngine";

type Config = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const colCfgs = (config: Config): ColCfg[] => (config.columns as ColCfg[]) ?? [];
export const searchCols = (config: Config): string[] => colCfgs(config).filter((c) => c.search_enabled).map((c) => c.name);
const activeTerms = (config: Config): string[] =>
  ((config.batch_search_terms ?? []) as { term: string; enabled: boolean }[]).filter((t) => t.enabled && t.term.trim()).map((t) => t.term);

export function matchOptionsFor(term: string, config: Config): MatchOptions {
  const exact = !!config.exact_match;
  return { exact, exclude: exact ? [] : longerTermsContaining(term, activeTerms(config)) };
}

export function searchPayload(rows: Row[], config: Config, globals: GlobalsM | undefined, original: string, term: string, minChars = 3): ExportPayloadM | null {
  if (term.length < minChars) return null;
  const hits = searchRows(rows, searchCols(config), term, { exact: !!config.exact_match });
  return buildPayload(hits, colCfgs(config), config, buildHeader(globals, term || original), buildStem(globals, original));
}

export function batchCounts(rows: Row[], config: Config): { term: string; count: number }[] {
  const cols = searchCols(config);
  return activeTerms(config).map((t) => ({ term: t, count: searchRows(rows, cols, t, matchOptionsFor(t, config)).length }));
}

export function batchPayload(rows: Row[], config: Config, globals: GlobalsM | undefined, original: string, term: string): ExportPayloadM {
  const cols = searchCols(config);
  if (!cols.length) throw new Error("Keine Suchspalte gewählt.");
  const opts = matchOptionsFor(term, config);
  let hits = searchRows(rows, cols, term, opts);
  const columns = colCfgs(config).map((c) => ({ ...c }));
  const batch = config.batch ?? {};
  if (batch.result_column_enabled) {
    const name = String(batch.result_column_name || "Ergebnis");
    const sep = String(batch.separator || "*");
    hits = hits.map((r) => ({ id: r.id, data: { ...r.data, [name]: matchedValues(r, cols, term, opts).join(sep) } }));
    if (!columns.some((c) => c.name === name)) {
      columns.push({ name, output_enabled: true, output_order: batch.result_column_order ?? Math.max(-1, ...columns.map((c) => c.output_order)) + 1, width_px: generatedWidth(config, name, 140) });
    }
  }
  return buildPayload(hits, columns, config, buildHeader(globals, term), buildStem(globals, original, term));
}

export const batchTerms = activeTerms;

export function highlight(rows: Row[], config: Config, globals: GlobalsM | undefined, original: string): ExportPayloadM | null {
  return highlightPayload(rows, config, globals, original);
}

export function cabinetsOf(rows: Row[], config: Config): Map<string, number[]> {
  const formats: CabFormat[] = (config.cabinet_config?.formats as CabFormat[] | undefined)?.length ? config.cabinet_config.formats : DEFAULT_FORMATS;
  return detect(rows, searchCols(config), formats);
}

export function cabinetTable(rows: Row[], config: Config, globals: GlobalsM | undefined, original: string, name: string, ids: number[]): ExportPayloadM {
  return cabinetPayload(rows, config, globals, original, name, ids, searchCols(config));
}

export const cell = (row: Row, col: string) => stringify(row.data[col]);
