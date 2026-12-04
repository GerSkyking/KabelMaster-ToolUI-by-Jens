/** Mehrere Kabelnummern aus einem Textfeld (Zeile, Komma, Semikolon, Tab), doppelte nur einmal - wie auf dem Server. */
export function splitNumbers(text: string): string[] {
  const seen = new Map<string, string>();
  for (const part of text.split(/[\n;,\t]+/)) {
    const value = part.trim();
    if (value) seen.set(value.toLowerCase(), value);
  }
  return [...seen.values()];
}
