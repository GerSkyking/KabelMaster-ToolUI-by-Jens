import { FileButton } from "../components/Controls";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { confirmDialog, promptDialog } from "../dialog";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { OfflineError, api, download, errorText, upload } from "../api";
import { cachedProject } from "../projectCache";
import { hasFeature, useEdition } from "../edition";
import { Notes } from "../components/Notes";
import { PROJECTS_CHANGED } from "../components/ProjectBar";
import { ProjectClose } from "../components/ProjectClose";
import { StarButton, useFavorites } from "../components/Favorites";
import { UpdateFromFile } from "../components/UpdateFromFile";
import { datasetBackend, syncDataset } from "../sync";
import { ProjectOverview } from "./ProjectOverview";
import { AddressCard, PlaceBar } from "../components/PlaceBar";
import { DirectoryWarnings, PeopleList } from "../components/PeopleList";
import { usePeople } from "../people";
import { ROLE, type ProjectSummary } from "./ProjectsPage";

interface FileInfo { name: string; size: number; modified: number; imported: boolean }
interface UploadJob { name: string; loaded: number; total: number; state: "wait" | "run" | "done" | "error"; error?: string }
interface Member { user_id: number; username: string; display_name: string; role: string }

const size = (bytes: number) => (bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`);
const stamp = (seconds: number) => new Date(seconds * 1000).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });

/** Spaltenliste der Liste holen und das Aktualisieren-Fenster zeigen */
function ListUpdate({ listId, projectId, onClose }: { listId: number; projectId: number; onClose: () => void }) {
  const [columns, setColumns] = useState<string[] | null>(null);
  useEffect(() => {
    api<{ columns: string[] }>(`/api/datasets/${listId}`).then((d) => setColumns(d.columns)).catch(() => setColumns([]));
  }, [listId]);
  return columns ? <UpdateFromFile datasetId={listId} projectId={projectId} columns={columns} onClose={onClose} /> : <p className="muted">Lade …</p>;
}

export function ProjectPage() {
  const { id, section } = useParams();
  const tab = ["listen", "dateien", "notizen", "einstellungen"].includes(section ?? "") ? section! : "uebersicht";
  const navigate = useNavigate();
  const edition = useEdition();
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState("editor");
  const suggestions = usePeople(id ?? "", memberName);
  const favorites = useFavorites();
  const [busy, setBusy] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [updating, setUpdating] = useState<number | null>(null);
  const [choice, setChoice] = useState<{ file: string; sheets: string[] } | null>(null);
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [dragging, setDragging] = useState(false);
  const [offlineCopy, setOfflineCopy] = useState<ProjectSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await api<ProjectSummary>(`/api/projects/${id}`);
      setProject(loaded);
      setProjectName(loaded.name);
      setProjectDescription(loaded.description);
      setFiles(await api<FileInfo[]>(`/api/projects/${id}/files`));
      setMembers(await api<Member[]>(`/api/projects/${id}/members`));
      setOfflineCopy(null);
    } catch (e) {
      // ohne Verbindung wenigstens die Listen aus der zuletzt geladenen Projektliste anbieten
      const cached = e instanceof OfflineError ? await cachedProject(Number(id)) : undefined;
      if (cached) setOfflineCopy(cached);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  // Notizen bleiben nach dem ersten Öffnen erhalten (verborgen), damit ein ungespeicherter Entwurf beim Reiterwechsel nicht verloren geht
  const [notesOpened, setNotesOpened] = useState(false);
  useEffect(() => {
    if (tab === "notizen") setNotesOpened(true);
    setMessage(""); setError("");
  }, [tab]);

  const run = async (action: () => Promise<unknown>, done = "") => {
    setError("");
    setMessage("");
    try {
      await action();
      if (done) setMessage(done);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const patchJob = (index: number, change: Partial<UploadJob>) =>
    setJobs((list) => list.map((job, i) => (i === index ? { ...job, ...change } : job)));

  const uploadFiles = async (picked: File[]) => {
    if (!picked.length) return;
    setError("");
    setMessage("");
    setJobs(picked.map((f) => ({ name: f.name, loaded: 0, total: f.size, state: "wait" })));
    let ok = 0;
    for (const [index, file] of picked.entries()) {
      patchJob(index, { state: "run" });
      const form = new FormData();
      form.append("file", file);
      try {
        await upload(`/api/projects/${id}/files`, form, (loaded, total) => patchJob(index, { loaded, total }));
        patchJob(index, { state: "done", loaded: file.size });
        ok++;
        setFiles(await api<FileInfo[]>(`/api/projects/${id}/files`)); // Datei erscheint sofort in der Liste
      } catch (e) {
        patchJob(index, { state: "error", error: errorText(e) });
      }
    }
    if (ok) setMessage(ok === 1 ? "Datei hochgeladen." : `${ok} Dateien hochgeladen.`);
  };


  const importFile = (name: string, mode: "first" | "sheet" | "all" = "first", sheet = "") => {
    setBusy(name);
    setChoice(null);
    void run(async () => {
      try {
        const ds = await api<{ id: number }>(`/api/projects/${id}/datasets`, { method: "POST", body: { file: name, mode, sheet } });
        navigate(`/datasets/${ds.id}`);
      } finally {
        setBusy("");
      }
    });
  };

  // Excel-Mappen mit mehreren Blättern: erst fragen, wie importiert werden soll
  const startImport = async (name: string) => {
    if (!/\.(xlsx?|ods)$/i.test(name)) return importFile(name);
    setBusy(name);
    setError("");
    try {
      const { sheets } = await api<{ sheets: string[] }>(`/api/projects/${id}/files/${encodeURIComponent(name)}/sheets`);
      setBusy("");
      if (sheets.length > 1) setChoice({ file: name, sheets });
      else importFile(name);
    } catch (e) {
      setBusy("");
      setError(errorText(e));
    }
  };

  const renameList = async (listId: number, current: string) => {
    const name = (await promptDialog("Neuer Name der Liste", current))?.trim();
    if (!name || name === current) return;
    void run(() => api(`/api/datasets/${listId}`, { method: "PATCH", body: { name } }), "Liste umbenannt.");
  };

  const saveProject = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api(`/api/projects/${id}`, { method: "PATCH", body: { name: projectName, description: projectDescription } }),
      "Projekt gespeichert.").then(() => window.dispatchEvent(new Event(PROJECTS_CHANGED)));
  };

  const deleteProject = async () => {
    if (!project) return;
    const ask = `Projekt „${project.name}“ mit ${project.datasets.length} Liste(n), allen Zeilen, Mitgliedern und Notizen löschen?\n\n` +
      "Das kann nicht rückgängig gemacht werden (eine Sicherung unter Verwaltung → Sicherungen schützt davor). " +
      "Die Dateien im Arbeitsverzeichnis bleiben auf dem Server liegen.";
    if (!(await confirmDialog(ask, { title: "Projekt löschen", ok: "Endgültig löschen", danger: true }))) return;
    setError("");
    try {
      await api(`/api/projects/${id}`, { method: "DELETE" });
      navigate("/");
    } catch (e) {
      setError(errorText(e));
    }
  };

  const addMember = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api(`/api/projects/${id}/members`, { method: "PUT", body: { username: memberName, role: memberRole } });
      setMemberName("");
    });
  };

  if (!project && offlineCopy) return (
    <div>
      <h1>{offlineCopy.name}</h1>
      <p className="warn">Offline - nur die Listen sind verfügbar. Dateien, Notizen und Mitglieder brauchen den Server.</p>
      <section className="card">
        <h2>Listen</h2>
        <ul className="plain">
          {offlineCopy.datasets.map((d) => <li key={d.id}><Link to={`/datasets/${d.id}`}>{d.name}</Link></li>)}
          {!offlineCopy.datasets.length && <li className="muted">Noch keine Liste.</li>}
        </ul>
      </section>
    </div>
  );
  if (section === "mitglieder") return <Navigate to={`/projects/${id}/einstellungen`} replace />; // alte Lesezeichen
  if (!project) return <p className="muted">{error || "Lade …"}</p>;
  const owner = project.role === "owner";
  const editor = owner || project.role === "bauleiter" || project.role === "editor";

  return (
    <div>
      <h1 className="sr-only">{project.name}</h1>
      {tab === "uebersicht" && project.description && <p className="muted">{project.description}</p>}
      {message && <p className="ok">{message}</p>}
      {error && <p className="error">{error}</p>}

      {tab === "uebersicht" && (
        <>
          <PlaceBar projectId={Number(id)} places={project} canEdit={editor} onSaved={() => void load()} />
          <div className="quick-actions">
            {project.datasets.slice(0, 4).map((d) => <Link key={d.id} to={`/datasets/${d.id}`}><b>{d.name}</b><span>Liste öffnen</span></Link>)}
            {hasFeature(edition, "worklog") && <Link to={`/projects/${id}/worklog`}><b>Tagesbericht</b><span>Eintrag schreiben</span></Link>}
            <Link to={`/projects/${id}/${project.datasets.length ? "notizen" : "dateien"}`}><b>{project.datasets.length ? "Notizen" : "Dateien"}</b><span>{project.datasets.length ? "Infos zur Baustelle" : "Excel-Datei hochladen"}</span></Link>
          </div>
          <ProjectOverview projectId={Number(id)} canEdit={editor} />
        </>
      )}

      {tab === "listen" && <section className="card">
        <h2>Listen</h2>
        <ul className="plain item-list">
          {project.datasets.map((d) => (
            <li key={d.id} className="item-row">
              <StarButton kind="dataset" id={d.id} name={d.name} favorites={favorites} />
              <Link className="item-title" to={`/datasets/${d.id}`}>{d.name}</Link>
              <span className="item-actions">
                <button onClick={() => void run(() => syncDataset(datasetBackend(d.id)), `${d.name} für Offline-Nutzung geladen.`)}>Offline bereithalten</button>
                {editor && <button className={updating === d.id ? "active" : ""} aria-pressed={updating === d.id} onClick={() => setUpdating(updating === d.id ? null : d.id)}>Aus Datei aktualisieren</button>}
                {(editor || owner) && (
                  <Menu label={<><Icon name="more" size={20} /><span className="sr-only">Weitere Aktionen für {d.name}</span></>} title="Weitere Aktionen" buttonClassName="icon no-caret">
                    {editor && <button type="button" className="menu-item" onClick={() => void renameList(d.id, d.name)}>Umbenennen …</button>}
                    {owner && <button type="button" className="menu-item danger" onClick={() => void confirmDialog(`Liste „${d.name}“ löschen?`, { ok: "Löschen", danger: true }).then((yes): unknown => yes && run(() => api(`/api/datasets/${d.id}`, { method: "DELETE" })))}>Löschen …</button>}
                  </Menu>
                )}
              </span>
              {updating === d.id && <ListUpdate listId={d.id} projectId={Number(id)} onClose={() => setUpdating(null)} />}
            </li>
          ))}
          {!project.datasets.length && <li className="muted">Noch keine Liste - unter <Link to={`/projects/${id}/dateien`}>Dateien</Link> eine Excel-Datei hochladen und importieren.</li>}
        </ul>
      </section>}

      {tab === "dateien" && <section className="card">
        <h2>Arbeitsverzeichnis (Dateien)</h2>
        <ul className="plain files item-list">
          {files.map((f) => (
            <li key={f.name}>
              <span className="file-name"><b>{f.name}</b> <span className="muted">{size(f.size)} · {stamp(f.modified)}</span></span>
              <span className="actions">
                  <button onClick={() => void download(`/api/projects/${id}/files/${encodeURIComponent(f.name)}`, f.name)}>Download</button>
                  {editor && /\.(xlsx?|ods)$/i.test(f.name) && (
                    <button className="primary" disabled={busy !== ""} onClick={() => void startImport(f.name)}>
                      {busy === f.name ? "Importiere …" : f.imported ? "Nochmals als neue Liste importieren" : "Als Liste importieren"}
                    </button>
                  )}
                  {editor && <button className="danger" onClick={() => void confirmDialog(`Datei „${f.name}“ in den Papierkorb verschieben?`, { ok: "Verschieben", danger: true }).then((yes): unknown => yes && run(() => api(`/api/projects/${id}/files/${encodeURIComponent(f.name)}`, { method: "DELETE" })))}>Löschen</button>}
              </span>
            </li>
          ))}
          {!files.length && <li className="muted">Keine Dateien</li>}
        </ul>
        {choice && (
          <div className="card sheet-choice">
            <b>{choice.file}</b> hat {choice.sheets.length} Blätter. Wie importieren?
            <div className="inline">
              <button className="primary" onClick={() => importFile(choice.file, "all")}>
                Alle Blätter zu einer Liste (Spalte „Blatt“, Export wieder als Mappe)
              </button>
            </div>
            <div className="inline">
              {choice.sheets.map((s) => (
                <button key={s} onClick={() => importFile(choice.file, "sheet", s)}>Nur „{s}“</button>
              ))}
              <button className="link" onClick={() => setChoice(null)}>Abbrechen</button>
            </div>
          </div>
        )}
        {busy && <p className="muted">Import läuft – bei großen Listen kann das einige Sekunden dauern. Bitte nicht schließen.</p>}
        {editor && (
          <div className={`dropzone${dragging ? " over" : ""}`}
               onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
               onDragLeave={() => setDragging(false)}
               onDrop={(e) => { e.preventDefault(); setDragging(false); void uploadFiles(Array.from(e.dataTransfer.files)); }}>
            <div className="dropzone-body">
              <FileButton label="Dateien wählen …" multiple accept=".xlsx,.xls,.ods,.csv,.pdf" onFiles={(f) => void uploadFiles(f)} />
              <span className="muted">oder hierher ziehen · .xlsx, .xls, .ods, .csv, .pdf</span>
            </div>
            {jobs.map((job, i) => {
              const pct = job.total ? Math.round((job.loaded / job.total) * 100) : 0;
              return (
                <div className="job" key={`${job.name}-${i}`}>
                  <span>{job.name}</span>
                  <progress max={100} value={job.state === "done" ? 100 : pct} />
                  <span className={job.state === "error" ? "error" : job.state === "done" ? "ok" : "muted"}>
                    {job.state === "wait" && "wartet"}
                    {job.state === "run" && (pct >= 100 ? "Server speichert …" : `${pct} % (${size(job.loaded)} von ${size(job.total)})`)}
                    {job.state === "done" && "fertig"}
                    {job.state === "error" && job.error}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>}

      {(notesOpened || tab === "notizen") && <div hidden={tab !== "notizen"}><Notes projectId={Number(id)} canEdit={editor} /></div>}

      {tab === "einstellungen" && owner && (
        <section className="card">
          <h2>Projekt-Einstellungen</h2>
          <form onSubmit={saveProject} className="inline-form">
            <label>Name<input className="wide" required maxLength={200} value={projectName} onChange={(e) => setProjectName(e.target.value)} /></label>
            <label>Beschreibung<input className="wide" value={projectDescription} onChange={(e) => setProjectDescription(e.target.value)} /></label>
            <button className="primary">Speichern</button>
          </form>
        </section>
      )}
      {tab === "einstellungen" && <AddressCard projectId={Number(id)} places={project} canEdit={editor} onSaved={() => void load()} />}
      {tab === "einstellungen" && <section className="card">
        <h2>Mitglieder</h2>
        <ul className="plain item-list">
          {members.map((m) => (
            <li key={m.user_id} className="item-row">
              <span className="item-title">{m.display_name || m.username} <span className="chip">{ROLE[m.role] ?? m.role}</span></span>
              {owner && <span className="item-actions"><button className="danger" onClick={() => void confirmDialog(`„${m.display_name}“ aus dem Projekt entfernen?`, { ok: "Entfernen", danger: true }).then((yes): unknown => yes && run(() => api(`/api/projects/${id}/members/${m.user_id}`, { method: "DELETE" })))}>Entfernen</button></span>}
            </li>
          ))}
        </ul>
        {owner && (
          <form onSubmit={addMember} className="inline-form">
            <input className="people-input" aria-label="Benutzername des Mitglieds" placeholder="Name oder Benutzername" list="member-people" autoComplete="off" value={memberName} onChange={(e) => setMemberName(e.target.value)} required />
            <PeopleList id="member-people" people={suggestions.people} by="username" />
            <select aria-label="Rolle im Projekt" value={memberRole} onChange={(e) => setMemberRole(e.target.value)}>
              <option value="viewer">Lesen</option><option value="editor">Bearbeiten</option><option value="bauleiter">Bauleiter</option><option value="owner">Besitzer</option>
            </select>
            <button className="primary">Hinzufügen</button>
          </form>
        )}
        {owner && <DirectoryWarnings warnings={suggestions.warnings} />}
      </section>}
      {tab === "einstellungen" && owner && <ProjectClose project={project} onChanged={() => void load()} />}
      {tab === "einstellungen" && owner && (
        <section className="card danger-zone">
          <h2>Projekt löschen</h2>
          <p className="muted">Entfernt das Projekt mit allen Listen, Notizen und Mitgliedern aus der Datenbank.</p>
          <button className="danger" onClick={() => void deleteProject()}>Projekt löschen …</button>
        </section>
      )}
    </div>
  );
}
