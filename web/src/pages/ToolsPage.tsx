// „Werkzeuge“: alle Reiter ohne Projekt – Datei vom Gerät wählen, sofort arbeiten; nichts wird hochgeladen.
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { saveBlob } from "../api";
import { useAuth } from "../auth";
import { CableView } from "../components/CableView";
import { DatasetState, getDb } from "../db";
import { createLocalList, deleteLocalList, listLocalLists, localListTable } from "../localFiles";
import { Table, readTableFile } from "../readTable";
import { localBackend } from "../sync";
import type { ToolProps } from "../tools/types";
import { xlsxBlob } from "../xlsx";

const pick = <T extends string>(load: () => Promise<Record<T, React.ComponentType<any>>>, name: T) => // eslint-disable-line @typescript-eslint/no-explicit-any
  lazy(async () => ({ default: (await load())[name] }));
const SearchTool = pick(() => import("../tools/SimpleTools"), "SearchTool");
const BatchTool = pick(() => import("../tools/SimpleTools"), "BatchTool");
const HighlightTool = pick(() => import("../tools/SimpleTools"), "HighlightTool");
const KmkTool = pick(() => import("../tools/KmkTool"), "KmkTool");
const CabinetTool = pick(() => import("../tools/CabinetTool"), "CabinetTool");
const TranslateTool = pick(() => import("../tools/TranslateTool"), "TranslateTool");
const OverviewTab = pick(() => import("../tools/OverviewTab"), "OverviewTab");

const TABS = [
  { id: "search", label: "Einzelsuche" }, { id: "batch", label: "Stapelsuche" }, { id: "highlight", label: "Farbmarkierung" },
  { id: "kmk", label: "KMK" }, { id: "cabinet", label: "Schrank-Erkennung" }, { id: "translate", label: "Übersetzer" },
  { id: "cable", label: "Kabelzug" }, { id: "overview", label: "Übersicht" },
] as const;
type TabId = (typeof TABS)[number]["id"];

async function saveAsExcel(key: string) {
  const t = await localListTable(key);
  if (!t) return;
  saveBlob({
    blob: xlsxBlob([{ name: t.name.slice(0, 31), columns: t.columns.map((c) => ({ name: c, width: 120 })), rows: t.rows.map((values) => ({ values })) }]),
    filename: `${t.name}_bearbeitet.xlsx`,
  });
}

export function ToolsPage() {
  const [lists, setLists] = useState<Awaited<ReturnType<typeof listLocalLists>>>([]);
  const [pending, setPending] = useState<{ file: File; table: Table } | null>(null); // Mappe mit mehreren Blättern: Blatt wählen
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const load = useCallback(async () => setLists(await listLocalLists()), []);
  useEffect(() => void load(), [load]);

  const open = async (file: File, table: Table) => {
    const key = await createLocalList(file.name.replace(/\.(xlsx|csv)$/i, ""), table);
    navigate(`/tools/${key.slice(6)}`);
  };
  const choose = async (file: File | undefined, sheet?: string) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const table = await readTableFile(file, sheet);
      if (!sheet && table.sheets.length > 1) setPending({ file, table });
      else await open(file, table);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-narrow">
      <h1>Werkzeuge</h1>
      <p className="muted">Suche, Stapelsuche, Farbmarkierung, KMK, Schrank-Erkennung und mehr – ohne Projekt. Die Datei bleibt auf diesem Gerät und wird nicht hochgeladen; alles funktioniert auch ohne Verbindung.</p>
      <section className="card">
        <label className="button upload-inline wide-button">{busy ? "Datei wird gelesen …" : "Excel- oder CSV-Datei wählen"}
          <input type="file" accept=".xlsx,.csv" hidden disabled={busy} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {pending && (
          <div className="inline-form">
            <span>Welches Blatt?</span>
            {pending.table.sheets.map((s) => <button key={s} disabled={busy} onClick={() => void choose(pending.file, s).then(() => setPending(null))}>{s}</button>)}
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </section>
      {!!lists.length && (
        <section className="card">
          <h3>Zuletzt geöffnet</h3>
          <ul className="plain">
            {lists.map((l) => (
              <li key={l.key} className="pkg">
                <div className="pkg-main"><Link to={`/tools/${l.key.slice(6)}`}><b>{l.name}</b></Link><span className="muted">{l.rowCount} Zeilen · {l.columns.length} Spalten</span></div>
                <div className="pkg-meta">
                  <button onClick={() => void saveAsExcel(l.key)}>Als Excel speichern</button>
                  <button className="danger" onClick={() => confirm(`„${l.name}“ von diesem Gerät entfernen? Eintragungen darin gehen verloren.`) && void deleteLocalList(l.key).then(load)}>Entfernen</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function ToolsFilePage() {
  const { id } = useParams();
  const key = `local:${id}`;
  const backend = useMemo(() => localBackend(key), [key]);
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [meta, setMeta] = useState<DatasetState | null | undefined>(undefined);
  const requested = params.get("tab");
  const tab: TabId = TABS.some((t) => t.id === requested) ? (requested as TabId) : "search";

  useEffect(() => {
    let alive = true;
    let last = "";
    const read = async () => {
      const state = (await (await getDb()).get("datasets", key)) ?? null;
      const stamp = JSON.stringify(state);
      if (alive && stamp !== last) { last = stamp; setMeta(state); } // nur bei Änderung neu zeichnen
    };
    void read();
    const timer = window.setInterval(() => void read(), 1500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [key]);

  if (meta === undefined) return <p className="muted">Datei wird geladen …</p>;
  if (meta === null) return <p>Diese Datei ist nicht mehr auf dem Gerät. <Link to="/tools">Zu den Werkzeugen</Link></p>;
  const props: ToolProps = {
    backend, datasetId: meta.id, name: meta.name, columns: meta.columns, creator: user?.display_name || user?.username || "",
    mapping: (meta.settings.mapping ?? {}) as Record<string, string | undefined>, settings: meta.settings as Record<string, unknown>,
  };
  return (
    <div>
      <p className="crumbs"><Link to="/tools">Werkzeuge</Link> / <b>{meta.name}</b> <span className="chip">nur auf diesem Gerät</span>
        <button className="ghost" onClick={() => void saveAsExcel(key)}>Als Excel speichern</button></p>
      <nav className="tabs">
        {TABS.map((t) => <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => setParams({ tab: t.id })}>{t.label}</button>)}
      </nav>
      <Suspense fallback={<p className="muted">Paket wird geladen …</p>}>
        {tab === "cable" && <CableView backend={backend} actions={null} />}
        {tab === "search" && <SearchTool {...props} />}
        {tab === "batch" && <BatchTool {...props} />}
        {tab === "highlight" && <HighlightTool {...props} />}
        {tab === "kmk" && <KmkTool {...props} />}
        {tab === "cabinet" && <CabinetTool {...props} />}
        {tab === "translate" && <TranslateTool {...props} />}
        {tab === "overview" && <OverviewTab {...props} hasRoutes={!!(props.mapping.target1 || props.mapping.target2)} />}
      </Suspense>
    </div>
  );
}
