// Angeheftete Projekte und Listen: Stern zum Umschalten, Übersicht auf „Heute“.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { notify } from "../dialog";

export type FavoriteKind = "project" | "dataset";
export interface Favorite { kind: FavoriteKind; id: number; name: string; project: string }

const CHANGED = "uwkm:favorites";

export function useFavorites(): Favorite[] {
  const [list, setList] = useState<Favorite[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void api<Favorite[]>("/api/favorites").then((l) => { if (alive) setList(l); }).catch(() => undefined);
    load();
    window.addEventListener(CHANGED, load);
    return () => { alive = false; window.removeEventListener(CHANGED, load); };
  }, []);
  return list;
}

export function StarButton({ kind, id, name, favorites }: { kind: FavoriteKind; id: number; name: string; favorites: Favorite[] }) {
  const on = favorites.some((f) => f.kind === kind && f.id === id);
  const toggle = async () => {
    try {
      await api(`/api/favorites/${kind}/${id}`, { method: on ? "DELETE" : "PUT" });
      window.dispatchEvent(new Event(CHANGED));
    } catch (e) { void notify(e instanceof Error ? e.message : String(e)); }
  };
  const label = on ? `${name} nicht mehr anheften` : `${name} anheften (erscheint oben auf „Heute“)`;
  return <button type="button" className="star" aria-pressed={on} aria-label={label} title={label} onClick={() => void toggle()}>{on ? "★" : "☆"}</button>;
}

export function FavoritesCard() {
  const favorites = useFavorites();
  if (!favorites.length) return null;
  return (
    <section className="card">
      <h2>Angeheftet</h2>
      <ul className="item-list">
        {favorites.map((f) => (
          <li key={`${f.kind}-${f.id}`}>
            <StarButton kind={f.kind} id={f.id} name={f.name} favorites={favorites} />{" "}
            <Link to={f.kind === "project" ? `/projects/${f.id}` : `/datasets/${f.id}`}><b>{f.name}</b></Link>
            <div className="small muted">{f.kind === "project" ? "Projekt" : `Liste · ${f.project}`}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}
