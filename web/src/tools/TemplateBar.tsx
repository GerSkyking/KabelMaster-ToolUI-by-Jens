// Vorlagen laden und speichern - in Projekten und Werkzeugen gleich: "nur für mich" oder "für alle", auch ohne Verbindung.
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { errorText, saveBlob } from "../api";
import { onLocalChange } from "../db";
import {
  LocalTemplate, allTemplates, canEdit, deleteTemplate, isOwnTemplate, listTemplates, saveTemplate, scopeLabel, syncTemplates, updateTemplate,
} from "../localTemplates";
import type { Config } from "./common";

/** Aktuelle Vorlagen aus dem Speicher; gleicht beim Öffnen mit dem Server ab und zeichnet bei Änderungen neu. */
export function useTemplates<T>(read: () => T): T {
  const [, setTick] = useState(0);
  useEffect(() => {
    const redraw = () => setTick((n) => n + 1);
    const off = onLocalChange(redraw);
    void syncTemplates().catch(() => undefined).then(redraw); // offline: Zwischenspeicher bleibt
    return () => { off(); };
  }, []);
  return read();
}

/** Nach dem Speichern sofort übertragen; Rückmeldung, ob der Server die Änderung schon hat. */
export async function syncAndReport(id: string): Promise<string> {
  try {
    await syncTemplates();
  } catch {
    return " Ohne Verbindung auf dem Gerät vorgemerkt, wird später übertragen.";
  }
  const left = allTemplates().find((t) => t.id === id);
  return left?.error ? ` Vom Server abgelehnt: ${left.error} (bleibt auf dem Gerät).` : "";
}

export function TemplateBar({ tabId, config, columns, onApply }: { tabId: string; config: Config; columns: string[]; onApply: (data: Config) => void }) {
  const list = useTemplates(() => listTemplates(tabId));
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [message, setMessage] = useState("");
  const path = useLocation().pathname;
  const fileId = path.startsWith("/tools/") ? Number(path.split("/")[2]) : null;
  const applied = fileId === null ? null : readApplied(`uwkm:applied:${-fileId}:${tabId}`);
  const current = list.find((t) => t.id === selected);
  const payload = (templateName: string) => ({ ...config, name: templateName, tab_id: tabId, column_names: columns });

  const label = (t: LocalTemplate) =>
    `${isOwnTemplate(t) ? "" : `${t.owner}/`}${t.name} (${scopeLabel(t)}${t.pending ? ", wartet" : ""})`;
  const choose = (id: string) => {
    setSelected(id);
    const t = list.find((x) => x.id === id);
    if (t && t.ownerId !== undefined) setShared(!!t.shared);
  };
  const run = async (action: () => Promise<string>) => {
    setMessage("");
    try {
      setMessage(await action());
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  const saveNew = () => run(async () => {
    const t = saveTemplate(tabId, name, payload(name.trim()), Date.now(), shared);
    setSelected(t.id);
    setName("");
    return `Vorlage „${t.name}“ gespeichert (${scopeLabel(t)}).${await syncAndReport(t.id)}`;
  });
  const overwrite = () => run(async () => {
    const t = updateTemplate(current!.id, payload(current!.name), shared);
    return `Vorlage „${t.name}“ aktualisiert (${scopeLabel(t)}).${await syncAndReport(t.id)}`;
  });
  const remove = () => run(async () => {
    if (!confirm(`Vorlage „${current!.name}“ löschen?${current!.shared ? " Sie ist für alle und verschwindet auch bei den anderen." : ""}`)) return "";
    const id = current!.id;
    deleteTemplate(id);
    setSelected("");
    return `Vorlage gelöscht.${await syncAndReport(id)}`;
  });
  const importJson = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      const data = JSON.parse(await file.text());
      onApply(data);
      setName(String(data.name ?? file.name.replace(/\.json$/i, "")));
      setSelected("");
      return "Vorlage geladen und angewendet. Zum Behalten „Als neue Vorlage speichern“.";
    });
  };

  return (
    <details className="card templates">
      <summary>Vorlagen laden und speichern{applied ? ` – übernommen: ${applied}` : ""}</summary>
      <div className="inline-form">
        <label>Vorlage
          <select value={current ? selected : ""} onChange={(e) => choose(e.target.value)}>
            <option value="">– wählen –</option>
            {list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}
          </select>
        </label>
        <button disabled={!current} onClick={() => void run(async () => { onApply(current!.data); return `Vorlage „${current!.name}“ angewendet.`; })}>Anwenden</button>
        <button disabled={!current || !canEdit(current)} onClick={() => void overwrite()} title="Nur Besitzer oder Admin">Überschreiben</button>
        <button className="danger" disabled={!current || !canEdit(current)} onClick={() => void remove()}>Löschen</button>
      </div>
      <div className="inline-form">
        <input placeholder="Neuer Name" value={name} onChange={(e) => setName(e.target.value)} />
        <label>Speichern für
          <select value={shared ? "all" : "me"} onChange={(e) => setShared(e.target.value === "all")}>
            <option value="me">Nur für mich</option>
            <option value="all">Für alle</option>
          </select>
        </label>
        <button disabled={!name.trim()} onClick={() => void saveNew()}>Als neue Vorlage speichern</button>
        <button onClick={() => saveBlob({ blob: new Blob([JSON.stringify(payload(current?.name ?? "Vorlage"), null, 2)], { type: "application/json" }), filename: `${current?.name ?? "Vorlage"}.json` })}>JSON-Export</button>
        <label className="upload-inline">JSON-Import<input type="file" accept=".json" onChange={(e) => { importJson(e.target.files?.[0]); e.target.value = ""; }} /></label>
      </div>
      {current?.error && <p className="error">Nicht übertragen: {current.error}</p>}
      {message && <p className="muted">{message}</p>}
    </details>
  );
}

function readApplied(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as string) : null;
  } catch {
    return null;
  }
}
