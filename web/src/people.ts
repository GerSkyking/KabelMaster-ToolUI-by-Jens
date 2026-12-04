// Personenvorschläge aus den App-Konten und dem Verzeichnis (LDAP bzw. Authentik).
import { useEffect, useState } from "react";
import { api } from "./api";

export interface DirectoryPerson { username: string; name: string; first: string; last: string; source: string }

export const personLabel = (p: DirectoryPerson) => p.name || p.username;

const clean = (s: string) => s.trim().toLowerCase();

/** Die Person, deren Vorschlag genau im Feld steht (Benutzername oder Anzeigename). */
export function pickedPerson(people: DirectoryPerson[], text: string, by: "username" | "name"): DirectoryPerson | undefined {
  const wanted = clean(text);
  return wanted ? people.find((p) => clean(by === "username" ? p.username : personLabel(p)) === wanted) : undefined;
}

/** Sucht beim Tippen; ohne Verbindung oder Berechtigung gibt es einfach keine Vorschläge. */
export function usePeople(projectId: string | number, text: string): { people: DirectoryPerson[]; warnings: string[] } {
  const [result, setResult] = useState<{ people: DirectoryPerson[]; warnings: string[] }>({ people: [], warnings: [] });
  const query = text.trim().slice(0, 60);

  useEffect(() => {
    if (query.length < 2) { setResult({ people: [], warnings: [] }); return; }
    let alive = true;
    const timer = setTimeout(() => {
      api<{ people: DirectoryPerson[]; warnings: string[] }>(`/api/projects/${projectId}/people?q=${encodeURIComponent(query)}`)
        .then((r) => { if (alive) setResult(r); })
        .catch(() => undefined);
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [projectId, query]);

  return result;
}
