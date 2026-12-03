import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  allTemplates, canEdit, deleteTemplate, initialLocalConfig, listTemplates, pendingTemplates, rememberLastConfig, saveTemplate, setTemplateUser,
  syncTemplates, updateTemplate,
} from "./localTemplates";

const store = new Map<string, string>();
interface Row { id: number; name: string; tab_id: string; owner: string; owner_id: number; shared: boolean; updated_at: string; data: object }
let server: Row[] = [];
let online = true;
let nextId = 1;
let me = { id: 1, username: "anna", role: "user" };
let reject = 0;

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
async function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  if (!online) throw new TypeError("offline");
  const method = init.method ?? "GET";
  if (method === "GET") return json(200, server.filter((r) => r.shared || r.owner_id === me.id));
  if (reject) return json(reject, { detail: "abgelehnt" });
  const id = Number(url.split("/")[3]);
  if (method === "DELETE") { server = server.filter((r) => r.id !== id); return json(204); }
  const body = JSON.parse(init.body as string);
  let row = method === "PUT" ? server.find((r) => r.id === id) : server.find((r) => r.owner_id === me.id && r.name === body.name && r.tab_id === body.tab_id);
  if (method === "PUT" && !row) return json(404, { detail: "weg" });
  if (!row) { row = { id: nextId++, owner: me.username, owner_id: me.id, shared: true, updated_at: "", ...body }; server.push(row!); }
  Object.assign(row!, body, { updated_at: new Date(1000).toISOString() });
  return json(200, row);
}

const login = (u: typeof me) => { me = u; setTemplateUser(u); };

beforeAll(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal("fetch", fakeFetch);
});
beforeEach(() => { store.clear(); server = []; online = true; reject = 0; nextId = 1; login({ id: 1, username: "anna", role: "user" }); });

describe("zuletzt benutzte Einstellungen", () => {
  it("übernehmen bei anderen Spalten die Reihenfolge der neuen Datei", () => {
    rememberLastConfig("highlight", { columns: [{ name: "Ziel", output_order: 0, width_px: 90 }, { name: "Alt", output_order: 1 }] });
    expect(initialLocalConfig("highlight", ["Nummer", "Ziel"]).data?.columns).toEqual([
      { name: "Ziel", output_order: 1, width_px: 90 }, { name: "Alt", output_order: -1 },
    ]);
  });

  it("behalten bei gleichen Spalten die eingestellte Reihenfolge", () => {
    const config = { columns: [{ name: "B", output_order: 1 }, { name: "A", output_order: 0 }] };
    rememberLastConfig("highlight", config);
    expect(initialLocalConfig("highlight", ["B", "A"]).data).toEqual(config);
  });
});

describe("Vorlagen: nur für mich / für alle", () => {
  it("merkt offline gespeicherte Vorlagen vor und überträgt sie später", async () => {
    online = false;
    saveTemplate("kmk", "Privat", { x: 1 }, 1, false);
    saveTemplate("kmk", "Team", { x: 2 }, 2, true);
    await expect(syncTemplates()).rejects.toThrow();
    expect(pendingTemplates()).toBe(2);
    expect(listTemplates("kmk")).toHaveLength(2);
    online = true;
    await syncTemplates();
    expect(pendingTemplates()).toBe(0);
    expect(server.map((r) => [r.name, r.shared])).toEqual([["Privat", false], ["Team", true]]);
    expect(listTemplates("kmk")).toHaveLength(2);
  });

  it("zeigt anderen Benutzern am selben Gerät keine privaten Vorlagen und überträgt fremde Vormerkungen nicht", async () => {
    saveTemplate("kmk", "Privat", { x: 1 }, 1, false);
    saveTemplate("kmk", "Team", { x: 2 }, 2, true);
    await syncTemplates();
    online = false;
    saveTemplate("kmk", "Noch offen", { x: 3 }, 3, false);
    online = true;
    login({ id: 2, username: "bob", role: "user" });
    expect(listTemplates("kmk").map((t) => t.name)).toEqual(["Team"]);
    expect(canEdit(listTemplates("kmk")[0])).toBe(false);
    await syncTemplates();
    expect(server.map((r) => r.name)).toEqual(["Privat", "Team"]);
    expect(pendingTemplates()).toBe(1); // bleibt für Anna liegen
    login({ id: 1, username: "anna", role: "user" });
    await syncTemplates();
    expect(server.map((r) => r.name)).toEqual(["Privat", "Team", "Noch offen"]);
    expect(listTemplates("kmk").map((t) => t.name)).toEqual(["Noch offen", "Privat", "Team"]);
  });

  it("ändert die Sichtbarkeit, löscht offline und legt anderswo Gelöschtes beim Überschreiben neu an", async () => {
    const a = saveTemplate("kmk", "A", { x: 1 }, 1, false);
    await syncTemplates();
    updateTemplate(a.id, { x: 2 }, true);
    await syncTemplates();
    expect(server[0]).toMatchObject({ shared: true, data: { x: 2 } });
    server = [];
    updateTemplate(a.id, { x: 3 });
    await syncTemplates();
    expect(server).toHaveLength(1);
    online = false;
    deleteTemplate(a.id);
    expect(listTemplates("kmk")).toHaveLength(0);
    online = true;
    await syncTemplates();
    expect(server).toHaveLength(0);
    expect(allTemplates()).toHaveLength(0);
  });

  it("behält vom Server abgelehnte Vorlagen mit Fehlertext", async () => {
    reject = 413;
    saveTemplate("kmk", "Gross", { x: 1 }, 1, true);
    await syncTemplates();
    expect(allTemplates()[0]).toMatchObject({ pending: "save", error: "abgelehnt" });
  });

  it("lässt Geräte-Vorlagen liegen, bis man sie für mich oder für alle speichert; Entferntes verschwindet", async () => {
    const old = saveTemplate("kmk", "Alt", { x: 1 }, 1);
    await syncTemplates();
    expect(server).toHaveLength(0);
    expect(listTemplates("kmk")).toHaveLength(1);
    updateTemplate(old.id, { x: 2 }, false);
    await syncTemplates();
    expect(server[0]).toMatchObject({ name: "Alt", shared: false });
    server = [];
    await syncTemplates();
    expect(allTemplates()).toHaveLength(0);
  });
});
