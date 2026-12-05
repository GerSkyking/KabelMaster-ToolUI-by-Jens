// Protokolle eines Projekts: Excel-Vorlage wählen, Angaben und Checkliste ausfüllen, als Excel herunterladen.
// Vorlagen lädt ein Administrator hoch; sie dürfen sich jederzeit ändern (Felder werden aus der Datei erkannt).
import { FormEvent, useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, download, errorText } from "../api";
import { useAuth } from "../auth";
import { FileButton } from "../components/Controls";
import { confirmDialog, notify } from "../dialog";
import { deWhen, useProjects } from "../planning";

interface Template { id: number; name: string; sheets: { name: string; kind: "liste" | "formular" }[]; uploaded_by: string; created_at: string }
interface Field { cell: string; label: string; multiline: boolean }
interface Step { nr: number; section: string; text: string; done: string; remark: string | null }
interface Layout { kind: "liste" | "formular"; fields: Field[]; steps: Step[] }
type Values = Record<string, string | boolean>;
interface ProtocolRecord { id: number; template_id: number; template: string; sheet: string; title: string; values: Values; updated_by: string; updated_at: string }
interface Editing { id: number | null; template_id: number; sheet: string; title: string; values: Values }

function Editor({ initial, canWrite, onSave, onClose }: { initial: Editing; canWrite: boolean; onSave: (e: Editing) => Promise<boolean>; onClose: () => void }) {
  const [edit, setEdit] = useState(initial);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<Layout>(`/api/protocols/templates/${initial.template_id}/form?sheet=${encodeURIComponent(initial.sheet)}`)
      .then(setLayout).catch((e) => setError(errorText(e)));
  }, [initial.template_id, initial.sheet]);
  const set = (cell: string, value: string | boolean) => setEdit((e) => ({ ...e, values: { ...e.values, [cell]: value } }));
  const text = (cell: string) => String(edit.values[cell] ?? "");
  const submit = async (e: FormEvent) => { e.preventDefault(); if (await onSave(edit)) onClose(); };

  return (
    <form className="card" onSubmit={(e) => void submit(e)}>
      <h2>{initial.id ? "Protokoll bearbeiten" : "Neues Protokoll"}</h2>
      {error && <p className="error">{error}</p>}
      <div className="fields">
        <label>Bezeichnung (Dateiname)
          <input required maxLength={200} value={edit.title} disabled={!canWrite} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
        </label>
        {layout?.fields.filter((f) => !f.multiline).map((f) => (
          <label key={f.cell}>{f.label}<input maxLength={2000} value={text(f.cell)} disabled={!canWrite} onChange={(e) => set(f.cell, e.target.value)} /></label>
        ))}
      </div>
      {!layout && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
      {layout && layout.steps.length > 0 && (
        <ul className="item-list">
          {layout.steps.map((s, i) => (
            <li key={s.done}>
              {s.section && s.section !== layout.steps[i - 1]?.section && <h3>{s.section}</h3>}
              <label className="check">
                <input type="checkbox" checked={edit.values[s.done] === true} disabled={!canWrite} onChange={(e) => set(s.done, e.target.checked)} />
                <span>{s.nr}. {s.text}</span>
              </label>
              {s.remark && <input className="wide" maxLength={2000} aria-label={`Bemerkung zu Schritt ${s.nr}`} placeholder="Bemerkung / Messwert" value={text(s.remark)} disabled={!canWrite} onChange={(e) => set(s.remark!, e.target.value)} />}
            </li>
          ))}
        </ul>
      )}
      {layout?.fields.filter((f) => f.multiline).map((f) => (
        <label key={f.cell}>{f.label}<textarea className="block" rows={4} maxLength={2000} value={text(f.cell)} disabled={!canWrite} onChange={(e) => set(f.cell, e.target.value)} /></label>
      ))}
      {layout && !layout.fields.length && !layout.steps.length && <p className="muted">In diesem Blatt wurde nichts zum Ausfüllen erkannt.</p>}
      <div className="row-buttons">
        {canWrite && <button className="primary" disabled={!layout}>Speichern</button>}
        <button type="button" onClick={onClose}>Schließen</button>
      </div>
    </form>
  );
}

export function ProtocolsPage() {
  const projectId = Number(useParams().id);
  const project = useProjects().find((p) => p.id === projectId);
  const canWrite = !!project?.role && project.role !== "viewer";
  const admin = useAuth().user?.role === "admin";
  const base = `/api/protocols/${projectId}/records`;
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [records, setRecords] = useState<ProtocolRecord[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setTemplates(await api<Template[]>("/api/protocols/templates"));
      setRecords(await api<ProtocolRecord[]>(base));
      setError("");
    } catch (e) { setError(errorText(e)); }
  }, [base]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try { await fn(); await load(); return true; } catch (e) { setError(errorText(e)); void notify(errorText(e)); return false; }
  };
  const forms = (templates ?? []).flatMap((t) => t.sheets.map((s, index) => ({ key: `${t.id}:${index}`, template: t, sheet: s }))).filter((f) => f.sheet.kind === "formular");
  const start = () => {
    const picked = forms.find((f) => f.key === choice);
    if (!picked) return;
    const name = picked.template.sheets.length > 1 ? picked.sheet.name : picked.template.name;
    setEditing({ id: null, template_id: picked.template.id, sheet: picked.sheet.name, title: name, values: {} });
  };
  const save = (e: Editing) => act(() => api(e.id ? `${base}/${e.id}` : base, {
    method: e.id ? "PUT" : "POST", body: { template_id: e.template_id, sheet: e.sheet, title: e.title.trim(), values: e.values },
  }));
  const remove = async (r: ProtocolRecord) => {
    if (await confirmDialog(`Protokoll „${r.title}“ löschen?`, { ok: "Löschen", danger: true })) await act(() => api(`${base}/${r.id}`, { method: "DELETE" }));
  };
  const upload = (files: File[]) => act(async () => {
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      await api("/api/protocols/templates", { method: "POST", form });
    }
  });
  const removeTemplate = async (t: Template) => {
    if (await confirmDialog(`Vorlage „${t.name}“ löschen?`, { ok: "Löschen", danger: true })) await act(() => api(`/api/protocols/templates/${t.id}`, { method: "DELETE" }));
  };

  return (
    <div>
      <h1 className="sr-only">Protokolle</h1>
      {error && <p className="error">{error}</p>}
      {editing ? (
        <Editor key={`${editing.id}-${editing.template_id}-${editing.sheet}`} initial={editing} canWrite={canWrite} onSave={save} onClose={() => setEditing(null)} />
      ) : canWrite && (
        <section className="card">
          <h2>Neues Protokoll</h2>
          {templates && forms.length === 0 ? <p className="muted">Noch keine Vorlage vorhanden.{admin ? " Lade unten eine .xlsx-Datei hoch." : " Ein Administrator kann sie hier hochladen."}</p> : (
            <div className="inline-form">
              <select aria-label="Vorlage" value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="">Vorlage wählen …</option>
                {forms.map((f) => <option key={f.key} value={f.key}>{f.template.name}{f.template.sheets.length > 1 ? ` – ${f.sheet.name}` : ""}</option>)}
              </select>
              <button className="primary" disabled={!choice} onClick={start}>Ausfüllen</button>
            </div>
          )}
        </section>
      )}
      <section className="card">
        <h2>Protokolle</h2>
        {templates === null && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
        {templates && records.length === 0 && <p className="muted">Noch kein Protokoll ausgefüllt.</p>}
        <ul className="item-list">
          {records.map((r) => (
            <li key={r.id}>
              <div className="item-row">
                <div className="item-main">
                  <b>{r.title}</b>
                  <div className="muted small">{r.template} · {r.updated_by}, {deWhen(r.updated_at)}</div>
                </div>
                <div className="item-actions">
                  <button onClick={() => void act(() => download(`${base}/${r.id}/xlsx`, `${r.title}.xlsx`))}>Excel</button>
                  <button onClick={() => { setEditing(r); window.scrollTo({ top: 0 }); }}>{canWrite ? "Bearbeiten" : "Ansehen"}</button>
                  {canWrite && <button className="danger" onClick={() => void remove(r)}>Löschen</button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <details className="card">
        <summary><b>Vorlagen ({templates?.length ?? 0})</b></summary>
        <p className="muted">Excel-Dateien (.xlsx). Erkannt werden Beschriftungen mit freiem Feld daneben, eine Checkliste mit den Spalten
          „Arbeitsschritt“ und „Erledigt“, der Bereich „Bemerkungen“ und Platzhalter wie {"{{name}}"}. Für das Prüfprotokoll
          (Seite „Prüfungen“) eine Zeile mit {"{{kabel}} {{pruefung}} {{ergebnis}} {{geprueft_von}} {{datum}} {{bemerkung}}"} anlegen.</p>
        <ul className="item-list">
          {templates?.map((t) => (
            <li key={t.id}>
              <div className="item-row">
                <div className="item-main"><b>{t.name}</b><div className="muted small">{t.uploaded_by}, {deWhen(t.created_at)}</div></div>
                <div className="item-actions">
                  <button onClick={() => void act(() => download(`/api/protocols/templates/${t.id}/download`, `${t.name}.xlsx`))}>Herunterladen</button>
                  {admin && <button className="danger" onClick={() => void removeTemplate(t)}>Löschen</button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {admin && <FileButton label="Vorlagen hochladen" accept=".xlsx" multiple onFiles={(f) => void upload(f)} />}
      </details>
    </div>
  );
}
