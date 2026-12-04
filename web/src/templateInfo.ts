// Inhalt einer Vorlage lesbar machen (Seite "Vorlagen"). Fehlende Angaben werden weggelassen.
import type { TemplateData } from "./localTemplates";

export interface InfoLine { label: string; text: string; colors?: { hex: string; text: string }[] }

/* eslint-disable @typescript-eslint/no-explicit-any */
const list = (value: unknown): any[] => (Array.isArray(value) ? value.filter((v) => v !== null && typeof v === "object") : []);
const yes = (value: unknown) => (value ? "ja" : "nein");
const terms = (value: any[]) => value.map((t) => `${t.term}${t.enabled === false ? " (aus)" : ""}`).join(", ");

export function describeTemplate(tab: string, data: TemplateData): InfoLine[] {
  const out: InfoLine[] = [];
  const add = (label: string, text: string | undefined | null, colors?: InfoLine["colors"]) => {
    if (text || colors?.length) out.push({ label, text: text ?? "", colors });
  };
  if (tab === "translate") {
    add("Schlüsselspalte (Liste)", data.key_a);
    add("Schlüsselspalte (Quelle)", data.key_b);
    add("Übertragen", list(data.mappings).map((m) => `${m.source} → ${m.target === "__new__" ? "neue Spalte" : m.target} (${m.mode === "empty" ? "nur leere" : "überschreiben"})`).join("; "));
    if (data.ignore_case !== undefined) add("Groß/Klein ignorieren", yes(data.ignore_case));
    return out;
  }
  const columns = [...list(data.columns)].sort((a, b) => a.output_order - b.output_order);
  const name = (c: any) => (c.display_name && c.display_name !== c.name ? `${c.name} (als „${c.display_name}“)` : c.name);
  add("Spalten in der Ausgabe", columns.filter((c) => c.output_enabled !== false).map(name).join(", "));
  add("Ausgeblendete Spalten", columns.filter((c) => c.output_enabled === false).map(name).join(", "));
  if (tab !== "highlight" && columns.some((c) => c.search_enabled === false)) {
    add("Durchsuchte Spalten", columns.filter((c) => c.search_enabled !== false).map((c) => c.name).join(", "));
  }
  if (tab === "batch_search" || tab === "kmk") add("Suchbegriffe", terms(list(data.batch_search_terms)));
  if (tab === "batch_search" && data.batch?.result_column_enabled) {
    add("Ergebnis-Spalte", `${data.batch.result_column_name || "Ergebnis"} (Trennzeichen „${data.batch.separator || "*"}“)`);
  }
  if (tab === "highlight") {
    const found = list(data.color_search_terms);
    add("Farben", "", list(data.colors).map((c) => {
      const own = found.filter((t) => t.color_id === c.id);
      return { hex: String(c.color_hex), text: `${c.name}${own.length ? `: ${terms(own)}` : " (ohne Begriffe)"}` };
    }));
    add("Zusatzspalten", list(data.color_columns).map((c) => c.name).join(", "));
    if (data.color_min_matches !== undefined) add("Ganze Zeile ab Treffern", String(data.color_min_matches));
  }
  if (tab === "cabinet" && data.cabinet_config) {
    add("Schrank-Formate", list(data.cabinet_config.formats).filter((f) => f.enabled).map((f) => f.pattern).join(", "));
  }
  if (tab === "kmk" && data.kmk_config) {
    const k = data.kmk_config;
    add("KMK-Typ", k.kmk_type ? `${k.kmk_type.name} (${k.kmk_type.width_mm} × ${k.kmk_type.height_mm} mm)` : "");
    add("Schriftgröße", k.font_size_pt ? `${k.font_size_pt} pt` : "");
  } else {
    if (data.sort?.column) add("Sortierung", `${data.sort.column}, ${data.sort.ascending === false ? "absteigend" : "aufsteigend"}`);
    if (data.separator?.enabled && data.separator.column) add("Trennzeile bei Wechsel in", data.separator.column);
    const d = data.display;
    if (d) add("Darstellung", `Schrift ${d.font_size}, ${d.landscape ? "Querformat" : "Hochformat"}${d.word_wrap ? ", Zeilenumbruch" : ""}${d.alternate_row_colors ? ", abwechselnd gefärbt" : ""}`);
  }
  if (data.exact_match) add("Exakter Treffer", "ja");
  return out;
}
