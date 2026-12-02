// Offline-Kern des KMK-Reiters: Gruppen/Etiketten direkt aus den lokalen Zeilen (Port von core/kmk/kmk_label_builder.py).
// Regeln: jeder Suchbegriff = eine Gruppe; Zeilen, die genau ein Begriff trifft, landen zusätzlich in RESTE;
// "ResMS" zählt nicht bei "Res"; bis zu 4 gleiche Etiketten, weitere entfallen mit Warnung.
import { Row, MatchOptions, longerTermsContaining, searchRows, stringify } from "./localEngine";

export const RESTE_TITLE = "RESTE";
export const MAX_DUPLICATES = 4;

export interface KmkLabel { lines: string[]; row_id: number }
export interface KmkGroup { title: string; labels: KmkLabel[] }
export interface KmkBuild { groups: KmkGroup[]; duplicateWarnings: string[] }
export interface KmkPreviewData {
  groups: { title: string; count: number; labels: { lines: string[]; row_id: number | null }[] }[];
  labels: number;
  row_ids: number[];
  warnings: string[];
  duplicate_warnings: string[];
}

export function buildGroups(
  rows: Row[], searchCols: string[], terms: { term: string; enabled: boolean }[], labelCols: string[], exact = false,
): KmkBuild {
  const active = terms.filter((t) => t.enabled && t.term.trim());
  if (!active.length || !searchCols.length || !labelCols.length) return { groups: [], duplicateWarnings: [] };

  const texts = active.map((t) => t.term);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const hits = new Map<string, number[]>();
  for (const t of active) {
    const opts: MatchOptions = { exact, exclude: exact ? [] : longerTermsContaining(t.term, texts) };
    hits.set(t.term, searchRows(rows, searchCols, t.term, opts).map((r) => r.id));
  }

  const hitCount = new Map<number, number>();
  for (const ids of hits.values()) for (const id of new Set(ids)) hitCount.set(id, (hitCount.get(id) ?? 0) + 1);

  const label = (id: number): KmkLabel => {
    const row = byId.get(id)!;
    return { lines: labelCols.map((c) => stringify(row.data[c])), row_id: id };
  };

  const raw: KmkGroup[] = [];
  for (const t of active) {
    const labels = (hits.get(t.term) ?? []).map(label);
    if (labels.length) raw.push({ title: t.term, labels });
  }
  const reste = rows.map((r) => r.id).filter((id) => hitCount.get(id) === 1);
  if (reste.length) raw.push({ title: RESTE_TITLE, labels: reste.map(label) });

  // Duplikat-Deckel (über alle Gruppen hinweg)
  const seen = new Map<string, number>();
  const dropped = new Map<string, { lines: string[]; n: number }>();
  const groups: KmkGroup[] = [];
  for (const g of raw) {
    const kept: KmkLabel[] = [];
    for (const l of g.labels) {
      const key = JSON.stringify(l.lines);
      const n = seen.get(key) ?? 0;
      if (n < MAX_DUPLICATES) { kept.push(l); seen.set(key, n + 1); }
      else dropped.set(key, { lines: l.lines, n: (dropped.get(key)?.n ?? 0) + 1 });
    }
    if (kept.length) groups.push({ title: g.title, labels: kept });
  }
  const duplicateWarnings = [...dropped.values()].map((d) => `${d.lines.filter(Boolean).join(" / ")} (+${d.n} über dem Limit von ${MAX_DUPLICATES})`);
  return { groups, duplicateWarnings };
}

/** Schon beschriftete Kabel ausblenden ("1", "2" oder "both" – wie am Server). */
export function hideLabeled(rows: Row[], labelColumns: Record<string, string | undefined>, columns: string[], mode: string): Row[] {
  if (!["1", "2", "both"].includes(mode)) return rows;
  const wanted = (mode === "both" ? ["1", "2"] : [mode]).map((t) => labelColumns[t]).filter((c): c is string => !!c && columns.includes(c));
  if (!wanted.length) return rows;
  return rows.filter((r) => !wanted.every((c) => stringify(r.data[c]).trim() !== ""));
}

export function kmkPreview(
  rows: Row[], searchCols: string[], terms: { term: string; enabled: boolean }[], labelCols: string[],
  opts: { exact: boolean; includeReste: boolean },
): KmkPreviewData {
  const { groups: all, duplicateWarnings } = buildGroups(rows, searchCols, terms, labelCols, opts.exact);
  const groups = opts.includeReste ? all : all.filter((g) => g.title !== RESTE_TITLE);
  return {
    groups: groups.map((g) => ({ title: g.title, count: g.labels.length, labels: g.labels.slice(0, 300) })),
    labels: groups.reduce((n, g) => n + g.labels.length, 0),
    row_ids: [...new Set(groups.flatMap((g) => g.labels.map((l) => l.row_id)))].sort((a, b) => a - b),
    warnings: [],
    duplicate_warnings: duplicateWarnings,
  };
}
