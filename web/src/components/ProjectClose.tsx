// Projekt-Einstellungen: abschließen / wieder öffnen, alles als ZIP herunterladen, als neues Projekt kopieren.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, download, errorText } from "../api";
import { confirmDialog, promptDialog } from "../dialog";
import { PROJECTS_CHANGED } from "./ProjectBar";

export function ProjectClose({ project, onChanged }: { project: { id: number; name: string; description: string; archived?: boolean }; onChanged: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError("");
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(""); }
  };

  const archive = async () => {
    if (!project.archived && !(await confirmDialog(`„${project.name}“ abschließen? Es verschwindet aus der Projektliste und von „Heute“; nichts wird gelöscht.`, { ok: "Abschließen" }))) return;
    await act("archive", async () => {
      await api(`/api/projects/${project.id}/archive`, { method: "POST", body: { archived: !project.archived } });
      window.dispatchEvent(new Event(PROJECTS_CHANGED));
      onChanged();
    });
  };
  const copy = async () => {
    const name = (await promptDialog("Name des neuen Projekts", `${project.name} (Kopie)`))?.trim();
    if (!name) return;
    await act("copy", async () => {
      const made = await api<{ id: number }>(`/api/projects/${project.id}/copy`, { method: "POST", body: { name, description: project.description } });
      window.dispatchEvent(new Event(PROJECTS_CHANGED));
      navigate(`/projects/${made.id}`);
    });
  };

  return (
    <section className="card">
      <h2>Abschließen und weiterverwenden</h2>
      {error && <p className="error">{error}</p>}
      {project.archived && <p className="warn">Dieses Projekt ist abgeschlossen.</p>}
      <div className="row-buttons">
        <button disabled={!!busy} onClick={() => void act("zip", () => download(`/api/projects/${project.id}/package`, `${project.name}.zip`))}>
          {busy === "zip" ? "Wird gepackt …" : "Alles als ZIP herunterladen"}
        </button>
        <button disabled={!!busy} onClick={() => void archive()}>{project.archived ? "Wieder öffnen" : "Projekt abschließen"}</button>
        <button disabled={!!busy} onClick={() => void copy()}>Als neues Projekt kopieren</button>
      </div>
      <p className="muted small">Die Kopie übernimmt Mitglieder, Rollen und die Stammdaten des Bautagebuchs – keine Listen, Dateien oder Einträge.</p>
    </section>
  );
}
