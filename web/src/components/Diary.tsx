/** Bautagebuch im Projekt (nur Bauleitung): Liste der Berichte, Tagesblatt und Stammdaten. Welche Ansicht offen ist,
 * steht in der Adresse (?bericht=neu | stamm | <Nummer in der Datenbank>), damit „Zurück“ und Neuladen funktionieren.
 * Ungespeicherte Eingaben bleiben auf dem Gerät, bis der Server sie angenommen hat. */
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { OfflineError, api, download, errorText, upload } from "../api";
import { cacheGet, cacheSet } from "../actions";
import { confirmDialog, notify } from "../dialog";
import {
  Config, FUNCTIONS, Form, MAX_PERSONS, Report, ReportSummary, Suggestion, WEATHER, addPersons, addWorklogText,
  formFromReport, fromWorklog, newForm, personName, samePerson, toFormPerson, toPayload, weekLabel, workforce,
} from "../diary";
import { addDays, deDay, deWhen, num, parseDay, qtyText, today } from "../planning";

const EMPTY_CONFIG: Config = { order_no: "", site1: "", site2: "", default_hours: 8, persons: [] };
const weekday = (s: string) => parseDay(s).toLocaleDateString("de-DE", { weekday: "short" });
const OFFLINE = "Keine Verbindung. Deine Eingaben bleiben auf diesem Gerät – später auf „Speichern“ tippen.";

interface Props { projectId: string; owner: boolean }
type Open = (view: string | null, replace?: boolean) => void;

export function Diary({ projectId, owner }: Props) {
  const [params, setParams] = useSearchParams();
  const view = params.get("bericht");
  const open: Open = useCallback((next, replace) => {
    setParams((old) => {
      const p = new URLSearchParams(old);
      if (next) p.set("bericht", next); else p.delete("bericht");
      return p;
    }, { replace });
    window.scrollTo({ top: 0 });
  }, [setParams]);

  if (view === "stamm") return <Settings projectId={projectId} open={open} />;
  if (view) return <Editor key={`${projectId}:${view}`} projectId={projectId} owner={owner} view={view} open={open} />;
  return <ReportList projectId={projectId} open={open} />;
}

// ---- Liste ----

function ReportList({ projectId, open }: { projectId: string; open: Open }) {
  const [reports, setReports] = useState<ReportSummary[] | null>(null);
  const [error, setError] = useState("");
  const [from, setFrom] = useState(() => addDays(today(), -((parseDay(today()).getDay() + 6) % 7)));
  const [to, setTo] = useState(today());
  const [kind, setKind] = useState("pdf");

  useEffect(() => {
    let current = true;
    api<ReportSummary[]>(`/api/diary/${projectId}/reports`)
      .then((list) => { if (current) { setReports(list); setError(""); void cacheSet(`diary:${projectId}`, list); } })
      .catch(async (e) => {
        const cached = await cacheGet<ReportSummary[]>(`diary:${projectId}`);
        if (current) { setReports(cached?.value ?? []); setError(e instanceof OfflineError ? "Offline – zuletzt geladener Stand." : errorText(e)); }
      });
    return () => { current = false; };
  }, [projectId]);

  const get = (path: string, name: string) => void download(path, name).catch((e) => setError(errorText(e)));
  const zip = (e: FormEvent) => {
    e.preventDefault();
    const query = new URLSearchParams({ format: kind, ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}) });
    get(`/api/diary/${projectId}/zip?${query}`, "Bautagebuch.zip");
  };

  const weeks = new Map<string, ReportSummary[]>();
  for (const r of reports ?? []) weeks.set(weekLabel(r.day), [...(weeks.get(weekLabel(r.day)) ?? []), r]);

  return (
    <section className="card no-print">
      <div className="card-head">
        <h2>Berichte {!!reports?.length && <small className="muted">({reports.length})</small>}</h2>
        <span className="card-head-actions">
          <button type="button" onClick={() => open("stamm")}>Stammdaten</button>
          <button type="button" className="primary" onClick={() => open("neu")}>Neuer Bericht</button>
        </span>
      </div>
      {error && <p className="warn">{error}</p>}
      {reports === null && <p className="muted"><span className="spinner" /> Lade …</p>}
      {reports?.length === 0 && !error && <p className="muted">Noch kein Bericht. Trage zuerst unter <i>Stammdaten</i> Auftrag, Baustelle und Personen ein, dann <i>Neuer Bericht</i>.</p>}
      {[...weeks.entries()].map(([week, list]) => (
        <div key={week} className="log-day">
          <h3>{week}</h3>
          <ul className="plain">
            {list.map((r) => (
              <li key={r.id} className="log-entry diary-row">
                <button type="button" className="diary-open" onClick={() => open(String(r.id))}>
                  <span className="log-meta">
                    <b>Nr. {r.number} · {weekday(r.day)} {deDay(r.day)}</b>
                    <span className="chip">{r.persons} Pers. · {qtyText(r.hours)} Std.</span>
                    {!!r.photos && <span className="chip">{r.photos} {r.photos === 1 ? "Foto" : "Fotos"}</span>}
                    {r.closed && <span className="chip ok">abgeschlossen</span>}
                  </span>
                  <span className="diary-preview">{r.preview || "ohne Beschreibung"}</span>
                </button>
                <span className="diary-files">
                  <button type="button" onClick={() => get(`/api/diary/${projectId}/reports/${r.id}/file?format=pdf`, `Bautagebuch_Nr.${r.number}.pdf`)}>PDF</button>
                  <button type="button" onClick={() => get(`/api/diary/${projectId}/reports/${r.id}/file?format=xlsx`, `Bautagebuch_Nr.${r.number}.xlsx`)}>Excel</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!!reports?.length && (
        <form className="filters diary-zip" onSubmit={zip}>
          <b>Mehrere als ZIP:</b>
          <span className="date-range">
            <label>von <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>bis <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </span>
          <label>als <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="pdf">PDF</option><option value="xlsx">Excel</option><option value="both">PDF und Excel</option>
          </select></label>
          <button>Herunterladen</button>
        </form>
      )}
    </section>
  );
}

// ---- Tagesblatt ----

interface Draft { form: Form; version: number | null }
const draftKey = (projectId: string, view: string) => `diary.draft:${projectId}:${view}`;
function readDraft(key: string): Draft | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null; } catch { return null; }
}
function writeDraft(key: string, draft: Draft | null): void {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft)); else localStorage.removeItem(key);
  } catch { /* Speicher gesperrt oder voll: dann ohne Entwurf */ }
}

function Editor({ projectId, owner, view, open }: Props & { view: string; open: Open }) {
  const base = `/api/diary/${projectId}`;
  const key = draftKey(projectId, view);
  const [report, setReport] = useState<Report | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [config, setConfig] = useState<Config>(EMPTY_CONFIG);
  const [hint, setHint] = useState<Suggestion | null>(null);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [other, setOther] = useState("");
  const [caption, setCaption] = useState("");
  const saved = useRef(""); // zuletzt vom Server bestätigter Stand, zum Erkennen ungespeicherter Änderungen
  const version = useRef<number | null>(null);
  const id = report?.id ?? (view === "neu" ? null : Number(view));
  const closed = !!report?.closed;

  const show = useCallback((r: Report) => {
    const next = formFromReport(r);
    saved.current = JSON.stringify(next);
    version.current = r.version;
    setReport(r);
    setForm(next);
  }, []);

  // Beim Öffnen: Bericht oder Vorbelegung laden; ein liegengebliebener Entwurf hat Vorrang
  const load = useCallback(async () => {
    const draft = readDraft(key);
    const useDraft = (d: Draft) => { version.current = d.version; setForm(d.form); setRestored(true); };
    try {
      if (view === "neu") {
        const s = await api<Suggestion>(`${base}/suggest?day=${draft?.form.day ?? today()}`);
        setHint(s); setConfig(s.config); void cacheSet(`diary.config:${projectId}`, s.config);
        if (draft) useDraft(draft);
        else {
          const next = newForm(s.day, s.number, s.config);
          saved.current = JSON.stringify(next);
          setForm(next);
        }
      } else {
        const r = await api<Report>(`${base}/reports/${view}`);
        show(r);
        if (draft && !r.closed && JSON.stringify(draft.form) !== saved.current) useDraft(draft);
        else writeDraft(key, null);
        setConfig(await api<Config>(`${base}/config`));
      }
    } catch (e) {
      if (!(e instanceof OfflineError)) { setError(errorText(e)); return; }
      const cached = (await cacheGet<Config>(`diary.config:${projectId}`))?.value ?? EMPTY_CONFIG;
      setConfig(cached);
      if (draft) useDraft(draft);
      else if (view === "neu") setForm(newForm(today(), 1, cached));
      setError(draft || view === "neu" ? "Offline – du kannst schreiben; gespeichert wird, wenn wieder Verbindung besteht. Bitte die Bericht-Nr. prüfen." : "Offline – dieser Bericht kann gerade nicht geladen werden.");
    }
  }, [base, key, projectId, show, view]);
  useEffect(() => void load(), [load]);

  // anderer Tag: Tagesberichte und "wie zuletzt" dazu nachladen
  const day = form?.day;
  useEffect(() => {
    if (!day || closed) return;
    let current = true;
    api<Suggestion>(`${base}/suggest?day=${day}`).then((s) => { if (current) setHint(s); }).catch(() => { if (current) setHint(null); });
    return () => { current = false; };
  }, [base, day, closed]);

  const dirty = !!form && JSON.stringify(form) !== saved.current;
  useEffect(() => {
    if (form && !closed) writeDraft(key, dirty ? { form, version: version.current } : null);
  }, [form, closed, dirty, key]);

  if (!form) return (
    <section className="card">
      {error ? <p className="error">{error}</p> : <p className="muted"><span className="spinner" /> Lade …</p>}
      <button type="button" onClick={() => open(null)}>Zurück zur Liste</button>
    </section>
  );

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const fail = (e: unknown) => setError(e instanceof OfflineError ? OFFLINE : errorText(e));

  /** Speichern; liefert den gespeicherten Bericht oder null (Meldung steht dann oben). */
  const save = async (): Promise<Report | null> => {
    const payload = toPayload(form);
    if ("error" in payload) { setError(payload.error); return null; }
    setBusy(true);
    try {
      const r = id === null
        ? await api<Report>(`${base}/reports`, { method: "POST", body: payload })
        : await api<Report>(`${base}/reports/${id}`, { method: "PUT", body: { ...payload, version: version.current } });
      writeDraft(key, null);
      setRestored(false);
      setError(r.stored ? "" : "Gespeichert, aber die Kopie im Projektordner konnte nicht geschrieben werden.");
      show(r);
      return r;
    } catch (e) {
      fail(e);
      return null;
    } finally { setBusy(false); }
  };

  // Aktionen am gespeicherten Stand: erst Änderungen sichern
  const current = async () => (report && !dirty ? report : await save());
  /** Neu angelegte Berichte bekommen ihre eigene Adresse, sobald alles Weitere erledigt ist. */
  const settle = (r: Report) => { if (view === "neu") open(String(r.id), true); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await save();
    if (r) settle(r);
  };

  const file = async (kind: "pdf" | "xlsx") => {
    const r = await current();
    if (!r) return;
    try { await download(`${base}/reports/${r.id}/file?format=${kind}`, `Bautagebuch_Nr.${r.number}.${kind}`); settle(r); } catch (e) { fail(e); }
  };

  const close = async () => {
    const r = await current();
    if (!r) return;
    if (!(await confirmDialog("Bericht abschließen? Danach ist er gesperrt; nur ein Besitzer kann ihn wieder öffnen.", { ok: "Abschließen" }))) { settle(r); return; }
    try { show(await api<Report>(`${base}/reports/${r.id}/close`, { method: "POST" })); settle(r); } catch (e) { fail(e); }
  };

  const reopen = async () => {
    try { show(await api<Report>(`${base}/reports/${id}/reopen`, { method: "POST" })); setError(""); } catch (e) { fail(e); }
  };

  const remove = async () => {
    if (!(await confirmDialog(`Bericht Nr. ${form.number} mit seinen Fotos endgültig löschen?`, { ok: "Löschen", danger: true }))) return;
    try {
      await api(`${base}/reports/${id}`, { method: "DELETE" });
      writeDraft(key, null);
      open(null);
    } catch (e) { fail(e); }
  };

  const addPhotos = async (files: File[]) => {
    if (!files.length) return;
    let r = await current();
    if (!r) return;
    setBusy(true);
    try {
      for (const photo of files) {
        const body = new FormData();
        body.append("file", photo);
        body.append("caption", caption);
        r = await upload<Report>(`${base}/reports/${r.id}/photos`, body);
      }
      setCaption("");
      setError("");
    } catch (e) { fail(e); } finally {
      setBusy(false);
      version.current = r.version;
      setReport(r); // Eingaben, die während des Hochladens gemacht wurden, bleiben stehen
      settle(r);
    }
  };

  const removePhoto = async (photoId: number) => {
    if (!(await confirmDialog("Foto löschen?", { ok: "Löschen", danger: true }))) return;
    try {
      const r = await api<Report>(`${base}/reports/${id}/photos/${photoId}`, { method: "DELETE" });
      version.current = r.version;
      setReport(r); // Eingaben im Formular bleiben stehen
    } catch (e) { fail(e); }
  };

  const discard = () => { writeDraft(key, null); setRestored(false); setError(""); setForm(null); void load(); };

  const free = config.persons.filter((p) => !form.persons.some((o) => samePerson(o, p)));
  const defaultHours = qtyText(config.default_hours);
  const addOther = () => {
    const name = other.trim();
    if (!name) return;
    const [last, first = ""] = name.split(",").map((s) => s.trim());
    set({ persons: addPersons(form.persons, [{ first, last, function: "Leiharbeiter", hours: defaultHours }]) });
    setOther("");
  };
  const full = form.persons.length >= MAX_PERSONS;
  const totals = workforce(form.persons);
  const totalHours = totals.reduce((s, g) => s + g.hours, 0);
  const setPerson = (index: number, patch: Partial<Form["persons"][number]>) =>
    set({ persons: form.persons.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  const extras = form.hindrances || form.defects || form.material || form.foreign_firms;

  return (
    <form className="diary-sheet no-print" onSubmit={(e) => void submit(e)}>
      <div className="card-head">
        <button type="button" onClick={() => open(null)}>← Alle Berichte</button>
        <h2>{id === null ? "Neuer Bericht" : `Bericht Nr. ${report?.number ?? form.number}`}</h2>
      </div>
      {closed && report && (
        <div className="banner diary-closed">
          <span>Abgeschlossen von <b>{report.closed_by}</b> am {deWhen(report.closed_at)}.</span>
          {owner && <button type="button" onClick={() => void reopen()}>Wieder öffnen</button>}
        </div>
      )}
      {restored && !closed && (
        <div className="banner warn diary-closed">
          <span>Nicht gespeicherte Eingaben wiederhergestellt.</span>
          <button type="button" onClick={discard}>Verwerfen</button>
        </div>
      )}
      {id === null && hint?.existing_id && hint.day === form.day && (
        <div className="banner warn diary-closed">
          <span>Für den {deDay(form.day)} gibt es schon einen Bericht.</span>
          <button type="button" onClick={() => open(String(hint.existing_id))}>Öffnen</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      <fieldset className="diary-fields" disabled={closed}>
        <section className="card">
          <div className="inline-form">
            <label>Bericht-Nr. <input className="narrow" inputMode="numeric" required value={form.number} onChange={(e) => set({ number: e.target.value })} /></label>
            <label>Datum <input type="date" required value={form.day} onChange={(e) => set({ day: e.target.value })} /></label>
          </div>
          <details open={!form.order_no && !form.site1}>
            <summary>Auftrag und Baustelle{form.order_no || form.site1 ? `: ${[form.order_no, form.site1].filter(Boolean).join(" · ")}` : ""}</summary>
            <div className="grid2">
              <label>Auftrags-Nr. <input value={form.order_no} maxLength={100} onChange={(e) => set({ order_no: e.target.value })} /></label>
              <label>Baustelle <input value={form.site1} maxLength={200} onChange={(e) => set({ site1: e.target.value })} /></label>
              <label>Baustelle, 2. Zeile <input value={form.site2} maxLength={200} onChange={(e) => set({ site2: e.target.value })} /></label>
            </div>
          </details>
          <div className="filters" role="group" aria-label="Wetter">
            {WEATHER.map(([value, label]) => {
              const on = form.weather.includes(value);
              return <button type="button" key={value} className={on ? "active" : ""} aria-pressed={on} onClick={() => set({ weather: on ? form.weather.filter((w) => w !== value) : [...form.weather, value] })}>{label}</button>;
            })}
            <span className="date-range">
              <label>von <input className="narrow" inputMode="text" placeholder="°C" aria-label="Temperatur von" value={form.temp_from} onChange={(e) => set({ temp_from: e.target.value })} /></label>
              <label>bis <input className="narrow" inputMode="text" placeholder="°C" aria-label="Temperatur bis" value={form.temp_to} onChange={(e) => set({ temp_to: e.target.value })} /></label>
            </span>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Anwesende Personen <small className="muted">({form.persons.length}/{MAX_PERSONS})</small></h3>
            <span className="card-head-actions">
              {hint?.previous && !!hint.previous.persons.length && (
                <button type="button" disabled={full} onClick={() => set({ persons: addPersons(form.persons, hint.previous!.persons.map(toFormPerson)), devices: form.devices || hint.previous!.devices.join("\n") })}>
                  Wie am {deDay(hint.previous.day)}
                </button>
              )}
              {!!hint?.worklog_persons.length && (
                <button type="button" disabled={full} onClick={() => set({ persons: addPersons(form.persons, fromWorklog(hint.worklog_persons, config)) })}>
                  Aus Tagesberichten ({hint.worklog_persons.length})
                </button>
              )}
            </span>
          </div>
          <ul className="plain diary-persons">
            {form.persons.map((p, i) => (
              <li key={`${p.last}|${p.first}`}>
                <span className="diary-name">{personName(p)}</span>
                <select aria-label={`Funktion von ${personName(p)}`} value={p.function} onChange={(e) => setPerson(i, { function: e.target.value })}>
                  {FUNCTIONS.map((fn) => <option key={fn}>{fn}</option>)}
                </select>
                <label>Std. <input inputMode="decimal" value={p.hours} onChange={(e) => setPerson(i, { hours: e.target.value })} /></label>
                <button type="button" className="ghost" aria-label={`${personName(p)} entfernen`} title="Entfernen" onClick={() => set({ persons: form.persons.filter((_, n) => n !== i) })}>✕</button>
              </li>
            ))}
          </ul>
          {!full && !closed && (
            <div className="inline-form">
              {!!free.length && (
                <select aria-label="Person aus der Liste hinzufügen" value="" onChange={(e) => {
                  const p = free[Number(e.target.value)];
                  if (p) set({ persons: addPersons(form.persons, [{ ...p, hours: defaultHours }]) });
                }}>
                  <option value="">+ Person aus der Liste …</option>
                  {free.map((p, i) => <option key={`${p.last}|${p.first}`} value={i}>{personName(p)} ({p.function})</option>)}
                </select>
              )}
              <input aria-label="Andere Person (Nachname)" placeholder="Anderer Name (Leiharbeiter)" maxLength={80} value={other}
                     onChange={(e) => setOther(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOther(); } }} />
              <button type="button" onClick={addOther} disabled={!other.trim()}>Hinzufügen</button>
            </div>
          )}
          {!!totals.length && (
            <p className="diary-totals">
              {totals.map((g) => <span key={g.name} className="chip">{g.count} {g.name} · {qtyText(g.hours)} Std.</span>)}
              <b>Gesamt: {form.persons.length} · {qtyText(totalHours)} Std.</b>
            </p>
          )}
        </section>

        <section className="card diary-texts">
          <div className="card-head">
            <h3>Beschreibung der Tagesleistung</h3>
            {!!hint?.worklog.length && (
              <button type="button" onClick={() => set({ work: addWorklogText(form.work, hint.worklog) })}>Aus Tagesberichten übernehmen ({hint.worklog.length})</button>
            )}
          </div>
          <textarea rows={7} maxLength={8000} aria-label="Beschreibung der Tagesleistung" value={form.work} onChange={(e) => set({ work: e.target.value })} />
          <label>Besondere Vorkommnisse <small className="muted">Störungen, Unfälle, Tagelohn, Zusatzleistungen, Besprechungen</small>
            <textarea rows={3} maxLength={3000} value={form.incidents} onChange={(e) => set({ incidents: e.target.value })} />
          </label>
          <label>Geräteaufbau <small className="muted">je Zeile ein Gerät, höchstens 5</small>
            <textarea rows={2} value={form.devices} onChange={(e) => set({ devices: e.target.value })} />
          </label>
          <details open={!!extras}>
            <summary>Behinderungen, Mängel, Material, Fremdfirmen</summary>
            <label>Behinderungen <textarea rows={2} maxLength={2000} value={form.hindrances} onChange={(e) => set({ hindrances: e.target.value })} /></label>
            <label>Mängel <textarea rows={2} maxLength={2000} value={form.defects} onChange={(e) => set({ defects: e.target.value })} /></label>
            <label>Material <textarea rows={2} maxLength={2000} value={form.material} onChange={(e) => set({ material: e.target.value })} /></label>
            <label>Fremdfirmen <textarea rows={2} maxLength={2000} value={form.foreign_firms} onChange={(e) => set({ foreign_firms: e.target.value })} /></label>
          </details>
        </section>
      </fieldset>

      <section className="card">
        <h3>Fotos {!!report?.photo_list.length && <small className="muted">({report.photo_list.length})</small>}</h3>
        {!!report?.photo_list.length && (
          <ul className="plain diary-photos">
            {report.photo_list.map((p) => (
              <li key={p.id}>
                <a href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.caption || "Baustellenfoto"} loading="lazy" /></a>
                <span>{p.caption}</span>
                {!closed && <button type="button" className="danger" onClick={() => void removePhoto(p.id)}>Löschen</button>}
              </li>
            ))}
          </ul>
        )}
        {!closed && (
          <div className="inline-form">
            <input aria-label="Bildunterschrift" placeholder="Bildunterschrift (optional)" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} />
            <label className="button secondary-button">
              Foto hinzufügen
              <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" multiple disabled={busy}
                     onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void addPhotos(files); }} />
            </label>
          </div>
        )}
        {closed && !report?.photo_list.length && <p className="muted">Keine Fotos.</p>}
      </section>

      {!!report?.excel_cut.length && <p className="warn">In der Excel-Vorlage ist zu wenig Platz für: {report.excel_cut.join(", ")}. Im PDF steht alles.</p>}

      <div className="diary-actions">
        {!closed && <button className="primary" disabled={busy}>{busy ? "Speichere …" : dirty || id === null ? "Speichern" : "Gespeichert"}</button>}
        <button type="button" disabled={busy} onClick={() => void file("pdf")}>PDF</button>
        <button type="button" disabled={busy} onClick={() => void file("xlsx")}>Excel</button>
        {!closed && <button type="button" disabled={busy} onClick={() => void close()}>Abschließen</button>}
        {!closed && id !== null && <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>Löschen</button>}
      </div>
    </form>
  );
}

// ---- Stammdaten ----

interface Template { present: boolean; can_upload: boolean; modified: number | null }

function Settings({ projectId, open }: { projectId: string; open: Open }) {
  const base = `/api/diary/${projectId}`;
  const [config, setConfig] = useState<Config | null>(null);
  const [hours, setHours] = useState("");
  const [template, setTemplate] = useState<Template | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Config>(`${base}/config`).then((c) => { setConfig(c); setHours(qtyText(c.default_hours)); }).catch((e) => setError(errorText(e)));
    api<Template>("/api/diary/template").then(setTemplate).catch(() => setTemplate(null));
  }, [base]);

  if (!config) return (
    <section className="card">
      {error ? <p className="error">{error}</p> : <p className="muted"><span className="spinner" /> Lade …</p>}
      <button type="button" onClick={() => open(null)}>Zurück zur Liste</button>
    </section>
  );

  const set = (patch: Partial<Config>) => setConfig({ ...config, ...patch });
  const setPerson = (index: number, patch: Partial<Config["persons"][number]>) =>
    set({ persons: config.persons.map((p, i) => (i === index ? { ...p, ...patch } : p)) });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const default_hours = num(hours);
    if (!(default_hours >= 0 && default_hours <= 24)) { setError("Standard-Stunden zwischen 0 und 24 angeben."); return; }
    try {
      const stored = await api<Config>(`${base}/config`, { method: "PUT", body: { ...config, default_hours, persons: config.persons.filter((p) => p.last.trim()) } });
      void cacheSet(`diary.config:${projectId}`, stored);
      open(null);
    } catch (err) { setError(errorText(err)); }
  };

  const importNames = async () => {
    try {
      const names = await api<Config["persons"]>(`${base}/template-persons`);
      const added = names.filter((n) => !config.persons.some((p) => samePerson(p, n)));
      set({ persons: [...config.persons, ...added] });
      void notify(added.length ? `${added.length} Namen übernommen – noch speichern.` : "Alle Namen stehen schon in der Liste.");
    } catch (e) { setError(errorText(e)); }
  };

  const uploadTemplate = async (file: File) => {
    const body = new FormData();
    body.append("file", file);
    try {
      setTemplate(await api<Template>("/api/diary/template", { method: "PUT", form: body }));
      setError("");
    } catch (e) { setError(errorText(e)); }
  };

  return (
    <form className="diary-sheet no-print" onSubmit={(e) => void save(e)}>
      <div className="card-head">
        <button type="button" onClick={() => open(null)}>← Alle Berichte</button>
        <h2>Stammdaten</h2>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <section className="card">
        <div className="grid2">
          <label>Auftrags-Nr. <input value={config.order_no} maxLength={100} onChange={(e) => set({ order_no: e.target.value })} /></label>
          <label>Baustelle <input value={config.site1} maxLength={200} onChange={(e) => set({ site1: e.target.value })} /></label>
          <label>Baustelle, 2. Zeile <input value={config.site2} maxLength={200} onChange={(e) => set({ site2: e.target.value })} /></label>
          <label>Standard-Arbeitsstunden <input inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Personenliste <small className="muted">({config.persons.length})</small></h3>
          {template?.present && <button type="button" onClick={() => void importNames()}>Namen aus der Vorlage übernehmen</button>}
        </div>
        <ul className="plain diary-persons config">
          {config.persons.map((p, i) => (
            <li key={i}>
              <input aria-label="Vorname" placeholder="Vorname" maxLength={80} value={p.first} onChange={(e) => setPerson(i, { first: e.target.value })} />
              <input aria-label="Nachname" placeholder="Nachname" maxLength={80} value={p.last} onChange={(e) => setPerson(i, { last: e.target.value })} />
              <select aria-label="Funktion" value={p.function} onChange={(e) => setPerson(i, { function: e.target.value })}>
                {FUNCTIONS.map((fn) => <option key={fn}>{fn}</option>)}
              </select>
              <button type="button" className="ghost" aria-label={`${personName(p) || "Zeile"} entfernen`} title="Entfernen" onClick={() => set({ persons: config.persons.filter((_, n) => n !== i) })}>✕</button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => set({ persons: [...config.persons, { first: "", last: "", function: "Facharbeiter" }] })}>+ Person</button>
      </section>

      <section className="card">
        <h3>Excel-Vorlage <small className="muted">gilt für alle Projekte</small></h3>
        <p className={template?.present ? "ok" : "warn"}>
          {template?.present ? `Vorlage vorhanden, Stand ${deWhen(new Date((template.modified ?? 0) * 1000).toISOString())}.`
            : "Noch keine Vorlage: PDF geht trotzdem, Excel erst nach dem Hochladen."}
        </p>
        {template?.can_upload
          ? <label>Bautagebuch_Vorlage.xlsx hochladen <input type="file" accept=".xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadTemplate(f); }} /></label>
          : <p className="muted">Hochladen kann die Vorlage ein Administrator.</p>}
      </section>

      <div className="diary-actions">
        <button className="primary">Stammdaten speichern</button>
        <button type="button" onClick={() => open(null)}>Abbrechen</button>
      </div>
    </form>
  );
}
