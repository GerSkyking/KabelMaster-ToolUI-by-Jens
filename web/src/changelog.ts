// „Was ist neu“: neueste Version zuerst. Bei einer neuen Version hier ergänzen UND server/wtserver/version.py anheben.
export interface Release { version: string; date: string; items: string[] }

export const CHANGELOG: Release[] = [
  {
    version: "1.1.0",
    date: "2026-12-04",
    items: [
      "Startseite „Heute“: Termine, Überfälliges, Mängel, Erwähnungen und fehlende Bautagebücher auf einen Blick.",
      "Suche über alle Projekte: Listen, Zeilen, Notizen, Mängel, Berichte, Termine und Einkauf.",
      "Mängelliste je Projekt mit Zuständigkeit, Termin und Status.",
      "Prüfliste: Kabel nur über die Nummer eintragen und abhaken.",
      "Kabeltrommeln mit Verbrauch und Restmetern auf der Baustelle.",
      "Fotos an Kabel und Schrank, QR-Etiketten zum Ausdrucken.",
      "Zeitstrahl im Kalender: Termine als Balken, zoomen, scrollen und direkt anlegen.",
      "Adresse von Baustelle und Hotel mit Navigation per Klick.",
      "Bautagebuch: Wettervorschlag, Textbausteine, einfache Unterschrift, offene Mängel übernehmen, Erinnerung an fehlende Tage.",
      "Tabellen wahlweise als Excel (.xlsx) oder LibreOffice (.ods) herunterladen.",
      "Zwei-Faktor-Anmeldung und Benachrichtigungen auf dem Handy.",
      "Personenvorschläge aus LDAP / Active Directory oder Authentik bei Mitgliedern und im Bautagebuch.",
      "Sicherung enthält jetzt auch die Bautagebuch-Vorlage und kann auf ein zweites Ziel kopiert werden.",
    ],
  },
  {
    version: "1.0.0",
    date: "2026-12-04",
    items: ["Bautagebuch online, LibreOffice-Tabellen (.ods) als Quelle, einheitliche Oberfläche."],
  },
];

export const APP_VERSION = CHANGELOG[0].version;
