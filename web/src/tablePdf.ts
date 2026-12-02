// Tabellen-PDF im Gerät (angelehnt an core/export/pdf_exporter.py): Kopfzeile links/Mitte/rechts und Spaltenköpfe auf jeder
// Seite, Gitterlinien, Zeilen-/Zellfarben, Schrift je Zelle verkleinert bis zur Mindestgröße, "Seite X / Y" unten.
import type { ExportPayloadM } from "./exportModel";
import { A4, A4_LANDSCAPE, PdfDoc, PdfFont, PdfPage, stringWidth } from "./pdf";

const CELL_PADDING_PT = 4;
const MARGIN_PT = 24, HEADER_AREA_PT = 40, FOOTER_AREA_PT = 20;
const PX_PER_POINT = 96 / 72;
const px = (v: number) => v / PX_PER_POINT;

function fitFontSize(value: string, base: number, widthPt: number, min: number): number {
  if (!value) return base;
  const usable = Math.max(widthPt - CELL_PADDING_PT, 1);
  let size = base;
  while (size > min) {
    if (stringWidth(value, "Helvetica", size) <= usable) return size;
    size -= 1;
  }
  return min;
}

function truncate(value: string, size: number, widthPt: number): string {
  const usable = Math.max(widthPt - CELL_PADDING_PT, 1);
  if (stringWidth(value, "Helvetica", size) <= usable) return value;
  let t = [...value];
  const ell = stringWidth("…", "Helvetica", size);
  while (t.length && stringWidth(t.join(""), "Helvetica", size) + ell > usable) t.pop();
  return t.length ? t.join("") + "…" : "";
}

/** Zeilenumbruch: erst an Leerzeichen, überlange Wörter zeichenweise (wie reportlab "CJK"-Umbruch). */
function wrap(value: string, font: PdfFont, size: number, widthPt: number): string[] {
  const out: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = "";
    for (const ch of paragraph) {
      if (stringWidth(line + ch, font, size) > widthPt && line) { out.push(line); line = ch === " " ? "" : ch; }
      else line += ch;
    }
    out.push(line);
  }
  return out;
}

function drawHeader(page: PdfPage, p: ExportPayloadM): void {
  const y = page.height - MARGIN_PT - 16;
  const left = p.header.left.join(" | "), center = p.header.center.join(" | "), right = p.header.right.join(" | ");
  if (left) page.text(left, MARGIN_PT, y, "Helvetica", 9);
  if (center) page.centered(center, page.width / 2, y, "Helvetica", 9);
  if (right) page.right(right, page.width - MARGIN_PT, y, "Helvetica", 9);
}

export function renderTablePdf(payloads: ExportPayloadM[]): PdfDoc {
  const doc = new PdfDoc();
  const size = payloads[0]?.display.landscape ? A4_LANDSCAPE : A4;
  const [pageW, pageH] = size;
  const frameW = pageW - 2 * MARGIN_PT;
  const top = pageH - MARGIN_PT - HEADER_AREA_PT;
  const bottom = MARGIN_PT + FOOTER_AREA_PT;

  payloads.forEach((p) => {
    const d = p.display;
    let widths = p.columns.map((c) => Math.max(px(c.width), 1));
    const total = widths.reduce((a, b) => a + b, 0);
    if (total > frameW) widths = widths.map((w) => (w * frameW) / total); // zu breite Tabellen auf die Seitenbreite skalieren
    const tableW = widths.reduce((a, b) => a + b, 0);
    const x0 = MARGIN_PT + (frameW - tableW) / 2;
    const headerH = px(d.header_row_height_px), rowH = px(d.row_height_px), sepH = px(p.separatorHeightPx);

    let page = doc.addPage(pageW, pageH);
    let y = top;
    const newPage = () => { page = doc.addPage(pageW, pageH); y = top; };
    const drawColumnHeader = () => {
      let x = x0;
      p.columns.forEach((c, i) => {
        page.strokeRect(x, y - headerH, widths[i], headerH, "#808080", 0.5);
        page.clipBegin(x, y - headerH, widths[i], headerH);
        wrap(c.name, "Helvetica-Bold", d.header_font_size, widths[i] - 4).slice(0, 3).forEach((ln, k) =>
          page.text(ln, x + 2, y - 2 - d.header_font_size - k * d.header_font_size * 1.2 + d.header_font_size * 0.2, "Helvetica-Bold", d.header_font_size));
        page.clipEnd();
        x += widths[i];
      });
      y -= headerH;
    };
    drawHeader(page, p);
    drawColumnHeader();
    let dataCounter = 0;
    for (const r of p.rows) {
      const h = r.separator ? sepH : rowH;
      if (y - h < bottom) { newPage(); drawHeader(page, p); drawColumnHeader(); }
      let x = x0;
      if (r.separator) {
        widths.forEach((w) => { page.strokeRect(x, y - h, w, h, "#808080", 0.5); x += w; });
        y -= h;
        continue;
      }
      const alt = d.alternate_row_colors && dataCounter % 2 === 1;
      r.values.forEach((_, i) => {
        const fill = r.color || r.cells?.[i] || (alt ? "#F0F0F0" : null);
        if (fill) page.fillRect(x, y - h, widths[i], h, fill);
        x += widths[i];
      });
      x = x0;
      r.values.forEach((v, i) => {
        const fs = fitFontSize(v, d.font_size, widths[i], d.min_font_size);
        const lines = d.word_wrap ? wrap(v, "Helvetica", fs, widths[i] - 4) : [truncate(v, fs, widths[i])];
        page.clipBegin(x, y - h, widths[i], h);
        lines.forEach((ln, k) => page.text(ln, x + 2, y - 2 - fs * 0.85 - k * fs * 1.2, "Helvetica", fs));
        page.clipEnd();
        page.strokeRect(x, y - h, widths[i], h, "#808080", 0.5);
        x += widths[i];
      });
      y -= h;
      dataCounter++;
    }
  });
  doc.pages.forEach((pg, i) => pg.centered(`Seite ${i + 1} / ${doc.pages.length}`, pg.width / 2, MARGIN_PT / 2, "Helvetica", 8));
  return doc;
}
