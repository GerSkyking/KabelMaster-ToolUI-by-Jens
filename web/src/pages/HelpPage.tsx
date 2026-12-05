import { Link } from "react-router-dom";

/** Kurzanleitung: der übliche Ablauf und wofür welcher Reiter da ist. */
export function HelpPage() {
  return (
    <div className="help">
      <h1>Hilfe</h1>

      <section className="card">
        <h2>Der übliche Ablauf</h2>
        <p>Im Projekt bleibt oben die <b>Projektleiste</b> stehen: Übersicht, Listen, Dateien, Notizen, Tagesbericht, Bautagebuch, Kalender, Einkauf, Whiteboard und Einstellungen (mit Adressen und Mitgliedern). Darüber wechselst du das Projekt.</p>
        <ol>
          <li><b>Projekt anlegen</b> (Startseite) und Kolleginnen und Kollegen unter <i>Einstellungen</i> bei <i>Mitglieder</i> hinzufügen. Beim Tippen schlägt die App Personen vor – ist ein Firmenverzeichnis angebunden, auch solche, die sich noch nie angemeldet haben.</li>
          <li><b>Excel-Datei hochladen</b> (Projekt → Dateien) – auch LibreOffice (<i>.ods</i>) oder CSV. Mehrere Dateien gehen auf einmal, auch per Drag &amp; Drop.</li>
          <li><b>Als Liste importieren.</b> Hat die Datei mehrere Blätter, wählst du: alle Blätter zu einer Liste, ein Blatt oder nur das erste.</li>
          <li><b>Spalten zuordnen</b> (Liste → Kabelzug → Spalten): Kabel-ID, Soll-Länge, Von, Bis, Ist-Länge, Datum …</li>
          <li><b>Arbeiten</b> in den Reitern der Liste. Änderungen sehen alle sofort, Konflikte werden gemeldet.</li>
        </ol>
      </section>

      <section className="card">
        <h2>Die Reiter einer Liste</h2>
        <ul>
          <li><b>Kabelzug</b> – Länge eintragen, „Speichern &amp; weiter“. Funktioniert auch ohne Internet.</li>
          <li><b>Einzelsuche / Stapelsuche</b> – suchen und als Excel oder PDF ausgeben.</li>
          <li><b>Farbmarkierung</b> – Treffer farbig markieren und exportieren.</li>
          <li><b>KMK</b> – Beschriftungen als PDF/Excel, danach als „beschriftet“ abhaken.</li>
          <li><b>Schrank-Erkennung</b> – Schränke aus den Texten erkennen und je Schrank exportieren.</li>
          <li><b>Übersetzer</b> – Werte aus einer zweiten Tabelle über eine Schlüsselspalte (z. B. W-Nummer) eintragen.
            Vorher siehst du jede Änderung, danach kannst du den Lauf rückgängig machen.</li>
          <li><b>Übersicht</b> – Fortschritt je Querschnitt, Prognose (Schrank zu Schrank, als Excel exportierbar), Kabelzug-Bericht mit Kalender und jedem gezogenen Kabel.</li>
          <li><b>Konflikte</b> – wenn zwei Personen dasselbe Feld unterschiedlich geändert haben, entscheidest du hier.</li>
          <li><b>Verlauf</b> – wer hat wann was geändert; einzelne Werte oder ganze Läufe zurücksetzen.</li>
        </ul>
      </section>

      <section className="card">
        <h2>Einkauf, Whiteboard, Kalender, Tagesbericht</h2>
        <ul>
          <li><b>Einkauf:</b> Im <i>Katalog</i> liegen alle Artikel (mit Bild und Artikelnummer) für alle Projekte. „Zur Liste“ setzt einen Artikel auf die Packliste eines Projekts,
            ohne ihn zu kaufen oder zu packen. Auf der Packliste hakst du <i>gepackt</i> und <i>erledigt / mitgebracht</i> ab – mit deinem Namen und der Uhrzeit.
            Erledigtes wandert ins <i>Archiv</i> mit Auswertung (häufigste Artikel, je Monat, je Person, je Projekt) und Excel-Export. „Bilder“ zeigt statt der Liste Kacheln mit Foto.</li>
          <li><b>Whiteboard:</b> Haftnotizen frei verschieben; eines je Projekt und ein gemeinsames zur Planung über alle Projekte. Andere sehen Änderungen nach wenigen Sekunden.</li>
          <li><b>Kalender:</b> Phasen, Termine, Urlaub und Meilensteine je Projekt. Externe Kalender (iCal-/ICS-Link von Nextcloud, Google, Outlook) lassen sich einbinden und erscheinen schreibgeschützt.</li>
          <li><b>Tagesbericht:</b> deine Notizen, was du im Projekt gemacht hast, mit Auswertung nach Tag, Woche, Monat und Jahr. Ohne Netz geschriebene Einträge werden vorgemerkt und später übertragen. Die Bauleitung (Mitglieder mit Rolle <i>Bauleiter</i> oder <i>Besitzer</i>) sieht unter <i>Bautagebuch</i> die Einträge aller und exportiert sie nach Excel. Sie kann auch Einträge für andere anlegen, nach Person filtern und über <i>Drucken / PDF</i> ausgeben. Mit <i>@Benutzername</i> erwähnst du ein Mitglied; es sieht den Eintrag unter <i>An dich</i>.</li>
          <li><b>Bautagebuch</b> (nur Bauleitung): einmal unter <i>Stammdaten</i> Auftrag, Baustelle und Personen eintragen (oder im Verzeichnis suchen und <i>Übernehmen</i>; die Funktion wählst du selbst). Dann je Tag <i>Neuer Bericht</i>: Personen wie zuletzt oder aus den Tagesberichten übernehmen, Tagesleistung ergänzen, Fotos anhängen, speichern. <i>Abschließen</i> sperrt das Blatt. Fertige Berichte lädst du als PDF, Excel oder gesammelt als ZIP herunter.</li>
        </ul>
      </section>

      <section className="card">
        <h2>Heute, Suche und Baustelle</h2>
        <ul>
          <li><b>Heute</b> zeigt Termine der nächsten Tage, Überfälliges, Mängel, Erwähnungen, fehlende Berichte und die Navigation zu Baustelle und Hotel. Die <b>Lupe</b> im Kopf durchsucht alle deine Projekte.</li>
          <li><b>Adressen:</b> in der Projektübersicht Baustelle und Hotel eintragen; ein Tipp startet die Navigation.</li>
          <li><b>Prüfungen:</b> bei <i>Prüfung</i> die Art wählen (Vorgabe <i>ISO-Prüfung</i>), Kabelnummer eintippen (oder mehrere), danach <i>OK</i> oder <i>Fehler</i> antippen. <i>Protokoll ausgeben</i> erzeugt Excel, PDF oder füllt eine eigene Vorlage.</li>
          <li><b>Protokolle:</b> Die Verwaltung lädt Excel-Vorlagen hoch; im Projekt Felder und Häkchen ausfüllen und als Excel herunterladen. Ändert sich ein Formular, einfach die neue Fassung hochladen.</li>
          <li><b>Material:</b> Trommeln, Ringe und Restenden mit Länge und Anfangszahl anlegen (Kabel ohne Meterzahlen: 0000). Im Kabelzug bei <i>Abziehen von</i> auswählen, dann wird die gezogene Länge automatisch gebucht. Der Standort kann auch <i>Resttrommel</i> oder <i>In Bestellung</i> sein. Darunter steht, wie viele Meter je Querschnitt noch fehlen. Unter <i>Fotos &amp; QR → Trommel</i> lassen sich Trommelnummer und Bestellschein fotografieren.</li>
          <li><b>Kabelzug:</b> <i>QR scannen</i> springt zum Kabel; <i>Display anlassen</i> verhindert, dass der Bildschirm ausgeht.</li>
          <li><b>Fotos &amp; QR:</b> Kabel oder Schrank öffnen, fotografieren, QR-Etiketten drucken. Wer den Code scannt, landet auf dieser Seite.</li>
          <li><b>Mängel:</b> erfassen (auch gleich mit Foto), jemandem zuweisen, Termin setzen, Fotos vorher/nachher ablegen und die Liste als PDF oder Excel ausgeben. Offene lassen sich ins Bautagebuch übernehmen.</li>
          <li><b>Projekt abschließen</b> (Projekt → Einstellungen): ausblenden, alles als ZIP herunterladen oder als neues Projekt kopieren.</li>
          <li><b>Angeheftet:</b> der Stern an Projekten und Listen holt sie oben auf <i>Heute</i>.</li>
          <li><b>Zeitstrahl</b> (im Kalender): in eine freie Fläche tippen oder aufziehen legt einen Termin an; <i>Strg + Mausrad</i> oder +/− zoomt.</li>
        </ul>
      </section>

      <section className="card">
        <h2>Gut zu wissen</h2>
        <ul>
          <li><b>Offline:</b> „Offline bereithalten“ (Projekt → Listen) lädt die Liste aufs Gerät. Die Seite muss dazu über HTTPS laufen und einmal im Browser geöffnet worden sein. Änderungen werden bei Verbindung automatisch übertragen.</li>
          <li><b>Excel-Export bei mehreren Blättern:</b> Wurden die Blätter zu einer Liste zusammengefasst, entsteht beim Export wieder eine Mappe mit denselben Blättern. Formatierungen und Formeln der Originaldatei bleiben dabei nicht erhalten.</li>
          <li><b>Notizen</b> (Projekt) sind Markdown: <code># Überschrift</code>, <code>- [ ] Aufgabe</code>, <code>**fett**</code>. Häkchen lassen sich in der Ansicht anklicken.</li>
          <li><b>Vorlagen</b> speichern die Einstellungen eines Reiters (Spalten, Suchbegriffe, Layout) unter deinem Namen; alle können sie benutzen.</li>
          <li><b>Zwei-Faktor, Benachrichtigungen, Excel oder LibreOffice:</b> unter <Link to="/account">Konto</Link>. Was sich geändert hat, steht unter <Link to="/neu">Was ist neu</Link>.</li>
          <li><b>Windows-App:</b> unter <Link to="/account">Konto</Link> einen API-Key erzeugen und in der App unter Server → Verbindung eintragen.</li>
          <li><b>Verlorenes Gerät:</b> unter <Link to="/account">Konto</Link> → <i>Angemeldete Geräte</i> abmelden.</li>
          <li><b>Löschen:</b> Dateien landen im Papierkorb des Servers. Projekte und Listen werden aus der Datenbank entfernt – Sicherungen (Verwaltung) schützen davor.</li>
        </ul>
      </section>
    </div>
  );
}
