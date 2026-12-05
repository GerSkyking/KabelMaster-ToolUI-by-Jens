// Projektleiste: bleibt auf allen Seiten eines Projekts stehen (auch Tagesbericht, Bautagebuch, Kalender, Einkauf,
// Whiteboard und in einer geöffneten Liste). Oben der Projektwechsel, darunter die Bereiche - der aktive ist markiert.
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { kvGet } from "../db";
import { hasFeature, useEdition } from "../edition";
import type { ProjectRef } from "../planning";

/** Nach Umbenennen o. Ä. auslösen, damit die Leiste die Projektliste neu lädt. */
export const PROJECTS_CHANGED = "uwkm:projects-changed";

interface Section { key: string; label: string; path: string; feature?: string; roles?: string[] }

const SECTIONS: Section[] = [
  { key: "uebersicht", label: "Übersicht", path: "" },
  { key: "listen", label: "Listen", path: "/listen" },
  { key: "pruefungen", label: "Prüfungen", path: "/pruefungen", feature: "cables" },
  { key: "protokolle", label: "Protokolle", path: "/protokolle", feature: "protocols" },
  { key: "trommeln", label: "Material", path: "/trommeln", feature: "cables" },
  { key: "kabel", label: "Fotos & QR", path: "/kabel", feature: "cables" },
  { key: "maengel", label: "Mängel", path: "/maengel", feature: "defects" },
  { key: "dateien", label: "Dateien", path: "/dateien" },
  { key: "notizen", label: "Notizen", path: "/notizen" },
  { key: "tagesbericht", label: "Tagesbericht", path: "/worklog", feature: "worklog" },
  { key: "bautagebuch", label: "Bautagebuch", path: "/worklog?view=team", feature: "worklog", roles: ["owner", "bauleiter"] },
  { key: "kalender", label: "Kalender", path: "/schedule", feature: "schedule" },
  { key: "einkauf", label: "Einkauf", path: "/shop", feature: "shop" },
  { key: "whiteboard", label: "Whiteboard", path: "/board", feature: "board" },
  { key: "mitglieder", label: "Mitglieder", path: "/mitglieder" },
  { key: "einstellungen", label: "Einstellungen", path: "/einstellungen", roles: ["owner"] },
];

function useProjectList(projectId: number): ProjectRef[] {
  const [list, setList] = useState<ProjectRef[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void api<ProjectRef[]>("/api/projects")
      .catch(async () => (await kvGet<ProjectRef[]>("projects")) ?? []) // ohne Verbindung: zuletzt geladene Liste
      .then((l) => { if (alive) setList(l); })
      .catch(() => undefined);
    load();
    window.addEventListener(PROJECTS_CHANGED, load);
    return () => { alive = false; window.removeEventListener(PROJECTS_CHANGED, load); };
  }, [projectId]);
  return list;
}

export function ProjectBar({ projectId, active }: { projectId: number; active: string }) {
  const projects = useProjectList(projectId);
  const edition = useEdition();
  const navigate = useNavigate();
  const role = projects.find((p) => p.id === projectId)?.role ?? "";
  const sections = SECTIONS.filter((s) => (!s.feature || hasFeature(edition, s.feature)) && (!s.roles || s.roles.includes(role)));
  const nav = useRef<HTMLElement>(null);

  // auf schmalen Bildschirmen den aktiven Reiter in den sichtbaren Bereich schieben
  useEffect(() => {
    const box = nav.current;
    const el = box?.querySelector<HTMLElement>("a.active");
    if (box && el) box.scrollLeft = el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
  }, [active, sections.length]);

  const switchTo = (id: string) => {
    const section = SECTIONS.find((s) => s.key === active);
    navigate(`/projects/${id}${section?.path ?? ""}`);
  };

  return (
    <>
      <div className="project-head">
        <Link to="/">Projekte</Link>
        <span aria-hidden="true">/</span>
        <select aria-label="Projekt wechseln" value={projectId} onChange={(e) => switchTo(e.target.value)}>
          {!projects.some((p) => p.id === projectId) && <option value={projectId}>Projekt</option>}
          {projects.filter((p) => !p.archived || p.id === projectId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <nav className="subnav project-nav" aria-label="Projektbereiche" ref={nav}>
        {sections.map((s) => (
          <Link key={s.key} to={`/projects/${projectId}${s.path}`} className={active === s.key ? "active" : ""}
                aria-current={active === s.key ? "page" : undefined}>{s.label}</Link>
        ))}
      </nav>
    </>
  );
}

/** Aktiver Bereich aus der Adresse: /projects/7/worklog?view=team -> "bautagebuch". */
export function activeSection(pathname: string, search: string): string {
  const part = pathname.split("/")[3] ?? "";
  const path = part ? `/${part}${part === "worklog" && new URLSearchParams(search).get("view") === "team" ? "?view=team" : ""}` : "";
  return SECTIONS.find((s) => s.path === path)?.key ?? "uebersicht";
}

/** Rahmen für /projects/:id/…: Leiste bleibt stehen, darunter nur der gewählte Bereich. */
export function ProjectLayout() {
  const { id } = useParams();
  const { pathname, search } = useLocation();
  return (
    <>
      <ProjectBar projectId={Number(id)} active={activeSection(pathname, search)} />
      {/* key: beim Projektwechsel keine Eingaben/Meldungen des vorigen Projekts mitnehmen */}
      <div className="project-body" key={id}>
        <Suspense fallback={<p className="muted pad">Lade …</p>}><Outlet /></Suspense>
      </div>
    </>
  );
}
