// KMK-PDF im Gerät (Port von core/kmk/kmk_pdf_generator.py): Beschrifter als Gitter auf DIN A4, automatische
// Seitenausrichtung, Gruppenüberschriften, nahtlose Anordnung, automatisches Verkleinern, Überlauf rot markiert.
import type { KmkGroup } from "./localKmk";
import { A4, A4_LANDSCAPE, MM_TO_PT, PdfDoc, PdfFont, PdfPage, stringWidth } from "./pdf";

export interface KmkConfigM {
  kmk_type: { name: string; width_mm: number; height_mm: number };
  font_size_pt: number; frame_enabled: boolean; frame_width_pt: number; frame_color: string; frame_padding_pt?: number;
  header_mode: string; seamless: boolean; auto_shrink: boolean; min_font_size_pt: number;
}

const MARGIN_PT = 10 * MM_TO_PT;
const CAP_HEIGHT_RATIO = 0.72;
const LEADING_RATIO = 1.2;
const SHRINK_STEP_PT = 0.25;
const LIGHT_GREY = "#D3D3D3"; // reportlab lightgrey

const displayText = (v: string) => (v.startsWith("'=") ? v.slice(1) : v);

export interface KmkPdfResult { doc: PdfDoc; warnings: string[]; pages: number }

export function generateKmkPdf(groups: KmkGroup[], cfg: KmkConfigM): KmkPdfResult {
  const labelW = cfg.kmk_type.width_mm * MM_TO_PT;
  const labelH = cfg.kmk_type.height_mm * MM_TO_PT;
  const [pw, ph] = A4;
  const [lw, lh] = A4_LANDSCAPE;
  const cols = (w: number) => Math.max(1, Math.floor((w - 2 * MARGIN_PT) / labelW));
  const rowsN = (h: number) => Math.max(1, Math.floor((h - 2 * MARGIN_PT) / labelH));
  const landscape = cols(lw) * rowsN(lh) > cols(pw) * rowsN(ph);
  const [pageW, pageH] = landscape ? [lw, lh] : [pw, ph];
  const perRow = landscape ? cols(lw) : cols(pw);
  const perCol = landscape ? rowsN(lh) : rowsN(ph);

  const doc = new PdfDoc();
  let page: PdfPage = doc.addPage(pageW, pageH);
  let col = 0, row = 0;
  const warnings: string[] = [];
  const frames: { x: number; y: number; w: number; h: number; color: string; width: number }[] = [];
  const padding = cfg.frame_enabled ? (cfg.frame_padding_pt ?? 2) : 2;

  const flushFrames = () => {
    page.squareStrokes();
    for (const f of frames) page.strokeRect(f.x, f.y, f.w, f.h, f.color, f.width);
    frames.length = 0;
  };
  const checkNewPage = () => {
    if (row >= perCol) { flushFrames(); page = doc.addPage(pageW, pageH); row = 0; }
  };
  const completeRow = () => {
    if (col > 0) { col = 0; row += 1; checkNewPage(); }
  };
  const labelRect = (r: number, c: number): [number, number] => [MARGIN_PT + c * labelW, pageH - MARGIN_PT - (r + 1) * labelH];

  const fit = (lines: string[], font: PdfFont, fontSize: number, cellH: number): [number, boolean] => {
    const availW = labelW - 2 * padding, availH = cellH - 2 * padding;
    const overflows = (size: number) => {
      const leading = size * LEADING_RATIO, cap = size * CAP_HEIGHT_RATIO;
      const block = (lines.length - 1) * leading + cap;
      return block > availH || lines.some((l) => stringWidth(l, font, size) > availW);
    };
    let size = fontSize;
    if (cfg.auto_shrink) {
      const min = Math.min(cfg.min_font_size_pt, fontSize);
      while (size > min && overflows(size)) size = Math.max(min, size - SHRINK_STEP_PT);
    }
    return [size, overflows(size)];
  };

  const drawCentered = (cx: number, cellBottom: number, cellH: number, lines: string[], font: PdfFont, fontSize: number): boolean => {
    if (!lines.length) return false;
    const [size, overflow] = fit(lines, font, fontSize, cellH);
    const leading = size * LEADING_RATIO, cap = size * CAP_HEIGHT_RATIO;
    const block = (lines.length - 1) * leading + cap;
    const yFirst = cellBottom + cellH / 2 + block / 2 - cap;
    lines.forEach((line, i) => page.centered(line, cx, yFirst - i * leading, font, size));
    return overflow;
  };

  const placeLabel = (lines: string[], isHeader = false): boolean => {
    const [lx, ly] = labelRect(row, col);
    if (isHeader) {
      page.fillRect(lx, ly, labelW, labelH, LIGHT_GREY);
      frames.push({ x: lx, y: ly, w: labelW, h: labelH, color: "#000000", width: 0.8 });
    } else {
      page.fillRect(lx, ly, labelW, labelH, "#FFFFFF");
      if (cfg.frame_enabled) frames.push({ x: lx, y: ly, w: labelW, h: labelH, color: cfg.frame_color, width: cfg.frame_width_pt });
    }
    const content = lines.filter((l) => l.trim()).map(displayText);
    const overflow = drawCentered(lx + labelW / 2, ly, labelH, content, isHeader ? "Helvetica-Bold" : "Helvetica", cfg.font_size_pt);
    if (overflow && !isHeader) frames.push({ x: lx, y: ly, w: labelW, h: labelH, color: "#FF0000", width: 1.0 });
    col += 1;
    if (col >= perRow) { col = 0; row += 1; checkNewPage(); }
    return overflow && !isHeader;
  };

  const drawFullHeader = (title: string) => {
    const hx = MARGIN_PT, hy = pageH - MARGIN_PT - (row + 1) * labelH, hw = perRow * labelW;
    page.fillRect(hx, hy, hw, labelH, LIGHT_GREY);
    frames.push({ x: hx, y: hy, w: hw, h: labelH, color: "#000000", width: 1.0 });
    drawCentered(hx + hw / 2, hy, labelH, [`<< ${title} >>`], "Helvetica-Bold", cfg.font_size_pt + 1);
  };

  for (const group of groups) {
    if (cfg.header_mode === "own_row" || !cfg.seamless) { completeRow(); checkNewPage(); }
    const title = `${group.title} (${group.labels.length} Kabel)`;
    if (cfg.header_mode === "own_row") {
      drawFullHeader(title);
      col = 0; row += 1; checkNewPage();
    } else if (cfg.header_mode === "first_field") {
      placeLabel([`<< ${title} >>`], true);
    }
    for (const label of group.labels) {
      const content = label.lines.filter((l) => l.trim());
      if (placeLabel(content)) {
        warnings.push(`⚠ Beschrifter '${content.slice(0, 2).join(" / ")}' passt nicht in ${cfg.kmk_type.name}`);
      }
    }
  }
  flushFrames();
  return { doc, warnings, pages: doc.pages.length };
}
