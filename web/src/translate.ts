// Übersetzer im Gerät (Port von server/wtserver/translate.py): Werte aus einer zweiten Tabelle über eine Schlüsselspalte eintragen.
export const PREVIEW_LIMIT = 150;

export interface TMapping { source: string; target: string; mode: "empty" | "overwrite" }
export interface TOptions {
  key_a: string; key_b: string; ignore_case: boolean; ignore_separators: boolean; duplicates: "first" | "last" | "skip"; mappings: TMapping[];
}
export type TValue = unknown;
export type TRow = Record<string, TValue>;
export class TranslateError extends Error {}

const isEmpty = (v: TValue) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Python str.casefold() für die gängigen Sonderfälle (ß, ſ, ς). */
const casefold = (s: string) => s.toLowerCase().replace(/ß/g, "ss").replace(/ſ/g, "s").replace(/ς/g, "σ");

export function normalize(value: TValue, o: TOptions): string | null {
  if (isEmpty(value)) return null;
  let text = String(value).trim();
  if (o.ignore_case) text = casefold(text);
  if (o.ignore_separators) text = text.replace(/[\s\-_./]+/g, "");
  return text || null;
}

export function validate(o: TOptions, columnsA: string[], columnsB: string[]): void {
  if (!columnsA.includes(o.key_a)) throw new TranslateError(`Schlüsselspalte „${o.key_a}“ gibt es in der Liste nicht.`);
  if (!columnsB.includes(o.key_b)) throw new TranslateError(`Schlüsselspalte „${o.key_b}“ gibt es in der Quelle nicht.`);
  if (!o.mappings.length) throw new TranslateError("Bitte mindestens eine Spalte zuordnen.");
  const seen = new Set<string>();
  for (const m of o.mappings) {
    if (!columnsB.includes(m.source)) throw new TranslateError(`Quellspalte „${m.source}“ gibt es nicht.`);
    const target = m.target.trim();
    if (!target) throw new TranslateError("Zielspalte fehlt.");
    if (target === o.key_a) throw new TranslateError("Die Schlüsselspalte darf nicht überschrieben werden.");
    if (seen.has(target)) throw new TranslateError(`Zielspalte „${target}“ ist mehrfach zugeordnet.`);
    seen.add(target);
  }
}

export interface TCell { target: string; old: TValue; new: TValue; changed: boolean }
export interface TSample { row: number; key: TValue; status: "match" | "none" | "empty_key" | "ambiguous"; cells: TCell[] }
export interface Plan {
  stats: Record<string, number>; changes: Map<number, Record<string, TValue>>; new_columns: string[]; sample: TSample[]; unmatched_keys: string[];
}

export function makePlan(rowsA: { id: number; data: TRow }[], columnsA: string[], rowsB: TRow[], o: TOptions): Plan {
  const index = new Map<string, TRow[]>();
  for (const row of rowsB) {
    const key = normalize(row[o.key_b], o);
    if (key !== null) index.set(key, [...(index.get(key) ?? []), row]);
  }
  const duplicateKeys = [...index.values()].filter((r) => r.length > 1).length;
  const newColumns = o.mappings.map((m) => m.target.trim()).filter((t) => !columnsA.includes(t));
  const stats: Record<string, number> = {
    rows: rowsA.length, matched: 0, unmatched: 0, empty_key: 0, ambiguous: 0, changed_rows: 0, changed_cells: 0,
    duplicate_keys: duplicateKeys, source_rows: rowsB.length,
  };
  const changes = new Map<number, Record<string, TValue>>();
  const sample: TSample[] = [];
  const unmatched: string[] = [];
  const nul = (v: TValue) => (v === undefined ? null : v);

  rowsA.forEach(({ id, data }, i) => {
    const position = i + 1;
    const rawKey = nul(data[o.key_a]);
    const key = normalize(rawKey, o);
    let status: TSample["status"] = "match";
    let source: TRow | null = null;
    if (key === null) { status = "empty_key"; stats.empty_key++; }
    else {
      const candidates = index.get(key) ?? [];
      source = !candidates.length || (candidates.length > 1 && o.duplicates === "skip") ? null : o.duplicates === "last" ? candidates[candidates.length - 1] : candidates[0];
      if (!candidates.length) {
        status = "none"; stats.unmatched++;
        if (unmatched.length < 50) unmatched.push(String(rawKey));
      } else if (source === null) { status = "ambiguous"; stats.ambiguous++; }
      else stats.matched++;
    }
    const patch: Record<string, TValue> = {};
    let cells: TCell[] = [];
    if (source !== null) {
      for (const m of o.mappings) {
        const target = m.target.trim();
        const nw = nul(source[m.source]);
        const old = nul(data[target]);
        const skip = isEmpty(nw) || (m.mode === "empty" && !isEmpty(old));
        const changed = !skip && nw !== old;
        if (changed) patch[target] = nw;
        cells.push({ target, old, new: skip ? null : nw, changed });
      }
    } else {
      cells = o.mappings.map((m) => ({ target: m.target.trim(), old: nul(data[m.target.trim()]), new: null, changed: false }));
    }
    const patched = Object.keys(patch).length;
    if (patched) { changes.set(id, patch); stats.changed_rows++; stats.changed_cells += patched; }
    if ((sample.length < PREVIEW_LIMIT || patched) && sample.length < PREVIEW_LIMIT * 4) sample.push({ row: position, key: rawKey, status, cells });
  });
  return { stats, changes, new_columns: newColumns, sample, unmatched_keys: unmatched };
}

/** Liste mit angewandten Änderungen (für den Excel-Download; die gespeicherte Liste bleibt unverändert). */
export function applyToRows(rowsA: { id: number; data: TRow }[], columnsA: string[], plan: Plan): { columns: string[]; rows: TRow[] } {
  return { columns: [...columnsA, ...plan.new_columns], rows: rowsA.map(({ id, data }) => ({ ...data, ...(plan.changes.get(id) ?? {}) })) };
}
