// Mängelliste eines Projekts: erfassen (am besten gleich mit Foto), zuweisen, Termin setzen, Status weiterschalten,
// Erledigung mit Foto nachweisen und als PDF/Excel weitergeben.
import { FormEvent, useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, download, errorText } from "../api";
import { FileButton, RemoveButton } from "../components/Controls";
import { Menu } from "../components/Menu";
import { confirmDialog } from "../dialog";
import { deDay, deWhen, today, useProjects } from "../planning";

export interface Defect {
  id: number; project_id: number; project: string; title: string; description: string; place: string; assignee: string;
  status: "offen" | "arbeit" | "erledigt"; due: string; created_by: string; created_at: string; updated_by: string;
  photos: DefectPhoto[];
}
type Phase = "vorher" | "nachher";
interface DefectPhoto { id: number; phase: Phase; by: string; url: string }
interface Member { username: string; display_name: string }

const STATUS: Record<Defect["status"], string> = { offen: "Offen", arbeit: "In Arbeit", erledigt: "Erledigt" };
const EMPTY = { title: "", description: "", place: "", assignee: "", due: "" };

function DefectForm({ initial, members, busy, submitLabel, onSubmit, onCancel }: {
  initial: typeof EMPTY; members: Member[]; busy: boolean; submitLabel: string;
  onSubmit: (value: typeof EMPTY, files: File[]) => void; onCancel?: () => void;
}) {
  const [f, setF] = useState(initial);
  const [files, setFiles] = useState<File[]>([]);
  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(f, files);
    if (!onCancel) { setF(EMPTY); setFiles([]); }
  };
  return (
    <form onSubmit={submit}>
      <div className="inline-form">
        {!onCancel && <FileButton label={files.length ? `${files.length} Foto(s) gewählt` : "Foto aufnehmen"} accept="image/*" multiple onFiles={(chosen) => setFiles(chosen.slice(0, 6))} />}
        <input className="wide" required maxLength={200} aria-label="Mangel" placeholder="Was ist der Mangel?" value={f.title} onChange={set("title")} />
        <input maxLength={200} aria-label="Ort" placeholder="Ort (Raum, Schrank …)" value={f.place} onChange={set("place")} />
        <select aria-label="Zuständig" value={f.assignee} onChange={set("assignee")}>
          <option value="">Niemand zugewiesen</option>
          {members.map((m) => <option key={m.username} value={m.username}>{m.display_name || m.username}</option>)}
        </select>
        <label>bis <input type="date" value={f.due} onChange={set("due")} /></label>
      </div>
      <div className="inline-form">
        <textarea rows={2} maxLength={4000} aria-label="Beschreibung" placeholder="Beschreibung (optional)" value={f.description} onChange={set("description")} />
        <button className="primary" disabled={busy}>{submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel}>Abbrechen</button>}
      </div>
    </form>
  );
}

export function DefectsPage() {
  const projectId = Number(useParams().id);
  const role = useProjects().find((p) => p.id === projectId)?.role ?? "";
  const canWrite = !!role && role !== "viewer";
  const [rows, setRows] = useState<Defect[] | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setRows(await api<Defect[]>(`/api/defects?project_id=${projectId}`)); setError(""); } catch (e) { setError(errorText(e)); }
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useEffect(() => void api<Member[]>(`/api/projects/${projectId}/members`).then(setMembers).catch(() => undefined), [projectId]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const upload = async (id: number, phase: Phase, files: File[]) => {
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      form.append("phase", phase);
      await api(`/api/defects/${id}/photos`, { method: "POST", form });
    }
  };
  const create = (value: typeof EMPTY, files: File[]) => act(async () => {
    const made = await api<Defect>("/api/defects", { method: "POST", body: { ...value, project_id: projectId } });
    await upload(made.id, "vorher", files);
  });
  const removePhoto = async (d: Defect, photo: DefectPhoto) => {
    if (await confirmDialog("Dieses Foto löschen?", { ok: "Löschen", danger: true })) await act(() => api(`/api/defects/${d.id}/photos/${photo.id}`, { method: "DELETE" }));
  };
  const exportList = (format: "pdf" | "xlsx") => act(() => download(`/api/defects/export?project_id=${projectId}&format=${format}&done=${showDone}`, `Maengel.${format}`));
  const patch = (d: Defect, body: object) => act(() => api(`/api/defects/${d.id}`, { method: "PATCH", body }));
  const remove = async (d: Defect) => {
    if (await confirmDialog(`Mangel „${d.title}“ löschen?`, { ok: "Löschen", danger: true })) await act(() => api(`/api/defects/${d.id}`, { method: "DELETE" }));
  };
  const nameOf = (username: string) => members.find((m) => m.username === username)?.display_name || username;
  const open = (rows ?? []).filter((d) => d.status !== "erledigt").length;
  const visible = (rows ?? []).filter((d) => showDone || d.status !== "erledigt");

  return (
    <div>
      <h1 className="sr-only">Mängel</h1>
      {error && <p className="error">{error}</p>}
      {canWrite && (
        <section className="card">
          <h2>Neuer Mangel</h2>
          <DefectForm initial={EMPTY} members={members} busy={busy} submitLabel="Erfassen"
            onSubmit={(v, files) => void create(v, files)} />
        </section>
      )}
      <section className="card">
        <div className="card-head">
          <h2>Mängel <span className="chip">{open} offen</span></h2>
          <label className="check"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Erledigte zeigen</label>
          {visible.length > 0 && (
            <Menu label="Ausgeben">
              <button type="button" className="menu-item" onClick={() => void exportList("pdf")}>PDF mit Fotos<small>{showDone ? "alle Mängel" : "offene Mängel"}</small></button>
              <button type="button" className="menu-item" onClick={() => void exportList("xlsx")}>Excel mit Fotos<small>{showDone ? "alle Mängel" : "offene Mängel"}</small></button>
            </Menu>
          )}
        </div>
        {rows === null && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
        {rows && visible.length === 0 && <p className="muted">Keine {showDone ? "" : "offenen "}Mängel.</p>}
        <ul className="item-list">
          {visible.map((d) => (
            <li key={d.id} className={d.status === "erledigt" ? "done" : ""}>
              {editing === d.id ? (
                <DefectForm initial={d} members={members} busy={busy} submitLabel="Speichern" onCancel={() => setEditing(null)}
                  onSubmit={({ title, description, place, assignee, due }) => { setEditing(null); void patch(d, { title, description, place, assignee, due }); }} />
              ) : (
                <div className="item-row">
                  <div className="item-main">
                    <b>{d.title}</b>
                    <div className="stat-line">
                      {d.place && <span className="chip">{d.place}</span>}
                      {d.assignee && <span className="chip">für {nameOf(d.assignee)}</span>}
                      {d.due && <span className={`chip ${d.status !== "erledigt" && d.due < today() ? "off" : ""}`}>bis {deDay(d.due)}</span>}
                    </div>
                    {d.description && <div className="pre-wrap">{d.description}</div>}
                    <div className="muted small">erfasst von {d.created_by}, {deWhen(d.created_at)}</div>
                    {(canWrite || d.photos.length > 0) && (
                      <details>
                        <summary>Fotos ({d.photos.filter((p) => p.phase === "vorher").length} vorher, {d.photos.filter((p) => p.phase === "nachher").length} nachher)</summary>
                        <div className="defect-photos">
                          {(["vorher", "nachher"] as Phase[]).map((phase) => (
                            <div key={phase}>
                              <h4>{phase === "vorher" ? "Vorher" : "Nachher"}</h4>
                              <ul className="photo-grid">
                                {d.photos.filter((p) => p.phase === phase).map((p) => (
                                  <li key={p.id}>
                                    <a href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={`${d.title}, ${phase}`} loading="lazy" /></a>
                                    <div className="photo-meta">
                                      <span className="muted small">{p.by}</span>
                                      {canWrite && <RemoveButton label="Foto löschen" title="Löschen" onClick={() => void removePhoto(d, p)} />}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                              {canWrite && <FileButton label="Foto hinzufügen" accept="image/*" multiple disabled={busy} onFiles={(files) => void act(() => upload(d.id, phase, files))} />}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                  <div className="item-actions">
                    <select aria-label={`Status von ${d.title}`} value={d.status} disabled={!canWrite || busy} onChange={(e) => void patch(d, { status: e.target.value })}>
                      {Object.entries(STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    {canWrite && <><button onClick={() => setEditing(d.id)}>Bearbeiten</button><button className="danger" onClick={() => void remove(d)}>Löschen</button></>}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
