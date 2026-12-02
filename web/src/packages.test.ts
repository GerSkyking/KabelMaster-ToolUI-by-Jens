import { describe, expect, it } from "vitest";
import { diffManifests, hasUpdates, type Manifest } from "./packages";
import { visibleNav, tabBarItems } from "./navigation";
import { FULL_FEATURES } from "./edition";

const m = (build: string, ...pk: [string, string][]): Manifest => ({
  schema: 1, build, edition: "full",
  packages: pk.map(([id, version]) => ({ id, version, title: id, description: "", offline: "full" as const })),
});

describe("diffManifests", () => {
  it("Erstinstallation: nichts zu aktualisieren", () => {
    expect(hasUpdates(diffManifests(null, m("a", ["cable", "1.0.0"])))).toBe(false);
  });
  it("erkennt neue Version, neues und entferntes Paket", () => {
    const d = diffManifests(m("a", ["cable", "1.0.0"], ["old", "1.0.0"]), m("b", ["cable", "1.1.0"], ["kmk", "1.0.0"]));
    expect(d.buildChanged).toBe(true);
    expect(d.updated.map((p) => p.id)).toEqual(["cable"]);
    expect(d.added.map((p) => p.id)).toEqual(["kmk"]);
    expect(d.removed).toEqual(["old"]);
    expect(hasUpdates(d)).toBe(true);
  });
  it("gleicher Stand: keine Updates", () => {
    expect(hasUpdates(diffManifests(m("a", ["cable", "1.0.0"]), m("a", ["cable", "1.0.0"])))).toBe(false);
  });
});

describe("Navigation je Ausgabe", () => {
  it("Light blendet Einkauf, Kalender, Whiteboard, Tagesbericht und Verwaltung aus", () => {
    const light = { edition: "light" as const, features: ["projects", "tools", "templates", "share"] };
    const labels = visibleNav(light, true).map((i) => i.label);
    expect(labels).toContain("Projekte");
    expect(labels).not.toContain("Einkauf");
    expect(labels).not.toContain("Verwaltung");
    expect(tabBarItems(visibleNav(light, false)).map((i) => i.label)).toEqual(["Projekte", "Werkzeuge", "Excel-Tools"]);
  });
  it("Voll zeigt Verwaltung nur für Admins", () => {
    const full = { edition: "full" as const, features: FULL_FEATURES };
    expect(visibleNav(full, false).map((i) => i.label)).not.toContain("Verwaltung");
    expect(visibleNav(full, true).map((i) => i.label)).toContain("Verwaltung");
  });
});
