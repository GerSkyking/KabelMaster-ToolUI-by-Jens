// Trommeln, Ringe und Restenden: gemeinsame Typen, passende Auswahl je Kabel und Buchung aus dem Kabelzug.
import { useCallback, useEffect, useState } from "react";
import { enqueueAction } from "./actions";
import { OfflineError, api } from "./api";
import { kvGet, kvSet } from "./db";

export type DrumKind = "trommel" | "ring" | "rest";
export type DrumLocation = "baustelle" | "lager" | "rest" | "bestellt" | "leer";
export const LOCATION: Record<DrumLocation, string> = {
  baustelle: "Auf der Baustelle", lager: "Im Lager", rest: "Resttrommel", bestellt: "In Bestellung", leer: "Leer / zurück",
};
/** Resttrommeln liegen auf der Baustelle und werden dort mitgezählt. */
export const onSite = (drum: { location: DrumLocation }): boolean => drum.location === "baustelle" || drum.location === "rest";
export interface Pull { id: number; cable_no: string; length: number; by: string; at: string; start_mark: number; end_mark: number; from_cable: boolean }
export interface Drum {
  id: number; label: string; cable_type: string; length: number; location: DrumLocation; note: string;
  kind: DrumKind; start_mark: number; current_mark: number; used: number; rest: number; pulls: Pull[];
}

export const KIND_LABEL: Record<DrumKind, string> = { trommel: "Trommel", ring: "Ring", rest: "Restende" };

/** Meterzahl wie aufgedruckt: Kabel ohne Meterzahlen stehen als "0000". */
export const markText = (mark: number): string => (mark ? String(mark).replace(".", ",") : "0000");

const normType = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/×/g, "x").replace(/,/g, ".");

/** Wie server/wtserver/routers/cables.py: "3x1,5" steckt in "NYY 3x1,5", aber nicht in "13x1,5". */
export function typeMatches(cableType: string, section: string): boolean {
  const wanted = normType(section).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return !!wanted && new RegExp(`(?<![\\d.])${wanted}(?!\\d|\\.\\d)`).test(normType(cableType));
}

const PRIORITY: Record<DrumKind, number> = { rest: 0, ring: 1, trommel: 2 };

/** Was auf der Baustelle für dieses Kabel reicht: erst Restenden und Resttrommeln, dann Ringe, dann Trommeln - jeweils knapp zuerst. */
export function suggestDrums<T extends Pick<Drum, "cable_type" | "location" | "kind" | "rest">>(drums: T[], section: string, needed: number): T[] {
  return drums
    .filter((d) => onSite(d) && d.rest >= needed && d.rest > 0 && typeMatches(d.cable_type, section))
    .sort((a, b) => priority(a) - priority(b) || a.rest - b.rest);
}

const priority = (d: Pick<Drum, "kind" | "location">): number => (d.location === "rest" ? PRIORITY.rest : PRIORITY[d.kind]);

export interface CablePull { cable_no: string; drum_id: number | null; length: number; start: number; end: number }

/** Trommeln eines Projekts (auch offline lesbar) und die Buchung eines gezogenen Kabels (offline vorgemerkt). */
export function useDrums(projectId: number | undefined) {
  const [drums, setDrums] = useState<Drum[]>([]);
  const load = useCallback(async () => {
    if (!projectId) return;
    const key = `drums:${projectId}`;
    try {
      const list = await api<Drum[]>(`/api/cables/${projectId}/drums`);
      setDrums(list);
      await kvSet(key, list);
    } catch (e) {
      // ohne Verbindung der letzte Stand; fehlt das Recht oder die Funktion (Light), gibt es keine Trommeln
      setDrums(e instanceof OfflineError ? ((await kvGet<Drum[]>(key)) ?? []) : []);
    }
  }, [projectId]);
  useEffect(() => { setDrums([]); void load(); }, [load]);

  const book = useCallback(async (pull: CablePull) => {
    if (!projectId) return;
    try {
      await api(`/api/cables/${projectId}/cable-pull`, { method: "POST", body: pull });
      await load();
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      await enqueueAction({ dsKey: `drums:${projectId}`, type: "cable_pull", title: `Trommel: ${pull.cable_no} · ${pull.length} m`, payload: { projectId, ...pull } });
    }
  }, [projectId, load]);

  return { drums, book };
}
