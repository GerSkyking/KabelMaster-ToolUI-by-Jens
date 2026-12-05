// Kabel, Schrank oder Trommel nachschlagen (auch per QR-Code): Angaben aus den Listen, Fotos, QR-Etiketten drucken.
import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, errorText, saveBlob } from "../api";
import { Photos } from "../components/Photos";
import { ScanButton } from "../components/QrScanner";
import { notify } from "../dialog";
import { parseScan } from "../scan";
import { pdfBlob } from "../pdf";
import { useProjects } from "../planning";
import { CableKind, cableUrl, qrLabelPdf, qrSvg } from "../qr";
import { splitNumbers } from "../cableNumbers";

interface Match { dataset_id: number; dataset: string; row_id: number; column: string; data: Record<string, unknown> }
interface NumberList { dataset_id: number; dataset: string; column: string; numbers: string[] }

type PageKind = CableKind | "trommel";
const PLACEHOLDER: Record<PageKind, string> = { kabel: "Kabelnummer", schrank: "Schrankbezeichnung", trommel: "Trommelnummer" };

const show = (value: unknown) => (value === null || value === undefined ? "" : String(value));

function QrCard({ projectId, kind, refName }: { projectId: number; kind: CableKind; refName: string }) {
  const [svg, setSvg] = useState("");
  const url = cableUrl(window.location.origin, projectId, kind, refName);
  useEffect(() => { void qrSvg(url).then(setSvg).catch(() => setSvg("")); }, [url]);
  return (
    <section className="card">
      <h2>QR-Code</h2>
      <div className="qr-row">
        {svg && <img className="qr" alt={`QR-Code für ${refName}`} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />}
        <div>
          <p className="muted">Mit der Handykamera gescannt öffnet er diese Seite.</p>
          <button onClick={() => saveBlob({ blob: pdfBlob(qrLabelPdf([{ ref: refName, url }])), filename: `QR_${refName.replace(/[^\w.-]+/g, "_")}.pdf` })}>Als Etikett (PDF)</button>
        </div>
      </div>
    </section>
  );
}

function Labels({ projectId }: { projectId: number }) {
  const [lists, setLists] = useState<NumberList[]>([]);
  const [kind, setKind] = useState<CableKind>("kabel");
  const [text, setText] = useState("");
  const numbers = splitNumbers(text);

  useEffect(() => void api<NumberList[]>(`/api/cables/${projectId}/numbers`).then(setLists).catch(() => undefined), [projectId]);

  const print = () => {
    const items = numbers.map((ref) => ({ ref, url: cableUrl(window.location.origin, projectId, kind, ref) }));
    saveBlob({ blob: pdfBlob(qrLabelPdf(items)), filename: `QR-Etiketten_${kind}.pdf` });
  };

  return (
    <details className="card">
      <summary><b>Mehrere QR-Etiketten drucken</b></summary>
      <p className="muted">A4-Bogen mit 24 Etiketten (63,5 × 33,9 mm). Beim Drucken „Tatsächliche Größe“ wählen.</p>
      <div className="inline-form">
        <select aria-label="Art" value={kind} onChange={(e) => setKind(e.target.value as CableKind)}>
          <option value="kabel">Kabel</option><option value="schrank">Schränke</option>
        </select>
        {kind === "kabel" && lists.length > 0 && (
          <select aria-label="Nummern aus Liste übernehmen" value="" onChange={(e) => {
            const list = lists.find((l) => String(l.dataset_id) === e.target.value);
            if (list) setText(list.numbers.join("\n"));
          }}>
            <option value="">Alle Nummern aus Liste …</option>
            {lists.map((l) => <option key={l.dataset_id} value={l.dataset_id}>{l.dataset} ({l.numbers.length})</option>)}
          </select>
        )}
      </div>
      <textarea className="block" rows={4} aria-label="Nummern" placeholder="Eine Nummer je Zeile" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row-buttons"><button className="primary" disabled={!numbers.length} onClick={print}>PDF mit {numbers.length} Etiketten</button></div>
    </details>
  );
}

export function CablePage() {
  const projectId = Number(useParams().id);
  const role = useProjects().find((p) => p.id === projectId)?.role ?? "";
  const canWrite = !!role && role !== "viewer";
  const [params, setParams] = useSearchParams();
  const art = params.get("art");
  const kind: PageKind = art === "schrank" || art === "trommel" ? art : "kabel";
  const number = (params.get("no") ?? "").trim();
  const [text, setText] = useState(number);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [cabinets, setCabinets] = useState<string[]>([]);
  const [drums, setDrums] = useState<string[]>([]);
  const [error, setError] = useState("");

  useEffect(() => setText(number), [number]);
  useEffect(() => {
    setMatches(null);
    setError("");
    if (kind !== "kabel" || !number) return;
    void api<{ matches: Match[] }>(`/api/cables/${projectId}/find?no=${encodeURIComponent(number)}`)
      .then((r) => setMatches(r.matches)).catch((e) => setError(errorText(e)));
  }, [projectId, kind, number]);

  const loadCabinets = () => void api<{ ref: string }[]>(`/api/cables/${projectId}/photos?kind=schrank`)
    .then((list) => setCabinets([...new Set(list.map((p) => p.ref))])).catch(() => undefined);
  useEffect(loadCabinets, [projectId]);

  // angelegte Trommeln und solche, zu denen es schon Fotos gibt
  const loadDrums = () => void Promise.all([
    api<{ label: string }[]>(`/api/cables/${projectId}/drums`),
    api<{ kind: string; ref: string }[]>(`/api/cables/${projectId}/photos`),
  ]).then(([stock, photos]) => setDrums([...new Set([
    ...stock.map((d) => d.label), ...photos.filter((p) => p.kind === "trommel" || p.kind === "schein").map((p) => p.ref),
  ])])).catch(() => undefined);
  useEffect(loadDrums, [projectId]);
  const known = kind === "schrank" ? cabinets : kind === "trommel" ? drums : [];

  const open = (nextKind: PageKind, no: string) => {
    setParams({ ...(nextKind === "kabel" ? {} : { art: nextKind }), ...(no ? { no } : {}) });
  };
  const submit = (e: FormEvent) => { e.preventDefault(); open(kind, text.trim()); };
  const navigate = useNavigate();
  const scan = (value: string) => {
    const found = parseScan(value);
    if (!found) return void notify("Dieser QR-Code gehört nicht zu einem Kabel oder Schrank.");
    if (found.projectId === null || found.projectId === projectId) return open(found.projectId === null ? kind : found.kind, found.number);
    navigate(`/projects/${found.projectId}/kabel?${new URLSearchParams({ ...(found.kind === "schrank" ? { art: "schrank" } : {}), no: found.number })}`);
  };

  return (
    <div>
      <h1 className="sr-only">Kabel, Schränke und Trommeln</h1>
      <form className="card" onSubmit={submit}>
        <div className="inline-form">
          <span className="segmented" role="group" aria-label="Art">
            <button type="button" className={kind === "kabel" ? "active" : ""} onClick={() => open("kabel", "")}>Kabel</button>
            <button type="button" className={kind === "schrank" ? "active" : ""} onClick={() => open("schrank", "")}>Schrank</button>
            <button type="button" className={kind === "trommel" ? "active" : ""} onClick={() => open("trommel", "")}>Trommel</button>
          </span>
          <input type="search" className="wide" maxLength={200} aria-label={PLACEHOLDER[kind]}
            placeholder={PLACEHOLDER[kind]} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="primary">Öffnen</button>
          <ScanButton onCode={scan} />
        </div>
        {known.length > 0 && (
          <div className="stat-line">{known.map((c) => <button type="button" key={c} className="link" onClick={() => open(kind, c)}>{c}</button>)}</div>
        )}
      </form>
      {error && <p className="error">{error}</p>}

      {kind === "kabel" && number && matches && (
        <section className="card">
          <h2>{number}</h2>
          {matches.length === 0 && <p className="muted">In keiner Kabelliste dieses Projekts gefunden. Fotos kannst du trotzdem anhängen.</p>}
          {matches.map((m) => (
            <div key={`${m.dataset_id}-${m.row_id}`} className="match">
              <h3><Link to={`/datasets/${m.dataset_id}?q=${encodeURIComponent(number)}`}>{m.dataset}</Link></h3>
              <dl className="facts">
                {Object.entries(m.data).filter(([, v]) => show(v) !== "").map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>)}
              </dl>
            </div>
          ))}
        </section>
      )}

      {number && (
        <>
          {kind === "trommel" ? (
            <>
              <Photos key={`trommel-${number}`} title="Foto Trommelnummer" projectId={projectId} kind="trommel" refName={number} canWrite={canWrite} onChanged={loadDrums} />
              <Photos key={`schein-${number}`} title="Foto Bestellschein" projectId={projectId} kind="schein" refName={number} canWrite={canWrite} onChanged={loadDrums} />
            </>
          ) : (
            <>
              <Photos projectId={projectId} kind={kind} refName={number} canWrite={canWrite} onChanged={loadCabinets} />
              <QrCard projectId={projectId} kind={kind} refName={number} />
            </>
          )}
        </>
      )}
      <Labels projectId={projectId} />
    </div>
  );
}
