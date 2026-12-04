// Zeitstrahl (Balkendiagramm): Zeitachse oben und unten, zoomen und scrollen. Termine direkt festhalten:
// in der untersten Zeile (oder in einer freien Fläche) antippen bzw. mit der Maus aufziehen; Balken lassen sich
// mit der Maus verschieben und an den Enden verlängern, antippen öffnet den Eintrag.
import { PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { addDays, deDay, today, useStored } from "../planning";
import { DEFAULT_ZOOM, DragMode, ZOOMS, axis, dayDiff, dragged, timelineRange } from "../timeline";

export interface TimelineEvent {
  id: number; title: string; start: string; end: string; color: string; done: boolean; project: string; kind: string;
}

interface Drag { id: number | null; mode: DragMode | "new"; x: number; day: string; delta: number }

export function Timeline<E extends TimelineEvent>({ events, canWrite, showProject, onCreate, onOpen, onChange, onDone }: {
  events: E[]; canWrite: boolean; showProject: boolean;
  onCreate: (start: string, end: string) => void; onOpen: (event: E) => void;
  onChange: (event: E, start: string, end: string) => Promise<void>; onDone: (event: E) => void;
}) {
  const [stored, setStored] = useStored("timeline.zoom", String(DEFAULT_ZOOM));
  const zoom = Math.min(Math.max(Number(stored) || 0, 0), ZOOMS.length - 1);
  const px = ZOOMS[zoom];
  const [drag, setDrag] = useState<Drag | null>(null);
  const pointer = useRef("mouse"); // Art des letzten Antippens: „click“ verrät sie nicht überall (Safari)
  const box = useRef<HTMLDivElement>(null);
  const center = useRef<number | null>(null); // Tag in der Bildmitte, bleibt beim Zoomen stehen
  const now = today();
  const range = useMemo(() => timelineRange(events, now), [events, now]);
  const { upper, lower } = useMemo(() => axis(range.start, range.days, px), [range, px]);
  const rows = useMemo(() => [...events].sort((a, b) => a.project.localeCompare(b.project, "de") || a.start.localeCompare(b.start) || a.id - b.id), [events]);
  const width = range.days * px;
  const todayOffset = dayDiff(range.start, now);

  const labelWidth = () => box.current?.querySelector<HTMLElement>(".gantt-label")?.offsetWidth ?? 0;
  const scrollToDay = (offset: number) => {
    const el = box.current;
    if (el) el.scrollLeft = offset * px - (el.clientWidth - labelWidth()) / 2;
  };
  const changeZoom = (step: number) => {
    const next = Math.min(Math.max(zoom + step, 0), ZOOMS.length - 1);
    const el = box.current;
    if (next === zoom || !el) return;
    center.current = (el.scrollLeft + (el.clientWidth - labelWidth()) / 2) / px;
    setStored(String(next));
  };

  // beim ersten Anzeigen zu heute, beim Zoomen bleibt die Bildmitte
  const started = useRef(false);
  useLayoutEffect(() => {
    if (center.current !== null) { scrollToDay(center.current); center.current = null; } else if (!started.current) { started.current = true; scrollToDay(todayOffset); }
  }, [px]); // eslint-disable-line react-hooks/exhaustive-deps

  // Strg + Mausrad zoomt (muss „nicht passiv“ sein, sonst zoomt der Browser die ganze Seite)
  const zoomRef = useRef(changeZoom);
  zoomRef.current = changeZoom;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const dayAt = (e: { clientX: number }, track: HTMLElement) =>
    addDays(range.start, Math.floor((e.clientX - track.getBoundingClientRect().left) / px));

  const begin = (e: ReactPointerEvent<HTMLElement>, id: number | null, mode: Drag["mode"]) => {
    pointer.current = e.pointerType;
    // Finger wischen zum Scrollen; gezogen wird nur mit Maus oder Stift
    if (!canWrite || e.pointerType === "touch" || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const track = e.currentTarget.closest<HTMLElement>(".gantt-track")!;
    track.setPointerCapture(e.pointerId);
    setDrag({ id, mode, x: e.clientX, day: dayAt(e, track), delta: 0 });
  };
  const move = (e: ReactPointerEvent) => {
    if (drag) setDrag({ ...drag, delta: Math.round((e.clientX - drag.x) / px) });
  };
  const release = () => {
    if (!drag) return;
    setDrag(null);
    if (drag.mode === "new") {
      const other = addDays(drag.day, drag.delta);
      onCreate(drag.delta < 0 ? other : drag.day, drag.delta < 0 ? drag.day : other);
      return;
    }
    const event = events.find((x) => x.id === drag.id);
    if (!event) return;
    if (!drag.delta) { onOpen(event); return; }
    const next = dragged(event.start, event.end, drag.mode, drag.delta);
    void onChange(event, next.start, next.end);
  };
  const tapNew = (e: React.MouseEvent<HTMLElement>) => {
    // nur Finger: Maus und Stift sind schon über begin/release erledigt
    if (canWrite && pointer.current === "touch") onCreate(dayAt(e, e.currentTarget), dayAt(e, e.currentTarget));
  };

  const shown = (event: E) => (drag && drag.id === event.id && drag.mode !== "new" ? dragged(event.start, event.end, drag.mode, drag.delta) : event);
  const left = (day: string) => dayDiff(range.start, day) * px;
  const span = (start: string, end: string) => Math.max((dayDiff(start, end) + 1) * px, 6);

  const ruler = (position: "top" | "bottom") => {
    const tiers = position === "top" ? [upper, lower] : [lower, upper];
    return (
      <div className={`gantt-row gantt-axis ${position}`} aria-hidden="true">
        <div className="gantt-label" />
        <div style={{ width }}>
          {tiers.map((tier, i) => (
            <div className="gantt-tier" key={i}>
              {tier.map((t) => <span key={t.offset} style={{ left: t.offset * px, width: t.days * px }} title={t.label}><b>{t.label}</b></span>)}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const track = (id: number | null, children?: React.ReactNode) => (
    <div className={`gantt-track${canWrite ? " writable" : ""}`} style={{ width, backgroundSize: `${7 * px}px 100%` }}
      onPointerDown={(e) => { pointer.current = e.pointerType; if (e.target === e.currentTarget) begin(e, null, "new"); }}
      onPointerMove={move} onPointerUp={release} onPointerCancel={() => setDrag(null)}
      onClick={(e) => { if (e.target === e.currentTarget) tapNew(e); }}>
      <i className="gantt-today" style={{ left: todayOffset * px + px / 2 }} />
      {children}
      {id === null && drag?.mode === "new" && (
        <span className="gantt-bar ghost" style={{ left: left(drag.delta < 0 ? addDays(drag.day, drag.delta) : drag.day), width: (Math.abs(drag.delta) + 1) * px }} />
      )}
    </div>
  );

  return (
    <section className="card">
      <div className="card-head">
        <h2>Zeitstrahl</h2>
        <div className="card-head-actions">
          <span className="segmented" role="group" aria-label="Zoom">
            <button type="button" onClick={() => changeZoom(-1)} disabled={zoom === 0} aria-label="Verkleinern" title="Verkleinern (Strg + Mausrad)">−</button>
            <button type="button" onClick={() => scrollToDay(todayOffset)}>Heute</button>
            <button type="button" onClick={() => changeZoom(1)} disabled={zoom === ZOOMS.length - 1} aria-label="Vergrößern" title="Vergrößern (Strg + Mausrad)">+</button>
          </span>
        </div>
      </div>
      <div className="gantt" ref={box}>
        {ruler("top")}
        {rows.map((event) => {
          const at = shown(event);
          const late = !event.done && event.end < now;
          const text = `${event.title}: ${deDay(at.start)}${at.end !== at.start ? ` – ${deDay(at.end)}` : ""}`;
          return (
            <div className="gantt-row" key={event.id}>
              <div className="gantt-label">
                <input type="checkbox" checked={event.done} disabled={!canWrite} onChange={() => onDone(event)} aria-label={`${event.title} erledigt`} />
                <button type="button" className="link" onClick={() => canWrite && onOpen(event)} title={text}>
                  <span className={event.done ? "struck" : late ? "error" : ""}>{event.title}</span>
                  {showProject && event.project && <small className="muted">{event.project}</small>}
                </button>
              </div>
              {track(event.id, (
                <span className={`gantt-bar c-${event.color}${event.done ? " done" : ""}${late ? " late" : ""}${event.kind === "meilenstein" ? " milestone" : ""}`}
                  style={{ left: left(at.start), width: span(at.start, at.end) }} title={text} role="button" tabIndex={0} aria-label={text}
                  onPointerDown={(e) => begin(e, event.id, "move")}
                  onClick={() => { if (pointer.current === "touch" && canWrite) onOpen(event); }}
                  onKeyDown={(e) => { if (e.key === "Enter" && canWrite) onOpen(event); }}>
                  {canWrite && <><i className="grip from" onPointerDown={(e) => begin(e, event.id, "start")} /><i className="grip to" onPointerDown={(e) => begin(e, event.id, "end")} /></>}
                </span>
              ))}
            </div>
          );
        })}
        {canWrite && (
          <div className="gantt-row gantt-new">
            <div className="gantt-label muted">＋ Neuer Termin</div>
            {track(null)}
          </div>
        )}
        {ruler("bottom")}
      </div>
      <p className="muted small">
        {canWrite ? "In eine freie Fläche tippen oder mit der Maus aufziehen legt einen Termin an. Balken ziehen verschiebt, an den Enden ziehen verlängert." : "Nur Ansicht."}
      </p>
    </section>
  );
}
