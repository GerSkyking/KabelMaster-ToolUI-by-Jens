// Trommeln, Ringe und Restenden: was ist wo, wie viel ist noch drauf, wofür wurde abgezogen - und reicht das Material?
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, errorText } from "../api";
import { confirmDialog } from "../dialog";
import { deWhen, num, qtyText, useProjects } from "../planning";
import { RemoveButton } from "../components/Controls";
import { Drum, KIND_LABEL, LOCATION, markText, onSite } from "../drums";

interface Need { section: string; cables: number; needed: number; on_site: number; stored: number; ordered: number; missing: number }
interface Material { rows: Need[]; unmapped: string[] }

/** Restmeter auf der Baustelle je Kabeltyp. */
export function onSiteByType(drums: Drum[]): { type: string; drums: number; rest: number }[] {
  const map = new Map<string, { type: string; drums: number; rest: number }>();
  for (const d of drums.filter(onSite)) {
    const type = d.cable_type || "ohne Angabe";
    const entry = map.get(type) ?? { type, drums: 0, rest: 0 };
    entry.drums += 1;
    entry.rest += Math.max(d.rest, 0);
    map.set(type, entry);
  }
  return [...map.values()].sort((a, b) => a.type.localeCompare(b.type, "de"));
}

function DrumForm({ drum, submitLabel, onSubmit, onCancel }: {
  drum?: Drum; submitLabel: string; onSubmit: (body: object) => Promise<boolean>; onCancel?: () => void;
}) {
  const initial = { kind: drum?.kind ?? "trommel", start_mark: drum ? markText(drum.start_mark) : "", label: drum?.label ?? "", cable_type: drum?.cable_type ?? "", length: drum ? qtyText(drum.length) : "", location: drum?.location ?? "baustelle", note: drum?.note ?? "" };
  const [f, setF] = useState(initial);
  const set = (key: keyof typeof initial) => (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const length = num(f.length);
    const start_mark = f.start_mark.trim() ? num(f.start_mark) : 0;
    if (!(length >= 0) || !(start_mark >= 0)) return;
    if ((await onSubmit({ ...f, length, start_mark })) && !drum) setF({ ...initial, cable_type: f.cable_type, kind: f.kind });
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="inline-form">
      <select aria-label="Art" value={f.kind} onChange={set("kind")}>
        {Object.entries(KIND_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <input required maxLength={100} aria-label="Nummer oder Bezeichnung" placeholder="Nr. / Bezeichnung" value={f.label} onChange={set("label")} />
      <input maxLength={150} aria-label="Kabeltyp" placeholder="Kabeltyp (z. B. NYY 5x2,5)" value={f.cable_type} onChange={set("cable_type")} />
      <input required className="narrow" inputMode="decimal" pattern="[0-9]+([,.][0-9]+)?" aria-label="Gesamtlänge in Metern" placeholder="Meter gesamt" value={f.length} onChange={set("length")} />
      <input className="narrow" inputMode="decimal" pattern="[0-9]+([,.][0-9]+)?" aria-label="Anfangszahl auf dem Kabel (0000 ohne Meterzahlen)" title="Aufgedruckte Meterzahl am Anfang; 0000, wenn das Kabel keine hat" placeholder="Anfangszahl" value={f.start_mark} onChange={set("start_mark")} />
      <select aria-label="Standort" value={f.location} onChange={set("location")}>
        {Object.entries(LOCATION).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <input maxLength={500} aria-label="Notiz" placeholder="Notiz (optional)" value={f.note} onChange={set("note")} />
      <button className="primary">{submitLabel}</button>
      {onCancel && <button type="button" onClick={onCancel}>Abbrechen</button>}
    </form>
  );
}

function PullForm({ onAdd }: { onAdd: (cable_no: string, length: number) => Promise<boolean> }) {
  const [cable, setCable] = useState("");
  const [length, setLength] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const meters = num(length);
    if (!(meters > 0)) return;
    if (await onAdd(cable.trim(), meters)) { setCable(""); setLength(""); }
  };
  return (
    <form className="inline-form" onSubmit={(e) => void submit(e)}>
      <input maxLength={200} aria-label="Kabelnummer" placeholder="Kabelnummer (optional)" value={cable} onChange={(e) => setCable(e.target.value)} />
      <input required className="narrow" inputMode="decimal" pattern="[0-9]+([,.][0-9]+)?" aria-label="Abgezogene Meter" placeholder="Meter" value={length} onChange={(e) => setLength(e.target.value)} />
      <button>Abziehen</button>
    </form>
  );
}

export function DrumsPage() {
  const projectId = Number(useParams().id);
  const role = useProjects().find((p) => p.id === projectId)?.role ?? "";
  const canWrite = !!role && role !== "viewer";
  const base = `/api/cables/${projectId}/drums`;
  const [drums, setDrums] = useState<Drum[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [material, setMaterial] = useState<Material | null>(null);

  const load = useCallback(async () => {
    try {
      setDrums(await api<Drum[]>(base));
      setMaterial(await api<Material>(`/api/cables/${projectId}/material`));
      setError("");
    } catch (e) { setError(errorText(e)); }
  }, [base, projectId]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try { await fn(); await load(); return true; } catch (e) { setError(errorText(e)); return false; }
  };
  const remove = async (d: Drum) => {
    if (await confirmDialog(`${KIND_LABEL[d.kind]} „${d.label}“ mit den Abzügen löschen?`, { ok: "Löschen", danger: true })) await act(() => api(`${base}/${d.id}`, { method: "DELETE" }));
  };
  const summary = onSiteByType(drums ?? []);

  return (
    <div>
      <h1 className="sr-only">Trommeln, Ringe und Restenden</h1>
      {error && <p className="error">{error}</p>}
      {summary.length > 0 && (
        <section className="card">
          <h2>Auf der Baustelle</h2>
          <table className="analysis">
            <thead><tr><th>Kabeltyp</th><th>Anzahl</th><th>Rest</th></tr></thead>
            <tbody>{summary.map((s) => <tr key={s.type}><td>{s.type}</td><td>{s.drums}</td><td>{qtyText(s.rest)} m</td></tr>)}</tbody>
          </table>
        </section>
      )}
      {material && material.rows.length > 0 && (
        <section className="card table-wrap">
          <h2>Materialbedarf der offenen Kabel</h2>
          <table className="analysis">
            <thead><tr><th>Querschnitt</th><th>Kabel offen</th><th>Benötigt</th><th>Baustelle</th><th>Lager</th><th>Bestellt</th><th>Fehlt</th></tr></thead>
            <tbody>
              {material.rows.map((r) => (
                <tr key={r.section}>
                  <td>{r.section}</td><td>{r.cables}</td><td>{qtyText(r.needed)} m</td><td>{qtyText(r.on_site)} m</td><td>{qtyText(r.stored)} m</td><td>{qtyText(r.ordered)} m</td>
                  <td>{r.missing > 0 ? <span className="chip off">{qtyText(r.missing)} m</span>
                    : r.needed > r.on_site + r.stored ? <span className="chip warn">bestellt</span> : <span className="chip ok">reicht</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Nach Soll-Länge, ohne Verschnitt. Gezählt wird Bestand, dessen Kabeltyp den Querschnitt enthält.
            {material.unmapped.length > 0 && ` Nicht berücksichtigt (Spalten im Kabelzug nicht zugeordnet): ${material.unmapped.join(", ")}.`}</p>
        </section>
      )}
      {canWrite && (
        <section className="card">
          <h2>Neuer Bestand</h2>
          <DrumForm submitLabel="Anlegen" onSubmit={(body) => act(() => api(base, { method: "POST", body }))} />
        </section>
      )}
      <section className="card">
        <h2>Trommeln, Ringe, Restenden</h2>
        {drums === null && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
        {drums?.length === 0 && <p className="muted">Noch nichts angelegt.</p>}
        <ul className="item-list">
          {drums?.map((d) => (
            <li key={d.id} className={d.location === "leer" ? "done" : ""}>
              {editing === d.id ? (
                <DrumForm drum={d} submitLabel="Speichern" onCancel={() => setEditing(null)}
                  onSubmit={async (body) => { const ok = await act(() => api(`${base}/${d.id}`, { method: "PUT", body })); if (ok) setEditing(null); return ok; }} />
              ) : (
                <div className="item-row">
                  <div className="item-main">
                    <span className="chip">{KIND_LABEL[d.kind]}</span> <b>{d.label}</b> {d.cable_type && <span>· {d.cable_type}</span>}
                    <div className="stat-line">
                      <span className={`chip ${d.rest < 0 ? "off" : d.rest === 0 ? "warn" : "ok"}`}>Rest {qtyText(d.rest)} m</span>
                      <span className="chip">verbraucht {qtyText(d.used)} von {qtyText(d.length)} m</span>
                      <span className={`chip ${d.location === "bestellt" ? "warn" : ""}`}>{LOCATION[d.location]}</span>
                      <span className="chip">Anfang {markText(d.start_mark)} · aktuell {markText(d.current_mark)}</span>
                    </div>
                    <progress className="drum-level" max={d.length || 1} value={Math.max(d.rest, 0)} aria-label={`Rest auf ${d.label}`} />
                    {d.rest < 0 && <div className="error small">Es wurde mehr abgezogen, als die angegebene Länge hergibt – bitte prüfen.</div>}
                    {d.note && <div className="muted">{d.note}</div>}
                    <div className="small"><Link to={`/projects/${projectId}/kabel?art=trommel&no=${encodeURIComponent(d.label)}`}>Fotos (Trommelnummer, Bestellschein)</Link></div>
                    {canWrite && d.location !== "bestellt" && <PullForm onAdd={(cable_no, length) => act(() => api(`${base}/${d.id}/pulls`, { method: "POST", body: { cable_no, length } }))} />}
                    {d.pulls.length > 0 && (
                      <details>
                        <summary>Abzüge ({d.pulls.length})</summary>
                        <ul className="pull-list">
                          {d.pulls.map((p) => (
                            <li key={p.id}>
                              <span>{qtyText(p.length)} m{p.cable_no && <> für <b>{p.cable_no}</b></>}{p.from_cable && (p.start_mark > 0 || p.end_mark > 0) && <> ({markText(p.start_mark)} – {markText(p.end_mark)})</>} <span className="muted small">· {p.by}, {deWhen(p.at)}</span></span>
                              {canWrite && <RemoveButton label="Abzug zurücknehmen" title="Zurücknehmen" onClick={() => void act(() => api(`${base}/${d.id}/pulls/${p.id}`, { method: "DELETE" }))} />}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                  {canWrite && <div className="item-actions"><button onClick={() => setEditing(d.id)}>Bearbeiten</button><button className="danger" onClick={() => void remove(d)}>Löschen</button></div>}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
