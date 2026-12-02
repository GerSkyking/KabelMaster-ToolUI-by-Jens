// Abhaken „beschriftet Ziel 1/2“ im Gerät: Datum in die Spalten der lokalen Liste eintragen (Spalten werden bei Bedarf
// angelegt und vorgemerkt); der Abgleich mit dem Server läuft über die normale Warteschlange.
import { editRow, getDb } from "./db";

export const LABEL_NAMES: Record<string, string> = { "1": "beschriftet Ziel 1", "2": "beschriftet Ziel 2" };

export async function markLabeledLocal(dsKey: string, ids: number[], target: "1" | "2" | "both", today: string): Promise<number> {
  const db = await getDb();
  const state = await db.get("datasets", dsKey);
  if (!state) return 0;
  const mapping = { ...(state.settings.mapping ?? {}) } as Record<string, string | undefined>;
  const columns = [...state.columns], pending = [...state.pendingColumns];
  let changed = false;
  for (const t of ["1", "2"]) {
    const key = `labeled${t}`;
    if (mapping[key] && columns.includes(mapping[key]!)) continue;
    if (!columns.includes(LABEL_NAMES[t])) { columns.push(LABEL_NAMES[t]); pending.push(LABEL_NAMES[t]); }
    mapping[key] = LABEL_NAMES[t];
    changed = true;
  }
  if (changed) await db.put("datasets", { ...state, columns, pendingColumns: pending, settings: { ...state.settings, mapping }, settingsDirty: true });
  const targets = target === "both" ? ["1", "2"] : [target];
  for (const id of ids) await editRow(dsKey, id, Object.fromEntries(targets.map((t) => [mapping[`labeled${t}`]!, today])));
  return ids.length;
}
