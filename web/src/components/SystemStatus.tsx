// Verwaltung: Speicherplatz, Sicherungen, Wiederherstellungstest, Version.
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { deWhen } from "../planning";

interface Status {
  version: string; update_check: boolean;
  update: { checked_at: string; latest: string; newer: boolean; message: string } | null;
  disk: { total: number; free: number };
  sizes: { projects: number; backups: number };
  backup: {
    enabled: boolean; time: string; last: { at: string; kind: string; size: number } | null;
    failure: { day: string; message: string } | null; target: { ok: boolean; at: string; message: string } | null;
  };
  restore_test: { ok: boolean; checked_at: string; backup: string; error?: string; differences?: string[] } | null;
}

export const bytesText = (bytes: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toLocaleString("de-DE", { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
};

export function SystemStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setStatus(await api<Status>("/api/admin/system")); setError(""); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => void load(), [load]);

  const check = async () => {
    setBusy(true);
    try { await api("/api/admin/system/update-check", { method: "POST" }); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  if (!status) return error ? <p className="error">{error}</p> : null;
  const { disk, backup, restore_test: test, update } = status;
  const low = disk.free < Math.max(disk.total * 0.1, 2 * 1024 ** 3);
  return (
    <section className="card">
      <h2>Systemstatus</h2>
      {error && <p className="error">{error}</p>}
      <dl className="facts">
        <div><dt>Version</dt><dd>{status.version}
          {update?.newer && <> · <span className="chip warn">{update.latest} verfügbar</span></>}
          {update && !update.newer && update.latest && <> · <span className="chip ok">aktuell</span></>}
          {update?.message && <> · <span className="muted">{update.message}</span></>}
          {status.update_check && <> <button type="button" disabled={busy} onClick={() => void check()}>Nach Update suchen</button></>}
        </dd></div>
        <div><dt>Speicherplatz</dt><dd><span className={`chip ${low ? "off" : "ok"}`}>{bytesText(disk.free)} frei von {bytesText(disk.total)}</span></dd></div>
        <div><dt>Belegt</dt><dd>Projekte {bytesText(status.sizes.projects)} · Sicherungen {bytesText(status.sizes.backups)}</dd></div>
        <div><dt>Letzte Sicherung</dt><dd>
          {backup.last ? `${deWhen(backup.last.at)} (${bytesText(backup.last.size)})` : <span className="chip warn">noch keine</span>}
          {backup.enabled ? ` · täglich um ${backup.time}` : <> · <span className="chip warn">automatisch aus</span></>}
        </dd></div>
        {backup.failure && <div><dt>Fehler</dt><dd><span className="chip off">Sicherung fehlgeschlagen</span> {backup.failure.message}</dd></div>}
        {backup.target && <div><dt>Zweites Ziel</dt><dd><span className={`chip ${backup.target.ok ? "ok" : "off"}`}>{backup.target.ok ? "übertragen" : "fehlgeschlagen"}</span> {backup.target.ok ? deWhen(backup.target.at) : backup.target.message}</dd></div>}
        <div><dt>Wiederherstellungstest</dt><dd>
          {!test && <span className="muted">noch nie gelaufen (deploy/restore_test)</span>}
          {test && <><span className={`chip ${test.ok ? "ok" : "off"}`}>{test.ok ? "bestanden" : "nicht bestanden"}</span> {deWhen(test.checked_at)} · {test.backup}
            {!test.ok && <div className="error small">{test.error || test.differences?.join("; ")}</div>}</>}
        </dd></div>
      </dl>
    </section>
  );
}
