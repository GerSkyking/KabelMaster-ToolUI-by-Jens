// Lokale Daten aller Listen eines Projekts (IndexedDB) – damit Projekt-Übersicht und -Berichte auch offline funktionieren.
import type { Mapping } from "./cable";
import { getDb, loadRows } from "./db";
import type { Row } from "./localEngine";
import type { CableSettings } from "./overview";

export interface LocalList { id: number; name: string; columns: string[]; rows: Row[]; mapping: Mapping; settings: CableSettings }

export async function localProjectLists(projectId: number): Promise<LocalList[]> {
  const db = await getDb();
  const states = (await db.getAll("datasets")).filter((s) => s.projectId === projectId && s.key.startsWith("ds:"));
  const out: LocalList[] = [];
  for (const s of states.sort((a, b) => a.id - b.id)) {
    const rows = (await loadRows(s.key)).map((r) => ({ id: r.id, data: r.data }));
    out.push({ id: s.id, name: s.name, columns: s.columns, rows, mapping: (s.settings.mapping ?? {}) as Mapping, settings: s.settings as CableSettings });
  }
  return out;
}
