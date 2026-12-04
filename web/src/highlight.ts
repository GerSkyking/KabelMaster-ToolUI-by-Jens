// Farbmarkierung im Gerät (Port von core/export/highlight_payload_builder.py + core/color/color_manager.py).
// Phase 1: Zellen, die einen Farb-Suchbegriff treffen, werden gefärbt. Phase 2: erreicht eine Farbe in einer Zeile
// mindestens `color_min_matches` Zellen, wird die ganze Zeile in dieser Farbe markiert.
import { ColCfg, ExportPayloadM, ExportRowM, GlobalsM, buildHeader, buildStem, displayOf, sortRowsOrdinal } from "./exportModel";
import { MatchOptions, Row, cellMatches, longerTermsContaining, stringify } from "./localEngine";

export interface ColorDef { id: number; name: string; color_hex: string; alpha: number; column_id: number | null }
export interface ColorTerm { term: string; enabled: boolean; color_id: number }
/** Art einer Zusatzspalte: "color" (alte Vorlagen) trägt den Farbnamen ein, "empty" bleibt leer,
 *  "len"/"from"/"to" bilden eine Autosumme - "len" erhält in Excel =ABS(Von-Bis). */
export type ColumnKind = "color" | "empty" | "len" | "from" | "to";
export interface ColorCol { id: number; name: string; width_px: number; output_enabled?: boolean; output_order?: number; kind?: ColumnKind; group?: number }
export const kindOf = (c: ColorCol): ColumnKind => c.kind ?? "color";

/** alpha 0 = deckend, 100 = Weiß – identisch zu blend_with_white(). */
export function blendWithWhite(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const factor = 1 - alpha / 100;
  const ch = (i: number) => {
    const v = parseInt(h.slice(i, i + 2), 16);
    return Math.round(v * factor + 255 * (1 - factor));
  };
  return "#" + [0, 2, 4].map((i) => ch(i).toString(16).toUpperCase().padStart(2, "0")).join("");
}

// Python round() rundet .5 zur geraden Zahl; die Farbwerte hier sind ganzzahlig genug, aber Math.round weicht bei x.5 ab.
// Zur Übereinstimmung mit dem Server: Banker's Rounding.
export function pyRound(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}
export function blendExact(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const factor = 1 - alpha / 100;
  return "#" + [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16);
    return pyRound(v * factor + 255 * (1 - factor)).toString(16).toUpperCase().padStart(2, "0");
  }).join("");
}

export function highlightPayload(
  rows: Row[], config: Record<string, any>, globals: GlobalsM | undefined, original: string, // eslint-disable-line @typescript-eslint/no-explicit-any
): ExportPayloadM | null {
  const colors: ColorDef[] = config.colors ?? [];
  const colorCols: ColorCol[] = config.color_columns ?? [];
  const terms: ColorTerm[] = (config.color_search_terms ?? []).filter((t: ColorTerm) => t.enabled && String(t.term).trim());
  const minMatches = Number(config.color_min_matches ?? 2);
  const base = (config.columns as ColCfg[]).map((c) => ({ ...c }));
  const searchCols = base.filter((c) => c.search_enabled).map((c) => c.name);

  // virtuelle Farbspalten hinter den Datenspalten
  const nextOrder = Math.max(-1, ...base.filter((c) => c.output_enabled).map((c) => c.output_order)) + 1;
  const virtual = colorCols.map((cc, i) => ({
    key: `\u0000cc${cc.id}`, id: cc.id,
    cfg: { name: `\u0000cc${cc.id}`, display_name: cc.name, output_enabled: cc.output_enabled !== false, output_order: cc.output_order ?? nextOrder + i, width_px: cc.width_px } as ColCfg,
  }));
  const output = [...base, ...virtual.map((v) => v.cfg)].filter((c) => c.output_enabled).sort((a, b) => a.output_order - b.output_order);
  if (!output.length) return null;
  const virtualKeys = new Set(virtual.map((v) => v.key));
  const defOf = (id: number) => colors.find((c) => c.id === id);
  const colOf = (id: number) => colorCols.find((c) => c.id === id);

  // Schritt 1: (Zeile, Spalte) -> Farb-ID; spätere Begriffe überschreiben frühere
  const cellColor = new Map<string, number>();
  const texts = terms.map((t) => t.term);
  for (const t of terms) {
    const opts: MatchOptions = { exclude: longerTermsContaining(t.term, texts) };
    for (const r of rows) for (const c of searchCols) {
      if (cellMatches(stringify(r.data[c]), t.term, opts)) cellColor.set(`${r.id}\u0001${c}`, t.color_id);
    }
  }

  const known = new Set(base.map((c) => c.name));
  const sortCol: string | null = config.sort?.column && known.has(config.sort.column) ? config.sort.column : null;
  const sorted = sortRowsOrdinal(rows, sortCol, config.sort?.ascending !== false);
  const sepCol: string | null = config.separator?.enabled && config.separator.column && known.has(config.separator.column) ? config.separator.column : null;
  const dataOutput = output.filter((c) => !virtualKeys.has(c.name)).map((c) => c.name);

  const out: ExportRowM[] = [];
  let previous: string | null = null;
  for (const r of sorted) {
    if (sepCol) {
      const cur = stringify(r.data[sepCol]);
      if (previous !== null && cur !== previous) out.push({ values: output.map(() => ""), separator: true });
      previous = cur;
    }
    const colColor = new Map<string, number>();
    for (const c of dataOutput) { const id = cellColor.get(`${r.id}\u0001${c}`); if (id !== undefined) colColor.set(c, id); }

    // Phase 2: häufigste Farbe mit >= min_matches (bei Gleichstand die zuerst gezählte)
    const counts = new Map<number, number>();
    for (const id of colColor.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
    let dominant: number | null = null;
    [...counts.entries()].sort((a, b) => b[1] - a[1]).some(([id, n]) => { if (n >= minMatches) { dominant = id; return true; } return false; });

    const values = output.map((c) => {
      if (!virtualKeys.has(c.name)) return stringify(r.data[c.name]);
      const ccId = virtual.find((v) => v.key === c.name)!.id;
      const cc = colOf(ccId);
      if (!cc || kindOf(cc) !== "color") return "";
      if (dominant !== null) { const d = defOf(dominant); return d && d.column_id === cc.id ? d.name : ""; }
      for (const id of colColor.values()) { const d = defOf(id); if (d && d.column_id === cc.id) return d.name; }
      return "";
    });
    const hexOf = (id: number) => { const d = defOf(id); return d ? blendExact(d.color_hex, d.alpha) : null; };
    if (dominant !== null) out.push({ values, color: hexOf(dominant) });
    else out.push({ values, cells: output.map((c) => (colColor.has(c.name) ? hexOf(colColor.get(c.name)!) : null)) });
  }

  // Autosumme: Spalte "len" rechnet in Excel |Von - Bis| aus "from"/"to" derselben Gruppe
  const indexOfCc = (id?: number) => (id === undefined ? -1 : output.findIndex((c) => c.name === `\u0000cc${id}`));
  const columns = output.map((c) => {
    const col: { name: string; width: number; absDiff?: [number, number] } = { name: c.display_name || c.name, width: c.width_px };
    const cc = virtualKeys.has(c.name) ? colOf(virtual.find((v) => v.key === c.name)!.id) : undefined;
    if (cc && kindOf(cc) === "len" && cc.group !== undefined) {
      const member = (k: ColumnKind) => colorCols.find((m) => m.group === cc.group && kindOf(m) === k)?.id;
      const from = indexOfCc(member("from")), to = indexOfCc(member("to"));
      if (from >= 0 && to >= 0) col.absDiff = [from, to];
    }
    return col;
  });

  return {
    columns,
    rows: out, header: buildHeader(globals, original), display: displayOf(config),
    separatorHeightPx: Number(config.separator?.height_px ?? 10), stem: buildStem(globals, original),
  };
}
