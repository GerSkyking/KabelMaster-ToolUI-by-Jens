// Schrank-Erkennung im Gerät (Port von core/cabinet/cabinet_detector.py + tools.cabinet_payload).
// Muster: X = Schrank, x = Feld (anzeigen), y = egal, alles andere muss genau so im Text stehen.
import { ColCfg, ExportPayloadM, GlobalsM, buildHeader, buildPayload, buildStem } from "./exportModel";
import { Row, generatedWidth, stringify } from "./localEngine";

export interface CabFormat { pattern: string; enabled: boolean; with_field: boolean }
export const CABINET_COLUMN_NAME = "Schrank";
export const DEFAULT_FORMATS: CabFormat[] = [
  { pattern: "+XX", enabled: true, with_field: false },
  { pattern: "xx+XX", enabled: false, with_field: true },
  { pattern: "xx-XX", enabled: false, with_field: true },
  { pattern: "-XX", enabled: false, with_field: false },
];

const SEG = "[A-Za-z0-9_]+";
const KIND: Record<string, "show" | "search" | "skip"> = { x: "show", X: "search", y: "skip", Y: "skip" };
const escapeRe = (c: string) => c.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

interface Compiled { regex: RegExp; parts: { name: string; kind: "show" | "search"; separator: string }[] }
const cache = new Map<string, Compiled>();

function compile(pattern: string): Compiled {
  const hit = cache.get(pattern);
  if (hit) return hit;
  const src: string[] = [];
  const parts: Compiled["parts"] = [];
  let pending = "";
  const firstIsSeg = pattern[0] !== undefined && pattern[0] in KIND;
  const lastIsSeg = pattern.length > 0 && pattern[pattern.length - 1] in KIND;
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    const kind = KIND[ch];
    if (!kind) { src.push(escapeRe(ch)); pending += ch; i++; continue; }
    let end = i;
    while (end < pattern.length && KIND[pattern[end]] === kind) end++;
    if (kind === "skip") src.push(SEG);
    else { const name = `g${parts.length}`; src.push(`(?<${name}>${SEG})`); parts.push({ name, kind, separator: pending }); }
    pending = "";
    i = end;
  }
  let prefix = firstIsSeg || pattern[0] === "-" ? "(?<![A-Za-z0-9_])" : "";
  let suffix = lastIsSeg ? "(?![A-Za-z0-9_])" : "";
  if (firstIsSeg && pattern.includes("-")) prefix += "(?<![A-Za-z0-9_]-)"; // Ketten A-B-C-D nicht anschneiden
  if (/-[xXyY]+$/.test(pattern)) suffix += "(?!-[A-Za-z0-9_])";
  const compiled = { regex: new RegExp(prefix + src.join("") + suffix, "gi"), parts };
  cache.set(pattern, compiled);
  return compiled;
}

export const isValid = (f: CabFormat) => f.pattern.includes("X");

export function extract(text: string, formats: CabFormat[]): string[] {
  const found = new Set<string>();
  for (const fmt of formats) {
    if (!fmt.enabled || !isValid(fmt)) continue;
    const { regex, parts } = compile(fmt.pattern);
    for (const m of text.matchAll(new RegExp(regex.source, "gi"))) {
      let out = "";
      for (const { name, kind, separator } of parts) {
        if (kind === "show" && !fmt.with_field) continue;
        out += (out ? separator : "") + (m.groups?.[name] ?? "");
      }
      if (out) found.add(out.toUpperCase());
    }
  }
  return [...found];
}

function fieldRegex(entry: string): RegExp {
  const token = entry.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = /\d/.test(entry) ? token : `${token}\\d+`;
  return new RegExp(`=(${body})(?![A-Za-z0-9_])`, "gi");
}

export function extractFields(texts: string[], entries: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const re = fieldRegex(entry);
    const values = new Set<string>();
    for (const t of texts) for (const m of t.matchAll(re)) values.add(m[1].toUpperCase());
    result[entry] = [...values].join("/");
  }
  return result;
}

function naturalKey(text: string): (number | string)[] {
  return text.split(/(\d+)/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}
function naturalCompare(a: string, b: string): number {
  const x = naturalKey(a), y = naturalKey(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (typeof x[i] === "number" && typeof y[i] === "number") return (x[i] as number) - (y[i] as number);
    if (typeof x[i] === "number") return -1;
    if (typeof y[i] === "number") return 1;
    return (x[i] as string) < (y[i] as string) ? -1 : 1;
  }
  return x.length - y.length;
}

/** Jedem erkannten Schrank die Zeilen-IDs zuordnen (natürlich sortiert nach Name). */
export function detect(rows: Row[], searchCols: string[], formats: CabFormat[]): Map<string, number[]> {
  const usable = formats.filter((f) => f.enabled && isValid(f));
  if (!searchCols.length || !usable.length) return new Map();
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const here = new Set<string>();
    for (const c of searchCols) for (const cab of extract(stringify(r.data[c]), usable)) here.add(cab);
    for (const cab of here) { const list = by.get(cab) ?? []; list.push(r.id); by.set(cab, list); }
  }
  return new Map([...by.entries()].sort((a, b) => naturalCompare(a[0], b[0])));
}

export function cabinetFields(cab: Record<string, any>): string[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  const entries = Object.entries(cab.fields ?? {}).filter(([, on]) => on).map(([l]) => l);
  for (const raw of String(cab.custom_fields ?? "").split(",")) {
    const e = raw.trim().toUpperCase();
    if (e && /^[A-Z0-9]+$/.test(e) && !entries.includes(e)) entries.push(e);
  }
  return entries;
}

export function cabinetPayload(
  rows: Row[], config: Record<string, any>, globals: GlobalsM | undefined, original: string, // eslint-disable-line @typescript-eslint/no-explicit-any
  cabinet: string, ids: number[], searchCols: string[],
): ExportPayloadM {
  const cab = config.cabinet_config ?? {};
  const wanted = new Set(ids);
  let part: Row[] = rows.filter((r) => wanted.has(r.id)).map((r) => ({ id: r.id, data: { ...r.data } }));
  const columns: ColCfg[] = (config.columns as ColCfg[]).map((c) => ({ ...c }));
  const names = new Set(columns.map((c) => c.name));
  const nextOrder = () => Math.max(-1, ...columns.map((c) => c.output_order)) + 1;
  if ((cab.cabinet_column ?? true) && !names.has(CABINET_COLUMN_NAME)) {
    part = part.map((r) => ({ ...r, data: { ...r.data, [CABINET_COLUMN_NAME]: cabinet } }));
    columns.push({ name: CABINET_COLUMN_NAME, output_enabled: true, width_px: generatedWidth(config, CABINET_COLUMN_NAME, 80), output_order: nextOrder() });
    names.add(CABINET_COLUMN_NAME);
  }
  const entries = cabinetFields(cab);
  if (entries.length) {
    const values = new Map(part.map((r) => [r.id, extractFields(searchCols.map((c) => stringify(r.data[c])), entries)]));
    for (const e of entries) {
      const name = `${e}-Feld`;
      if (names.has(name)) continue;
      part = part.map((r) => ({ ...r, data: { ...r.data, [name]: values.get(r.id)?.[e] ?? "" } }));
      columns.push({ name, output_enabled: true, width_px: generatedWidth(config, name, 70), output_order: nextOrder() });
      names.add(name);
    }
  }
  return buildPayload(part, columns, config, buildHeader(globals, `Schrank ${cabinet}`), buildStem(globals, original, cabinet));
}
