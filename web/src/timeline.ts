// Rechnen für den Zeitstrahl: Tage <-> Pixel, Beschriftung der Zeitachse, Verschieben/Verlängern von Balken.
import { addDays, parseDay } from "./planning";

/** Zoomstufen in Pixeln je Tag: Jahresübersicht … einzelne Tage. */
export const ZOOMS = [1.5, 3, 6, 12, 24, 44];
export const DEFAULT_ZOOM = 3;

export const dayDiff = (from: string, to: string): number => Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000);

export const mondayOf = (day: string): string => addDays(day, -((parseDay(day).getDay() + 6) % 7));

/** Sichtbarer Gesamtzeitraum: alle Einträge plus Luft davor und danach, beginnend an einem Montag. */
export function timelineRange(events: { start: string; end: string }[], today: string): { start: string; days: number } {
  const first = events.reduce((a, e) => (e.start < a ? e.start : a), addDays(today, -30));
  const last = events.reduce((a, e) => (e.end > a ? e.end : a), addDays(today, 210));
  const start = mondayOf(addDays(first, -14));
  return { start, days: dayDiff(start, addDays(last, 60)) + 1 };
}

export interface Tick { offset: number; days: number; label: string }

/** ISO-Kalenderwoche. */
export function isoWeek(day: string): number {
  const thursday = addDays(mondayOf(day), 3);
  return Math.floor(dayDiff(`${thursday.slice(0, 4)}-01-01`, thursday) / 7) + 1;
}

function ticks(start: string, days: number, key: (day: string) => string, label: (day: string) => string): Tick[] {
  const result: Tick[] = [];
  let previous = "";
  for (let offset = 0; offset < days; offset++) {
    const day = addDays(start, offset);
    const k = key(day);
    if (k !== previous) {
      result.push({ offset, days: 1, label: label(day) });
      previous = k;
    } else result[result.length - 1].days += 1;
  }
  return result;
}

const monthName = (day: string, month: "long" | "short") => parseDay(day).toLocaleDateString("de-DE", { month });

/** Zwei Beschriftungsebenen, passend zur Zoomstufe. */
export function axis(start: string, days: number, px: number): { upper: Tick[]; lower: Tick[] } {
  const months = () => ticks(start, days, (d) => d.slice(0, 7), (d) => (px < 3 ? monthName(d, "short") : `${monthName(d, "long")} ${d.slice(0, 4)}`));
  if (px < 3) return { upper: ticks(start, days, (d) => d.slice(0, 4), (d) => d.slice(0, 4)), lower: months() };
  if (px < 20) return { upper: months(), lower: ticks(start, days, mondayOf, (d) => (px < 6 ? String(isoWeek(d)) : `KW ${isoWeek(d)}`)) };
  return { upper: months(), lower: ticks(start, days, (d) => d, (d) => String(Number(d.slice(8)))) };
}

export type DragMode = "move" | "start" | "end";

/** Neuer Zeitraum nach dem Ziehen um `delta` Tage. */
export function dragged(start: string, end: string, mode: DragMode, delta: number): { start: string; end: string } {
  if (mode === "move") return { start: addDays(start, delta), end: addDays(end, delta) };
  if (mode === "start") {
    const next = addDays(start, delta);
    return { start: next > end ? end : next, end };
  }
  const next = addDays(end, delta);
  return { start, end: next < start ? start : next };
}
