// Ausgabe-Variante der Web-App: "full" (alles) oder "light" (nur Listen + Werkzeuge). Kommt vom Server (/api/edition)
// und wird zwischengespeichert, damit die App auch offline gleich aussieht.
import { useEffect, useState } from "react";

export type EditionName = "full" | "light";
export interface Edition { edition: EditionName; features: string[] }

const KEY = "uwkm:edition";
export const FULL_FEATURES = ["projects", "tools", "shop", "board", "schedule", "worklog", "templates", "backups", "admin", "share", "defects", "cables", "today", "protocols"];
const FULL: Edition = { edition: "full", features: FULL_FEATURES };

function read(): Edition {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Edition;
      if ((parsed.edition === "full" || parsed.edition === "light") && Array.isArray(parsed.features)) return parsed;
    }
  } catch { /* kein Speicher: Standard */ }
  return FULL;
}

let current: Edition = read();
const listeners = new Set<(e: Edition) => void>();
let loading: Promise<void> | null = null;

function load(): Promise<void> {
  loading ??= fetch("/api/edition", { credentials: "same-origin" })
    .then((r) => (r.ok ? (r.json() as Promise<Edition>) : Promise.reject(new Error(String(r.status)))))
    .then((e) => {
      current = e;
      try { localStorage.setItem(KEY, JSON.stringify(e)); } catch { /* egal */ }
      listeners.forEach((fn) => fn(e));
    })
    .catch(() => undefined) // offline: zuletzt bekannte Ausgabe bleibt
    .finally(() => { loading = null; });
  return loading;
}

export function useEdition(): Edition {
  const [edition, setEdition] = useState(current);
  useEffect(() => {
    listeners.add(setEdition);
    void load();
    return () => { listeners.delete(setEdition); };
  }, []);
  return edition;
}

export const hasFeature = (e: Edition, feature: string): boolean => e.features.includes(feature);
