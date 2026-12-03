import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Farben", () => {
  it.each(["styles.css", "planning.css", "ui.css"])("stehen in %s nur als Variable in :root", (file) => {
    const css = readFileSync(new URL(file, import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/:root\s*\{[^}]*\}/g, "");
    expect(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) ?? []).toEqual([]);
  });
});
