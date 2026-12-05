// Sicherungen: erstellen, herunterladen, hochladen, Versionen vergleichen, Projekt wiederherstellen.
import { FileButton } from "../components/Controls";
import { confirmDialog } from "../dialog";
import { useCallback, useEffect, useState } from "react";
import { api, errorText, fetchGet, saveBlob } from "../api";

interface BackupInfo { id: number; filename: string; kind: string; created_by: string; created_at: string; size: number; summary: { projects: number; datasets: number; rows: number; templates: number } }
interface Schedule { enabled: boolean; time: string; keep: number; include_files: boolean }
interface Diff {
  datasets: { project: string; dataset: string; rows_added: number; rows_removed: number; changed_cells: number; columns_added: string[]; columns_removed: string[]; changes: { row: number; field: string; old: unknown; new: unknown }[] }[];
  added_datasets: string[]; removed_datasets: string[]; truncated: boolean; totals: { added: number; removed: number; changed_cells: number };
}

interface Target {
  type: "off" | "folder" | "webdav"; path: string; url: string; username: string; has_password: boolean;
  status: { ok: boolean; at: string; file: string; message: string } | null;
}

/** Zweites Ziel: jede neue Sicherung wird zusätzlich dorthin kopiert. */
function SecondTarget({ target, latest, onSaved }: { target: Target; latest?: number; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState(target);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Target>) => setForm({ ...form, ...patch });
  const save = async (test: boolean) => {
    setError("");
    setBusy(true);
    try {
      await api("/api/admin/backups/target", { method: "PUT", body: {
        type: form.type, path: form.path, url: form.url, username: form.username,
        // leeres Feld: gespeichertes Passwort behalten
        password: password || (target.has_password ? null : ""),
      } });
      setPassword("");
      if (test && latest) await api(`/api/admin/backups/${latest}/target`, { method: "POST" });
      await onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const status = target.status;
  return (
    <>
      <h3>Zweites Ziel</h3>
      <p className="muted">Jede neue Sicherung wird zusätzlich dorthin kopiert, damit sie auch bei einem Ausfall des Servers noch da ist.</p>
      {error && <p className="error">{error}</p>}
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <label className="field">Ziel
          <select value={form.type} onChange={(e) => set({ type: e.target.value as Target["type"] })}>
            <option value="off">keines</option>
            <option value="webdav">Nextcloud / WebDAV</option>
            <option value="folder">Ordner (z. B. NAS)</option>
          </select>
        </label>
        {form.type === "folder" && <label className="field">Ordner<input value={form.path} placeholder="/backup-nas" onChange={(e) => set({ path: e.target.value })} /></label>}
        {form.type === "webdav" && (
          <>
            <label className="field">Adresse<input type="url" value={form.url} placeholder="https://cloud.example.org/remote.php/dav/files/NAME/Sicherungen" onChange={(e) => set({ url: e.target.value })} /></label>
            <label className="field">Benutzer<input value={form.username} autoComplete="off" onChange={(e) => set({ username: e.target.value })} /></label>
            <label className="field">App-Passwort<input type="password" value={password} autoComplete="new-password" placeholder={target.has_password ? "gespeichert" : ""} onChange={(e) => setPassword(e.target.value)} /></label>
          </>
        )}
        <button className="primary" disabled={busy}>Speichern</button>
        {form.type !== "off" && latest !== undefined && <button type="button" disabled={busy} onClick={() => void save(true)}>Speichern und testen</button>}
      </form>
      {form.type === "folder" && <p className="muted">Läuft der Server in Docker, muss der Ordner in <code>docker-compose.yml</code> eingebunden sein (z. B. <code>/mnt/nas:/backup-nas</code>).</p>}
      {status && <p className={status.ok ? "ok" : "error"}>Letzte Übertragung {new Date(status.at).toLocaleString("de-DE")}: {status.message} ({status.file})</p>}
    </>
  );
}

const KIND: Record<string, string> = { manual: "manuell", auto: "automatisch", "pre-restore": "vor Wiederherstellung", upload: "hochgeladen" };
const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} kB`);
const val = (v: unknown) => (v === null || v === undefined || v === "" ? "leer" : String(v));

export function BackupsPanel() {
  const [items, setItems] = useState<BackupInfo[]>([]);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [a, setA] = useState("");
  const [b, setB] = useState("current");
  const [diff, setDiff] = useState<Diff | null>(null);
  const [withFiles, setWithFiles] = useState(false);
  const [choice, setChoice] = useState<{ backup: number; projects: { slug: string; name: string; exists: boolean }[] } | null>(null);
  const [slug, setSlug] = useState("");
  const [target, setTarget] = useState<Target | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ backups: BackupInfo[]; schedule: Schedule; target: Target }>("/api/admin/backups");
      setTarget(r.target);
      setItems(r.backups);
      setSchedule(r.schedule);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (action: () => Promise<unknown>, ok = "") => {
    setError("");
    setMessage("");
    try {
      await action();
      if (ok) setMessage(ok);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const compare = () => run(async () => {
    setDiff(await api<Diff>("/api/admin/backups/compare", { method: "POST", body: { old: Number(a), new: b === "current" ? null : Number(b) } }));
  });
  const choose = (id: number) => run(async () => {
    setSlug("");
    setChoice({ backup: id, projects: await api(`/api/admin/backups/${id}/projects`) });
  });
  const restore = async () => {
    const project = choice?.projects.find((p) => p.slug === slug);
    if (!choice || !project) return;
    const question = project.exists
      ? `Projekt „${project.name}“ aus dieser Sicherung wiederherstellen? Der aktuelle Stand wird vorher automatisch gesichert.`
      : `Das gelöschte Projekt „${project.name}“ aus dieser Sicherung neu anlegen?`;
    if (!(await confirmDialog(question, { ok: "Wiederherstellen" }))) return;
    void run(async () => {
      const r = await api<{ rows: number; created?: boolean }>(`/api/admin/backups/${choice.backup}/restore`, { method: "POST", body: { project: project.slug } });
      setMessage(`${r.created ? "Projekt neu angelegt, " : ""}${r.rows} Zeilen wiederhergestellt.`);
      setChoice(null);
    });
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    void run(() => api("/api/admin/backups/upload", { method: "POST", form }), `${file.name} hochgeladen.`);
  };

  return (
    <section className="card">
      <h2>Sicherungen</h2>
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
      {schedule && (
        <p className="muted">
          Automatisch: {schedule.enabled ? `täglich ab ${schedule.time} Uhr, die letzten ${schedule.keep} werden behalten${schedule.include_files ? ", inkl. Dateien" : ""}` : "ausgeschaltet"}
          {" "}(Einstellung über BACKUP_* in der .env).
        </p>
      )}
      <div className="inline-form">
        <label className="check"><input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />Excel-Dateien mitsichern</label>
        <button className="primary" onClick={() => void run(() => api("/api/admin/backups", { method: "POST", body: { include_files: withFiles } }), "Sicherung erstellt.")}>Jetzt sichern</button>
        <FileButton label="Sicherung hochladen" accept=".zip" onFiles={([f]) => upload(f)} />
      </div>
      <div className="table-wrap tall">
        <table>
          <thead><tr><th>Zeit</th><th>Art</th><th>Von</th><th>Inhalt</th><th>Größe</th><th /></tr></thead>
          <tbody>
            {items.map((x) => (
              <tr key={x.id}>
                <td>{new Date(x.created_at).toLocaleString("de-DE")}</td><td>{KIND[x.kind] ?? x.kind}</td><td>{x.created_by}</td>
                <td>{x.summary.projects} Projekte, {x.summary.datasets} Listen, {x.summary.rows} Zeilen</td><td>{kb(x.size)}</td>
                <td className="actions">
                  <button onClick={() => void run(async () => saveBlob(await fetchGet(`/api/admin/backups/${x.id}/download`, x.filename)))}>Download</button>
                  <button onClick={() => void choose(x.id)}>Wiederherstellen</button>
                  <button title="Nur die Excel-Vorlage des Bautagebuchs zurückholen" onClick={() => void confirmDialog("Excel-Vorlage des Bautagebuchs aus dieser Sicherung zurückholen? Die vorhandene wird ersetzt.", { ok: "Vorlage zurückholen" }).then((yes): unknown => yes && run(() => api(`/api/admin/backups/${x.id}/restore-template`, { method: "POST" }), "Vorlage wiederhergestellt."))}>Vorlage</button>
                  <button className="danger" onClick={() => void confirmDialog("Sicherung löschen?", { ok: "Löschen", danger: true }).then((yes): unknown => yes && run(() => api(`/api/admin/backups/${x.id}`, { method: "DELETE" })))}>Löschen</button>
                </td>
              </tr>
            ))}
            {!items.length && <tr><td className="muted">Noch keine Sicherung.</td></tr>}
          </tbody>
        </table>
      </div>

      {choice && (
        <div className="inline-form">
          <label className="field">Projekt aus der Sicherung vom {new Date(items.find((x) => x.id === choice.backup)?.created_at ?? "").toLocaleString("de-DE")}
            <select value={slug} onChange={(e) => setSlug(e.target.value)}>
              <option value="">Projekt wählen …</option>
              {choice.projects.map((p) => <option key={p.slug} value={p.slug}>{p.name}{p.exists ? "" : " (gelöscht)"}</option>)}
            </select>
          </label>
          <button className="primary" disabled={!slug} onClick={() => void restore()}>Wiederherstellen</button>
          <button onClick={() => setChoice(null)}>Abbrechen</button>
        </div>
      )}

      {target && <SecondTarget target={target} latest={items[0]?.id} onSaved={load} />}

      <h3>Versionen vergleichen</h3>
      <div className="inline-form">
        <select aria-label="Erste Version" value={a} onChange={(e) => setA(e.target.value)}>
          <option value="">Älterer Stand …</option>
          {items.map((x) => <option key={x.id} value={x.id}>{new Date(x.created_at).toLocaleString("de-DE")} ({KIND[x.kind] ?? x.kind})</option>)}
        </select>
        <span>mit</span>
        <select aria-label="Zweite Version" value={b} onChange={(e) => setB(e.target.value)}>
          <option value="current">aktuellem Stand</option>
          {items.map((x) => <option key={x.id} value={x.id}>{new Date(x.created_at).toLocaleString("de-DE")} ({KIND[x.kind] ?? x.kind})</option>)}
        </select>
        <button disabled={!a} onClick={() => void compare()}>Vergleichen</button>
      </div>
      {diff && (
        <div>
          <p><b>{diff.totals.changed_cells}</b> Zellen geändert, <b>{diff.totals.added}</b> Zeilen neu, <b>{diff.totals.removed}</b> Zeilen entfernt.
            {diff.added_datasets.length > 0 && <> Neue Listen: {diff.added_datasets.join(", ")}.</>}
            {diff.removed_datasets.length > 0 && <> Entfernte Listen: {diff.removed_datasets.join(", ")}.</>}</p>
          {diff.datasets.map((d) => (
            <details key={`${d.project}/${d.dataset}`} open>
              <summary>{d.project} / {d.dataset} – {d.changed_cells} Änderungen, +{d.rows_added} / −{d.rows_removed} Zeilen
                {d.columns_added.length > 0 && `, neue Spalten: ${d.columns_added.join(", ")}`}</summary>
              <div className="table-wrap tall">
                <table>
                  <thead><tr><th>Zeile</th><th>Feld</th><th>Vorher</th><th>Nachher</th></tr></thead>
                  <tbody>{d.changes.map((c, i) => <tr key={i}><td>{c.row}</td><td>{c.field}</td><td>{val(c.old)}</td><td>{val(c.new)}</td></tr>)}</tbody>
                </table>
              </div>
            </details>
          ))}
          {diff.truncated && <p className="muted">Anzeige auf 1000 Änderungen begrenzt.</p>}
          {!diff.datasets.length && <p className="muted">Keine Unterschiede.</p>}
        </div>
      )}
    </section>
  );
}
