// Fotos an Kabel oder Schrank: ansehen, aufnehmen (am Handy direkt mit der Kamera), löschen.
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { confirmDialog } from "../dialog";
import { deWhen } from "../planning";
import { FileButton, RemoveButton } from "./Controls";

export type PhotoKind = "kabel" | "schrank" | "trommel" | "schein";
export interface Photo { id: number; kind: PhotoKind; ref: string; caption: string; by: string; at: string; url: string }

export function Photos({ projectId, kind, refName, canWrite, onChanged, title = "Fotos" }: {
  projectId: number; kind: PhotoKind; refName: string; canWrite: boolean; onChanged?: () => void; title?: string;
}) {
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/api/cables/${projectId}/photos`;

  const load = useCallback(async () => {
    try {
      setPhotos(await api<Photo[]>(`${base}?kind=${kind}&ref=${encodeURIComponent(refName)}`));
      setError("");
    } catch (e) { setError(errorText(e)); }
  }, [base, kind, refName]);
  useEffect(() => { setPhotos(null); void load(); }, [load]);

  const add = async (files: File[]) => {
    setBusy(true);
    try {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        form.append("kind", kind);
        form.append("ref", refName);
        form.append("caption", caption.trim());
        await api(base, { method: "POST", form });
      }
      setCaption("");
      await load();
      onChanged?.();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  const remove = async (photo: Photo) => {
    if (!(await confirmDialog("Dieses Foto löschen?", { ok: "Löschen", danger: true }))) return;
    try { await api(`${base}/${photo.id}`, { method: "DELETE" }); await load(); onChanged?.(); } catch (e) { setError(errorText(e)); }
  };

  return (
    <section className="card">
      <h2>{title}</h2>
      {error && <p className="error">{error}</p>}
      {canWrite && (
        <div className="inline-form">
          <input aria-label="Bildunterschrift" placeholder="Bildunterschrift (optional)" value={caption} maxLength={200} onChange={(e) => setCaption(e.target.value)} />
          <FileButton label={busy ? "Wird hochgeladen …" : "Foto hinzufügen"} accept="image/*" multiple disabled={busy} onFiles={(f) => void add(f)} />
        </div>
      )}
      {photos?.length === 0 && <p className="muted">Noch keine Fotos.</p>}
      <ul className="photo-grid">
        {photos?.map((p) => (
          <li key={p.id}>
            <a href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.caption || `Foto ${p.ref}`} loading="lazy" /></a>
            <div className="photo-meta">
              <span>{p.caption && <b>{p.caption} · </b>}<span className="muted small">{p.by}, {deWhen(p.at)}</span></span>
              {canWrite && <RemoveButton label="Foto löschen" title="Löschen" onClick={() => void remove(p)} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
