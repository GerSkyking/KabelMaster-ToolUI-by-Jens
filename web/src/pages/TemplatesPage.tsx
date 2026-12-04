// Alle sichtbaren Vorlagen im Überblick: Vorlagen/<Benutzer>/<Name>, mit Sichtbarkeit und Stand der Übertragung.
import { confirmDialog } from "../dialog";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { errorText } from "../api";
import { TemplateEditor } from "../components/TemplateEditor";
import { LocalTemplate, canEdit, copyTemplate, deleteTemplate, isOwnTemplate, scopeLabel, updateTemplate, visibleTemplates } from "../localTemplates";
import { describeTemplate } from "../templateInfo";
import { syncAndReport, useTemplates } from "../tools/TemplateBar";

// Reihenfolge wie die Reiter einer Liste
const TAB: Record<string, string> = {
  cable: "Kabelzug", single_search: "Einzelsuche", batch_search: "Stapelsuche", highlight: "Farbmarkierung", kmk: "KMK",
  cabinet: "Schrank-Erkennung", translate: "Übersetzer",
};
const ORDER = Object.keys(TAB);
const rank = (tab: string) => (ORDER.includes(tab) ? ORDER.indexOf(tab) : ORDER.length);
const DEVICE = "Nur auf diesem Gerät";

/** Aufklappbar: was steckt in der Vorlage? */
function Content({ template }: { template: LocalTemplate }) {
  const lines = describeTemplate(template.tab_id, template.data);
  return (
    <details className="template-content">
      <summary>Inhalt anzeigen</summary>
      {lines.length ? (
        <dl>
          {lines.map((line) => (
            <div key={line.label}>
              <dt>{line.label}</dt>
              <dd>
                {line.text}
                {line.colors?.map((c, i) => <div key={i}><span className="swatch-dot" style={{ background: c.hex }} /> {c.text}</div>)}
              </dd>
            </div>
          ))}
        </dl>
      ) : <p className="muted">Diese Vorlage enthält keine anzeigbaren Einstellungen.</p>}
    </details>
  );
}

export function TemplatesPage() {
  const all = useTemplates(visibleTemplates);
  const [params, setParams] = useSearchParams();
  // Kategorien = Werkzeuge, zu denen es Vorlagen gibt; jede mit Anzahl
  const counts = new Map<string, number>();
  for (const t of all) counts.set(t.tab_id, (counts.get(t.tab_id) ?? 0) + 1);
  const cats = [...counts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const cat = counts.has(params.get("kategorie") ?? "") ? params.get("kategorie")! : "";
  const choose = (c: string) => setParams(c ? { kategorie: c } : {}, { replace: true });
  const items = cat ? all.filter((t) => t.tab_id === cat) : all;
  const bar = useRef<HTMLElement>(null);
  // am Handy scrollt die Leiste: gewählte Kategorie sichtbar halten
  useEffect(() => { bar.current?.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [cat]);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const group = (t: LocalTemplate) => (t.ownerId === undefined ? DEVICE : `Vorlagen/${t.owner}`);
  const groups = [...new Set(items.map(group))].sort((a, b) => a.localeCompare(b, "de"));

  const change = async (t: LocalTemplate, action: () => LocalTemplate | void, done = "") => {
    setMessage("");
    try {
      const result = action();
      setMessage(done);
      setMessage(`${done}${await syncAndReport((result ?? t).id)}`.trim());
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
      {cats.length > 0 && (
        <nav className="tabs" aria-label="Kategorien" ref={bar}>
          <button className={cat ? "" : "active"} aria-pressed={!cat} onClick={() => choose("")}>Alle <span className="chip">{all.length}</span></button>
          {cats.map((c) => (
            <button key={c} className={cat === c ? "active" : ""} aria-pressed={cat === c} onClick={() => choose(c)}>
              {TAB[c] ?? c} <span className="chip">{counts.get(c)}</span>
            </button>
          ))}
        </nav>
      )}
      {message && <p className="muted">{message}</p>}
      {groups.map((g) => (
        <section className="card" key={g}>
          <h2>{g}</h2>
          <ul className="plain">
            {items.filter((t) => group(t) === g).map((t) => (
              <li key={t.id} className="pkg">
                <div className="pkg-main">
                  <b>{t.name}</b>
                  <span className="muted">{!cat && <><span className="chip">{TAB[t.tab_id] ?? t.tab_id}</span> </>}{scopeLabel(t)} · {new Date(t.updatedAt).toLocaleDateString("de-DE")}{t.pending ? " · wartet auf Übertragung" : ""}</span>
                  {t.error && <span className="error">{t.error}</span>}
                </div>
                <div className="pkg-meta">
                  {canEdit(t) && <button className={editing === t.id ? "active" : ""} onClick={() => setEditing(editing === t.id ? null : t.id)}>Bearbeiten</button>}
                  <button onClick={() => void change(t, () => copyTemplate(t.id), `Kopie von „${t.name}“ angelegt.`)}>Kopieren</button>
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
                    <button className="danger" onClick={() => void confirmDialog(`Vorlage „${t.name}“ löschen?`, { ok: "Löschen", danger: true }).then((yes): unknown => yes && change(t, () => deleteTemplate(t.id)))}>Löschen</button>
                  )}
                </div>
                {editing === t.id ? (
                  <TemplateEditor template={t} onCancel={() => setEditing(null)}
                    onSave={(name, data) => void change(t, () => {
                      const saved = updateTemplate(t.id, data, undefined, Date.now(), name);
                      setEditing(null);
                      return saved;
                    }, `Vorlage „${name.trim()}“ gespeichert.`)} />
                ) : <Content template={t} />}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!all.length && (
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
