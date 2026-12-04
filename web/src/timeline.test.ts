import { describe, expect, it } from "vitest";
import { addDays } from "./planning";
import { axis, dayDiff, dragged, isoWeek, mondayOf, timelineRange } from "./timeline";

describe("Zeitstrahl", () => {
  it("rechnet Tage auch über die Zeitumstellung", () => {
    expect(dayDiff("2026-03-28", "2026-03-30")).toBe(2);
    expect(dayDiff("2026-10-24", "2026-10-26")).toBe(2);
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
  });

  it("zeigt alle Einträge ab einem Montag", () => {
    const range = timelineRange([{ start: "2026-01-14", end: "2027-09-01" }], "2026-12-04");
    expect(mondayOf(range.start)).toBe(range.start);
    expect(range.start < "2026-01-14").toBe(true);
    expect(addDays(range.start, range.days - 1) > "2027-09-01").toBe(true);
  });

  it("beschriftet je Zoomstufe lückenlos", () => {
    for (const px of [1.5, 6, 44]) {
      const { upper, lower } = axis("2026-11-30", 400, px);
      for (const tier of [upper, lower]) expect(tier.reduce((sum, t) => sum + t.days, 0)).toBe(400);
    }
    expect(isoWeek("2026-12-31")).toBe(53);
    expect(isoWeek("2027-01-04")).toBe(1);
  });

  it("verschiebt und verlängert, ohne den Zeitraum umzudrehen", () => {
    expect(dragged("2026-05-04", "2026-05-08", "move", 3)).toEqual({ start: "2026-05-07", end: "2026-05-11" });
    expect(dragged("2026-05-04", "2026-05-08", "start", 10)).toEqual({ start: "2026-05-08", end: "2026-05-08" });
    expect(dragged("2026-05-04", "2026-05-08", "end", -10)).toEqual({ start: "2026-05-04", end: "2026-05-04" });
  });
});
