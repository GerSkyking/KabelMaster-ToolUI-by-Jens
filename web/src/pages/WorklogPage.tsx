import { confirmDialog } from "../dialog";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { OfflineError, api, download, errorText } from "../api";
import { cacheGet, cacheSet, discardAction, enqueueAction, flushActions, listActions, retryAction } from "../actions";
import { useAuth } from "../auth";
import { QueuedAction, onLocalChange } from "../db";
import { Diary } from "../components/Diary";
import { Member, MentionText, insertMention, suggestMembers } from "../components/Mentions";
import { Menu } from "../components/Menu";
import { Icon } from "../components/Icon";
import { PERIOD_LABEL, addDays, deDay, num, parseDay, qtyText, today, useProjects, useStored } from "../planning";

interface Entry {
  id: number; project_id: number; project: string; day: string; text: string; hours: number | null;
  author?: string; mine?: boolean; editable?: boolean; entered_by?: string | null; mentions?: string[];
}
interface Period { period: string; entries: number; hours: number; days: number; edits: number }
type Group = "day" | "week" | "month" | "year";
const GROUPS: [Group, string][] = [["day", "Tag"], ["week", "Woche"], ["month", "Monat"], ["year", "Jahr"]];
const weekday = (s: string) => parseDay(s).toLocaleDateString("de-DE", { weekday: "long" });
const hoursOf = (list: Entry[]) => list.reduce((s, e) => s + (e.hours ?? 0), 0);

/** Schnellauswahl für den Zeitraum: [Beschriftung, von, bis] */
function presets(): [string, string, string][] {
  const now = today();
  const monday = addDays(now, -((parseDay(now).getDay() + 6) % 7));
  return [
    ["Alle", "", ""],
    ["Heute", now, now],
    ["Diese Woche", monday, addDays(monday, 6)],
    ["Letzte Woche", addDays(monday, -7), addDays(monday, -1)],
    ["Dieser Monat", `${now.slice(0, 7)}-01`, now],
  ];
}

/** Stunden aus der Eingabe: null = keine, undefined = ungültig. */
function parseHours(s: string): number | null | undefined {
  if (!s.trim()) return null;
  const h = num(s);
  return h >= 0 && h <= 24 ? h : undefined;
}

/** Ein Eintrag; „Bearbeiten“ klappt die Felder direkt an Ort und Stelle auf (Tag, Stunden, Text). */
function EntryRow({ entry, who, onSave, onRemove }: {
  entry: Entry; who: string;
  onSave: (body: { day: string; text: string; hours: number | null }) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState<{ day: string; hours: string; text: string } | null>(null);
  const [invalid, setInvalid] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const hours = parseHours(draft.hours);
    setInvalid(hours === undefined);
    if (hours === undefined || !draft.text.trim()) return;
    if (await onSave({ day: draft.day, text: draft.text, hours })) setDraft(null);
  };

  if (draft) return (
    <li className="log-entry">
      <form className="log-edit" onSubmit={(e) => void save(e)}>
        <div className="inline-form">
          <label>Tag <input type="date" required max={today()} value={draft.day} onChange={(e) => setDraft({ ...draft, day: e.target.value })} /></label>
          <label>Stunden <input className="narrow" inputMode="decimal" value={draft.hours} onChange={(e) => setDraft({ ...draft, hours: e.target.value })} /></label>
          {invalid && <span className="error">Stunden zwischen 0 und 24.</span>}
        </div>
        <textarea rows={3} required maxLength={5000} aria-label="Tätigkeit" value={draft.text} autoFocus onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
        <div className="form-actions">
          <button type="button" onClick={() => setDraft(null)}>Abbrechen</button>
          <button className="primary">Speichern</button>
        </div>
      </form>
    </li>
  );

  return (
    <li className="log-entry">
      <div className="log-main">
        <div className="log-meta">
          {who && <b>{who}</b>}
          {entry.hours != null && <span className="chip">{qtyText(entry.hours)} Std.</span>}
          {entry.entered_by && <small className="muted">eingetragen von {entry.entered_by}</small>}
        </div>
        <div className="log-text"><MentionText text={entry.text} names={entry.mentions} /></div>
      </div>
      {entry.editable && (
        <Menu label={<><Icon name="more" size={20} /><span className="sr-only">Aktionen für den Eintrag vom {deDay(entry.day)}</span></>} title="Bearbeiten oder löschen" buttonClassName="icon no-caret">
          <button type="button" className="menu-item" onClick={() => { setInvalid(false); setDraft({ day: entry.day, hours: entry.hours == null ? "" : qtyText(entry.hours), text: entry.text }); }}>Bearbeiten</button>
          <button type="button" className="menu-item danger" onClick={onRemove}>Löschen …</button>
        </Menu>
      )}
    </li>
  );
}

/** Tagesbericht: was habe ich im Projekt gemacht? Mit Auswertung; die Bauleitung sieht zusätzlich alle Einträge (Bautagebuch). */
export function WorklogPage() {
  const projects = useProjects();
  const [params, setParams] = useSearchParams();
  const { id: inProject } = useParams(); // innerhalb eines Projekts wählt die Projektleiste
  const scope = inProject ?? "all";
  const project = projects.find((p) => String(p.id) === scope);
  const manager = project?.role === "owner" || project?.role === "bauleiter";
  const team = manager && params.get("view") === "team";
  const sheetOpen = team && !!params.get("bericht"); // Tagesblatt oder Stammdaten: nur das zeigen
  const [group, setGroup] = useStored<Group>("worklog.group", "week");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [person, setPerson] = useState(""); // Bautagebuch: nur eine Person zeigen
  const [error, setError] = useState("");
  const [queued, setQueued] = useState<QueuedAction[]>([]); // offline geschrieben, noch nicht beim Server
  const { user } = useAuth();

  const [day, setDay] = useState(today());
  const [text, setText] = useState("");
  const [hours, setHours] = useState("");
  const [target, setTarget] = useState("");
  const [forUser, setForUser] = useState(""); // leer = für mich
  const [members, setMembers] = useState<Member[]>([]);
  const [mentioned, setMentioned] = useState<Entry[]>([]);
  const targetRole = projects.find((p) => String(p.id) === target)?.role;
  const forOthers = targetRole === "owner" || targetRole === "bauleiter";
  useEffect(() => {
    setForUser(""); setMembers([]);
    if (!target) return;
    let current = true;
    api<Member[]>(`/api/projects/${target}/members`).then((list) => { if (current) setMembers(list); }).catch(() => undefined);
    return () => { current = false; };
  }, [target]);
  useEffect(() => setPerson(""), [team]);

  const filter = useMemo(() => {
    const p = new URLSearchParams();
    if (scope !== "all") p.set("project_id", scope);
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    if (team) p.set("team", "true");
    return p;
  }, [scope, from, to, team]);

  const latest = useRef(0); // nur die Antwort auf die letzte Anfrage zählt (Ansicht kann inzwischen gewechselt sein)
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const [list, sum, toMe] = await Promise.all([
        api<Entry[]>(`/api/worklog?${filter}`),
        team ? Promise.resolve<Period[]>([]) : api<Period[]>(`/api/worklog/summary?${filter}&group=${group}`),
        team ? Promise.resolve<Entry[]>([]) : api<Entry[]>(`/api/worklog/mentions?${filter}`),
      ]);
      if (request !== latest.current) return;
      setEntries(list); setPeriods(sum); setMentioned(toMe); setError("");
      void cacheSet(`worklog:${filter}`, list).catch(() => undefined);
    } catch (e) {
      if (!(e instanceof OfflineError)) { if (request === latest.current) setError(errorText(e)); return; }
      const cached = await cacheGet<Entry[]>(`worklog:${filter}`).catch(() => undefined);
      if (request !== latest.current) return;
      setEntries(cached?.value ?? []); setPeriods([]); setMentioned([]);
      setError("Offline – zuletzt geladener Stand. Neue Einträge werden vorgemerkt.");
    }
  }, [filter, group, team]);
  useEffect(() => void load(), [load]);

  // Warteschlange beobachten; ist etwas übertragen worden, die Liste neu laden
  const waiting = useRef(0);
  useEffect(() => {
    let current = true;
    const read = async () => {
      const mine = (await listActions()).filter((a) => a.type === "worklog_create" && a.status !== "done"
        && a.payload.author_id === user?.id && (scope === "all" || String(a.payload.project_id) === scope));
      if (!current) return;
      if (mine.length < waiting.current) void load();
      waiting.current = mine.length;
      setQueued(mine);
    };
    void read().catch(() => undefined);
    const off = onLocalChange(() => void read().catch(() => undefined));
    return () => { current = false; off(); };
  }, [load, scope, user?.id]);
  useEffect(() => { if (!target && projects.length) setTarget(scope !== "all" ? scope : String(projects[0].id)); }, [projects, scope, target]);
  useEffect(() => { if (scope !== "all") setTarget(scope); }, [scope]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const h = parseHours(hours);
    if (h === undefined) { setError("Stunden zwischen 0 und 24 angeben."); return; }
    const body = { project_id: Number(target), day, text, hours: h, user_id: forUser ? Number(forUser) : null, author_id: user?.id };
    try {
      await api("/api/worklog", { method: "POST", body });
      setText(""); setHours("");
      await load();
    } catch (err) {
      if (!(err instanceof OfflineError)) { setError(errorText(err)); return; }
      try {
        await enqueueAction({ dsKey: "worklog", type: "worklog_create", title: `Tagesbericht ${deDay(day)}: ${text.slice(0, 40)}`, payload: body });
        setText(""); setHours(""); setError("");
      } catch { setError("Keine Verbindung und der Eintrag ließ sich nicht auf dem Gerät ablegen. Bitte den Text kopieren."); }
    }
  };
  const change = async (entry: Entry, body: object) => {
    try { await api(`/api/worklog/${entry.id}`, { method: "PATCH", body }); await load(); return true; } catch (e) { setError(errorText(e)); return false; }
  };
  const remove = async (entry: Entry) => {
    if (!(await confirmDialog("Eintrag löschen?", { ok: "Löschen", danger: true }))) return;
    try { await api(`/api/worklog/${entry.id}`, { method: "DELETE" }); await load(); } catch (e) { setError(errorText(e)); }
  };

  // Bautagebuch: Stunden je Person, ein Klick zeigt nur diese Person
  const people = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const e of entries ?? []) map.set(e.author ?? "?", [...(map.get(e.author ?? "?") ?? []), e]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b, "de"));
  }, [entries]);
  const shown = useMemo(() => (entries ?? []).filter((e) => !team || !person || e.author === person), [entries, team, person]);
  const byDay = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const e of shown) map.set(e.day, [...(map.get(e.day) ?? []), e]);
    return [...map.entries()];
  }, [shown]);
  const totalHours = hoursOf(shown);
  const title = team ? "Bautagebuch" : "Tagesbericht";
  const range = from || to ? `${from ? deDay(from) : "Anfang"} – ${to ? deDay(to) : "heute"}` : "alle Tage";

  return (
    <div className="worklog">
      <h1 className={inProject ? "sr-only" : undefined}>{title}</h1>
      <p className="print-only"><b>{title}{project ? ` – ${project.name}` : ""}</b> · {range}{person ? ` · ${person}` : ""}</p>
      {!inProject && (
        <div className="search-row no-print">
          <label>Projekt
            <select value="all" onChange={(e) => setParams({ project: e.target.value })}>
              <option value="all">Alle Projekte</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
      )}

      {team && inProject && <Diary projectId={inProject} owner={project?.role === "owner"} />}
      {!sheetOpen && (<>
      {team && <h2 className="log-section no-print">Tagesberichte der Mannschaft <small className="muted">Grundlage für die Tagesleistung</small></h2>}

      <form className="card log-form no-print" onSubmit={(e) => void submit(e)}>
        <h2>{team ? "Eintrag für die Mannschaft" : "Was hast du geschafft?"}</h2>
        <div className="inline-form">
          {!inProject && (
            <label>Projekt
              <select value={target} onChange={(e) => setTarget(e.target.value)} required>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label>Tag <input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} required /></label>
          <label>Stunden <input className="narrow" inputMode="decimal" placeholder="z. B. 8" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
          {forOthers && members.length > 0 && (
            <label>Für
              <select value={forUser} onChange={(e) => setForUser(e.target.value)}>
                <option value="">mich</option>
                {members.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name || m.username}</option>)}
              </select>
            </label>
          )}
        </div>
        <textarea rows={3} required maxLength={5000} aria-label="Was wurde gemacht?" placeholder="z. B. Kabel W-120 bis W-180 gezogen, Schrank 3 beschriftet" value={text} onChange={(e) => setText(e.target.value)} />
        {suggestMembers(text, members).length > 0 && (
          <div className="mention-list" role="listbox" aria-label="Wen erwähnen?">
            {suggestMembers(text, members).map((m) => (
              <button type="button" key={m.user_id} onClick={() => setText(insertMention(text, m.username))}>
                @{m.username}{m.display_name && m.display_name !== m.username ? ` · ${m.display_name}` : ""}
              </button>
            ))}
          </div>
        )}
        <div className="form-actions">
          <small className="muted">@Name erwähnt jemanden. Sichtbar für dich und die Bauleitung.</small>
          <button className="primary" disabled={!target}>Eintrag speichern</button>
        </div>
      </form>

      {error && <p className="error">{error}</p>}

      {queued.length > 0 && (
        <section className="card no-print">
          <h2>Noch nicht übertragen <small className="muted">({queued.length})</small></h2>
          <ul className="plain">
            {queued.map((a) => (
              <li key={a.aid} className="log-entry">
                <div className="log-main">
                  <div className="log-meta">
                    <span className="chip">{deDay(String(a.payload.day))}</span>
                    {a.status === "failed" ? <span className="chip off">abgelehnt: {a.error}</span> : <span className="chip warn">wartet auf Verbindung</span>}
                  </div>
                  <div className="log-text">{String(a.payload.text)}</div>
                </div>
                <span className="card-head-actions">
                  <button type="button" onClick={() => void (a.status === "failed" ? retryAction(a.aid!) : Promise.resolve()).then(flushActions)}>Jetzt senden</button>
                  <button type="button" className="danger" onClick={() => void confirmDialog("Diesen noch nicht übertragenen Eintrag verwerfen?", { ok: "Verwerfen", danger: true }).then((ok) => { if (ok) void discardAction(a.aid!); })}>Verwerfen</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>{team ? "Alle Einträge" : "Meine Einträge"} {entries && <small className="muted">({shown.length}{totalHours ? `, ${qtyText(totalHours)} Std.` : ""})</small>}</h2>
          <span className="card-head-actions no-print">
            <button onClick={() => void download(`/api/worklog/export?${filter}`, team ? "bautagebuch.xlsx" : "tagesbericht.xlsx").catch((e) => setError(errorText(e)))}>Excel</button>
            <button onClick={() => window.print()} title="Drucken oder als PDF speichern">Drucken / PDF</button>
          </span>
        </div>
        <div className="filters no-print">
          {presets().map(([label, a, b]) => (
            <button key={label} className={from === a && to === b ? "active" : ""} aria-pressed={from === a && to === b} onClick={() => { setFrom(a); setTo(b); }}>{label}</button>
          ))}
          <span className="date-range">
            <label>von <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>bis <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </span>
        </div>
        {team && people.length > 1 && (
          <div className="filters no-print" aria-label="Nach Person filtern">
            <button className={person ? "" : "active"} onClick={() => setPerson("")}>Alle Personen</button>
            {people.map(([name, list]) => (
              <button key={name} className={person === name ? "active" : ""} onClick={() => setPerson(person === name ? "" : name)}>
                {name}{hoursOf(list) ? ` · ${qtyText(hoursOf(list))} Std.` : ""}
              </button>
            ))}
          </div>
        )}
        {entries === null && <p className="muted"><span className="spinner" /> Lade …</p>}
        {entries?.length === 0 && <p className="muted">{from || to ? "Keine Einträge in diesem Zeitraum." : "Noch keine Einträge. Oben den ersten anlegen."}</p>}
        {byDay.map(([d, list]) => (
          <div key={d} className="log-day">
            <h3>{weekday(d)}, {deDay(d)}{hoursOf(list) ? <small className="muted"> · {qtyText(hoursOf(list))} Std.</small> : null}</h3>
            <ul className="plain">
              {list.map((e) => (
                <EntryRow key={e.id} entry={e} who={team ? e.author ?? "" : inProject ? "" : e.project}
                          onSave={(body) => change(e, body)} onRemove={() => void remove(e)} />
              ))}
            </ul>
          </div>
        ))}
      </section>

      {!team && mentioned.length > 0 && (
        <section className="card no-print">
          <h2>An dich <small className="muted">({mentioned.length})</small></h2>
          <ul className="plain">
            {mentioned.map((e) => (
              <li key={e.id} className="log-entry">
                <div className="log-main">
                  <div className="log-meta"><b>{e.author}</b><span className="chip">{deDay(e.day)}</span>{!inProject && <span className="chip">{e.project}</span>}</div>
                  <div className="log-text"><MentionText text={e.text} names={e.mentions} /></div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!team && (
        <details className="card no-print">
          <summary>Auswertung nach Tag, Woche, Monat, Jahr</summary>
          <p><span className="segmented">
            {GROUPS.map(([id, label]) => <button key={id} className={group === id ? "active" : ""} onClick={() => setGroup(id)}>{label}</button>)}
          </span></p>
          {periods.length === 0 ? <p className="muted">Noch keine Daten im gewählten Zeitraum.</p> : (
            <div className="table-wrap">
              <table className="analysis">
                <thead><tr><th>Zeitraum</th><th>Arbeitstage</th><th>Einträge</th><th>Stunden</th><th>Änderungen in Listen</th></tr></thead>
                <tbody>
                  {periods.map((p) => (
                    <tr key={p.period}><td>{PERIOD_LABEL(p.period)}</td><td>{p.days}</td><td>{p.entries}</td><td>{p.hours ? qtyText(p.hours) : "–"}</td><td>{p.edits || "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      )}
      </>)}
    </div>
  );
}
