import { useCallback, useEffect, useState } from "react";
import { useInstall } from "../install";
import {
  Diff, Manifest, OFFLINE_LABEL, OfflineState, applyUpdate, diffManifests, fetchManifest, hasUpdates, installedManifest,
  offlineState, saveManifest,
} from "../packages";

export function PackagesPage() {
  const [latest, setLatest] = useState<Manifest | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [offline, setOffline] = useState<OfflineState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const install = useInstall();
  const installed = installedManifest();

  const check = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const m = await fetchManifest();
      setLatest(m);
      if (!installedManifest()) saveManifest(m); // erste Nutzung: aktueller Stand ist der installierte
      setDiff(diffManifests(installedManifest(), m));
    } catch {
      setError("Der Server ist nicht erreichbar. Die installierten Pakete laufen weiter.");
    } finally {
      setBusy(false);
    }
    setOffline(await offlineState().catch(() => null));
  }, []);

  useEffect(() => { void check(); }, [check]);

  const list = (latest ?? installed)?.packages ?? [];
  const updated = new Set(diff?.updated.map((p) => p.id));
  const added = new Set(diff?.added.map((p) => p.id));
  const needsUpdate = !!diff && hasUpdates(diff);

  return (
    <div className="page-narrow">
      <h1>Pakete</h1>
      <p className="muted">Jeder Reiter ist ein eigenes Paket. Einmal geladen, läuft er ohne Verbindung. Neue Versionen holt die App, wenn du sie startest.</p>

      <section className="card status-card">
        <div>
          <b>{needsUpdate ? "Updates verfügbar" : latest ? "Alles aktuell" : "Prüfe …"}</b>
          <p className="muted">
            {offline?.serviceWorker
              ? `Offline bereit: ${offline.cachedFiles} Dateien im Gerät gespeichert.`
              : "Offline-Speicher noch nicht aktiv – die App muss einmal mit Verbindung geöffnet werden (HTTPS)."}
          </p>
        </div>
        <div className="inline-form">
          <button onClick={() => void check()} disabled={busy}>Auf Updates prüfen</button>
          {needsUpdate && latest && <button className="primary" onClick={() => void applyUpdate(latest)}>Jetzt aktualisieren</button>}
        </div>
      </section>

      {error && <div className="banner warn">{error}</div>}

      <section className="card">
        <ul className="plain pkg-list">
          {list.map((p) => (
            <li key={p.id} className="pkg">
              <div className="pkg-main">
                <b>{p.title}</b>
                <span className="muted">{p.description}</span>
              </div>
              <div className="pkg-meta">
                <span className={`chip ${p.offline === "full" ? "ok" : p.offline === "preview" ? "" : "warn"}`}>{OFFLINE_LABEL[p.offline]}</span>
                <span className="muted">v{p.version}</span>
                {updated.has(p.id) && <span className="chip warn">Update</span>}
                {added.has(p.id) && <span className="chip ok">Neu</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h3>Auf diesem Gerät installieren</h3>
        {install.installed ? (
          <p className="ok">Die App ist installiert.</p>
        ) : install.canInstall ? (
          <>
            <p className="muted">Als eigene App mit Symbol und eigenem Fenster – auf Windows, Android und iPhone.</p>
            <button className="primary" onClick={() => void install.install()}>App installieren</button>
          </>
        ) : (
          <p className="muted">
            Windows/Android: im Browser-Menü „App installieren“ wählen. iPhone: Teilen-Symbol, dann „Zum Home-Bildschirm“.
            Die Installation geht nur über HTTPS.
          </p>
        )}
      </section>
    </div>
  );
}
