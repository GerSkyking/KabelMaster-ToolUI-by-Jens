/** Textbausteine: Vorschläge zum Übernehmen und das Anhängen an einen Text. Platzhalter stehen in [eckigen Klammern]. */
export const SNIPPET_IDEAS = [
  "Kabeltrassen montiert: [m] m, Bereich [Ort].",
  "Kabel gezogen: [Anzahl] Stück, zusammen ca. [m] m, Bereich [Ort].",
  "Kabel aufgelegt und beschriftet in Schrank [Kennzeichen].",
  "Durchgangs- und Isolationsprüfung durchgeführt, ohne Beanstandung.",
  "Schrank [Kennzeichen] aufgestellt, ausgerichtet und geerdet.",
  "Brandschott in [Raum] geöffnet und wieder verschlossen.",
  "Baustelle eingerichtet, Material angeliefert und eingelagert.",
  "Einweisung und Sicherheitsunterweisung durchgeführt.",
  "Abstimmung mit der Bauleitung des Auftraggebers zu [Thema].",
  "Wartezeit wegen fehlender Freigabe: [Stunden] Std. ([Grund]).",
  "Arbeiten wegen Witterung unterbrochen von [Uhrzeit] bis [Uhrzeit].",
  "Baustelle aufgeräumt, Restmaterial erfasst.",
];

/** Baustein als neue Zeile anhängen. */
export function appendSnippet(text: string, snippet: string): string {
  const base = text.replace(/\s+$/, "");
  return base ? `${base}\n${snippet}` : snippet;
}
