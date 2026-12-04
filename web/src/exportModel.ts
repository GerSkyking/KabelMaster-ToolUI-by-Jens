// Exporterneutrales Zwischenmodell im Gerät (Port von core/export/export_payload_builder.py, export_header_config.py,
// filename_builder.py): Sortierung, Trennzeilen und Spaltenauswahl werden hier aufgelöst; Excel- und PDF-Schreiber
// konsumieren nur das Ergebnis.
import type { Row } from "./localEngine";
import { stringify } from "./localEngine";
import type { TablePayload } from "./tools/common";

export interface Display {
  font_size: number; alternate_row_colors: boolean; landscape: boolean; row_height_px: number; header_font_size: number;
  header_row_height_px: number; word_wrap: boolean; min_font_size: number;
}
export const DISPLAY_DEFAULT: Display = {
  font_size: 10, alternate_row_colors: false, landscape: false, row_height_px: 20, header_font_size: 10,
  header_row_height_px: 20, word_wrap: true, min_font_size: 5,
};

export interface ExportRowM { values: string[]; separator?: boolean; color?: string | null; cells?: (string | null)[] }
export interface Header { left: string[]; center: string[]; right: string[] }
/** absDiff: nur Excel - Formel |Von - Bis| aus den Ausgabespalten mit diesen Indizes (Autosumme der Farbmarkierung). */
export interface ExportColumnM { name: string; width: number; absDiff?: [number, number] }
export interface ExportPayloadM {
  columns: ExportColumnM[];
  rows: ExportRowM[];
  header: Header;
  display: Display;
  separatorHeightPx: number;
  stem: string;
}

export interface ColCfg { name: string; display_name?: string; search_enabled?: boolean; output_enabled: boolean; output_order: number; width_px: number }
export interface GlobalField { value: string; enabled: boolean }
export type GlobalsM = Partial<Record<"date" | "creator" | "company" | "project" | "location", GlobalField>>;

export function buildHeader(globals: GlobalsM | undefined, resultName: string): Header {
  const on = (f?: GlobalField) => (f && f.enabled && f.value ? [f.value] : []);
  const g = globals ?? {};
  const center = [...on(g.location), ...on(g.project)];
  if (resultName) center.push(resultName);
  return { left: [...on(g.creator), ...on(g.company)], center, right: on(g.date) };
}

const INVALID = '<>:"/\\|?*';
const sanitize = (t: string) => ([...t].filter((c) => !INVALID.includes(c)).join("").trim() || "Export");

export function buildStem(globals: GlobalsM | undefined, original: string, term?: string): string {
  const g = globals ?? {};
  const company = g.company?.enabled ? g.company.value : "";
  const date = g.date?.enabled ? g.date.value : "";
  const parts = (term ? [company, date, term] : [company, date]).filter(Boolean).map(sanitize);
  parts.push(sanitize(original.replace(/\.(xlsx|xls)$/i, "")));
  return parts.join("_");
}

/** Sortierung wie am Server: Zeichenfolgen nach Codepunkten, stabil. */
export function sortRowsOrdinal<T extends { data: Record<string, unknown> }>(rows: T[], column: string | null | undefined, ascending: boolean): T[] {
  if (!column) return rows;
  const dir = ascending === false ? -1 : 1;
  const key = (r: T) => stringify(r.data[column]);
  return [...rows].sort((a, b) => {
    const x = key(a), y = key(b);
    return x < y ? -dir : x > y ? dir : 0;
  });
}

export function displayOf(config: Record<string, any>): Display { // eslint-disable-line @typescript-eslint/no-explicit-any
  return { ...DISPLAY_DEFAULT, ...(config.display ?? {}) };
}

export function buildPayload(
  rows: Row[], columns: ColCfg[], config: Record<string, any>, header: Header, stem: string, // eslint-disable-line @typescript-eslint/no-explicit-any
): ExportPayloadM {
  const out = columns.filter((c) => c.output_enabled).sort((a, b) => a.output_order - b.output_order);
  const known = new Set(columns.map((c) => c.name));
  const sortCol: string | null = config.sort?.column && known.has(config.sort.column) ? config.sort.column : null;
  const sorted = sortRowsOrdinal(rows, sortCol, config.sort?.ascending !== false);
  const sepCol: string | null = config.separator?.enabled && config.separator.column && known.has(config.separator.column) ? config.separator.column : null;

  const result: ExportRowM[] = [];
  let previous: string | null = null;
  for (const r of sorted) {
    if (sepCol) {
      const current = stringify(r.data[sepCol]);
      if (previous !== null && current !== previous) result.push({ values: out.map(() => ""), separator: true });
      previous = current;
    }
    result.push({ values: out.map((c) => stringify(r.data[c.name])) });
  }
  return {
    columns: out.map((c) => ({ name: c.display_name || c.name, width: c.width_px })),
    rows: result, header, display: displayOf(config), separatorHeightPx: Number(config.separator?.height_px ?? 10), stem,
  };
}

export const PREVIEW_ROWS = 500;

export function payloadToPreview(p: ExportPayloadM, limit = PREVIEW_ROWS): TablePayload {
  return {
    columns: p.columns,
    rows: p.rows.slice(0, limit).map((r) => ({ values: r.values, separator: !!r.separator, color: r.color ?? null, cells: r.cells ?? [] })),
    total: p.rows.filter((r) => !r.separator).length,
    truncated: p.rows.length > limit,
    header: p.header,
  };
}
