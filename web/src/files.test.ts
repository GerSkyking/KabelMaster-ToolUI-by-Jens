// Schreibt Beispiel-PDFs/-Excel für die Gegenprüfung mit PyMuPDF/openpyxl (nur wenn PDF_OUT_DIR gesetzt ist).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildXlsx } from "./xlsx";
import { generateKmkPdf } from "./kmkPdf";
import { buildGroups } from "./localKmk";
import { batchPayload, highlight, searchCols } from "./localTools";
import { payloadToSheet } from "./exportFiles";
import { renderTablePdf } from "./tablePdf";
import { kmkFiles } from "./kmkExport";

/* eslint-disable @typescript-eslint/no-explicit-any */
const fx: any = JSON.parse(readFileSync(new URL("./fixtures/parity.json", import.meta.url), "utf8"));
const { rows, config, globals, original } = fx;
const out = process.env.PDF_OUT_DIR;

describe.skipIf(!out)("Gegenprüfung der Dateien", () => {
  it("schreibt KMK-PDF, Tabellen-PDF und Excel", async () => {
    mkdirSync(out!, { recursive: true });
    const content = config.kmk_config.label_content;
    const labelCols = content.order.filter((n: string) => content.enabled[n]);
    const { groups } = buildGroups(rows, searchCols(config), config.batch_search_terms, labelCols, false);
    groups[0].labels.push({ lines: ["X".repeat(150), "Y".repeat(10)], row_id: 98 });
    groups[0].labels.push({ lines: ["SEHR LANGER BESCHRIFTER TEXT 1234567890", "zweite Zeile ganz lang äöüß"], row_id: 99 });
    for (let i = 0; i < 500; i++) groups[1].labels.push({ lines: [`K${i}`, "Name"], row_id: 100 + i }); // mehrere Seiten
    writeFileSync(`${out}/groups.json`, JSON.stringify(groups));
    for (const mode of ["first_field", "own_row", "hidden"]) {
      const cfg = { ...config.kmk_config, header_mode: mode, seamless: mode !== "own_row" };
      const r = generateKmkPdf(groups, cfg);
      writeFileSync(`${out}/kmk_${mode}.pdf`, r.doc.finish());
      writeFileSync(`${out}/kmk_${mode}.warn.json`, JSON.stringify(r.warnings));
    }
    for (const mode of ["first_field", "own_row", "hidden"]) {
      const cfg = { ...config.kmk_config, header_mode: mode, seamless: mode !== "own_row" };
      const res = kmkFiles(groups.map((g: any) => ({ ...g, labels: g.labels.filter((l: any) => l.row_id < 90) })).filter((g: any) => g.labels.length), cfg, new Map(rows.map((r: any) => [r.id, r])), config.columns, globals, original, ["xlsx"]);
      writeFileSync(`${out}/kmkx_${mode}.xlsx`, new Uint8Array(await res.files[0].blob.arrayBuffer()));
    }
    const hl = highlight(rows, config, globals, original)!;
    writeFileSync(`${out}/table.pdf`, renderTablePdf([hl, batchPayload(rows, config, globals, original, "Res")]).finish());
    writeFileSync(`${out}/table.xlsx`, buildXlsx([payloadToSheet("Farbe", hl)]));
    expect(true).toBe(true);
  });
});
