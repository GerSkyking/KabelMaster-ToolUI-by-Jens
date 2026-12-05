// Offline-Rechenkern der Such-Reiter: arbeitet direkt auf den lokal gespeicherten Zeilen (IndexedDB), ohne Server.
// Spiegelt die Regeln von core/search/search_engine.py: Teiltreffer, optional exakt, und "ResMS" zählt nicht bei "Res".
import type { Config, TablePayload } from "./tools/common";

export interface Row { id: number; data: Record<string, unknown> }

export interface MatchOptions {
  exact?: boolean;
  /** Längere Begriffe, die den Suchbegriff enthalten; ihre Vorkommen werden vor dem Vergleich entfernt. */
  exclude?: string[];
}

const PREVIEW_ROWS = 500;

export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isNaN(value)) return "";
  return String(value);
}

export function cellMatches(cell: string, term: string, opts: MatchOptions = {}): boolean {
  const needle = term.toLowerCase();
  let hay = cell.toLowerCase();
  if (opts.exact) return hay.trim() === needle.trim();
  for (const other of opts.exclude ?? []) {
    const o = other.toLowerCase();
    if (o && o !== needle) hay = hay.split(o).join("\u0000");
  }
  return hay.includes(needle);
}

/** Andere aktive Begriffe, die `term` echt als Teilstring enthalten (z. B. "ResMS" bei "Res"). */
export function longerTermsContaining(term: string, all: string[]): string[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return [];
  return all.map((t) => t.trim()).filter((t) => t && t.toLowerCase() !== needle && t.toLowerCase().includes(needle));
}

export function searchRows(rows: Row[], columns: string[], term: string, opts: MatchOptions = {}): Row[] {
  if (!term || !columns.length) return [];
  return rows.filter((r) => columns.some((c) => cellMatches(stringify(r.data[c]), term, opts)));
}

/** Zellwerte, die tatsächlich getroffen wurden (für die Ergebnis-Spalte der Stapelsuche). */
export function matchedValues(row: Row, columns: string[], term: string, opts: MatchOptions = {}): string[] {
  return columns.map((c) => stringify(row.data[c])).filter((v) => cellMatches(v, term, opts));
}

interface ColumnCfg { name: string; search_enabled: boolean; output_enabled: boolean; output_order: number; width_px: number }

export const searchColumns = (config: Config): string[] =>
  (config.columns as ColumnCfg[]).filter((c) => c.search_enabled).map((c) => c.name);

function sortRows(rows: Row[], config: Config): Row[] {
  const col: string | null = config.sort?.column ?? null;
  if (!col) return rows;
  const dir = config.sort?.ascending === false ? -1 : 1;
  return [...rows].sort((a, b) =>
    dir * stringify(a.data[col]).localeCompare(stringify(b.data[col]), "de", { numeric: true, sensitivity: "base" }));
}

/** Breite einer erzeugten Spalte (Ergebnis, Schrank, X-Feld): in der Vorschau gezogen, sonst der Standard. */
export const generatedWidth = (config: Config, name: string, fallback: number): number =>
  Number(config.generated_widths?.[name]) || fallback;

export interface TableExtras { name: string; values: (row: Row) => string }

export function buildTable(rows: Row[], config: Config, header: string, extras: TableExtras[] = []): TablePayload {
  const cols = (config.columns as ColumnCfg[]).filter((c) => c.output_enabled).sort((a, b) => a.output_order - b.output_order);
  const sorted = sortRows(rows, config);
  const shown = sorted.slice(0, PREVIEW_ROWS);
  return {
    columns: [...cols.map((c) => ({ name: c.name, width: c.width_px })), ...extras.map((e) => ({ name: e.name, width: generatedWidth(config, e.name, 140) }))],
    rows: shown.map((r) => ({
      values: [...cols.map((c) => stringify(r.data[c.name])), ...extras.map((e) => e.values(r))],
      separator: false, color: null, cells: [],
    })),
    total: sorted.length,
    truncated: sorted.length > PREVIEW_ROWS,
    header: { left: [], center: [header], right: [] },
  };
}

export function searchPreview(rows: Row[], config: Config, term: string, minChars = 3): TablePayload | null {
  if (term.trim().length < minChars) return null;
  const hits = searchRows(rows, searchColumns(config), term, { exact: !!config.exact_match });
  return buildTable(hits, config, term);
}

export interface BatchPreview { terms: { term: string; count: number }[]; table?: TablePayload }

export function batchPreview(rows: Row[], config: Config, picked: string): BatchPreview {
  const active = (config.batch_search_terms as { term: string; enabled: boolean }[]).filter((t) => t.enabled && t.term.trim());
  const texts = active.map((t) => t.term);
  const cols = searchColumns(config);
  const exact = !!config.exact_match;
  const optsFor = (term: string): MatchOptions => ({ exact, exclude: exact ? [] : longerTermsContaining(term, texts) });
  const terms = active.map((t) => ({ term: t.term, count: searchRows(rows, cols, t.term, optsFor(t.term)).length }));
  if (!picked) return { terms };
  const opts = optsFor(picked);
  const hits = searchRows(rows, cols, picked, opts);
  const batch = config.batch ?? {};
  const extras: TableExtras[] = batch.result_column_enabled
    ? [{ name: String(batch.result_column_name || "Ergebnis"), values: (r) => matchedValues(r, cols, picked, opts).join(String(batch.separator || "*")) }]
    : [];
  return { terms, table: buildTable(hits, config, picked, extras) };
}

/** CSV (Semikolon, UTF-8 mit BOM) – öffnet in Excel direkt richtig und funktioniert ohne Server. */
export function tableToCsv(table: TablePayload): string {
  // Werte, die Excel als Formel mit Aufruf ausführen würde, bekommen ein Hochkomma; Zahlen und Kennzeichen wie -X1 nicht.
  const esc = (raw: string) => {
    const v = /^[=@\t\r]|^[+-].*[(|!]/.test(raw) ? `'${raw}` : raw;
    return /[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [table.columns.map((c) => esc(c.name)).join(";")];
  for (const r of table.rows) lines.push(r.values.map((v) => esc(v)).join(";"));
  return "﻿" + lines.join("\r\n");
}
