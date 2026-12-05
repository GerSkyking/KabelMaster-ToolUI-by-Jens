import { describe, expect, it } from "vitest";
import { cableUrl } from "./qr";
import { parseScan } from "./scan";

describe("parseScan", () => {
  it("liest unsere Etiketten", () => {
    expect(parseScan(cableUrl("https://x.example", 7, "kabel", "W 12/a"))).toEqual({ kind: "kabel", number: "W 12/a", projectId: 7 });
    expect(parseScan(cableUrl("https://x.example", 7, "schrank", "S1"))?.kind).toBe("schrank");
  });
  it("nimmt andere Codes als Nummer", () => expect(parseScan(" W-17 ")).toEqual({ kind: "kabel", number: "W-17", projectId: null }));
  it("öffnet keine fremden Adressen", () => {
    expect(parseScan("https://evil.example/login")).toBeNull();
    expect(parseScan("")).toBeNull();
  });
});
