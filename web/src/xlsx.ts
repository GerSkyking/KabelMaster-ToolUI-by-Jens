// Excel-Schreiber (.xlsx) ohne Fremdbibliothek: Text-Zellen, Schriftgrößen, Füllfarben, Zeilenhöhen, Spaltenbreiten,
// Kopfzeile zum Drucken, Druckwiederholung der Kopfzeile, mehrere Blätter. Läuft vollständig im Gerät (offline).
// Das ZIP wird unkomprimiert ("stored") geschrieben.
export interface XlsxRow {
  values: (string | number | null)[]; // Zahlen werden als Zahlenzellen geschrieben
  style?: "normal" | "group" | "total";
  separator?: boolean;
  color?: string | null; // Zeilenfarbe #RRGGBB
  cells?: (string | null)[]; // Zellfarben je Spalte
}
export interface XlsxSheet {
  name: string;
  columns: { name: string; width?: number; chars?: number; absDiff?: [number, number] }[]; // Breite in Pixel (oder direkt in Zeichen); absDiff: Formel =ABS(Spalte a - Spalte b)
  rows: XlsxRow[];
  header?: { left: string[]; center: string[]; right: string[] };
  fontSize?: number; headerFontSize?: number;
  rowHeightPx?: number; headerRowHeightPx?: number; separatorHeightPx?: number;
  alternateRows?: boolean; wrap?: boolean; landscape?: boolean;
  headerFill?: string; autoFilter?: boolean; // Kopfzeile farbig, Filterpfeile
  maskFormulas?: boolean; // "=" am Textanfang mit "'" davor (wie am Server)
}

/** Raster-Blatt (KMK): einzelne Zellen mit Rahmen, Mittenausrichtung, Zellverbund und Seitenumbrüchen. */
export interface GridCell {
  row: number; col: number; // 0-basiert
  text: string; bold?: boolean; fill?: string | null; border?: string | null; // Rahmenfarbe #RRGGBB
  span?: number; // Zellverbund über n Spalten (ab col)
}
export interface XlsxGridSheet {
  kind: "grid"; name: string;
  cells: GridCell[]; colWidthsChars: number[]; rowCount: number; rowHeightPt: number;
  fontSize: number; landscape: boolean; marginInch: number; rowBreaks: number[];
}
export type AnySheet = XlsxSheet | XlsxGridSheet;

const enc = new TextEncoder();
const PX_PER_POINT = 96 / 72;
const pxToPoints = (px: number) => px / PX_PER_POINT;
const pxToExcelWidth = (px: number) => Math.round(Math.max((px - 5) / 7, 1) * 100) / 100; // wie core/export/units.py

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(text: string): string {
  // XML 1.0 erlaubt keine Steuerzeichen außer Tab/LF/CR
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function columnLetter(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Sammelt Schriften, Füllungen und Zellformate; liefert die Indizes für die Zellen. */
class Styles {
  fonts: string[] = [];
  fills: string[] = [`<fill><patternFill patternType="none"/></fill>`, `<fill><patternFill patternType="gray125"/></fill>`];
  borders: string[] = [`<border><left/><right/><top/><bottom/><diagonal/></border>`];
  private borderIdx = new Map<string, number>();
  xfs: string[] = [];
  private fontIdx = new Map<string, number>();
  private fillIdx = new Map<string, number>();
  private xfIdx = new Map<string, number>();
  constructor() { this.font(11, false); this.xf(0, 0, false); }
  font(size: number, bold: boolean): number {
    const key = `${size}|${bold}`;
    if (!this.fontIdx.has(key)) {
      this.fontIdx.set(key, this.fonts.length);
      this.fonts.push(`<font>${bold ? "<b/>" : ""}<sz val="${size}"/><name val="Calibri"/></font>`);
    }
    return this.fontIdx.get(key)!;
  }
  fill(hex: string | null | undefined): number {
    if (!hex) return 0;
    const rgb = hex.replace("#", "").toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(rgb)) return 0;
    if (!this.fillIdx.has(rgb)) {
      this.fillIdx.set(rgb, this.fills.length);
      this.fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`);
    }
    return this.fillIdx.get(rgb)!;
  }
  border(hex: string | null | undefined): number {
    if (!hex) return 0;
    const rgb = hex.replace("#", "").toUpperCase() || "000000";
    if (!this.borderIdx.has(rgb)) {
      this.borderIdx.set(rgb, this.borders.length);
      const side = (n: string) => `<${n} style="thin"><color rgb="FF${rgb}"/></${n}>`;
      this.borders.push(`<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`);
    }
    return this.borderIdx.get(rgb)!;
  }
  xf(fontId: number, fillId: number, wrap: boolean, borderId = 0, center = false): number {
    const key = `${fontId}|${fillId}|${wrap}|${borderId}|${center}`;
    if (!this.xfIdx.has(key)) {
      this.xfIdx.set(key, this.xfs.length);
      const align = center ? `<alignment horizontal="center" vertical="center" wrapText="1"/>` : wrap ? `<alignment wrapText="1"/>` : "";
      this.xfs.push(`<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1"${fillId ? ` applyFill="1"` : ""}` +
        `${borderId ? ` applyBorder="1"` : ""}${align ? ` applyAlignment="1">${align}</xf>` : "/>"}`);
    }
    return this.xfIdx.get(key)!;
  }
  xml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join("")}</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

const mask = (v: string) => (v.startsWith("=") ? "'" + v : v);

const cell = (col: number, row: number, text: string | number | null, style: number): string => {
  if (text === null || text === undefined) return style ? `<c r="${columnLetter(col)}${row}" s="${style}"/>` : "";
  if (typeof text === "number") return Number.isFinite(text) ? `<c r="${columnLetter(col)}${row}"${style ? ` s="${style}"` : ""}><v>${text}</v></c>` : "";
  return text === "" && style === 0 ? "" :
    `<c r="${columnLetter(col)}${row}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
};

function sheetXml(sheet: XlsxSheet, st: Styles): string {
  const size = sheet.fontSize ?? 11, hsize = sheet.headerFontSize ?? 11;
  const wrap = sheet.wrap ?? false;
  const rowPt = sheet.rowHeightPx ? pxToPoints(sheet.rowHeightPx) : null;
  const headerPt = sheet.headerRowHeightPx ? pxToPoints(sheet.headerRowHeightPx) : null;
  const cols = sheet.columns.map((c, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${c.chars ?? pxToExcelWidth(c.width ?? 100)}" customWidth="1"/>`).join("");
  const hStyle = st.xf(st.font(hsize, true), st.fill(sheet.headerFill), false);
  const rows: string[] = [];
  rows.push(`<row r="1"${headerPt ? ` ht="${headerPt.toFixed(2)}" customHeight="1"` : ""}>${sheet.columns.map((c, i) => cell(i, 1, c.name, hStyle)).join("")}</row>`);
  let dataCounter = 0;
  sheet.rows.forEach((r, ri) => {
    const rn = ri + 2;
    if (r.separator) {
      const pt = pxToPoints(sheet.separatorHeightPx ?? 10);
      rows.push(`<row r="${rn}" ht="${pt.toFixed(2)}" customHeight="1"/>`);
      return;
    }
    const group = r.style === "group" || r.style === "total";
    const groupFill = r.style === "total" ? "#F2F2F2" : "#D3D3D3";
    const alt = !!sheet.alternateRows && dataCounter % 2 === 1;
    const font = st.font(group ? 11 : size, group);
    const cs = r.values.map((v, ci) => {
      let fill = group ? st.fill(groupFill) : 0;
      if (!group) fill = st.fill(r.color) || st.fill(r.cells?.[ci]) || (alt ? st.fill("#F0F0F0") : 0);
      const style = st.xf(font, fill, wrap && !group);
      const diff = sheet.columns[ci]?.absDiff;
      if (diff) {
        const [a, b] = diff.map((i) => `${columnLetter(i)}${rn}`);
        // Leere Von/Bis-Zellen enthalten Leertext: ohne WENN zeigt Excel #WERT!.
        return `<c r="${columnLetter(ci)}${rn}"${style ? ` s="${style}"` : ""}><f>IF(OR(${a}="",${b}=""),"",ABS(${a}-${b}))</f></c>`;
      }
      const text = sheet.maskFormulas && typeof v === "string" ? mask(v) : v;
      return cell(ci, rn, text, style);
    }).join("");
    rows.push(`<row r="${rn}"${rowPt ? ` ht="${rowPt.toFixed(2)}" customHeight="1"` : ""}>${cs}</row>`);
    dataCounter++;
  });
  const esc = (t: string[]) => escapeXml(t.join(" | ")).replace(/&amp;/g, "&amp;&amp;");
  const h = sheet.header;
  const headerFooter = h && (h.left.length || h.center.length || h.right.length)
    ? `<headerFooter><oddHeader>${h.left.length ? `&amp;L${esc(h.left)}` : ""}${h.center.length ? `&amp;C${esc(h.center)}` : ""}${h.right.length ? `&amp;R${esc(h.right)}` : ""}</oddHeader></headerFooter>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${rows.join("")}</sheetData>` +
    (sheet.autoFilter ? `<autoFilter ref="A1:${columnLetter(Math.max(sheet.columns.length - 1, 0))}${sheet.rows.length + 1}"/>` : "") +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `<pageSetup orientation="${sheet.landscape ? "landscape" : "portrait"}"/>${headerFooter}</worksheet>`;
}

function gridXml(sheet: XlsxGridSheet, st: Styles): string {
  const colsXml = sheet.colWidthsChars.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${(Math.round(w * 100) / 100)}" customWidth="1"/>`).join("");
  const byRow = new Map<number, GridCell[]>();
  for (const c of sheet.cells) byRow.set(c.row, [...(byRow.get(c.row) ?? []), c]);
  const rows: string[] = [];
  for (let r = 0; r < sheet.rowCount; r++) {
    const cells = (byRow.get(r) ?? []).sort((a, b) => a.col - b.col);
    const cs = cells.map((c) => {
      const s = st.xf(st.font(sheet.fontSize, !!c.bold), st.fill(c.fill), false, st.border(c.border), true);
      return cell(c.col, r + 1, c.text, s);
    }).join("");
    rows.push(`<row r="${r + 1}" ht="${sheet.rowHeightPt.toFixed(2)}" customHeight="1">${cs}</row>`);
  }
  const merges = sheet.cells.filter((c) => (c.span ?? 1) > 1).map((c) => `<mergeCell ref="${columnLetter(c.col)}${c.row + 1}:${columnLetter(c.col + (c.span ?? 1) - 1)}${c.row + 1}"/>`);
  const breaks = sheet.rowBreaks.map((id) => `<brk id="${id}" max="16383" man="1"/>`).join("");
  const m = sheet.marginInch.toFixed(4);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${colsXml}</cols><sheetData>${rows.join("")}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.join("")}</mergeCells>` : "") +
    `<pageMargins left="${m}" right="${m}" top="${m}" bottom="${m}" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="9" orientation="${sheet.landscape ? "landscape" : "portrait"}"/>` +
    (breaks ? `<rowBreaks count="${sheet.rowBreaks.length}" manualBreakCount="${sheet.rowBreaks.length}">${breaks}</rowBreaks>` : "") + `</worksheet>`;
}

function safeSheetName(name: string, used: Set<string>): string {
  const cleaned = [...name].map((ch) => ("[]:*?/\\".includes(ch) ? "_" : ch)).join("").replace(/^['\s]+|['\s]+$/g, "") || "Tabelle";
  let candidate = cleaned.slice(0, 31), n = 2;
  while (used.has(candidate.toLowerCase())) { const suf = `_${n++}`; candidate = cleaned.slice(0, 31 - suf.length) + suf; }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (v: number) => new Uint8Array([v & 255, (v >>> 8) & 255]);
  const u32 = (v: number) => new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
  const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = cat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(f.data.length), u32(f.data.length), u16(name.length), u16(0), name, f.data);
    central.push(cat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(f.data.length), u32(f.data.length),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name));
    chunks.push(local);
    offset += local.length;
  }
  const dir = cat(...central);
  return cat(...chunks, dir, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(dir.length), u32(offset), u16(0));
}

export function buildXlsx(sheets: AnySheet[]): Uint8Array {
  const used = new Set<string>();
  const names = sheets.map((s) => safeSheetName(s.name, used));
  const st = new Styles();
  const sheetFiles = sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode("kind" in s && s.kind === "grid" ? gridXml(s, st) : sheetXml(s as XlsxSheet, st)) }));
  const x = (s: string) => enc.encode(s);
  const titles = names.map((n, i) => ("kind" in sheets[i] ? "" : `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escapeXml(n.replace(/'/g, "''"))}'!$1:$1</definedName>`)).join("");
  const files = [
    { name: "[Content_Types].xml", data: x(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + `</Types>`) },
    { name: "_rels/.rels", data: x(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: "xl/workbook.xml", data: x(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + `</sheets>${titles ? `<definedNames>${titles}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", data: x(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`) },
    { name: "xl/styles.xml", data: x(st.xml()) },
    ...sheetFiles,
  ];
  return zipStored(files);
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const xlsxBlob = (sheets: AnySheet[]): Blob => new Blob([buildXlsx(sheets) as BlobPart], { type: XLSX_MIME });
