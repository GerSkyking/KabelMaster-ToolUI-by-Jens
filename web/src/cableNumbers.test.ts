import { describe, expect, it } from "vitest";
import { splitNumbers } from "./cableNumbers";
import { cableUrl, qrLabelPdf } from "./qr";

describe("Kabelnummern und QR-Etiketten", () => {
  it("trennt und entfernt doppelte", () => {
    expect(splitNumbers("W-1, W-2;w-1\n\n W-3 ")).toEqual(["w-1", "W-2", "W-3"]);
  });

  it("baut Adresse und mehrseitigen Bogen", () => {
    expect(cableUrl("https://x.test", 7, "kabel", "W 1/2")).toBe("https://x.test/projects/7/kabel?no=W%201%2F2");
    expect(cableUrl("https://x.test", 7, "schrank", "+A1")).toBe("https://x.test/projects/7/kabel?art=schrank&no=%2BA1");
    const items = Array.from({ length: 25 }, (_, i) => ({ ref: `W-${i}`, url: `https://x.test/${i}` }));
    expect(qrLabelPdf(items).finish().length).toBeGreaterThan(1000);
    expect(qrLabelPdf(items).pages.length).toBe(2);
  });
});
