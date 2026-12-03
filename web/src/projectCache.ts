// Die Startseite merkt sich die Projektliste auf dem Gerät; Unterseiten nutzen sie ohne Verbindung.
import { kvGet } from "./db";
import type { ProjectSummary } from "./pages/ProjectsPage";

export const cachedProject = async (id: number): Promise<ProjectSummary | undefined> =>
  (await kvGet<ProjectSummary[]>("projects").catch(() => undefined))?.find((p) => p.id === id);
