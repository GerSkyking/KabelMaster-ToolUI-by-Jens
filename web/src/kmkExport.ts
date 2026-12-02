// KMK-Dateien im Gerät: PDF, Excel mit Raster-Blatt (gleiche Anordnung wie im PDF) und Kontrollliste
// (Port von core/kmk/kmk_grid_xlsx.py und kmk_control_builder.py).
import { OutFile, payloadToSheet } from "./exportFiles";
import { ColCfg, ExportPayloadM, GlobalsM, Header, buildHeader, buildPayload, buildStem } from "./exportModel";
import { KmkConfigM, generateKmkPdf } from "./kmkPdf";
import { KmkGroup } from "./localKmk";
import { Row } from "./localEngine";
import { pdfBlob, MM_TO_PT } from "./pdf";
import { GridCell, XlsxGridSheet, XLSX_MIME, buildXlsx } from "./xlsx";

const MARGIN_MM = 10;
const A4_MM: [number, number] = [210, 297];
const EXCEL_MM_PER_CHAR = 1.85;
const GROUP_ROW_COLOR = "#D3D3D3";
const text = (v: string) => (v.startsWith("'=") ? v.slice(1) : v);

function computeGrid(cfg: KmkConfigM): { landscape: boolean; cols: number; rows: number } {
  const w = cfg.kmk_type.width_mm, h = cfg.kmk_type.height_mm;
  const fit = (pw: number, ph: number) => ({ cols: Math.max(1, Math.floor((pw - 2 * MARGIN_MM) / w)), rows: Math.max(1, Math.floor((ph - 2 * MARGIN_MM) / h)) });
  const p = fit(A4_MM[0], A4_MM[1]), l = fit(A4_MM[1], A4_MM[0]);
  return l.cols * l.rows > p.cols * p.rows ? { landscape: true, ...l } : { landscape: false, ...p };
}

interface LayoutCell { page: number; row: number; col: number; lines: string[]; header: boolean; span: number }

function layoutCells(groups: KmkGroup[], cfg: KmkConfigM) {
  const { landscape, cols, rows } = computeGrid(cfg);
  const cells: LayoutCell[] = [];
  let page = 0, col = 0, row = 0;
  const checkNewPage = () => { if (row >= rows) { page += 1; row = 0; } };
  const completeRow = () => { if (col > 0) { col = 0; row += 1; checkNewPage(); } };
  const place = (lines: string[], header = false) => {
    cells.push({ page, row, col, lines, header, span: 1 });
    col += 1;
    if (col >= cols) { col = 0; row += 1; checkNewPage(); }
  };
  for (const g of groups) {
    if (cfg.header_mode === "own_row" || !cfg.seamless) { completeRow(); checkNewPage(); }
    const title = `<< ${g.title} (${g.labels.length} Kabel) >>`;
    if (cfg.header_mode === "own_row") {
      cells.push({ page, row, col: 0, lines: [title], header: true, span: cols });
      col = 0; row += 1; checkNewPage();
    } else if (cfg.header_mode === "first_field") place([title], true);
    for (const l of g.labels) place(l.lines.filter((x) => x.trim()));
  }
  return { cells, landscape, cols, rows };
}

export function kmkGridSheet(groups: KmkGroup[], cfg: KmkConfigM): XlsxGridSheet {
  const { cells, landscape, cols, rows } = layoutCells(groups, cfg);
  const pages = cells.length ? Math.max(...cells.map((c) => c.page)) + 1 : 1;
  const frame = cfg.frame_color.replace("#", "") || "000000";
  const out: GridCell[] = cells.map((c) => ({
    row: c.page * rows + c.row, col: c.col, text: c.lines.map(text).join("\n"), bold: c.header,
    fill: c.header ? "#D3D3D3" : null, border: c.header ? "#000000" : cfg.frame_enabled ? frame : null, span: c.span,
  }));
  return {
    kind: "grid", name: "Raster", cells: out,
    colWidthsChars: Array.from({ length: cols }, () => cfg.kmk_type.width_mm / EXCEL_MM_PER_CHAR + 0.71),
    rowCount: pages * rows, rowHeightPt: cfg.kmk_type.height_mm * MM_TO_PT, fontSize: cfg.font_size_pt,
    landscape, marginInch: MARGIN_MM / 25.4,
    rowBreaks: Array.from({ length: pages - 1 }, (_, i) => (i + 1) * rows),
  };
}

/** Kontrollliste: je Gruppe eine graue Überschriftszeile, danach je Etikett die Quellzeile. */
export function kmkControlPayload(
  groups: KmkGroup[], byId: Map<number, Row>, columns: ColCfg[], header: Header, stem: string, headerMode: string,
): ExportPayloadM {
  const ordered: Row[] = [];
  const sizes: number[] = [];
  for (const g of groups) {
    const rs = g.labels.map((l) => byId.get(l.row_id)).filter((r): r is Row => !!r);
    ordered.push(...rs);
    sizes.push(rs.length);
  }
  const payload = buildPayload(ordered, columns, {}, header, stem);
  if (headerMode === "hidden" || !payload.columns.length) return payload;
  const rows: ExportPayloadM["rows"] = [];
  let cursor = 0;
  groups.forEach((g, i) => {
    rows.push({ values: [`<< ${g.title} (${g.labels.length} Kabel) >>`, ...payload.columns.slice(1).map(() => "")], color: GROUP_ROW_COLOR });
    rows.push(...payload.rows.slice(cursor, cursor + sizes[i]));
    cursor += sizes[i];
  });
  return { ...payload, rows };
}

export interface KmkFiles { files: OutFile[]; warnings: string[] }

export function kmkFiles(
  groups: KmkGroup[], cfg: KmkConfigM, byId: Map<number, Row>, columns: ColCfg[], globals: GlobalsM | undefined,
  original: string, formats: string[],
): KmkFiles {
  const stem = `${buildStem(globals, original)}_KMK`;
  const files: OutFile[] = [];
  let warnings: string[] = [];
  if (formats.includes("pdf")) {
    const r = generateKmkPdf(groups, cfg);
    warnings = r.warnings;
    files.push({ name: `${stem}.pdf`, blob: pdfBlob(r.doc) });
  }
  if (formats.includes("xlsx")) {
    const list = kmkControlPayload(groups, byId, columns, buildHeader(globals, original), stem, cfg.header_mode);
    files.push({ name: `${stem}.xlsx`, blob: new Blob([buildXlsx([kmkGridSheet(groups, cfg), payloadToSheet("Liste", list)]) as BlobPart], { type: XLSX_MIME }) });
  }
  return { files, warnings };
}
