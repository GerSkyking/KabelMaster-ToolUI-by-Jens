// „Was ist neu“: neueste Version zuerst. Bei einer neuen Version hier ergänzen UND server/wtserver/version.py anheben.
export interface Release { version: string; date: string; items: string[] }

export const CHANGELOG: Release[] = [
  {
    version: "1.2.0",
    date: "2026-12-05",
    items: [
      "Protokolle: eigene Excel-Vorlagen hochladen, je Projekt ausfüllen und herunterladen.",
      "Trommeln, Ringe und Restenden mit Anfangs- und aktuellem Meterstand aus dem Kabelzug; QR-/Barcode mit der Kamera scannen.",
      "Favoriten, angemeldete Geräte abmelden, Mängel mit Fotos und Export.",
      "Projekte abschließen, kopieren und als Paket herunterladen.",
      "Systemstatus für Administratoren, Wiederherstellungstest in eigenen Wegwerf-Containern, gelöschte Projekte zurückholen.",
      "Sicherheit: Anmeldung, Sitzungen, Datei-Uploads, Exporte, externe Kalender und die Offline-Daten wurden gehärtet. Ein neues Passwort meldet andere Geräte ab.",
      "Beim Update beachten: Platzhalter aus .env.example werden im Betrieb nicht mehr angenommen. LDAP-Zertifikate werden geprüft (eigene Stelle: LDAP_CA_FILE).",
    ],
  },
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
