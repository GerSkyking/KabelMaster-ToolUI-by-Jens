// QR-Codes (Bibliothek „qrcode“, MIT): als SVG für die Anzeige und als PDF-Bogen mit Etiketten zum Ausdrucken.
// Alles entsteht im Gerät, es wird nichts an einen fremden Dienst geschickt.
import QRCode from "qrcode";
import { A4, MM_TO_PT, PdfDoc, PdfPage, stringWidth } from "./pdf";

export type CableKind = "kabel" | "schrank";

/** Adresse, die im Code steckt: führt zur Kabel- bzw. Schrankseite des Projekts. */
export function cableUrl(origin: string, projectId: number, kind: CableKind, ref: string): string {
  return `${origin}/projects/${projectId}/kabel?${kind === "schrank" ? "art=schrank&" : ""}no=${encodeURIComponent(ref)}`;
}

export const qrSvg = (text: string): Promise<string> => QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" });

/** Schwarze Felder des Codes als Quadrat mit der Kantenlänge `size` zeichnen (linke untere Ecke x/y). */
function drawQr(page: PdfPage, text: string, x: number, y: number, size: number): void {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const cell = size / modules.size;
  for (let row = 0; row < modules.size; row++) {
    let start = -1;
    for (let col = 0; col <= modules.size; col++) {
      const dark = col < modules.size && !!modules.data[row * modules.size + col];
      if (dark && start < 0) start = col;
      if (!dark && start >= 0) { // zusammenhängende Felder einer Zeile als ein Rechteck: keine Haarlinien dazwischen
        page.fillRect(x + start * cell, y + size - (row + 1) * cell, (col - start) * cell, cell, "#000000");
        start = -1;
      }
    }
  }
}

export const LABEL = { cols: 3, rows: 8, widthMm: 63.5, heightMm: 33.9 }; // gängiger A4-Bogen mit 24 Etiketten

function fitText(text: string, width: number, start: number): [string, number] {
  let size = start;
  while (size > 6 && stringWidth(text, "Helvetica-Bold", size) > width) size -= 0.5;
  let shown = text;
  while (shown.length > 1 && stringWidth(shown, "Helvetica-Bold", size) > width) shown = shown.slice(0, -1);
  return [shown, size];
}

/** A4-Bogen: je Etikett links der Code, rechts die Nummer. */
export function qrLabelPdf(items: { ref: string; url: string }[]): PdfDoc {
  const doc = new PdfDoc();
  const [pageW, pageH] = A4;
  const w = LABEL.widthMm * MM_TO_PT, h = LABEL.heightMm * MM_TO_PT;
  const left = (pageW - LABEL.cols * w) / 2, top = (pageH - LABEL.rows * h) / 2;
  const perPage = LABEL.cols * LABEL.rows;
  const code = h - 6 * MM_TO_PT;
  let page = doc.addPage(pageW, pageH);
  items.forEach((item, i) => {
    if (i > 0 && i % perPage === 0) page = doc.addPage(pageW, pageH);
    const x = left + (i % LABEL.cols) * w;
    const y = pageH - top - (Math.floor((i % perPage) / LABEL.cols) + 1) * h;
    drawQr(page, item.url, x + 3 * MM_TO_PT, y + 3 * MM_TO_PT, code);
    const textLeft = x + 3 * MM_TO_PT + code + 2 * MM_TO_PT;
    const [shown, size] = fitText(item.ref, x + w - 2 * MM_TO_PT - textLeft, 14);
    page.text(shown, textLeft, y + h / 2 - size / 3, "Helvetica-Bold", size);
  });
  return doc;
}
