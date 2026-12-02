// Dateien im Gerät erzeugen und speichern (Excel/PDF aus dem Export-Modell) – ohne Server.
import { saveBlob } from "./api";
import type { ExportPayloadM } from "./exportModel";
import { PDF_MIME, pdfBlob } from "./pdf";
import { renderTablePdf } from "./tablePdf";
import { XLSX_MIME, XlsxSheet, buildXlsx, zipStored } from "./xlsx";

export interface OutFile { name: string; blob: Blob }

export function payloadToSheet(name: string, p: ExportPayloadM): XlsxSheet {
  const d = p.display;
  return {
    name,
    columns: p.columns,
    rows: p.rows.map((r) => ({ values: r.values, separator: r.separator, color: r.color, cells: r.cells })),
    header: p.header, fontSize: d.font_size, headerFontSize: d.header_font_size,
    rowHeightPx: d.row_height_px, headerRowHeightPx: d.header_row_height_px, separatorHeightPx: p.separatorHeightPx,
    alternateRows: d.alternate_row_colors, wrap: d.word_wrap, landscape: d.landscape, maskFormulas: true,
  };
}

const xlsxFile = (name: string, sheets: XlsxSheet[]): OutFile => ({
  name: `${name}.xlsx`, blob: new Blob([buildXlsx(sheets) as BlobPart], { type: XLSX_MIME }),
});
const pdfFile = (name: string, payloads: ExportPayloadM[]): OutFile => ({ name: `${name}.pdf`, blob: pdfBlob(renderTablePdf(payloads)) });

/** Je Eintrag eigene Dateien (Excel und/oder PDF). */
export function renderEach(items: { name: string; payload: ExportPayloadM }[], formats: string[]): OutFile[] {
  const files: OutFile[] = [];
  for (const { name, payload } of items) {
    if (formats.includes("xlsx")) files.push(xlsxFile(payload.stem, [payloadToSheet(name, payload)]));
    if (formats.includes("pdf")) files.push(pdfFile(payload.stem, [payload]));
  }
  return files;
}

/** Sammeldatei: Excel mit einem Blatt je Eintrag, PDF mit neuer Seite je Eintrag. */
export function renderCombined(items: { name: string; payload: ExportPayloadM }[], formats: string[], stem: string): OutFile[] {
  const files: OutFile[] = [];
  if (formats.includes("xlsx")) files.push(xlsxFile(stem, items.map((i) => payloadToSheet(i.name, i.payload))));
  if (formats.includes("pdf")) files.push(pdfFile(stem, items.map((i) => i.payload)));
  return files;
}

export async function saveFiles(files: OutFile[], zipName: string): Promise<void> {
  if (!files.length) throw new Error("Bitte Excel und/oder PDF wählen.");
  if (files.length === 1) return saveBlob({ blob: files[0].blob, filename: files[0].name });
  const used = new Set<string>();
  const entries = [];
  for (const f of files) {
    let name = f.name, n = 1;
    while (used.has(name)) { n++; name = f.name.replace(/(\.[^.]+)$/, `_${n}$1`); }
    used.add(name);
    entries.push({ name, data: new Uint8Array(await f.blob.arrayBuffer()) });
  }
  saveBlob({ blob: new Blob([zipStored(entries) as BlobPart], { type: "application/zip" }), filename: `${zipName}.zip` });
}

export { PDF_MIME, XLSX_MIME };
