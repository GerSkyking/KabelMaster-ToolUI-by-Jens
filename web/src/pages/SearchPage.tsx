// Suche über alle eigenen Projekte.
import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorText } from "../api";

interface Hit { kind: string; title: string; text: string; url: string; project: string }

/** Treffer nach Art gruppiert, Reihenfolge wie vom Server geliefert. */
export function byKind(hits: Hit[]): [string, Hit[]][] {
  const map = new Map<string, Hit[]>();
  for (const hit of hits) map.set(hit.kind, [...(map.get(hit.kind) ?? []), hit]);
  return [...map.entries()];
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const query = (params.get("q") ?? "").trim();
  const [text, setText] = useState(query);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => setText(query), [query]);
  useEffect(() => {
    let alive = true;
    setHits(null);
    setError("");
    if (query.length < 2) return;
    api<{ hits: Hit[] }>(`/api/search?q=${encodeURIComponent(query)}`)
      .then((r) => { if (alive) setHits(r.hits); })
      .catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [query]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setParams(text.trim() ? { q: text.trim() } : {});
  };

  return (
    <div className="page-narrow">
      <h1>Suche</h1>
      <form className="search-row" onSubmit={submit} role="search">
        <input type="search" autoFocus aria-label="Suchbegriff" placeholder="Kabelnummer, Raum, Mangel, Notiz …" value={text} onChange={(e) => setText(e.target.value)} minLength={2} maxLength={100} />
        <button className="primary">Suchen</button>
      </form>
      {error && <p className="error">{error}</p>}
      {query.length >= 2 && !hits && !error && <p className="muted"><span className="spinner" /> Suche …</p>}
      {hits?.length === 0 && <p className="muted">Nichts gefunden für „{query}“.</p>}
      {byKind(hits ?? []).map(([kind, list]) => (
        <section className="card" key={kind}>
          <h2>{kind} <span className="chip">{list.length}</span></h2>
          <ul className="item-list">
            {list.map((h, i) => (
              <li key={`${h.url}-${i}`}>
                <Link to={h.url}><b>{h.title}</b></Link>
                {h.text && <div className="small">{h.text}</div>}
                {h.project && <div className="small muted">{h.project}</div>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
