// Gescannten Inhalt deuten: unsere eigenen QR-Etiketten (Adresse der Kabelseite) oder einfach eine Nummer.
import type { CableKind } from "./qr";

export interface Scanned { kind: CableKind; number: string; projectId: number | null }

export function parseScan(text: string): Scanned | null {
  const value = text.trim();
  if (!value) return null;
  const url = /^https?:\/\/[^\s]+$/i.test(value) ? new URL(value) : null;
  if (url) {
    // nur unsere Kabelseite; andere Adressen werden nie geöffnet
    const match = /^\/projects\/(\d+)\/kabel$/.exec(url.pathname);
    const number = url.searchParams.get("no")?.trim();
    if (!match || !number) return null;
    return { kind: url.searchParams.get("art") === "schrank" ? "schrank" : "kabel", number: number.slice(0, 200), projectId: Number(match[1]) };
  }
  return { kind: "kabel", number: value.slice(0, 200), projectId: null };
}
