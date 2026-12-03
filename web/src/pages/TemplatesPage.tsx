// Alle sichtbaren Vorlagen im Überblick: Vorlagen/<Benutzer>/<Name>, mit Sichtbarkeit und Stand der Übertragung.
import { useState } from "react";
import { Link } from "react-router-dom";
import { errorText } from "../api";
import { LocalTemplate, canEdit, deleteTemplate, isOwnTemplate, scopeLabel, updateTemplate, visibleTemplates } from "../localTemplates";
import { syncAndReport, useTemplates } from "../tools/TemplateBar";

const TAB: Record<string, string> = {
  single_search: "Einzelsuche", batch_search: "Stapelsuche", highlight: "Farbmarkierung", kmk: "KMK", cabinet: "Schrank-Erkennung",
  cable: "Kabelzug", translate: "Übersetzer",
};
const DEVICE = "Nur auf diesem Gerät";

export function TemplatesPage() {
  const items = useTemplates(visibleTemplates);
  const [message, setMessage] = useState("");
  const group = (t: LocalTemplate) => (t.ownerId === undefined ? DEVICE : `Vorlagen/${t.owner}`);
  const groups = [...new Set(items.map(group))].sort((a, b) => a.localeCompare(b, "de"));

  const change = async (t: LocalTemplate, action: () => void) => {
    setMessage("");
    try {
      action();
      setMessage((await syncAndReport(t.id)).trim());
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <div>
      <h1>Vorlagen</h1>
      <p className="muted">
        <b>Nur für mich</b> sieht ausschließlich der Besitzer, <b>für alle</b> sehen und nutzen alle Benutzer. Ändern oder löschen dürfen
        der Besitzer und bei Vorlagen für alle auch Administratoren. Gespeichert wird direkt im jeweiligen Reiter; die Vorlagen sind auch
        ohne Verbindung verfügbar.
      </p>
      {message && <p className="muted">{message}</p>}
      {groups.map((g) => (
        <section className="card" key={g}>
          <h2>{g}</h2>
          <ul className="plain">
            {items.filter((t) => group(t) === g).map((t) => (
              <li key={t.id} className="pkg">
                <div className="pkg-main">
                  <b>{t.name}</b>
                  <span className="muted">{TAB[t.tab_id] ?? t.tab_id} · {scopeLabel(t)} · {new Date(t.updatedAt).toLocaleDateString("de-DE")}{t.pending ? " · wartet auf Übertragung" : ""}</span>
                  {t.error && <span className="error">{t.error}</span>}
                </div>
                <div className="pkg-meta">
                  {isOwnTemplate(t) && t.ownerId === undefined && (
                    <>
                      <button onClick={() => void change(t, () => updateTemplate(t.id, t.data, false))}>Nur für mich speichern</button>
                      <button onClick={() => void change(t, () => updateTemplate(t.id, t.data, true))}>Für alle speichern</button>
                    </>
                  )}
                  {isOwnTemplate(t) && t.ownerId !== undefined && (
                    <button onClick={() => void change(t, () => updateTemplate(t.id, t.data, !t.shared))}>{t.shared ? "Nur für mich" : "Für alle freigeben"}</button>
                  )}
                  {canEdit(t) && (
                    <button className="danger" onClick={() => confirm(`Vorlage „${t.name}“ löschen?`) && void change(t, () => deleteTemplate(t.id))}>Löschen</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!items.length && (
        <section className="card">
          <h3>Noch keine Vorlagen</h3>
          <p>So legst du die erste an: ein Werkzeug öffnen (z. B. Farbmarkierung), eine Datei wählen, alles einstellen und oben unter
            <b> Vorlagen → Speichern</b> sichern.</p>
          <Link className="button" to="/tools?tab=highlight">Zu den Werkzeugen</Link>
        </section>
      )}
    </div>
  );
}
