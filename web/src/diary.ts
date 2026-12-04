/** Bautagebuch: Datentypen und Rechenhilfen (ohne Oberfläche, damit sie testbar sind). */
import { num, parseDay, qtyText } from "./planning";

export const FUNCTIONS = ["Facharbeiter", "Leiharbeiter", "Meister", "Auszubildender", "Sonstige"] as const;
export const WEATHER: [string, string][] = [["sonne", "Sonne"], ["bedeckt", "Bedeckt"], ["regen", "Regen"], ["schnee", "Schnee"], ["frost", "Frost"]];
export const MAX_PERSONS = 16;
export const MAX_DEVICES = 5;

export interface Person { first: string; last: string; function: string }
export interface Present extends Person { hours: number | null }
export interface Config {
  order_no: string; site1: string; site2: string; default_hours: number; persons: Person[];
  weather_place?: string; reminder?: boolean;
}
export interface Signature { name: string; image: string; day: string }
export interface ReportData {
  order_no: string; site1: string; site2: string; weather: string[]; temp_from: number | null; temp_to: number | null;
  persons: Present[]; devices: string[]; work: string; incidents: string; hindrances: string; defects: string;
  material: string; foreign_firms: string;
}
export interface ReportSummary {
  id: number; number: number; day: string; closed: boolean; closed_by: string; persons: number; hours: number;
  photos: number; preview: string; week: string; updated_by: string;
}
export interface Report extends Omit<ReportSummary, "persons" | "photos"> {
  data: ReportData; version: number; closed_at: string | null; photos: number;
  signatures: Partial<Record<"an" | "ag", Signature>>;
  photo_list: { id: number; caption: string; url: string }[]; excel_cut: string[]; stored: boolean;
}
export interface Suggestion {
  number: number; day: string; existing_id: number | null; config: Config;
  previous: { day: string; persons: Present[]; devices: string[] } | null;
  worklog: { name: string; text: string }[]; worklog_persons: { name: string; hours: number | null }[];
}

/** Formularstand: Zahlen als Text, damit „7,5“ beim Tippen stehen bleibt. */
export interface FormPerson extends Person { hours: string }
export interface Form {
  number: string; day: string; order_no: string; site1: string; site2: string; weather: string[];
  temp_from: string; temp_to: string; persons: FormPerson[]; devices: string;
  work: string; incidents: string; hindrances: string; defects: string; material: string; foreign_firms: string;
}

const text = (n: number | null | undefined) => (n == null ? "" : qtyText(n));
export const toFormPerson = (p: Present): FormPerson => ({ first: p.first, last: p.last, function: p.function, hours: text(p.hours) });
export const personName = (p: Person) => (p.first ? `${p.last}, ${p.first}` : p.last);
export const samePerson = (a: Person, b: Person) =>
  a.last.trim().toLowerCase() === b.last.trim().toLowerCase() && a.first.trim().toLowerCase() === b.first.trim().toLowerCase();

export function newForm(day: string, number: number, config: Config): Form {
  return {
    number: String(number), day, order_no: config.order_no, site1: config.site1, site2: config.site2, weather: [],
    temp_from: "", temp_to: "", persons: [], devices: "", work: "", incidents: "", hindrances: "", defects: "",
    material: "", foreign_firms: "",
  };
}

export function formFromReport(r: Report): Form {
  const d = r.data;
  return {
    number: String(r.number), day: r.day, order_no: d.order_no, site1: d.site1, site2: d.site2, weather: d.weather,
    temp_from: text(d.temp_from), temp_to: text(d.temp_to), persons: d.persons.map(toFormPerson),
    devices: d.devices.join("\n"), work: d.work, incidents: d.incidents, hindrances: d.hindrances, defects: d.defects,
    material: d.material, foreign_firms: d.foreign_firms,
  };
}

/** Eingabe prüfen und für den Server umrechnen; bei Fehlern ein verständlicher Satz. */
export function toPayload(f: Form): { number: number; day: string; data: ReportData } | { error: string } {
  const number = Number(f.number);
  if (!Number.isInteger(number) || number < 1 || number > 999_999) return { error: "Bitte eine Bericht-Nr. ab 1 angeben." };
  if (!f.day) return { error: "Bitte ein Datum angeben." };
  const value = (s: string, min: number, max: number) => {
    if (!s.trim()) return null;
    const n = num(s.trim());
    return n >= min && n <= max ? n : undefined;
  };
  const from = value(f.temp_from, -60, 60);
  const to = value(f.temp_to, -60, 60);
  if (from === undefined || to === undefined) return { error: "Temperatur bitte als Zahl angeben." };
  const persons: Present[] = [];
  for (const p of f.persons) {
    const hours = value(p.hours, 0, 24);
    if (hours === undefined) return { error: `Stunden von ${p.last}: bitte 0 bis 24.` };
    persons.push({ first: p.first, last: p.last, function: p.function, hours });
  }
  const devices = f.devices.split("\n").map((s) => s.trim()).filter(Boolean);
  if (devices.length > MAX_DEVICES) return { error: `Geräteaufbau: höchstens ${MAX_DEVICES} Zeilen.` };
  const { order_no, site1, site2, weather, work, incidents, hindrances, defects, material, foreign_firms } = f;
  return {
    number, day: f.day,
    data: { order_no, site1, site2, weather, temp_from: from, temp_to: to, persons, devices, work, incidents, hindrances, defects, material, foreign_firms },
  };
}

/** Belegschaft wie in der Vorlage: Anzahl und Stunden je Gruppe, nur belegte Gruppen. */
export function workforce(persons: FormPerson[]): { name: string; count: number; hours: number }[] {
  const groups = ["Facharbeiter", "Leiharbeiter", "Meister", "Azubi / Sonstige"].map((name) => ({ name, count: 0, hours: 0 }));
  for (const p of persons) {
    const group = groups.find((g) => g.name === p.function) ?? groups[3];
    group.count += 1;
    const h = num(p.hours || "0");
    group.hours += Number.isFinite(h) ? h : 0;
  }
  return groups.filter((g) => g.count > 0);
}

/** Personen ergänzen, ohne Doppelte, höchstens so viele wie die Vorlage Zeilen hat. */
export function addPersons(current: FormPerson[], more: FormPerson[]): FormPerson[] {
  const out = [...current];
  for (const p of more) if (out.length < MAX_PERSONS && !out.some((o) => samePerson(o, p))) out.push(p);
  return out;
}

/** Namen aus den Tagesberichten (Anzeigenamen der Konten) der Personenliste zuordnen. */
export function fromWorklog(list: Suggestion["worklog_persons"], config: Config): FormPerson[] {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return list.map(({ name, hours }) => {
    const wanted = norm(name);
    const tokens = name.trim().split(/\s+/);
    const last = tokens[tokens.length - 1];
    const full = config.persons.find((p) => [`${p.first} ${p.last}`, `${p.last}, ${p.first}`, `${p.last} ${p.first}`].map(norm).includes(wanted));
    const byLast = config.persons.filter((p) => norm(p.last) === norm(last));
    const found = full ?? (byLast.length === 1 ? byLast[0] : undefined);
    // Wie in der Vorlage: wer nicht in der Liste steht, zählt als Leiharbeiter. Bei mehreren gleichen Nachnamen mit
    // derselben Funktion gilt diese.
    const shared = byLast.length > 1 && byLast.every((p) => p.function === byLast[0].function) ? byLast[0].function : "Leiharbeiter";
    const person = found ?? { first: tokens.slice(0, -1).join(" "), last, function: shared };
    return { ...person, hours: text(hours ?? config.default_hours) };
  });
}

/** Texte der Tagesberichte als Tagesleistung; bereits übernommene Zeilen kommen nicht doppelt. */
export function addWorklogText(current: string, entries: Suggestion["worklog"]): string {
  const add = entries.map((e) => e.text.trim()).filter((t, i, all) => t && all.indexOf(t) === i && !current.includes(t));
  return [current.trim(), ...add].filter(Boolean).join("\n");
}

/** Kalenderwoche nach ISO 8601, z. B. „KW 49 · 2026“. */
export function weekLabel(day: string): string {
  const date = parseDay(day);
  date.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7)); // Donnerstag derselben Woche bestimmt das Jahr
  const first = new Date(date.getFullYear(), 0, 4);
  const week = 1 + Math.round(((date.getTime() - first.getTime()) / 86_400_000 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return `KW ${week} · ${date.getFullYear()}`;
}
