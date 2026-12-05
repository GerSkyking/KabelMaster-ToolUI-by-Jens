// Wartende Änderungen gehören dem Konto, das sie gemacht hat. Meldet sich auf demselben Gerät jemand anderes an,
// bekommen sie dessen Vorgänger als Besitzer und werden erst wieder gesendet, wenn der sich anmeldet.
import { getDb, kvGet, kvSet } from "./db";

let current: number | null = null;

export const isMine = (item: { by?: number }): boolean => item.by === undefined || current === null || item.by === current;

export async function claimPending(userId: number): Promise<void> {
  const previous = (await kvGet<number>("pendingOwner")) ?? (await kvGet<{ id: number }>("user"))?.id;
  if (previous !== undefined && previous !== userId) {
    const db = await getDb();
    for (const e of await db.getAll("outbox")) if (e.by === undefined) await db.put("outbox", { ...e, by: previous });
    for (const a of await db.getAll("actions")) if (a.by === undefined) await db.put("actions", { ...a, by: previous });
    for (const d of await db.getAll("datasets")) {
      if (d.by === undefined && (d.settingsDirty || d.pendingColumns.length)) await db.put("datasets", { ...d, by: previous });
    }
  }
  current = userId;
  await kvSet("pendingOwner", userId);
}
