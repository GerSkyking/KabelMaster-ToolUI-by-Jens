// Übersicht, Prognose, Tagesbericht im Gerät (Port von core/cable/forecast.py, report.py, cable_analysis.analyze und
// server/routers/overview.py). Rechnet auf den lokal gespeicherten Zeilen, also auch offline.
import { Mapping, NO_SECTION, parseNumber } from "./cable";
import { Row, stringify } from "./localEngine";
import type { XlsxSheet } from "./xlsx";

export type RouteMode = "cabinet" | "exact";
export const SAMPLE_SIZE = 3;
export const FORECAST_COLUMN = "prognostizierte Länge";
const REQUIRED = ["cable_id", "cross_section", "target_length", "start", "end", "pulled_length"] as const;

export interface CableSettings { ignore_short?: boolean; min_length?: number; ignore_no_target?: boolean; forecast_route?: string }

const text = (v: unknown) => stringify(v).trim();
const pyRound = (x: number, digits = 2) => { const f = 10 ** digits; const r = Math.round((x + Number.EPSILON * Math.sign(x)) * f) / f; return r; };

export function isIgnored(target: unknown, s: CableSettings): boolean {
  const len = parseNumber(target);
  if (s.ignore_no_target && (len === null || len <= 0)) return true;
  return !!s.ignore_short && len !== null && len < Number(s.min_length ?? 0);
}

export function cabinetOf(value: unknown): string {
  const t = text(value).replace(/\s+/g, "").toUpperCase();
  if (!t) return "";
  const plus = t.lastIndexOf("+");
  if (plus >= 0) return `${t.slice(0, plus)}+${t.slice(plus + 1).split(/[-:]/)[0]}`;
  const rest = t.replace(/^-+/, "");
  return rest.split(/[-:]/)[0] || rest;
}

function route(a: unknown, b: unknown, mode: RouteMode): [string, string] | null {
  const key = (v: unknown) => (mode === "cabinet" ? cabinetOf(v) : text(v).toLowerCase());
  const x = key(a), y = key(b);
  if (!x && !y) return null;
  return x <= y ? [x, y] : [y, x];
}

export interface Day { y: number; m: number; d: number }
export function parseDate(value: unknown): Day | null {
  if (value === null || value === undefined) return null;
  const t = String(value);
  const valid = (y: number, m: number, d: number): Day | null => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? { y, m, d } : null;
  };
  let mt = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\s*$/.exec(t);
  if (mt) { const yr = Number(mt[3]); return valid(yr < 100 ? 2000 + yr : yr, Number(mt[2]), Number(mt[1])); }
  mt = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (mt) return valid(Number(mt[1]), Number(mt[2]), Number(mt[3]));
  return null;
}
export const dayKey = (d: Day) => `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
const dayShort = (d: Day) => `${String(d.d).padStart(2, "0")}.${String(d.m).padStart(2, "0")}.${String(d.y % 100).padStart(2, "0")}`;

export interface SectionForecast {
  label: string; total: number; done: number; planned_m: number; done_m: number; predicted_open_m: number;
  basis: { route: number; ratio: number; soll: number };
}
export interface RowForecast { length: number | null; basis: "done" | "route" | "ratio" | "soll"; route: string }
export interface ForecastResult { rows: Map<number, RowForecast>; sections: SectionForecast[]; total: SectionForecast }

const newSection = (label: string): SectionForecast => ({ label, total: 0, done: 0, planned_m: 0, done_m: 0, predicted_open_m: 0, basis: { route: 0, ratio: 0, soll: 0 } });
const open = (s: SectionForecast) => s.total - s.done;
const forecastM = (s: SectionForecast) => s.done_m + s.predicted_open_m;
const deltaM = (s: SectionForecast) => forecastM(s) - s.planned_m;
const deltaPct = (s: SectionForecast) => (s.planned_m ? (100 * deltaM(s)) / s.planned_m : 0);

const sectionKey = (label: string): [number, string] => { const n = parseNumber(label); return [n ?? Infinity, label]; };
const cmpSection = (a: string, b: string) => {
  const [x, xs] = sectionKey(a), [y, ys] = sectionKey(b);
  return x !== y ? (x < y ? -1 : 1) : xs < ys ? -1 : xs > ys ? 1 : 0;
};

export const cableReady = (mapping: Mapping, columns: string[]): boolean =>
  REQUIRED.every((k) => !!mapping[k] && columns.includes(mapping[k]!));

export function forecast(rows: Row[], mapping: Mapping, s: CableSettings, mode: RouteMode = "cabinet", sample = SAMPLE_SIZE): ForecastResult {
  const get = (r: Row, key: keyof Mapping) => (mapping[key] ? r.data[mapping[key]!] : undefined);
  interface E { id: number; order: number; label: string; soll: number; pulled: number | null; when: Day | null; route: [string, string] | null }
  const entries: E[] = [];
  rows.forEach((r, order) => {
    const target = get(r, "target_length");
    if (isIgnored(target, s)) return;
    const label = text(get(r, "cross_section"));
    const pulledRaw = parseNumber(get(r, "pulled_length")) ?? 0;
    entries.push({
      id: r.id, order, label: label || NO_SECTION, soll: parseNumber(target) ?? 0, pulled: pulledRaw > 0 ? pulledRaw : null,
      when: parseDate(get(r, "date")), route: route(get(r, "target1"), get(r, "target2"), mode),
    });
  });
  const done = entries.filter((e) => e.pulled).sort((a, b) => {
    if ((a.when === null) !== (b.when === null)) return a.when === null ? 1 : -1;
    if (a.when && b.when && dayKey(a.when) !== dayKey(b.when)) return dayKey(a.when) < dayKey(b.when) ? -1 : 1;
    return a.order - b.order;
  });
  const byRoute = new Map<string, number[]>();
  const bySection = new Map<string, number[]>();
  for (const e of done) {
    if (e.route) {
      const k = JSON.stringify([e.label, e.route]);
      const refs = byRoute.get(k) ?? []; byRoute.set(k, refs);
      if (refs.length < sample) refs.push(e.pulled!);
    }
    if (e.soll > 0) {
      const ratios = bySection.get(e.label) ?? []; bySection.set(e.label, ratios);
      if (ratios.length < sample) ratios.push(e.pulled! / e.soll);
    }
  }
  const result: ForecastResult = { rows: new Map(), sections: [], total: newSection("Gesamt") };
  const sections = new Map<string, SectionForecast>();
  for (const e of entries) {
    const section = sections.get(e.label) ?? newSection(e.label); sections.set(e.label, section);
    let guess: number | null; let basis: RowForecast["basis"];
    const refs = e.route ? byRoute.get(JSON.stringify([e.label, e.route])) : undefined;
    const ratios = bySection.get(e.label);
    if (e.pulled) { guess = e.pulled; basis = "done"; }
    else if (refs && refs.length) { guess = pyRound(refs.reduce((a, b) => a + b, 0) / refs.length); basis = "route"; }
    else if (ratios && ratios.length && e.soll > 0) { guess = pyRound((e.soll * ratios.reduce((a, b) => a + b, 0)) / ratios.length); basis = "ratio"; }
    else { guess = e.soll || null; basis = "soll"; }
    result.rows.set(e.id, { length: guess, basis, route: e.route ? e.route.filter(Boolean).join(" ↔ ") : "" });
    for (const b of [section, result.total]) {
      b.total += 1; b.planned_m += e.soll;
      if (basis === "done") { b.done += 1; b.done_m += e.pulled!; }
      else { b.predicted_open_m += guess ?? 0; b.basis[basis] += 1; }
    }
  }
  result.sections = [...sections.values()].sort((a, b) => cmpSection(a.label, b.label));
  return result;
}

export interface SectionJson {
  label: string; total: number; done: number; open: number; percent: number; planned_m: number; done_m: number;
  predicted_open_m: number; forecast_m: number; delta_m: number; delta_percent: number; basis: { route: number; ratio: number; soll: number };
}
export function sectionJson(s: SectionForecast): SectionJson {
  return {
    label: s.label, total: s.total, done: s.done, open: open(s), percent: s.total ? pyRound((100 * s.done) / s.total, 1) : 0,
    planned_m: pyRound(s.planned_m), done_m: pyRound(s.done_m), predicted_open_m: pyRound(s.predicted_open_m), forecast_m: pyRound(forecastM(s)),
    delta_m: pyRound(deltaM(s)), delta_percent: pyRound(deltaPct(s), 1), basis: s.basis,
  };
}

export interface OverviewJson {
  name: string; ready: boolean; sections?: SectionJson[]; total?: SectionJson; has_routes?: boolean; route_mode?: RouteMode;
  ignored?: number; labeled?: { "1": number; "2": number; rows: number };
}

export function overview(name: string, rows: Row[], columns: string[], mapping: Mapping, s: CableSettings): OverviewJson {
  const out: OverviewJson = { name, ready: cableReady(mapping, columns) };
  if (!out.ready) return out;
  const mode: RouteMode = s.forecast_route === "exact" ? "exact" : "cabinet";
  const result = forecast(rows, mapping, s, mode);
  out.route_mode = mode;
  out.sections = result.sections.map(sectionJson);
  out.total = sectionJson(result.total);
  out.has_routes = !!((mapping.target1 && columns.includes(mapping.target1)) || (mapping.target2 && columns.includes(mapping.target2)));
  out.ignored = rows.filter((r) => isIgnored(r.data[mapping.target_length!], s)).length;
  const labeled: Record<string, string | undefined> = { "1": mapping.labeled1, "2": mapping.labeled2 };
  const cols = Object.entries(labeled).filter(([, c]) => c && columns.includes(c));
  if (cols.length) {
    out.labeled = { "1": 0, "2": 0, rows: rows.length };
    for (const [t, c] of cols) (out.labeled as Record<string, number>)[t] = rows.filter((r) => text(r.data[c!]) !== "").length;
  }
  return out;
}

// ---- Tagesbericht ----

type Pulled = [string, number];
interface Collected { days: Map<string | null, Map<string, Pulled[]>>; skipped: number }

export function collectCables(rows: Row[], mapping: Mapping, start?: Day | null, end?: Day | null): Collected {
  const days = new Map<string | null, Map<string, Pulled[]>>();
  let skipped = 0;
  for (const r of rows) {
    const len = parseNumber(mapping.pulled_length ? r.data[mapping.pulled_length] : undefined);
    if (!len || len <= 0) continue;
    const day = mapping.date ? parseDate(r.data[mapping.date]) : null;
    const k = day ? dayKey(day) : null;
    if ((start || end) && (!day || (start && k! < dayKey(start)) || (end && k! > dayKey(end)))) { skipped++; continue; }
    const id = text(mapping.cable_id ? r.data[mapping.cable_id] : "");
    const label = text(mapping.cross_section ? r.data[mapping.cross_section] : "") || NO_SECTION;
    const sections = days.get(k) ?? new Map<string, Pulled[]>(); days.set(k, sections);
    sections.set(label, [...(sections.get(label) ?? []), [id || "(ohne Bezeichnung)", len]]);
  }
  return { days, skipped };
}

export function dayTotals(rows: Row[], mapping: Mapping): { day: string; count: number; meters: number }[] {
  const { days } = collectCables(rows, mapping);
  return [...days.entries()].filter(([k]) => k !== null).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)).map(([k, sections]) => {
    const items = [...sections.values()].flat();
    return { day: k!, count: items.length, meters: pyRound(items.reduce((a, [, m]) => a + m, 0)) };
  });
}

export function formatNumber(v: number): string {
  return v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "").replace(".", ",");
}
const natural = (t: string) => t.split(/(\d+)/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? [0, Number(p), ""] as const : [1, 0, p.toLowerCase()] as const));
function cmpNatural(a: string, b: string): number {
  const x = natural(a), y = natural(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    for (let j = 0; j < 3; j++) if (x[i][j] !== y[i][j]) return x[i][j] < y[i][j] ? -1 : 1;
  }
  return x.length - y.length;
}
const sectionOrder = (a: string, b: string) => {
  const x = parseNumber(a), y = parseNumber(b);
  if ((x === null) !== (y === null)) return x === null ? 1 : -1;
  if (x !== y && x !== null && y !== null) return x < y ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};
const line = (count: number, meters: number) => `${count} Kabel, ${formatNumber(meters)} m`;

export function dailyReportText(rows: Row[], mapping: Mapping, title = "", start?: Day | null, end?: Day | null, generated: Date = new Date()): string {
  const { days } = collectCables(rows, mapping, start, end);
  const p = (n: number) => String(n).padStart(2, "0");
  const lines = ["UW Kabel-Master ToolUI by Jens - Tagesbericht Kabelzug"];
  if (title) lines.push(title);
  if (start || end) lines.push(`Zeitraum: ${start ? dayShort(start) : "Anfang"} - ${end ? dayShort(end) : "heute"}`);
  lines.push(`Erstellt: ${p(generated.getDate())}.${p(generated.getMonth() + 1)}.${p(generated.getFullYear() % 100)} ${p(generated.getHours())}:${p(generated.getMinutes())}`, "");
  let totalCount = 0, totalM = 0;
  const perSection = new Map<string, number[]>();
  const ordered: (string | null)[] = [...days.keys()].filter((k): k is string => k !== null).sort();
  if (days.has(null)) ordered.push(null);
  const dayLabel = (k: string | null) => {
    if (!k) return "ohne Datum";
    const [y, m, d] = k.split("-").map(Number);
    return dayShort({ y, m, d });
  };
  for (const day of ordered) {
    const sections = days.get(day)!;
    const all = [...sections.values()].flat();
    lines.push(`== ${dayLabel(day)} ==`, `Gesamt: ${line(all.length, all.reduce((a, [, m]) => a + m, 0))}`);
    for (const label of [...sections.keys()].sort(sectionOrder)) {
      const items = sections.get(label)!;
      const lengths = items.map(([, m]) => m);
      lines.push(`  ${label}: ${line(lengths.length, lengths.reduce((a, b) => a + b, 0))}`);
      const width = Math.max(...items.map(([c]) => [...c].length));
      for (const [cable, length] of [...items].sort((a, b) => cmpNatural(a[0], b[0]))) {
        lines.push(`      ${cable.padEnd(width)}  ${formatNumber(length).padStart(8)} m`);
      }
      perSection.set(label, [...(perSection.get(label) ?? []), ...lengths]);
    }
    lines.push("");
    totalCount += all.length;
    totalM += all.reduce((a, [, m]) => a + m, 0);
  }
  if (!ordered.length) lines.push("Keine gezogenen Kabel im Zeitraum.", "");
  else {
    lines.push("== Summe ==", `Gesamt: ${line(totalCount, totalM)}`);
    for (const label of [...perSection.keys()].sort(sectionOrder)) lines.push(`  ${label}: ${line(perSection.get(label)!.length, perSection.get(label)!.reduce((a, b) => a + b, 0))}`);
  }
  return lines.join("\n").replace(/\s+$/, "") + "\n";
}

// ---- Prognose als Excel ----

const BASIS_TEXT: Record<string, string> = { done: "gezogen", route: "gleiche Strecke", ratio: "Verhältnis Ist/Soll", soll: "Soll-Länge" };
const SECTION_HEAD = ["Querschnitt", "Kabel", "Gezogen", "Offen", "Stand %", "Soll (m)", "Gezogen (m)", "Prognose offen (m)", "Prognose gesamt (m)", "Abweichung (m)", "Abweichung %"];
const CABLE_HEAD = ["Kabel", "Querschnitt", "Ziel 1", "Ziel 2", "Strecke (Vergleich)", "Soll (m)", "Gezogen (m)", "Prognose (m)", "Abweichung zu Soll (m)", "Grundlage", "Datum"];

type Cellv = string | number | null;

/** Tabellenzeilen der Prognose einer Liste: je Querschnitt (+ Gesamtzeile) und je Kabel. */
function forecastTables(rows: Row[], mapping: Mapping, s: CableSettings) {
  const mode: RouteMode = s.forecast_route === "exact" ? "exact" : "cabinet";
  const result = forecast(rows, mapping, s, mode);
  const sec = (x: SectionForecast): Cellv[] => {
    const j = sectionJson(x);
    return [j.label, j.total, j.done, j.open, j.percent, j.planned_m, j.done_m, j.predicted_open_m, j.forecast_m, j.delta_m, j.delta_percent];
  };
  const summary = [...result.sections.map((x) => ({ values: sec(x) })), { values: sec(result.total), style: "total" as const }];
  const cell = (r: Row, key: keyof Mapping) => {
    const col = mapping[key];
    if (!col) return null;
    const v = r.data[col];
    return v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) ? null : v;
  };
  const val = (v: unknown): Cellv => (v === null ? null : typeof v === "number" ? v : String(v));
  const cables = rows.flatMap((r) => {
    const item = result.rows.get(r.id);
    if (!item) return [];
    const soll = parseNumber(cell(r, "target_length"));
    const pulled = parseNumber(cell(r, "pulled_length"));
    const delta = item.length !== null && soll ? pyRound(item.length - soll) : null;
    return [{ values: [val(cell(r, "cable_id")), val(cell(r, "cross_section")), val(cell(r, "target1")), val(cell(r, "target2")), item.route,
      soll, pulled && pulled > 0 ? pulled : null, item.length, delta, BASIS_TEXT[item.basis] ?? item.basis, val(cell(r, "date"))] as Cellv[] }];
  });
  return { summary, cables };
}

const widths = (head: string[], data: { values: Cellv[] }[]) =>
  head.map((name, i) => ({ name, chars: Math.min(Math.max(Math.max(name.length, ...data.slice(0, 2000).map((r) => String(r.values[i] ?? "").length)) + 2, 8), 60) }));

export function forecastSheets(rows: Row[], mapping: Mapping, s: CableSettings): XlsxSheet[] {
  const { summary, cables } = forecastTables(rows, mapping, s);
  return [
    { name: "Übersicht", columns: widths(SECTION_HEAD, summary), rows: summary, headerFill: "#DDE7F3", autoFilter: true },
    { name: "Kabel", columns: widths(CABLE_HEAD, cables), rows: cables, headerFill: "#DDE7F3", autoFilter: true },
  ];
}

/** Prognose für mehrere Listen eines Projekts: eine Spalte „Liste“ vorne (wie am Server). */
export function forecastSheetsProject(parts: { name: string; rows: Row[]; mapping: Mapping; settings: CableSettings }[]): XlsxSheet[] {
  const summary: { values: Cellv[]; style?: "total" }[] = [];
  const cables: { values: Cellv[] }[] = [];
  for (const p of parts) {
    const t = forecastTables(p.rows, p.mapping, p.settings);
    summary.push(...t.summary.map((r) => ({ ...r, values: [p.name, ...r.values] })));
    cables.push(...t.cables.map((r) => ({ values: [p.name, ...r.values] })));
  }
  return [
    { name: "Übersicht", columns: widths(["Liste", ...SECTION_HEAD], summary), rows: summary, headerFill: "#DDE7F3", autoFilter: true },
    { name: "Kabel", columns: widths(["Liste", ...CABLE_HEAD], cables), rows: cables, headerFill: "#DDE7F3", autoFilter: true },
  ];
}
/** Prognosewerte für "in Liste schreiben": Zeilen-ID -> Länge (nur offene Kabel; mit onlyEmpty nur leere Zellen). */
export function forecastPatch(rows: Row[], mapping: Mapping, s: CableSettings, column: string, onlyEmpty: boolean): Map<number, number> {
  const mode: RouteMode = s.forecast_route === "exact" ? "exact" : "cabinet";
  const result = forecast(rows, mapping, s, mode);
  const patch = new Map<number, number>();
  for (const r of rows) {
    const item = result.rows.get(r.id);
    if (!item || item.basis === "done" || item.length === null) continue;
    if (onlyEmpty && text(r.data[column]) !== "") continue;
    patch.set(r.id, item.length);
  }
  return patch;
}
