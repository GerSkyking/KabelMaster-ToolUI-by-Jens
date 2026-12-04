# Offene Punkte

## Automatischer Wiederherstellungstest der Sicherung
Regelmäßig (z. B. wöchentlich) die neueste Sicherung in eine leere Datenbank zurückspielen, Anzahl der Projekte, Listen,
Zeilen, Berichte und Mängel vergleichen und bei Abweichung unter *Verwaltung* warnen.

## Gelöschtes Projekt wiederherstellen
Die Wiederherstellung sucht das Projekt über seinen Kurznamen. Nach dem Löschen bleibt der Arbeitsordner auf dem Server
liegen, deshalb bekommt ein neu angelegtes Projekt gleichen Namens einen anderen Kurznamen und die Sicherung passt nicht
dazu. Vorschlag: bei der Wiederherstellung das fehlende Projekt selbst mit dem gesicherten Kurznamen anlegen.

## Light-Ausgabe im Compose
README und `.env.example` nennen `docker compose --profile light`, in `docker-compose.yml` gibt es diesen Dienst nicht.
Entweder den Dienst ergänzen oder die Hinweise entfernen.
