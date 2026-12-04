import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_VERSION, CHANGELOG } from "./changelog";

describe("Versionen", () => {
  it("passt zur Server-Version", () => {
    const server = readFileSync(new URL("../../server/wtserver/version.py", import.meta.url), "utf8");
    expect(server).toContain(`VERSION = "${APP_VERSION}"`);
  });

  it("steht neueste zuerst", () => {
    const dates = CHANGELOG.map((r) => r.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});
