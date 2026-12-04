// Übersetzer: Werte aus einer zweiten Tabelle (Liste oder Datei) über eine Schlüsselspalte (z. B. W-Nummer) eintragen.
import { FileButton, RemoveButton } from "../components/Controls";
import { confirmDialog } from "../dialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OfflineError, api, errorText, fetchFile, saveBlob, upload } from "../api";
import { cacheGet, cacheSet } from "../actions";
import { editRow, getDb } from "../db";
import { LocalList, localProjectLists } from "../localProject";
import { syncDataset } from "../sync";
import { Table, readTableFile } from "../readTable";
import { TranslateError, applyToRows, makePlan, validate } from "../translate";
import { useLocalRows } from "../useLocalRows";
import { xlsxBlob } from "../xlsx";
import { Config, Notice, TemplateBar, useDebounced } from "./common";
import type { ToolProps } from "./types";

interface Sources { project_id: number; datasets: { id: number; name: string }[]; files: string[] }
interface SourceInfo { columns: string[]; total: number; rows: unknown[][]; sheets: string[] }
interface MappingRow { source: string; target: string; mode: "empty" | "overwrite" }
interface Cell { target: string; old: unknown; new: unknown; changed: boolean }
interface SampleRow { row: number; key: unknown; status: "match" | "none" | "empty_key" | "ambiguous"; cells: Cell[] }
interface Preview {
  stats: Record<string, number>; new_columns: string[]; sample: SampleRow[]; unmatched_keys: string[];
}
interface Settings {
  source: string; // "dataset:<id>" | "file:<name>" | ""
  source_sheet: string; // Blatt der Quelldatei, leer = erstes
  sheets: string[] | null; // Blätter der Liste, in die eingetragen wird; null = alle
  key_a: string; key_b: string; ignore_case: boolean; ignore_separators: boolean;
  duplicates: "first" | "last" | "skip"; mappings: MappingRow[];
}

const EMPTY: Settings = { source: "", source_sheet: "", sheets: null, key_a: "", key_b: "", ignore_case: true, ignore_separators: true, duplicates: "first", mappings: [] };
const NEW_COLUMN = "__new__";
const STATUS: Record<SampleRow["status"], string> = {
  match: "Treffer", none: "kein Treffer", empty_key: "Schlüssel leer", ambiguous: "mehrdeutig (übersprungen)",
};
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "–" : String(v));
const norm = (s: string) => s.toLowerCase().replace(/[\s\-_.]+/g, "");

function guessKey(columns: string[]): string {
  return columns.find((c) => /w[\s-]?(nr|nummer)|w-?num/i.test(c)) ?? columns.find((c) => /nummer|\bnr\b/i.test(c)) ?? "";
}

function toRef(source: string, sheet = "") {
  if (source.startsWith("dataset:")) return { kind: "dataset", dataset_id: Number(source.slice(8)) };
  if (source.startsWith("file:")) return { kind: "file", file: source.slice(5), sheet };
  if (source.startsWith("localfile:")) return { kind: "file", file: source.slice(10), sheet }; // nur im Gerät (offline)
  return null;
}

const storageKey = (datasetId: number) => `uwkm:translate:${datasetId}`;

function readSettings(datasetId: number): Settings {
  try {
    const raw = localStorage.getItem(storageKey(datasetId));
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<Settings>) } : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function TranslateTool({ backend, datasetId, name, projectId, columns, settings }: ToolProps) {
  const { rows: ownRows } = useLocalRows(backend);
  // Ohne Verbindung rechnet der Übersetzer im Gerät; Quelle sind dann andere, hier gespeicherte Listen des Projekts
  const [offline, setOffline] = useState(!!backend.local || !navigator.onLine);
  const [localFile, setLocalFile] = useState<{ name: string; table: Table } | null>(null); // ohne Server im Gerät gelesene Datei
  const [cachedFile, setCachedFile] = useState<Table | null>(null); // früher online gewählte Server-Datei aus dem Zwischenspeicher
  const [localLists, setLocalLists] = useState<LocalList[]>([]);
  useEffect(() => {
    const on = () => setOffline(!!backend.local), off = () => setOffline(true);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  useEffect(() => {
    if (offline && projectId) void localProjectLists(projectId).then((l) => setLocalLists(l.filter((x) => x.id !== datasetId)));
  }, [offline, projectId, datasetId]);
  const targetSheets = ((settings?.sheets ?? []) as { name: string }[]).map((s) => s.name);
  const [cfg, setCfg] = useState<Settings>(() => readSettings(datasetId));
  const [sources, setSources] = useState<Sources | null>(null);
  const [info, setInfo] = useState<SourceInfo | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filter, setFilter] = useState<"changes" | "none" | "all">("changes");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [lastBatch, setLastBatch] = useState<string | null>(null);

  const set = (change: Partial<Settings>) => setCfg((c) => ({ ...c, ...change }));
  useEffect(() => {
    try {
      localStorage.setItem(storageKey(datasetId), JSON.stringify(cfg));
    } catch {
      /* Speicher nicht verfügbar - Einstellung gilt nur für diese Sitzung */
    }
  }, [cfg, datasetId]);

  const loadSources = useCallback(async () => {
    if (backend.local) return;
    try {
      setSources(await api<Sources>(`/api/datasets/${datasetId}/translate/sources`));
    } catch (e) {
      if (e instanceof OfflineError) setOffline(true);
      else setError(errorText(e));
    }
  }, [datasetId]);
  useEffect(() => {
    if (offline) setSources({ project_id: projectId ?? 0, datasets: localLists.map((l) => ({ id: l.id, name: l.name })), files: cfg.source.startsWith("file:") ? [cfg.source.slice(5)] : [] });
  }, [offline, localLists, projectId, cfg.source]);
  // Offline: Server-Datei, die früher online gewählt wurde, aus dem Zwischenspeicher holen
  useEffect(() => {
    setCachedFile(null);
    if (!offline || !cfg.source.startsWith("file:")) return;
    void cacheGet<{ columns: string[]; rows: unknown[][]; sheets: string[] }>(`srcfull:${datasetId}:${cfg.source}:${cfg.source_sheet}`).then((c) => {
      if (c) setCachedFile({ columns: c.value.columns, sheets: c.value.sheets ?? [], rows: c.value.rows.map((r) => Object.fromEntries(c.value.columns.map((col, i) => [col, r[i] ?? null]))) });
    });
  }, [offline, cfg.source, cfg.source_sheet, datasetId]);
  useEffect(() => {
    void syncDataset(backend).catch(() => undefined); // lokale Änderungen zuerst zum Server
    void loadSources();
  }, [backend, loadSources]);

  // Quelle gewählt: Spalten und erste Zeilen holen, Schlüssel vorschlagen
  useEffect(() => {
    const ref = toRef(cfg.source, cfg.source_sheet);
    setInfo(null);
    if (!ref) return;
    let alive = true;
    const fromFile = offline && cfg.source.startsWith("localfile:") && localFile ? localFile.table : cachedFile;
    const localSource = fromFile
      ? { columns: fromFile.columns, rows: fromFile.rows.map((r, i) => ({ id: i, data: r })) }
      : offline && ref.kind === "dataset" ? localLists.find((l) => l.id === ref.dataset_id) : undefined;
    if (offline && !localSource) {
      if (ref.kind === "file") setError("Diese Datei wurde noch nie online gewählt – ohne Verbindung ist sie nicht verfügbar. Einmal mit Verbindung auswählen, dann geht sie auch offline.");
      return;
    }
    (localSource
      ? Promise.resolve<SourceInfo>({ columns: localSource.columns, total: localSource.rows.length, sheets: [],
          rows: localSource.rows.slice(0, 12).map((r) => localSource.columns.map((c) => r.data[c] ?? null)) })
      : api<SourceInfo>(`/api/datasets/${datasetId}/translate/source`, { method: "POST", body: ref })
    )
      .then((data) => {
        // Datei-Quelle online gewählt: komplett für den Offline-Betrieb zwischenspeichern (auch .xls)
        if (!offline && ref.kind === "file") {
          void api<{ columns: string[]; rows: unknown[][] }>(`/api/datasets/${datasetId}/translate/source/full`, { method: "POST", body: ref })
            .then((full) => cacheSet(`srcfull:${datasetId}:${cfg.source}:${cfg.source_sheet}`, { ...full, sheets: data.sheets }))
            .catch(() => undefined);
        }
        if (!alive) return;
        setInfo(data);
        setError("");
        setCfg((c) => {
          const keyA = columns.includes(c.key_a) ? c.key_a : guessKey(columns);
          const keyB = data.columns.includes(c.key_b) ? c.key_b
            : data.columns.find((n) => keyA && norm(n) === norm(keyA)) ?? guessKey(data.columns);
          return { ...c, key_a: keyA, key_b: keyB,
            mappings: c.mappings.filter((m) => data.columns.includes(m.source)) };
        });
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [cfg.source, cfg.source_sheet, datasetId, columns.join("\u0001"), offline, localLists, localFile, cachedFile]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !!toRef(cfg.source) && (cfg.sheets === null || cfg.sheets.length > 0) && !!cfg.key_a && !!cfg.key_b
    && cfg.mappings.length > 0 && cfg.mappings.every((m) => m.source && m.target.trim());
  const body = useMemo(() => ({
    source: toRef(cfg.source, cfg.source_sheet), key_a: cfg.key_a, key_b: cfg.key_b, ignore_case: cfg.ignore_case,
    ignore_separators: cfg.ignore_separators, duplicates: cfg.duplicates, mappings: cfg.mappings,
    sheets: targetSheets.length ? cfg.sheets : null,
  }), [cfg]);

  /** Plan im Gerät: Quelle = andere lokale Liste. */
  const localPlan = useCallback(() => {
    const ref = toRef(cfg.source, cfg.source_sheet);
    const fileTable = cfg.source.startsWith("localfile:") ? localFile?.table : cfg.source.startsWith("file:") ? cachedFile : null;
    const src = fileTable
      ? { columns: fileTable.columns, rows: fileTable.rows.map((r, i) => ({ id: i, data: r })) }
      : ref?.kind === "dataset" ? localLists.find((l) => l.id === ref.dataset_id) : undefined;
    if (!src) throw new TranslateError("Ohne Verbindung sind Listen dieses Projekts (auf diesem Gerät gespeichert) oder eine direkt gewählte .xlsx/.ods/.csv-Datei als Quelle möglich.");
    const options = { key_a: cfg.key_a, key_b: cfg.key_b, ignore_case: cfg.ignore_case, ignore_separators: cfg.ignore_separators,
      duplicates: cfg.duplicates, mappings: cfg.mappings.map((m) => ({ ...m, target: m.target.trim() })) };
    validate(options, columns, src.columns);
    const all = ownRows.map((r) => ({ id: r.id, data: r.data }));
    const sheetColumn = String(settings?.sheet_column ?? "Blatt");
    const target = body.sheets && targetSheets.length ? all.filter((r) => body.sheets!.includes(String(r.data[sheetColumn]))) : all;
    return { all, plan: makePlan(target, columns, src.rows.map((r) => r.data), options) };
  }, [cfg, localLists, localFile, cachedFile, ownRows, columns, settings, body, targetSheets.length]);

  const runPreview = useCallback(async () => {
    if (!ready) {
      setPreview(null);
      return;
    }
    if (offline) {
      try {
        const { plan } = localPlan();
        setPreview({ stats: plan.stats, new_columns: plan.new_columns, sample: plan.sample as unknown as SampleRow[], unmatched_keys: plan.unmatched_keys });
        setError("");
      } catch (e) {
        setPreview(null);
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setBusy(true);
    try {
      setPreview(await api<Preview>(`/api/datasets/${datasetId}/translate/preview`, { method: "POST", body }));
      setError("");
    } catch (e) {
      setPreview(null);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, [ready, body, datasetId, offline, localPlan]);
  useDebounced(() => void runPreview(), [JSON.stringify(body), ready]);

  const apply = async () => {
    if (!preview) return;
    const s = preview.stats;
    if (!s.changed_cells) {
      setMessage("Es gibt nichts zu ändern.");
      return;
    }
    const extra = preview.new_columns.length ? `\nNeue Spalte(n): ${preview.new_columns.join(", ")}` : "";
    if (!(await confirmDialog(`${s.changed_cells} Zelle(n) in ${s.changed_rows} Zeile(n) der Liste ändern?${extra}\n\nAlle anderen Spalten bleiben unverändert.`, { ok: "Übernehmen" }))) return;
    setBusy(true);
    setMessage("");
    if (offline) {
      try {
        const { plan } = localPlan();
        const db = await getDb();
        const state = await db.get("datasets", backend.key);
        if (state && plan.new_columns.length) {
          await db.put("datasets", { ...state, columns: [...state.columns, ...plan.new_columns.filter((c) => !state.columns.includes(c))],
            pendingColumns: [...state.pendingColumns, ...plan.new_columns.filter((c) => !state.pendingColumns.includes(c))] });
        }
        for (const [id, patch] of plan.changes) await editRow(backend.key, id, patch);
        setMessage(`${plan.stats.changed_cells} Zelle(n) in ${plan.stats.changed_rows} Zeile(n) eingetragen (ohne Verbindung; wird später übertragen).`);
        setLastBatch(null);
        await runPreview();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      await syncDataset(backend).catch(() => undefined);
      const done = await api<{ batch: string; changed_rows: number; changed_cells: number }>(
        `/api/datasets/${datasetId}/translate/apply`, { method: "POST", body });
      await syncDataset(backend).catch(() => undefined);
      setMessage(`${done.changed_cells} Zelle(n) in ${done.changed_rows} Zeile(n) eingetragen.`);
      setLastBatch(done.batch);
      await runPreview();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const undoLast = async () => {
    if (offline) { setError("Rückgängig machen braucht eine Verbindung zum Server (Verlauf)."); return; }
    if (!lastBatch || !(await confirmDialog("Den letzten Übersetzer-Lauf rückgängig machen? Werte, die danach erneut geändert wurden, bleiben unverändert.", { ok: "Rückgängig machen" }))) return;
    setBusy(true);
    try {
      const r = await api<{ cells: number; skipped: number }>(`/api/datasets/${datasetId}/history/batches/${lastBatch}/undo`, { method: "POST" });
      await syncDataset(backend).catch(() => undefined);
      setLastBatch(null);
      setMessage(`${r.cells} Zelle(n) zurückgesetzt${r.skipped ? `, ${r.skipped} übersprungen (inzwischen geändert)` : ""}.`);
      await runPreview();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const exportExcel = async () => {
    if (offline) {
      try {
        const { all, plan } = localPlan();
        const out = applyToRows(all, columns, plan);
        saveBlob({
          blob: xlsxBlob([{ name, columns: out.columns.map((c) => ({ name: c, width: 120 })), rows: out.rows.map((r) => ({ values: out.columns.map((c) => {
            const v = r[c]; return v === null || v === undefined ? null : typeof v === "number" ? v : String(v);
          }) })) }]),
          filename: `${name}_uebersetzt.xlsx`,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setBusy(true);
    try {
      saveBlob(await fetchFile(`/api/datasets/${datasetId}/translate/export`, body, "uebersetzt.xlsx"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const uploadSource = async (file: File | undefined) => {
    if (!file || !sources) return;
    if (offline) {
      try {
        const table = await readTableFile(file, cfg.source_sheet || undefined);
        setLocalFile({ name: file.name, table });
        set({ source: `localfile:${file.name}`, source_sheet: "", key_b: "" });
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setError("");
    setProgress(0);
    const form = new FormData();
    form.append("file", file);
    try {
      const saved = await upload<{ name: string }>(`/api/projects/${sources.project_id}/files`, form,
        (loaded, total) => setProgress(Math.round((loaded / total) * 100)));
      await loadSources();
      set({ source: `file:${saved.name}` });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProgress(null);
    }
  };

  const setMapping = (index: number, change: Partial<MappingRow>) =>
    set({ mappings: cfg.mappings.map((m, i) => (i === index ? { ...m, ...change } : m)) });
  const addMapping = () => set({ mappings: [...cfg.mappings, { source: "", target: "", mode: "overwrite" }] });
  const mapSameNames = () => {
    if (!info) return;
    const taken = new Set(cfg.mappings.map((m) => m.target));
    const extra = info.columns
      .filter((c) => c !== cfg.key_b && columns.includes(c) && c !== cfg.key_a && !taken.has(c))
      .map((c): MappingRow => ({ source: c, target: c, mode: "overwrite" }));
    set({ mappings: [...cfg.mappings, ...extra] });
  };

  const applyTemplate = (data: Config) =>
    setCfg({ ...EMPTY, ...Object.fromEntries(Object.keys(EMPTY).filter((k) => k in data).map((k) => [k, data[k]])) } as Settings);

  const targets = columns.filter((c) => c !== cfg.key_a);
  const newName = (source: string) => (!source ? "Neue Spalte" : columns.includes(source) ? `${source} (neu)` : source);
  const rows = (preview?.sample ?? []).filter((r) =>
    filter === "all" ? true : filter === "none" ? r.status !== "match" : r.cells.some((c) => c.changed));
  const s = preview?.stats;

  return (
    <div className="tool">
      <Notice error={error} />
      {backend.local && <div className="banner">Datei ohne Projekt: Wähle unten bei „Datei hochladen“ die zweite Tabelle (.xlsx, .ods oder .csv) von deinem Gerät – es wird nichts hochgeladen.</div>}
      {offline && !backend.local && <div className="banner">Ohne Verbindung: Quelle sind die auf diesem Gerät gespeicherten Listen dieses Projekts. Eintragen und Excel funktionieren; die Quelle darf auch eine hier gewählte .xlsx/.csv-Datei sein (unten „Datei hochladen“). Rückgängig braucht Verbindung.</div>}
      <TemplateBar tabId="translate" config={cfg} columns={columns} onApply={applyTemplate} />

      <section className="card">
        <h3>1. Quelle (zweite Tabelle)</h3>
        <div className="inline-form">
          <label>Liste oder Datei
            <select value={cfg.source} onChange={(e) => set({ source: e.target.value, source_sheet: "", key_b: "" })}>
              <option value="">– wählen –</option>
              {!!sources?.datasets.length && <optgroup label="Listen dieses Projekts">
                {sources.datasets.map((d) => <option key={d.id} value={`dataset:${d.id}`}>{d.name}</option>)}
              </optgroup>}
              {localFile && <optgroup label="Datei von diesem Gerät"><option value={`localfile:${localFile.name}`}>{localFile.name}</option></optgroup>}
              {!!sources?.files.length && <optgroup label="Dateien im Arbeitsverzeichnis">
                {sources.files.map((f) => <option key={f} value={`file:${f}`}>{f}</option>)}
              </optgroup>}
            </select>
          </label>
          {!!info?.sheets.length && info.sheets.length > 1 && (
            <label>Blatt der Quelle
              <select value={cfg.source_sheet || info.sheets[0]} onChange={(e) => set({ source_sheet: e.target.value, key_b: "" })}>
                {info.sheets.map((n) => <option key={n}>{n}</option>)}
              </select>
            </label>
          )}
          <div className="field">Datei hochladen (.xlsx, .xls, .ods, .csv)
            <FileButton accept=".xlsx,.xls,.ods,.csv" disabled={progress !== null} onFiles={([f]) => void uploadSource(f)} />
          </div>
          {progress !== null && <span><progress max={100} value={progress} /> {progress} %</span>}
        </div>
        {info && (
          <details open>
            <summary>Vorschau der Quelle – {info.total} Zeile(n), erste {info.rows.length}</summary>
            <div className="table-wrap">
              <table>
                <thead><tr>{info.columns.map((c) => <th key={c} className={c === cfg.key_b ? "keycol" : ""}>{c}</th>)}</tr></thead>
                <tbody>{info.rows.map((r, i) => (
                  <tr key={i}>{r.map((v, j) => <td key={j} className={info.columns[j] === cfg.key_b ? "keycol" : ""}>{show(v)}</td>)}</tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        )}
      </section>

      <section className="card">
        <h3>2. Schlüssel (womit Zeilen zusammengehören)</h3>
        <div className="fields">
          <label>Spalte in dieser Liste
            <select value={cfg.key_a} onChange={(e) => set({ key_a: e.target.value })}>
              <option value="">– wählen –</option>{columns.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>Spalte in der Quelle
            <select value={cfg.key_b} disabled={!info} onChange={(e) => set({ key_b: e.target.value })}>
              <option value="">– wählen –</option>{info?.columns.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>Mehrfach in der Quelle
            <select value={cfg.duplicates} onChange={(e) => set({ duplicates: e.target.value as Settings["duplicates"] })}>
              <option value="first">ersten Treffer nehmen</option><option value="last">letzten Treffer nehmen</option>
              <option value="skip">überspringen</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={cfg.ignore_case} onChange={(e) => set({ ignore_case: e.target.checked })} />Groß-/Kleinschreibung ignorieren</label>
          <label className="check"><input type="checkbox" checked={cfg.ignore_separators} onChange={(e) => set({ ignore_separators: e.target.checked })} />Leerzeichen, „-“, „_“, „.“, „/“ ignorieren (W-001 = W001)</label>
        </div>
      </section>

      {targetSheets.length > 1 && (
        <section className="card">
          <h3>In welche Blätter dieser Liste eintragen?</h3>
          <p className="muted">Diese Liste fasst mehrere Blätter zusammen (Spalte „{String(settings?.sheet_column ?? "Blatt")}“). Zeilen anderer Blätter bleiben unverändert.</p>
          <div className="inline">
            {targetSheets.map((n) => {
              const picked = cfg.sheets === null || cfg.sheets.includes(n);
              return (
                <label className="check" key={n}>
                  <input type="checkbox" checked={picked} onChange={(e) => {
                    const current = cfg.sheets ?? targetSheets;
                    const next = e.target.checked ? [...current, n] : current.filter((x) => x !== n);
                    set({ sheets: next.length === targetSheets.length ? null : next });
                  }} />{n}
                </label>
              );
            })}
          </div>
        </section>
      )}

      <section className="card">
        <h3>3. Was wohin geschrieben wird</h3>
        <p className="muted">Nur die hier zugeordneten Spalten werden verändert. Alle anderen Spalten der Liste bleiben unberührt.</p>
        <div className="table-wrap">
        <table>
          <thead><tr><th>Spalte der Quelle</th><th></th><th>Spalte in dieser Liste</th><th>Wenn dort schon etwas steht</th><th></th></tr></thead>
          <tbody>
            {cfg.mappings.map((m, i) => {
              const isNew = m.target !== "" && !targets.includes(m.target);
              return (
                <tr key={i}>
                  <td>
                    <select aria-label="Spalte aus der Quelle" value={m.source} onChange={(e) => setMapping(i, { source: e.target.value })}>
                      <option value="">– wählen –</option>{info?.columns.filter((c) => c !== cfg.key_b).map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </td>
                  <td>→</td>
                  <td>
                    <span className="inline">
                      <select aria-label="Zielspalte" value={isNew ? NEW_COLUMN : m.target} onChange={(e) => setMapping(i, { target: e.target.value === NEW_COLUMN ? newName(m.source) : e.target.value })}>
                        <option value="">– wählen –</option>
                        {targets.map((c) => <option key={c}>{c}</option>)}
                        <option value={NEW_COLUMN}>+ Neue Spalte …</option>
                      </select>
                      {isNew && <input aria-label="Name der neuen Spalte" placeholder="Name der neuen Spalte" value={m.target} onChange={(e) => setMapping(i, { target: e.target.value })} />}
                    </span>
                  </td>
                  <td>
                    <select aria-label="Wie übernehmen" value={m.mode} onChange={(e) => setMapping(i, { mode: e.target.value as MappingRow["mode"] })}>
                      <option value="overwrite">überschreiben</option><option value="empty">nur leere Zellen füllen</option>
                    </select>
                  </td>
                  <td><RemoveButton label="Zuordnung entfernen" onClick={() => set({ mappings: cfg.mappings.filter((_, j) => j !== i) })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        <div className="inline">
          <button onClick={addMapping} disabled={!info}>Zuordnung hinzufügen</button>
          <button onClick={mapSameNames} disabled={!info} title="Spalten der Quelle, die in der Liste gleich heißen">Gleichnamige Spalten zuordnen</button>
        </div>
      </section>

      <section className="card">
        <h3>4. Ergebnis {busy && <span className="muted">· rechnet …</span>}</h3>
        {!ready && <p className="muted">Quelle, beide Schlüsselspalten und mindestens eine Zuordnung wählen.</p>}
        {s && (
          <>
            <p className="inline">
              <span className="chip">{s.rows} Zeilen in der Liste</span>
              <span className="chip">{s.matched} Treffer</span>
              <span className={`chip${s.unmatched ? " warn" : ""}`}>{s.unmatched} ohne Treffer</span>
              {s.empty_key > 0 && <span className="chip">{s.empty_key} ohne Schlüssel</span>}
              {s.ambiguous > 0 && <span className="chip warn">{s.ambiguous} mehrdeutig</span>}
              {s.duplicate_keys > 0 && <span className="chip">{s.duplicate_keys} Schlüssel mehrfach in der Quelle</span>}
              <b>{s.changed_cells} Zelle(n) in {s.changed_rows} Zeile(n) würden geändert</b>
            </p>
            {!!preview?.new_columns.length && <p>Neue Spalte(n): <b>{preview.new_columns.join(", ")}</b></p>}
            <div className="inline-form">
              <label>Anzeigen
                <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
                  <option value="changes">nur Änderungen</option><option value="none">ohne Treffer</option><option value="all">alle</option>
                </select>
              </label>
              <button className="primary" disabled={busy || !s.changed_cells} onClick={() => void apply()}>Auf die Liste anwenden</button>
              <button disabled={busy} onClick={() => void exportExcel()} title="Die gespeicherte Liste bleibt unverändert">Als Excel herunterladen</button>
            </div>
            {message && <p className="ok">{message} {lastBatch && <button onClick={() => void undoLast()}>Rückgängig</button>}</p>}
            <div className="table-wrap tall">
              <table>
                <thead>
                  <tr><th>Zeile</th><th>Schlüssel</th><th>Status</th>
                    {cfg.mappings.map((m, i) => <th key={i}>{m.target || "?"}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.row}>
                      <td>{r.row}</td><td>{show(r.key)}</td><td className={r.status === "match" ? "" : "warn"}>{STATUS[r.status]}</td>
                      {r.cells.map((c, i) => (
                        <td key={i} className={c.changed ? "changed" : ""}>
                          {c.changed ? <><s className="muted">{show(c.old)}</s> → <b>{show(c.new)}</b></> : show(c.old)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!rows.length && <tr><td className="muted" colSpan={3 + cfg.mappings.length}>Keine Zeilen für diese Ansicht.</td></tr>}
                </tbody>
              </table>
            </div>
            {!!preview?.unmatched_keys.length && (
              <details>
                <summary>Schlüssel der Liste ohne Treffer in der Quelle ({s.unmatched})</summary>
                <p>{preview.unmatched_keys.join(", ")}{s.unmatched > preview.unmatched_keys.length ? " …" : ""}</p>
              </details>
            )}
          </>
        )}
      </section>
    </div>
  );
}
