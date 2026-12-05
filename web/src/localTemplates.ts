// Vorlagen-Speicher der App: Zwischenspeicher der Server-Vorlagen ("nur für mich" / "für alle") und Warteschlange für
// Änderungen, die noch übertragen werden müssen - Projekte und Werkzeuge nutzen denselben, auch ohne Verbindung.
// Ein Eintrag wird erst als übertragen geführt, wenn der Server ihn bestätigt hat. Vorlagen ohne Besitzer (aus früheren
// Versionen) bleiben "nur auf diesem Gerät", bis man sie überschreibt.
// Außerdem: neue Werkzeug-Dateien übernehmen automatisch eine passende Vorlage, sonst die zuletzt benutzten Einstellungen.
import { ApiError, api, errorText } from "./api";
import { notifyLocalChange } from "./db";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type TemplateData = Record<string, any>;
export interface TemplateUser { id: number; username: string; role: string }
export interface LocalTemplate {
  id: string; name: string; tab_id: string; data: TemplateData; updatedAt: number;
  serverId?: number;
  owner?: string; ownerId?: number; // fehlt: nur auf diesem Gerät
  shared?: boolean;
  pending?: "save" | "delete";
  pendingBy?: number; // nur dieser Benutzer überträgt die Änderung
  ver?: number;
  error?: string;
}
interface ServerTemplate { id: number; name: string; tab_id: string; owner: string; owner_id: number; shared: boolean; updated_at: string; data?: TemplateData }

const KEY = "uwkm:localTemplates";
const lastKey = (tab: string) => `uwkm:cfg:local-last:${tab}`;

let user: TemplateUser | null = null;
export function setTemplateUser(next: TemplateUser | null): void { user = next; }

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

const isMine = (t: LocalTemplate) => t.ownerId === undefined || t.ownerId === user?.id;
/** Eigene und Geräte-Vorlagen darf man ändern, fremde nur als Administrator (und nur, wenn sie für alle sind). */
export const canEdit = (t: LocalTemplate): boolean => isMine(t) || (user?.role === "admin" && !!t.shared);
export const isOwnTemplate = isMine;
const visible = (t: LocalTemplate) => t.pending !== "delete" && (isMine(t) || !!t.shared);

export const visibleTemplates = (): LocalTemplate[] =>
  allTemplates().filter(visible).sort((a, b) => a.name.localeCompare(b.name, "de") || (a.owner ?? "").localeCompare(b.owner ?? "", "de"));
export const listTemplates = (tab: string): LocalTemplate[] => visibleTemplates().filter((t) => t.tab_id === tab);

export const scopeLabel = (t: LocalTemplate): string => (t.ownerId === undefined ? "nur dieses Gerät" : t.shared ? "für alle" : "nur für mich");

const cleanName = (name: string) => name.replace(/[<>:"/\\|?*]/g, "").trim(); // wie der Server
const newId = (now: number) => `${now}-${Math.random().toString(36).slice(2, 8)}`;

function put(tpl: LocalTemplate, list = allTemplates()): LocalTemplate {
  write([...list.filter((t) => t.id !== tpl.id), tpl]);
  return tpl;
}

const queued = (t: LocalTemplate): LocalTemplate => ({ ...t, pending: "save", pendingBy: user!.id, ver: (t.ver ?? 0) + 1, error: undefined });

/**
 * Speichern unter einem Namen; eine eigene Vorlage mit gleichem Namen im selben Reiter wird überschrieben.
 * `shared`: true = für alle, false = nur für mich (beides wird zum Server übertragen), ohne Angabe nur auf diesem Gerät.
 */
export function saveTemplate(tab: string, name: string, data: TemplateData, now = Date.now(), shared?: boolean): LocalTemplate {
  const list = allTemplates();
  const clean = cleanName(name);
  if (!clean) throw new Error("Bitte einen Namen angeben.");
  const old = list.find((t) => t.tab_id === tab && t.name === clean && isMine(t));
  const base: LocalTemplate = { ...old, id: old?.id ?? newId(now), name: clean, tab_id: tab, data: { ...data, name: clean, tab_id: tab }, updatedAt: now };
  if (shared === undefined || !user) return put(base, list);
  return put(queued({ ...base, owner: user.username, ownerId: user.id, shared }), list);
}

/** Vorhandene Vorlage überschreiben (Inhalt und, bei eigenen, die Sichtbarkeit). */
export function updateTemplate(id: string, data: TemplateData, shared?: boolean, now = Date.now(), rename?: string): LocalTemplate {
  const list = allTemplates();
  const old = list.find((t) => t.id === id);
  if (!old || !canEdit(old)) throw new Error("Diese Vorlage kann nicht geändert werden.");
  const name = rename === undefined ? old.name : cleanName(rename);
  if (!name) throw new Error("Bitte einen Namen angeben.");
  if (name !== old.name && list.some((t) => t.id !== id && t.tab_id === old.tab_id && t.name === name && t.ownerId === old.ownerId)) {
    throw new Error("Es gibt bereits eine Vorlage mit diesem Namen.");
  }
  const next: LocalTemplate = { ...old, name, data: { ...data, name, tab_id: old.tab_id }, updatedAt: now };
  if (!user || (old.ownerId === undefined && shared === undefined)) return put(next);
  if (old.ownerId === undefined) return put(queued({ ...next, owner: user.username, ownerId: user.id, shared }));
  return put(queued({ ...next, shared: isMine(old) && shared !== undefined ? shared : old.shared }));
}

/** Kopie als eigene Vorlage (angemeldet: "nur für mich"), auch von Vorlagen anderer. */
export function copyTemplate(id: string, now = Date.now()): LocalTemplate {
  const list = allTemplates();
  const old = list.find((t) => t.id === id);
  if (!old) throw new Error("Vorlage nicht gefunden.");
  const taken = new Set(list.filter((t) => t.tab_id === old.tab_id && isMine(t)).map((t) => t.name));
  let name = `${old.name} (Kopie)`, n = 2;
  while (taken.has(name)) name = `${old.name} (Kopie ${n++})`;
  return saveTemplate(old.tab_id, name, JSON.parse(JSON.stringify(old.data)) as TemplateData, now, user ? false : undefined);
}

export function deleteTemplate(id: string): void {
  const list = allTemplates();
  const old = list.find((t) => t.id === id);
  if (!old) return;
  if (old.serverId === undefined || !user) write(list.filter((t) => t.id !== id));
  else put({ ...old, pending: "delete", pendingBy: user.id, ver: (old.ver ?? 0) + 1, error: undefined }, list);
}

export const pendingTemplates = (): number => allTemplates().filter((t) => t.pending).length;

// ---- Abgleich mit dem Server ----

/** Eine vorgemerkte Änderung übertragen. */
async function push(entry: LocalTemplate): Promise<void> {
  let saved: ServerTemplate | undefined;
  if (entry.pending === "delete") {
    try {
      await api(`/api/templates/${entry.serverId}`, { method: "DELETE" });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e; // schon weg: erledigt
    }
  } else {
    const body = { name: entry.name, tab_id: entry.tab_id, data: entry.data, ...(isMine(entry) ? { shared: entry.shared } : {}) };
    const create = () => api<ServerTemplate>("/api/templates", { method: "POST", body });
    if (entry.serverId === undefined) saved = await create();
    else {
      try {
        saved = await api<ServerTemplate>(`/api/templates/${entry.serverId}`, { method: "PUT", body });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404 && isMine(entry))) throw e;
        saved = await create(); // inzwischen auf dem Server gelöscht: eigene Änderung neu anlegen
      }
    }
  }
  const list = allTemplates();
  const now = list.find((t) => t.id === entry.id);
  if (entry.pending === "delete") {
    if (now?.pending === "delete") write(list.filter((t) => t.id !== entry.id));
    else if (now) put({ ...now, serverId: undefined }, list); // während des Löschens neu gespeichert
  } else if (!now) {
    // während des Speicherns auf dem Gerät gelöscht: Löschung nachholen
    put({ ...entry, serverId: saved!.id, pending: "delete" }, list);
  } else {
    const unchanged = now.ver === entry.ver;
    put({ ...now, serverId: saved!.id, ...(unchanged ? { pending: undefined, pendingBy: undefined, error: undefined } : {}) }, list);
  }
}

/** Stand des Servers übernehmen; Vorgemerktes und Geräte-Vorlagen bleiben erhalten. */
async function pull(): Promise<void> {
  const server = await api<ServerTemplate[]>("/api/templates?full=true");
  if (server.some((s) => !s.data)) return; // älterer Server ohne Inhalte: Zwischenspeicher nicht anfassen
  const list = allTemplates();
  const keep = list.filter((t) => t.ownerId === undefined || t.pending);
  const busy = new Set(keep.map((t) => t.serverId));
  const known = new Map(list.map((t) => [t.serverId, t]));
  const fresh = server.filter((s) => !busy.has(s.id)).map((s): LocalTemplate => ({
    id: known.get(s.id)?.id ?? `srv-${s.id}`, serverId: s.id, name: s.name, tab_id: s.tab_id, data: s.data!,
    owner: s.owner, ownerId: s.owner_id, shared: s.shared, updatedAt: Date.parse(s.updated_at) || 0,
  }));
  const next = [...keep, ...fresh];
  const stamp = (l: LocalTemplate[]) => JSON.stringify([...l].sort((a, b) => a.id.localeCompare(b.id)));
  if (stamp(next) !== stamp(list)) write(next);
}

let running: Promise<void> | null = null;
let again = false;

async function run(): Promise<void> {
  do {
    again = false;
    for (const id of allTemplates().filter((t) => t.pending && t.pendingBy === user?.id).map((t) => t.id)) {
      const entry = allTemplates().find((t) => t.id === id);
      if (!entry?.pending) continue;
      try {
        await push(entry);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status === 401) throw e; // offline oder abgemeldet: später erneut
        const now = allTemplates().find((t) => t.id === id);
        if (now) put({ ...now, error: errorText(e) }); // abgelehnt: auf dem Gerät behalten und anzeigen
      }
    }
    await pull();
  } while (again);
}

/** Überträgt Vorgemerktes und holt den Server-Stand. Wirft, wenn der Server nicht erreichbar ist. */
export function syncTemplates(): Promise<void> {
  if (!user) return Promise.resolve();
  if (running) { again = true; return running; }
  running = run().finally(() => { running = null; });
  return running;
}

// ---- Automatische Übernahme bei neuen Werkzeug-Dateien ----

/** Vorlage mit genau denselben Spalten (Reihenfolge egal); eigene vor fremden, dann die zuletzt gespeicherte. */
export function matchingTemplate(tab: string, columns: string[]): LocalTemplate | undefined {
  const want = [...columns].sort().join("\u0001");
  return listTemplates(tab)
    .filter((t) => [...((t.data.column_names as string[] | undefined) ?? [])].sort().join("\u0001") === want)
    .sort((a, b) => Number(isMine(b)) - Number(isMine(a)) || b.updatedAt - a.updatedAt)[0];
}

export function rememberLastConfig(tab: string, config: TemplateData): void {
  try { localStorage.setItem(lastKey(tab), JSON.stringify(config)); } catch { /* nur Komfort */ }
}

/** Hat die neue Datei andere Spalten als zuletzt, gilt ihre Spaltenreihenfolge; die übrigen Einstellungen je Spalte bleiben. */
function followFileOrder(data: TemplateData, columns: string[]): TemplateData {
  const cols = data.columns as { name: string; output_order: number }[] | undefined;
  if (!cols) return data;
  const same = cols.length === columns.length && cols.every((c) => columns.includes(c.name));
  if (same) return data;
  return { ...data, columns: cols.map((c) => ({ ...c, output_order: columns.indexOf(c.name) })) };
}

/** Startwerte eines Reiters für eine neu geöffnete Datei: passende Vorlage, sonst zuletzt benutzte Einstellungen. */
export function initialLocalConfig(tab: string, columns: string[]): { data: TemplateData | null; from: string | null } {
  const tpl = matchingTemplate(tab, columns);
  if (tpl) return { data: tpl.data, from: tpl.name };
  const last = read<TemplateData | null>(lastKey(tab), null);
  return { data: last && followFileOrder(last, columns), from: last ? "zuletzt benutzte Einstellungen" : null };
}

/** Für die Sicherung: ergänzt fehlende Vorlagen, überschreibt keine vorhandenen. */
export function importTemplates(list: LocalTemplate[]): number {
  const have = allTemplates();
  const add = list.filter((t) => t && t.name && t.tab_id && t.pending !== "delete"
    && !have.some((h) => h.tab_id === t.tab_id && h.name === t.name && h.ownerId === t.ownerId))
    // Abgleich-Angaben aus der Datei nicht übernehmen: sie würden sonst Vorlagen auf dem Server ändern oder löschen
    .map(({ serverId: _s, pending: _p, pendingBy: _b, ver: _v, error: _e, ...t }) =>
      (have.some((h) => h.id === t.id) ? { ...t, id: newId(Date.now()) } : t));
  if (add.length) write([...have, ...add]);
  return add.length;
}
