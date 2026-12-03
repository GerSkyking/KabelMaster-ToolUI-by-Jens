// Minimaler PDF-Schreiber ohne Fremdbibliothek: Standardschriften Helvetica/Helvetica-Bold (WinAnsi), Rechtecke, Linien,
// Text, Beschneiden. Koordinaten wie in reportlab: Ursprung unten links, Einheit Punkt.
import { HELVETICA, HELVETICA_BOLD } from "./pdfFontMetrics";

export type PdfFont = "Helvetica" | "Helvetica-Bold";
export const MM_TO_PT = 72 / 25.4;
export const A4: [number, number] = [595.2755905511812, 841.8897637795277];
export const A4_LANDSCAPE: [number, number] = [A4[1], A4[0]];

// Unicode -> WinAnsi-Byte (cp1252)
const WIN_ANSI = (() => {
  const map = new Map<string, number>();
  for (let b = 32; b < 256; b++) {
    const ch = b < 128 || b >= 160 ? String.fromCharCode(b) : new TextDecoder("windows-1252").decode(Uint8Array.of(b));
    if (ch !== "�") map.set(ch, b);
  }
  return map;
})();

export function toWinAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) out.push(WIN_ANSI.get(ch) ?? 63); // nicht darstellbar -> "?"
  return out;
}

export function stringWidth(text: string, font: PdfFont, size: number): number {
  const table = font === "Helvetica-Bold" ? HELVETICA_BOLD : HELVETICA;
  let w = 0;
  for (const b of toWinAnsi(text)) w += table[b] ?? 0;
  return (w * size) / 1000;
}

const num = (n: number) => (Math.round(n * 1000) / 1000).toString();

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const v = /^[0-9a-fA-F]{6}$/.test(h) ? h : "000000";
  return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
}
const color = (hex: string) => rgb(hex).map(num).join(" ");

function pdfString(text: string): string {
  let s = "(";
  for (const b of toWinAnsi(text)) {
    if (b === 40 || b === 41 || b === 92) s += "\\" + String.fromCharCode(b);
    else if (b < 32 || b > 126) s += "\\" + b.toString(8).padStart(3, "0");
    else s += String.fromCharCode(b);
  }
  return s + ")";
}

/** Zeichenschritte in lesbarer Form: die Druckansicht der App zeichnet damit genau das, was im PDF landet. */
export type PdfItem =
  | { kind: "fill" | "stroke"; x: number; y: number; w: number; h: number; color: string; line?: number }
  | { kind: "text"; text: string; x: number; y: number; font: PdfFont; size: number; color: string }
  | { kind: "clip"; x: number; y: number; w: number; h: number }
  | { kind: "unclip" };

export class PdfPage {
  ops: string[] = [];
  items: PdfItem[] = [];
  constructor(public width: number, public height: number) {}
  fillRect(x: number, y: number, w: number, h: number, hex: string): void {
    this.items.push({ kind: "fill", x, y, w, h, color: hex });
    this.ops.push(`${color(hex)} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`);
  }
  strokeRect(x: number, y: number, w: number, h: number, hex: string, lineWidth: number): void {
    this.items.push({ kind: "stroke", x, y, w, h, color: hex, line: lineWidth });
    this.ops.push(`${color(hex)} RG ${num(lineWidth)} w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
  }
  /** Linienenden/-ecken wie reportlab setLineCap(2)/setLineJoin(0) */
  squareStrokes(): void { this.ops.push("2 J 0 j"); }
  text(str: string, x: number, y: number, font: PdfFont, size: number, hex = "#000000"): void {
    if (!str) return;
    this.items.push({ kind: "text", text: str, x, y, font, size, color: hex });
    this.ops.push(`BT ${color(hex)} rg /${font === "Helvetica" ? "F1" : "F2"} ${num(size)} Tf ${num(x)} ${num(y)} Td ${pdfString(str)} Tj ET`);
  }
  centered(str: string, cx: number, y: number, font: PdfFont, size: number, hex = "#000000"): void {
    this.text(str, cx - stringWidth(str, font, size) / 2, y, font, size, hex);
  }
  right(str: string, rx: number, y: number, font: PdfFont, size: number, hex = "#000000"): void {
    this.text(str, rx - stringWidth(str, font, size), y, font, size, hex);
  }
  clipBegin(x: number, y: number, w: number, h: number): void { this.items.push({ kind: "clip", x, y, w, h }); this.ops.push(`q ${num(x)} ${num(y)} ${num(w)} ${num(h)} re W n`); }
  clipEnd(): void { this.items.push({ kind: "unclip" }); this.ops.push("Q"); }
}

export class PdfDoc {
  pages: PdfPage[] = [];
  addPage(width: number, height: number): PdfPage {
    const p = new PdfPage(width, height);
    this.pages.push(p);
    return p;
  }

  finish(): Uint8Array {
    const objects: Uint8Array[] = [];
    const enc = new TextEncoder();
    const add = (body: string | Uint8Array) => { objects.push(typeof body === "string" ? enc.encode(body) : body); return objects.length; };
    // 1 Katalog, 2 Seitenbaum, 3/4 Schriften; danach je Seite: Inhalt + Seite
    add("<< /Type /Catalog /Pages 2 0 R >>");
    add("");
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const kids: number[] = [];
    for (const page of this.pages) {
      const content = enc.encode(page.ops.join("\n"));
      const contentNo = add(concat([enc.encode(`<< /Length ${content.length} >>\nstream\n`), content, enc.encode("\nendstream")]));
      const pageNo = add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNo} 0 R >>`);
      kids.push(pageNo);
    }
    objects[1] = enc.encode(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);

    const parts: Uint8Array[] = [enc.encode("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
    const offsets: number[] = [];
    let pos = parts[0].length;
    objects.forEach((obj, i) => {
      offsets.push(pos);
      const chunk = concat([enc.encode(`${i + 1} 0 obj\n`), obj, enc.encode("\nendobj\n")]);
      parts.push(chunk);
      pos += chunk.length;
    });
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
    xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    parts.push(enc.encode(xref));
    return concat(parts);
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const PDF_MIME = "application/pdf";
export const pdfBlob = (doc: PdfDoc): Blob => new Blob([doc.finish() as BlobPart], { type: PDF_MIME });
