// Tabellen aus Dateien im Gerät lesen (CSV, XLSX) – für Quellen des Übersetzers ohne Server.
// XLSX: ZIP lesen (gespeichert oder Deflate), sharedStrings und das gewählte Blatt auswerten. Datumszellen bleiben Zahlen
// (Excel-Seriennummer), Formeln liefern den zuletzt gespeicherten Wert.
export interface Table { columns: string[]; rows: Record<string, unknown>[]; sheets: string[] }

function uniqueHeaders(raw: unknown[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    let name = h === null || h === undefined || String(h).trim() === "" ? `Spalte ${i + 1}` : String(h).trim();
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    if (n > 1) name = `${name} (${n})`;
    return name;
  });
}

function toTable(grid: unknown[][], sheets: string[] = []): Table {
  const rows = grid.filter((r) => r.some((v) => v !== null && v !== undefined && String(v).trim() !== ""));
  if (!rows.length) return { columns: [], rows: [], sheets };
  const width = Math.max(...rows.map((r) => r.length));
  const columns = uniqueHeaders(Array.from({ length: width }, (_, i) => rows[0][i]));
  return { columns, sheets, rows: rows.slice(1).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] === undefined || r[i] === "" ? null : r[i]]))) };
}

export function parseCsv(text: string): Table {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [";", "\t", ","].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const grid: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && src[i + 1] === "\n") i++; row.push(field); grid.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); grid.push(row); }
  return toTable(grid);
}

/** CSV-Bytes dekodieren: UTF-8, sonst Windows-1252 (Excel-Export). */
export function decodeCsv(buf: ArrayBuffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return new TextDecoder("windows-1252").decode(buf); }
}

// ---- XLSX ----

interface ZipEntry { method: number; compressed: Uint8Array }

function readZip(buf: Uint8Array): Map<string, ZipEntry> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Keine gültige Excel-Datei (.xlsx).");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extra = dv.getUint16(p + 30, true), comment = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    out.set(name, { method, compressed: buf.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

async function entryText(zip: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const e = zip.get(name);
  if (!e) return null;
  if (e.method === 0) return new TextDecoder().decode(e.compressed);
  if (e.method !== 8) throw new Error("Nicht unterstütztes Archivformat in der Excel-Datei.");
  const stream = new Blob([e.compressed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, "&");
const textOf = (xml: string) => unescapeXml([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
const colIndex = (ref: string) => [...ref.replace(/\d+/g, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export async function parseXlsx(buf: ArrayBuffer, sheetName?: string): Promise<Table> {
  const zip = readZip(new Uint8Array(buf));
  const workbook = await entryText(zip, "xl/workbook.xml");
  if (!workbook) throw new Error("Keine gültige Excel-Datei (.xlsx).");
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)"/g)].map((m) => ({ name: unescapeXml(m[1]), rid: m[2] }));
  const rels = (await entryText(zip, "xl/_rels/workbook.xml.rels")) ?? "";
  const target = (rid: string) => {
    const m = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((x) => x[0]).find((r) => r.includes(`Id="${rid}"`));
    const t = m?.match(/Target="([^"]*)"/)?.[1] ?? "";
    return t.startsWith("/") ? t.slice(1) : `xl/${t}`;
  };
  const chosen = sheets.find((s) => s.name === sheetName) ?? sheets[0];
  if (!chosen) throw new Error("Die Excel-Datei enthält kein Blatt.");
  const shared = ((await entryText(zip, "xl/sharedStrings.xml")) ?? "").split(/<si\b[^>]*>/).slice(1).map((si) => textOf(si));
  const xml = await entryText(zip, target(chosen.rid));
  if (!xml) throw new Error("Blatt konnte nicht gelesen werden.");
  const grid: unknown[][] = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: unknown[] = [];
    for (const c of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      if (!ref) continue;
      const type = attrs.match(/\bt="([^"]*)"/)?.[1] ?? "n";
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value: unknown = null;
      if (type === "s") value = v !== undefined ? shared[Number(v)] ?? "" : null;
      else if (type === "inlineStr") value = textOf(body);
      else if (type === "b") value = v === "1";
      else if (v !== undefined) value = type === "n" ? Number(v) : unescapeXml(v);
      row[colIndex(ref)] = value;
    }
    grid.push(Array.from(row, (x) => (x === undefined ? null : x)));
  }
  return toTable(grid, sheets.map((s) => s.name));
}

export async function readTableFile(file: File, sheet?: string): Promise<Table> {
  const lower = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  if (lower.endsWith(".csv")) return parseCsv(decodeCsv(buf));
  if (lower.endsWith(".xlsx")) return parseXlsx(buf, sheet);
  throw new Error("Ohne Verbindung lassen sich .xlsx und .csv lesen (.xls braucht den Server).");
}
