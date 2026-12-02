// Einfacher Kalender für den Tagesbericht: Tage mit gezogenen Kabeln sind markiert, ein Klick wählt den Tag,
// im Modus "Zeitraum" wählen zwei Klicks Anfang und Ende. Werte als JJJJ-MM-TT ("" = offen).
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";

export interface DayTotal { day: string; count: number; meters: number }

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const fmtDay = (s: string) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "");
const fmtM = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });

interface Props {
  /** Endpunkt, der die Tage mit gezogenen Kabeln liefert (entfällt, wenn `localDays` übergeben wird) */
  daysUrl?: string;
  /** Tage direkt aus den lokalen Daten (funktioniert offline) */
  localDays?: DayTotal[];
  start: string;
  end: string;
  onChange: (start: string, end: string) => void;
  /** Ändert sich, wenn die Daten neu geladen werden sollen */
  reloadKey?: unknown;
}

export function ReportCalendar({ daysUrl, localDays, start, end, onChange, reloadKey }: Props) {
  const [days, setDays] = useState<DayTotal[]>([]);
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [range, setRange] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (localDays ? Promise.resolve(localDays) : api<DayTotal[]>(daysUrl ?? "")).then((list) => {
      if (!alive) return;
      setDays(list);
      // beim ersten Laden auf den Monat des letzten Arbeitstags springen
      if (list.length && !start && !end) {
        const last = new Date(`${list[list.length - 1].day}T00:00:00`);
        setMonth(new Date(last.getFullYear(), last.getMonth(), 1));
      }
    }).catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daysUrl, localDays, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const byDay = useMemo(() => new Map(days.map((d) => [d.day, d])), [days]);
  const cells = useMemo(() => {
    const first = monday(month);
    return Array.from({ length: 42 }, (_, i) => addDays(first, i));
  }, [month]);
  const today = iso(new Date());

  const pick = (day: string) => {
    if (!range) {
      setPending(null);
      onChange(day, day);
    } else if (pending === null) {
      setPending(day);
      onChange(day, day);
    } else {
      const [a, b] = pending <= day ? [pending, day] : [day, pending];
      setPending(null);
      onChange(a, b);
    }
  };
  const quick = (a: Date | null, b: Date | null) => {
    setPending(null);
    onChange(a ? iso(a) : "", b ? iso(b) : "");
    if (b) setMonth(new Date(b.getFullYear(), b.getMonth(), 1));
  };
  const now = new Date();
  const thisMonday = monday(now);

  const selected = days.filter((d) => (!start || d.day >= start) && (!end || d.day <= end));
  const sum = selected.reduce((s, d) => ({ count: s.count + d.count, meters: s.meters + d.meters }), { count: 0, meters: 0 });
  const label = !start && !end ? "Alle Tage" : start === end ? fmtDay(start) : `${fmtDay(start) || "Anfang"} – ${fmtDay(end) || "heute"}`;

  return (
    <div className="report-calendar">
      <div className="filters">
        <button onClick={() => quick(now, now)}>Heute</button>
        <button onClick={() => quick(addDays(now, -1), addDays(now, -1))}>Gestern</button>
        <button onClick={() => quick(thisMonday, addDays(thisMonday, 6))}>Diese Woche</button>
        <button onClick={() => quick(addDays(thisMonday, -7), addDays(thisMonday, -1))}>Letzte Woche</button>
        <button onClick={() => quick(new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 0))}>Dieser Monat</button>
        <button className={!start && !end ? "active" : ""} onClick={() => quick(null, null)}>Alle</button>
        <label className="check"><input type="checkbox" checked={range} onChange={(e) => { setRange(e.target.checked); setPending(null); }} /> Zeitraum wählen</label>
      </div>
      <div className="cal">
        <div className="cal-head">
          <button aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
          <b>{month.toLocaleDateString("de-DE", { month: "long", year: "numeric" })}</b>
          <button aria-label="Nächster Monat" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
        </div>
        <div className="cal-grid">
          {WEEKDAYS.map((w) => <span key={w} className="cal-wd">{w}</span>)}
          {cells.map((d) => {
            const key = iso(d);
            const info = byDay.get(key);
            const inRange = (start || end) && (!start || key >= start) && (!end || key <= end);
            const cls = ["cal-day", d.getMonth() !== month.getMonth() ? "other" : "", info ? "has" : "",
              inRange ? "sel" : "", key === today ? "today" : "", key === pending ? "pending" : ""].filter(Boolean).join(" ");
            return (
              <button key={key} className={cls} onClick={() => pick(key)}
                title={info ? `${info.count} Kabel, ${fmtM(info.meters)} m` : "nichts gezogen"}>
                <span>{d.getDate()}</span>
                {info && <small>{info.count}</small>}
              </button>
            );
          })}
        </div>
      </div>
      <p>
        <b>{label}</b>: {sum.count} Kabel, {fmtM(sum.meters)} m{selected.length > 1 ? ` an ${selected.length} Tagen` : ""}
        {range && pending && <span className="muted"> · Ende wählen …</span>}
      </p>
    </div>
  );
}
