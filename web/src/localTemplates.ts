// Vorlagen für Dateien ohne Projekt (Werkzeuge): liegen nur auf diesem Gerät, im selben Format wie die Server-Vorlagen
// (JSON-Export/-Import passt in beide Richtungen). Bei neuen Dateien wird automatisch eine passende Vorlage übernommen,
// sonst die zuletzt benutzten Einstellungen des Reiters.
import { notifyLocalChange } from "./db";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type TemplateData = Record<string, any>;
export interface LocalTemplate { id: string; name: string; tab_id: string; data: TemplateData; updatedAt: number }

const KEY = "uwkm:localTemplates";
const lastKey = (tab: string) => `uwkm:cfg:local-last:${tab}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(list: LocalTemplate[]): void {
  localStorage.setItem(KEY, JSON.stringify(list)); // Fehler (Speicher voll) bewusst nicht verschlucken
  notifyLocalChange();
}

export const allTemplates = (): LocalTemplate[] => read<LocalTemplate[]>(KEY, []);
export const listTemplates = (tab: string): LocalTemplate[] => allTemplates().filter((t) => t.tab_id === tab).sort((a, b) => a.name.localeCompare(b.name, "de"));

/** Speichern; gleicher Name im selben Reiter wird überschrieben. */
export function saveTemplate(tab: string, name: string, data: TemplateData, now = Date.now()): LocalTemplate {
  const list = allTemplates();
  const clean = name.trim();
  if (!clean) throw new Error("Bitte einen Namen angeben.");
  const old = list.find((t) => t.tab_id === tab && t.name === clean);
  const tpl: LocalTemplate = { id: old?.id ?? `${now}-${Math.random().toString(36).slice(2, 8)}`, name: clean, tab_id: tab, data: { ...data, name: clean, tab_id: tab }, updatedAt: now };
  write([...list.filter((t) => t.id !== tpl.id), tpl]);
  return tpl;
}

export const deleteTemplate = (id: string): void => write(allTemplates().filter((t) => t.id !== id));

/** Vorlage mit genau denselben Spalten (Reihenfolge egal); bei mehreren die zuletzt gespeicherte. */
export function matchingTemplate(tab: string, columns: string[]): LocalTemplate | undefined {
  const want = [...columns].sort().join("\u0001");
  return listTemplates(tab)
    .filter((t) => [...((t.data.column_names as string[] | undefined) ?? [])].sort().join("\u0001") === want)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

export function rememberLastConfig(tab: string, config: TemplateData): void {
  try { localStorage.setItem(lastKey(tab), JSON.stringify(config)); } catch { /* nur Komfort */ }
}

/** Startwerte eines Reiters für eine neu geöffnete Datei: passende Vorlage, sonst zuletzt benutzte Einstellungen. */
export function initialLocalConfig(tab: string, columns: string[]): { data: TemplateData | null; from: string | null } {
  const tpl = matchingTemplate(tab, columns);
  if (tpl) return { data: tpl.data, from: tpl.name };
  const last = read<TemplateData | null>(lastKey(tab), null);
  return { data: last, from: last ? "zuletzt benutzte Einstellungen" : null };
}

/** Für die Sicherung: ergänzt fehlende Vorlagen, überschreibt keine vorhandenen. */
export function importTemplates(list: LocalTemplate[]): number {
  const have = allTemplates();
  const add = list.filter((t) => t && t.name && t.tab_id && !have.some((h) => h.tab_id === t.tab_id && h.name === t.name));
  if (add.length) write([...have, ...add]);
  return add.length;
}
