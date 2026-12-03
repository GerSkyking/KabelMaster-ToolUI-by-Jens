// Vorschau eines Ergebnisses in drei Ansichten: Liste, Druckansicht (genau die PDF-Seiten) und Excel-Blatt.
// Alle Ansichten scrollen in beide Richtungen in einem festen Rahmen, lassen sich zoomen und halten den Tabellenkopf fest.
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { markColors } from "../excelColors";
import { ExportPayloadM, PREVIEW_ROWS } from "../exportModel";
import { PdfItem, PdfPage, stringWidth } from "../pdf";
import { renderTablePdf } from "../tablePdf";

type View = "list" | "print" | "excel";
const VIEWS: { id: View; label: string }[] = [{ id: "list", label: "Liste" }, { id: "print", label: "Druckansicht" }, { id: "excel", label: "Excel" }];
const VIEW_KEY = "uwkm:previewView";
const ZOOMS = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5];
const PRINT_ROWS = 3000;
const PT_TO_PX = 96 / 72;

const readView = (): View => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "print" || v === "excel" ? v : "list";
  } catch {
    return "list";
  }
};

export function columnLetter(index: number): string {
  let n = index + 1, out = "";
  while (n > 0) { out = String.fromCharCode(65 + ((n - 1) % 26)) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

/** Spaltenbreiten ändern: nur Spalten, deren Breite in der Konfiguration steht (`can`), bekommen einen Ziehgriff. */
export interface ColumnResize { can: (column: string) => boolean; set: (column: string, width: number) => void }
const MIN_WIDTH = 30;
const MAX_WIDTH = 1000;

export function PreviewPane({ payload, empty = "Keine Vorschau.", resize }: { payload: ExportPayloadM | null; empty?: string; resize?: ColumnResize }) {
  const [view, setView] = useState<View>(readView);
  const [zoom, setZoom] = useState(1);
  const [full, setFull] = useState(false);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    document.addEventListener("keydown", esc);
    document.body.classList.add("no-scroll");
    return () => { document.removeEventListener("keydown", esc); document.body.classList.remove("no-scroll"); };
  }, [full]);

  if (!payload) return <p className="muted">{empty}</p>;

  const choose = (v: View) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* nur Komfort */ }
  };
  const step = (dir: 1 | -1) => setZoom((z) => (dir > 0 ? ZOOMS.find((s) => s > z + 0.001) ?? z : [...ZOOMS].reverse().find((s) => s < z - 0.001) ?? z));
  const fit = () => {
    const box = frame.current;
    const content = box?.firstElementChild as HTMLElement | null;
    if (!box || !content) return;
    const natural = content.getBoundingClientRect().width / zoom;
    if (natural > 0) setZoom(Math.max(0.25, Math.min(2.5, (box.clientWidth - 24) / natural)));
  };
  const head = [payload.header.left, payload.header.center, payload.header.right].map((p) => p.join(" · ")).filter(Boolean).join("  |  ");
  const total = payload.rows.filter((r) => !r.separator).length;

  return (
    <div className={`preview ${full ? "preview-full" : ""}`}>
      <div className="preview-bar">
        <div className="segmented-control" role="group" aria-label="Ansicht">
          {VIEWS.map((v) => <button key={v.id} className={view === v.id ? "active" : ""} aria-pressed={view === v.id} onClick={() => choose(v.id)}>{v.label}</button>)}
        </div>
        <div className="zoom" role="group" aria-label="Zoom">
          <button className="icon" onClick={() => step(-1)} aria-label="Verkleinern">−</button>
          <button className="zoom-value" onClick={() => setZoom(1)} title="Auf 100 % setzen">{Math.round(zoom * 100)} %</button>
          <button className="icon" onClick={() => step(1)} aria-label="Vergrößern">+</button>
          <button onClick={fit}>Breite anpassen</button>
          <button onClick={() => setFull((f) => !f)}>{full ? "Schließen" : "Vollbild"}</button>
        </div>
      </div>
      <p className="muted preview-head">{head}{head ? " — " : ""}{total} Zeile(n)</p>
      <div className={`preview-frame view-${view}`} ref={frame} tabIndex={0} aria-label="Vorschau, in beide Richtungen scrollbar">
        {view === "print" ? <PrintView payload={payload} zoom={zoom} /> : <SheetView payload={payload} zoom={zoom} excel={view === "excel"} resize={resize} />}
      </div>
    </div>
  );
}

const SheetView = memo(function SheetView({ payload, zoom, excel, resize }: { payload: ExportPayloadM; zoom: number; excel: boolean; resize?: ColumnResize }) {
  const rows = payload.rows.slice(0, PREVIEW_ROWS);
  const alt = payload.display.alternate_row_colors;
  let counter = 0;
  const total = payload.columns.reduce((sum, c) => sum + c.width, excel ? 44 : 0);

  // Beim Ziehen nur das DOM anpassen (flüssig auch bei vielen Zeilen), gespeichert wird beim Loslassen.
  const drag = (index: number, e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const table = handle.closest("table")!;
    const col = table.querySelectorAll("col")[index + (excel ? 1 : 0)];
    const column = payload.columns[index];
    const startX = e.clientX;
    let latest = column.width;
    const move = (ev: PointerEvent) => {
      latest = Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, column.width + (ev.clientX - startX) / zoom)));
      col.style.width = `${latest}px`;
      table.style.width = `${total - column.width + latest}px`;
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      if (latest !== column.width) resize!.set(column.name, latest);
    };
    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };
  const grip = (index: number) => {
    const column = payload.columns[index];
    if (!resize?.can(column.name)) return null;
    return (
      <span className="resizer" role="separator" aria-orientation="vertical" aria-label={`Breite von ${column.name} ändern`} tabIndex={0}
        title="Ziehen ändert die Spaltenbreite (auch für Excel und PDF)" onPointerDown={(e) => drag(index, e)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          resize.set(column.name, Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, column.width + (e.key === "ArrowRight" ? 10 : -10))));
        }} />
    );
  };
  return (
    <div className="zoomed" style={{ zoom }}>
      <table className={excel ? "sheet" : "list"} style={{ width: total }}>
        <colgroup>
          {excel && <col style={{ width: 44 }} />}
          {payload.columns.map((c, i) => <col key={i} style={{ width: c.width }} />)}
        </colgroup>
        <thead>
          {excel && <tr className="letters"><th />{payload.columns.map((_, i) => <th key={i}>{columnLetter(i)}{grip(i)}</th>)}</tr>}
          <tr>{excel && <th className="rownum">1</th>}{payload.columns.map((c, i) => <th key={i} title={c.name}>{c.name}{!excel && grip(i)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const stripe = !r.separator && alt && counter++ % 2 === 1;
            return (
              <tr key={i} className={`${r.separator ? "sep-row" : ""} ${stripe ? "stripe" : ""}`}>
                {excel && <th className="rownum">{i + 2}</th>}
                {r.values.map((v, j) => <td key={j} title={v} style={markColors(r.color || r.cells?.[j])}>{v}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {payload.rows.length > rows.length && <p className="muted pad-sm">Vorschau gekürzt auf {PREVIEW_ROWS} Zeilen – der Export enthält alle.</p>}
    </div>
  );
});

const PrintView = memo(function PrintView({ payload, zoom }: { payload: ExportPayloadM; zoom: number }) {
  const cut = payload.rows.length > PRINT_ROWS;
  const pages = useMemo(() => renderTablePdf([cut ? { ...payload, rows: payload.rows.slice(0, PRINT_ROWS) } : payload]).pages, [payload, cut]);
  return (
    <div className="pages" style={{ width: Math.max(...pages.map((p) => p.width)) * PT_TO_PX * zoom }}>
      {pages.map((p, i) => <Page key={i} page={p} number={i + 1} width={p.width * PT_TO_PX * zoom} />)}
      {cut && <p className="muted">Druckansicht gekürzt auf {PRINT_ROWS} Zeilen – der Export enthält alle.</p>}
    </div>
  );
});

/** Eine Seite; der Inhalt wird erst gezeichnet, wenn sie in die Nähe des sichtbaren Bereichs kommt. */
function Page({ page, number, width }: { page: PdfPage; number: number; width: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(number <= 2 || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "800px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [seen]);
  return (
    <div className="paper" ref={ref} style={{ width, aspectRatio: `${page.width} / ${page.height}` }} aria-label={`Seite ${number}`}>
      {seen && <PageDrawing page={page} />}
    </div>
  );
}

function PageDrawing({ page }: { page: PdfPage }) {
  const id = useId().replace(/:/g, "");
  const clips: { id: string; x: number; y: number; w: number; h: number }[] = [];
  const stack: string[] = [];
  const shapes = page.items.map((item: PdfItem, i) => {
    if (item.kind === "clip") {
      const clip = { id: `${id}-${i}`, x: item.x, y: page.height - item.y - item.h, w: item.w, h: item.h };
      clips.push(clip);
      stack.push(clip.id);
      return null;
    }
    if (item.kind === "unclip") { stack.pop(); return null; }
    const clipPath = stack.length ? `url(#${stack[stack.length - 1]})` : undefined;
    if (item.kind === "text") {
      return (
        <text key={i} x={item.x} y={page.height - item.y} fontSize={item.size} fill={item.color} clipPath={clipPath}
          fontWeight={item.font === "Helvetica-Bold" ? 700 : 400} textLength={stringWidth(item.text, item.font, item.size)} lengthAdjust="spacingAndGlyphs">{item.text}</text>
      );
    }
    const box = { x: item.x, y: page.height - item.y - item.h, width: item.w, height: item.h, clipPath };
    return item.kind === "fill"
      ? <rect key={i} {...box} fill={item.color} />
      : <rect key={i} {...box} fill="none" stroke={item.color} strokeWidth={item.line} />;
  });
  return (
    <svg viewBox={`0 0 ${page.width} ${page.height}`} fontFamily="Helvetica, Arial, sans-serif">
      <defs>{clips.map((c) => <clipPath key={c.id} id={c.id}><rect x={c.x} y={c.y} width={c.w} height={c.h} /></clipPath>)}</defs>
      {shapes}
    </svg>
  );
}
