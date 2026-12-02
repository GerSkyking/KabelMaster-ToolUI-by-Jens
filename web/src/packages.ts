// Paketverwaltung: jeder Reiter ist ein eigener, nachgeladener Baustein. Das Verzeichnis kommt vom Server
// (/api/packages/manifest); hier wird es mit dem lokal installierten Stand verglichen und Updates werden angewendet.
export type OfflineLevel = "full" | "preview" | "server";

export interface PackageInfo { id: string; title: string; description: string; version: string; offline: OfflineLevel }
export interface Manifest { schema: number; build: string; edition: string; packages: PackageInfo[] }

const KEY = "uwkm:manifest";

export const OFFLINE_LABEL: Record<OfflineLevel, string> = {
  full: "Komplett offline",
  preview: "Vorschau offline, Export online",
  server: "Braucht Verbindung",
};

export function installedManifest(): Manifest | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Manifest) : null;
  } catch {
    return null;
  }
}

export function saveManifest(m: Manifest): void {
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* egal */ }
}

export async function fetchManifest(): Promise<Manifest> {
  const response = await fetch("/api/packages/manifest", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error(`Server antwortet mit ${response.status}`);
  return (await response.json()) as Manifest;
}

export interface Diff { buildChanged: boolean; updated: PackageInfo[]; added: PackageInfo[]; removed: string[] }

/** Vergleicht den installierten Stand mit dem Server. Ohne installierten Stand gilt alles als aktuell (Erstinstallation). */
export function diffManifests(installed: Manifest | null, latest: Manifest): Diff {
  if (!installed) return { buildChanged: false, updated: [], added: [], removed: [] };
  const have = new Map(installed.packages.map((p) => [p.id, p]));
  const want = new Map(latest.packages.map((p) => [p.id, p]));
  return {
    buildChanged: installed.build !== latest.build,
    updated: latest.packages.filter((p) => have.has(p.id) && have.get(p.id)!.version !== p.version),
    added: latest.packages.filter((p) => !have.has(p.id)),
    removed: installed.packages.filter((p) => !want.has(p.id)).map((p) => p.id),
  };
}

export const hasUpdates = (d: Diff): boolean => d.buildChanged || d.updated.length > 0 || d.added.length > 0 || d.removed.length > 0;

export interface OfflineState { serviceWorker: boolean; cachedFiles: number }

/** Wie viele Dateien der App liegen schon im Gerät (Service-Worker-Cache)? */
export async function offlineState(): Promise<OfflineState> {
  const serviceWorker = "serviceWorker" in navigator && !!(await navigator.serviceWorker.getRegistration());
  let cachedFiles = 0;
  if ("caches" in window) {
    for (const name of await caches.keys()) cachedFiles += (await (await caches.open(name)).keys()).length;
  }
  return { serviceWorker, cachedFiles };
}

/** Holt die neue App-Version (Service Worker), merkt sich den neuen Stand und lädt neu. */
export async function applyUpdate(latest: Manifest): Promise<void> {
  const registration = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
  await registration?.update();
  await new Promise((resolve) => setTimeout(resolve, 1500)); // neuer Worker lädt alle Bausteine und übernimmt
  saveManifest(latest);
  location.reload();
}
