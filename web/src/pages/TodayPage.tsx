// „Heute“: was steht an - Termine, Überfälliges, Mängel, Erwähnungen, fehlende Berichte und der Weg zur Baustelle.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText } from "../api";
import { FavoritesCard } from "../components/Favorites";
import { Missing, MissingList } from "../components/Reminders";
import { RouteLink } from "../components/PlaceBar";
import { deDay, parseDay, today } from "../planning";
import type { ProjectSummary } from "./ProjectsPage";

interface Event { id: number; title: string; start: string; end: string; color: string; project_id: number | null; project: string }
interface Home {
  today: string; events: Event[]; overdue: Event[];
  mentions: { id: number; day: string; project_id: number; project: string; text: string }[];
  defects: { id: number; title: string; due: string; project_id: number; project: string; mine: boolean }[];
  open_defects: number; shop_open: number; missing_reports: Missing[];
}

const schedule = (e: Event) => (e.project_id ? `/projects/${e.project_id}/schedule` : "/schedule");
const span = (e: Event) => (e.start === e.end ? deDay(e.start) : `${deDay(e.start)} – ${deDay(e.end)}`);

function Events({ title, list, late }: { title: string; list: Event[]; late?: boolean }) {
  if (!list.length) return null;
  return (
    <section className="card">
      <h2>{title}</h2>
      <ul className="item-list">
        {list.map((e) => (
          <li key={e.id}>
            <span className={`dot c-${e.color}`} /> <Link to={schedule(e)}><b>{e.title}</b></Link>
            <div className={`small ${late ? "error" : "muted"}`}>{span(e)}{e.project && ` · ${e.project}`}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TodayPage() {
  const navigate = useNavigate();
  const [home, setHome] = useState<Home | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setHome(await api<Home>("/api/home")); setError(""); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => void api<ProjectSummary[]>("/api/projects").then(setProjects).catch(() => undefined), []);

  const places = projects.filter((p) => !p.archived && (p.site_address || p.hotel_address));
  const quiet = home && !home.events.length && !home.overdue.length && !home.mentions.length && !home.defects.length && !home.missing_reports.length;

  return (
    <div>
      <h1>Heute <small className="muted">{parseDay(home?.today ?? today()).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" })}</small></h1>
      {error && <p className="error">{error}</p>}
      {!home && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
      {home && (
        <>
          <div className="stat-line">
            <Link className="chip" to="/shop">{home.shop_open} offen im Einkauf</Link>
            <span className="chip">{home.open_defects} offene Mängel</span>
          </div>
          {quiet && <p className="card pad muted">Nichts Dringendes. Termine der nächsten sieben Tage, Mängel mit Termin und fehlende Berichte erscheinen hier.</p>}
          <div className="cards">
            <FavoritesCard />
            {home.missing_reports.map((m) => (
              <section className="card" key={m.project_id}>
                <h2>Bautagebuch fehlt</h2>
                <p className="muted">{m.project}</p>
                <MissingList item={m} onChanged={() => void load()}
                  onWrite={(day) => navigate(`/projects/${m.project_id}/worklog?${new URLSearchParams({ view: "team", bericht: `neu&${day}` })}`)} />
              </section>
            ))}
            <Events title="Überfällig" list={home.overdue} late />
            <Events title="Nächste 7 Tage" list={home.events} />
            {home.defects.length > 0 && (
              <section className="card">
                <h2>Mängel: deine und bald fällige</h2>
                <ul className="item-list">
                  {home.defects.map((d) => (
                    <li key={d.id}>
                      <Link to={`/projects/${d.project_id}/maengel`}><b>{d.title}</b></Link>
                      <div className="small muted">{d.project}{d.mine && " · für dich"}{d.due && <span className={d.due < home.today ? "error" : ""}> · bis {deDay(d.due)}</span>}</div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {home.mentions.length > 0 && (
              <section className="card">
                <h2>Du wurdest erwähnt</h2>
                <ul className="item-list">
                  {home.mentions.map((m) => (
                    <li key={m.id}>
                      <Link to={`/projects/${m.project_id}/worklog`}>{m.text}</Link>
                      <div className="small muted">{m.project} · {deDay(m.day)}</div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {places.map((p) => (
              <section className="card" key={p.id}>
                <h2><Link to={`/projects/${p.id}`}>{p.name}</Link></h2>
                <div className="place-bar">
                  {p.site_address && <RouteLink label="Zur Baustelle" address={p.site_address} />}
                  {p.hotel_address && <RouteLink label="Zum Hotel" address={p.hotel_address} name={p.hotel_name} />}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
