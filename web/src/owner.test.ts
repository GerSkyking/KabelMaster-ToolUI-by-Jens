import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getDb } from "./db";
import { claimPending, isMine } from "./owner";

describe("wartende Änderungen auf geteilten Geräten", () => {
  it("bleiben beim Konto, das sie gemacht hat", async () => {
    await claimPending(1);
    const db = await getDb();
    await db.put("outbox", { dsKey: "ds:1", id: 1, base_rev: 1, base: {}, patch: { a: 1 }, ver: 1 });
    await claimPending(2);
    const entry = (await db.getAll("outbox"))[0];
    expect(entry.by).toBe(1);
    expect(isMine(entry)).toBe(false);
    await claimPending(1);
    expect(isMine(entry)).toBe(true);
  });
});
