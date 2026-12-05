// Prüfliste: Kabel nur über ihre Nummer eintragen und das Ergebnis abhaken.
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, download, errorText } from "../api";
import { Menu } from "../components/Menu";
import { confirmDialog, promptDialog } from "../dialog";
import { deDay, useProjects } from "../planning";

interface CableTest {
  id: number; cable_no: string; kind: string; result: "offen" | "ok" | "fehler"; note: string; tested_by: string; tested_on: string;
  known: boolean; where: string;
}
type Filter = "alle" | CableTest["result"];

const DEFAULT_KIND = "ISO-Prüfung"; // wie server/wtserver/models.py

const RESULT: Record<CableTest["result"], string> = { offen: "Offen", ok: "In Ordnung", fehler: "Fehler" };

export function ChecksPage() {
  const projectId = Number(useParams().id);
  const role = useProjects().find((p) => p.id === projectId)?.role ?? "";
  const canWrite = !!role && role !== "viewer";
  const base = `/api/cables/${projectId}/tests`;
  const [rows, setRows] = useState<CableTest[] | null>(null);
  const [numbers, setNumbers] = useState("");
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [filter, setFilter] = useState<Filter>("alle");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setRows(await api<CableTest[]>(base)); setError(""); } catch (e) { setError(errorText(e)); }
  }, [base]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await load(); } catch (e) { setError(errorText(e)); }
  };
  // Vorlagen mit einer {{kabel}}-Zeile eignen sich für das Prüfprotokoll
  const [templates, setTemplates] = useState<{ id: number; name: string; sheets: { kind: string }[] }[]>([]);
  useEffect(() => void api<typeof templates>("/api/protocols/templates")
    .then((list) => setTemplates(list.filter((t) => t.sheets.some((s) => s.kind === "liste")))).catch(() => undefined), []);
  const protocol = (query: string, extension: string) => act(() => download(`/api/protocols/${projectId}/tests-export?${query}`, `Pruefprotokoll.${extension}`));

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!numbers.trim()) return;
    void act(async () => {
      const r = await api<{ added: number; already: string[]; unknown: string[] }>(base, { method: "POST", body: { numbers, kind } });
      setNumbers("");
      setMessage([
        `${r.added} eingetragen.`,
        r.already.length ? `Schon in der Liste: ${r.already.join(", ")}.` : "",
        r.unknown.length ? `In keiner Kabelliste gefunden: ${r.unknown.join(", ")}.` : "",
      ].filter(Boolean).join(" "));
    });
  };
  const patch = (t: CableTest, body: object) => act(() => api(`${base}/${t.id}`, { method: "PATCH", body }));
  const note = async (t: CableTest) => {
    const text = await promptDialog(`Bemerkung zu ${t.cable_no} (${t.kind})`, t.note);
    if (text !== null) await patch(t, { note: text });
  };
  const remove = async (t: CableTest) => {
    if (await confirmDialog(`${t.cable_no} (${t.kind}) aus der Prüfliste nehmen?`, { ok: "Entfernen", danger: true })) await act(() => api(`${base}/${t.id}`, { method: "DELETE" }));
  };

  const count = (f: Filter) => (rows ?? []).filter((t) => f === "alle" || t.result === f).length;
  const visible = (rows ?? []).filter((t) => filter === "alle" || t.result === filter);
  const kinds = [...new Set([DEFAULT_KIND, ...(rows ?? []).map((t) => t.kind)])];

  return (
    <div>
      <h1 className="sr-only">Prüfungen</h1>
      {error && <p className="error">{error}</p>}
      {canWrite && (
        <form className="card" onSubmit={add}>
          <h2>Kabel zur Prüfung eintragen</h2>
          <div className="inline-form">
            <label>Prüfung<input required maxLength={60} list="test-kinds" autoComplete="off" value={kind} onChange={(e) => setKind(e.target.value)} /></label>
            <datalist id="test-kinds">{kinds.map((k) => <option key={k} value={k} />)}</datalist>
            <textarea rows={2} aria-label="Kabelnummern" placeholder="Kabelnummer(n) – eine je Zeile oder mit Komma getrennt" value={numbers}
              onChange={(e) => setNumbers(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
            <button className="primary">Eintragen</button>
          </div>
          <p className="muted small">Enter trägt ein, Umschalt + Enter beginnt eine neue Zeile.</p>
          {message && <p className="ok">{message}</p>}
        </form>
      )}
      <section className="card">
        {!!rows?.length && (
          <div className="row-buttons">
            <Menu label="Protokoll ausgeben" align="start">
              {templates.map((t) => <button type="button" key={t.id} className="menu-item" onClick={() => void protocol(`template_id=${t.id}`, "xlsx")}>{t.name}<small>eigene Vorlage (Excel)</small></button>)}
              <button type="button" className="menu-item" onClick={() => void protocol("format=pdf", "pdf")}>PDF<small>einfaches Protokoll</small></button>
              <button type="button" className="menu-item" onClick={() => void protocol("format=xlsx", "xlsx")}>Excel<small>einfaches Protokoll</small></button>
            </Menu>
          </div>
        )}
        <div className="tabs">
          {(["alle", "offen", "ok", "fehler"] as Filter[]).map((f) => (
            <button key={f} type="button" className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>
              {f === "alle" ? "Alle" : RESULT[f]} <span className="chip">{count(f)}</span>
            </button>
          ))}
        </div>
        {rows === null && !error && <p className="muted"><span className="spinner" /> Lade …</p>}
        {rows && visible.length === 0 && <p className="muted">{rows.length ? "Nichts mit diesem Ergebnis." : "Noch keine Kabel eingetragen."}</p>}
        <ul className="item-list">
          {visible.map((t) => (
            <li key={t.id}>
              <div className="item-row">
                <div className="item-main">
                  <b><Link to={`/projects/${projectId}/kabel?no=${encodeURIComponent(t.cable_no)}`}>{t.cable_no}</Link></b>
                  <div className="stat-line">
                    <span className="chip">{t.kind}</span>
                    {t.known ? <span className="chip">{t.where}</span> : <span className="chip warn">nicht in einer Liste</span>}
                    {t.tested_on && <span className="chip">{deDay(t.tested_on)} · {t.tested_by}</span>}
                  </div>
                  {t.note && <div className="muted">{t.note}</div>}
                </div>
                <div className="item-actions">
                  <span className="segmented" role="group" aria-label={`Ergebnis ${t.kind} für ${t.cable_no}`}>
                    {(["offen", "ok", "fehler"] as const).map((r) => (
                      <button key={r} type="button" disabled={!canWrite} aria-pressed={t.result === r} className={t.result === r ? `result-${r}` : ""}
                        onClick={() => void patch(t, { result: r })}>{r === "ok" ? "OK" : RESULT[r]}</button>
                    ))}
                  </span>
                  {canWrite && <><button onClick={() => void note(t)}>Bemerkung</button><button className="danger" onClick={() => void remove(t)}>Entfernen</button></>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
