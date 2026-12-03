import { confirmDialog } from "../dialog";
import { useCallback, useEffect, useState } from "react";
import { discardAction, flushActions, listActions, retryAction } from "../actions";
import {
  MirrorStatus, Snapshot, buildSnapshot, connectMirror, disconnectMirror, mirrorStatus, mirrorSupported, pendingSummary, PendingSummary,
  renewMirrorPermission, restoreSnapshot, writeMirror,
} from "../backup";
import { saveBlob } from "../api";
import { QueuedAction, getDb, onLocalChange } from "../db";
import { discardOutboxEntry, restoreFromJournal } from "../journal";
import { backendForKey, keysWithPendingChanges, syncDataset } from "../sync";

const when = (t?: number) => (t ? new Date(t).toLocaleString("de-DE") : "noch nie");
const MIRROR_TEXT: Record<string, string> = {
  unsupported: "Dieser Browser kann keine Datei dauerhaft aktuell halten (geht in Chrome/Edge, auch als installierte Windows-App). Bitte unten regelmäßig eine Sicherung herunterladen.",
  none: "Noch keine Sicherungsdatei gewählt.",
  ok: "Aktiv – die Datei wird bei jeder Änderung und jede Minute aktualisiert.",
  "needs-permission": "Der Browser braucht nach dem Neustart erneut deine Erlaubnis für die Datei.",
  error: "Die Datei konnte zuletzt nicht geschrieben werden.",
};

interface StuckRow { dsKey: string; id: number; fields: string; error: string }

export function BackupPage() {
  const [sum, setSum] = useState<PendingSummary | null>(null);
  const [actions, setActions] = useState<QueuedAction[]>([]);
  const [stuck, setStuck] = useState<StuckRow[]>([]);
  const [mirror, setMirror] = useState<MirrorStatus | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setSum(await pendingSummary());
    setActions((await listActions()).filter((a) => a.status !== "done"));
    const db = await getDb();
    setStuck((await db.getAll("outbox")).filter((e) => e.error).map((e) => ({ dsKey: e.dsKey, id: e.id, fields: Object.keys(e.patch).join(", "), error: e.error! })));
    setMirror(await mirrorStatus());
  }, []);
  useEffect(() => {
    void load();
    return onLocalChange(() => void load());
  }, [load]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setError(""); setMessage("");
    try { const m = await fn(); if (m) setMessage(m); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); await load(); }
  };

  const syncAll = () => run(async () => {
    const a = await flushActions();
    let pushed = 0;
    for (const key of await keysWithPendingChanges()) { const b = backendForKey(key); if (b) pushed += (await syncDataset(b)).pushed; }
    return `${a.done} Aktion(en) ausgeführt, ${pushed} Zeile(n) übertragen${a.failed ? `, ${a.failed} fehlgeschlagen` : ""}${a.stopped ? " (Server nicht erreichbar – Rest bleibt vorgemerkt)" : ""}.`;
  });

  const download = () => run(async () => {
    const snap = await buildSnapshot();
    saveBlob({ blob: new Blob([JSON.stringify(snap, null, 1)], { type: "application/json" }), filename: `UW-Kabelmaster-Sicherung-${new Date().toISOString().slice(0, 10)}.json` });
    return `Sicherung mit ${snap.outbox.length} Eintragung(en), ${snap.actions.length} Aktion(en), ${snap.localLists?.length ?? 0} Werkzeug-Datei(en) und ${snap.localTemplates?.length ?? 0} Vorlage(n) heruntergeladen.`;
  });

  const upload = (file?: File) => run(async () => {
    if (!file) return;
    const rep = await restoreSnapshot(JSON.parse(await file.text()) as Snapshot);
    return `Eingespielt: ${rep.rows} Eintragung(en), ${rep.actions} Aktion(en), ${rep.datasets} Listeneinstellung(en), ${rep.localLists} Werkzeug-Datei(en), ${rep.templates} Vorlage(n)${rep.skippedRows ? `; ${rep.skippedRows} Zeile(n) fehlen auf diesem Gerät (zuerst die Liste öffnen, dann erneut einspielen)` : ""}.`;
  });

  const fromJournal = () => run(async () => {
    const r = await restoreFromJournal();
    return r.rows ? `${r.rows} Zeile(n) aus dem Journal wieder in die Warteschlange gelegt.` : "Nichts zu tun: Alle Eintragungen sind in der Warteschlange oder schon beim Server.";
  });

  const total = sum ? sum.rows + sum.datasets + sum.actionsPending + sum.templates : 0;
  return (
    <div className="page-narrow">
      <h1>Sicherung</h1>
      <p className="muted">Alles, was du ohne Verbindung machst, wird dauerhaft vorgemerkt und bei Verbindung übertragen. Zusätzlich liegt jede Eintragung in einem Sicherheitsjournal (30 Tage nach dem Abgleich), und du kannst eine Sicherungsdatei außerhalb des Browsers pflegen.</p>

      <section className="card status-card">
        <div>
          <b>{total ? `${total} Änderung(en) warten auf den Abgleich` : "Alles abgeglichen"}</b>
          {sum && <p className="muted">{sum.rows} Eintragung(en) · {sum.datasets} Listeneinstellung(en) · {sum.actionsPending} vorgemerkte Aktion(en){sum.templates ? ` · ${sum.templates} Vorlage(n) noch nicht übertragen` : ""}{sum.actionsFailed ? ` · ${sum.actionsFailed} fehlgeschlagen` : ""} · {sum.unackedJournal} im Journal offen</p>}
        </div>
        <div className="inline-form"><button className="primary" disabled={busy} onClick={() => void syncAll()}>Jetzt abgleichen</button></div>
      </section>
      {error && <div className="banner error">{error}</div>}
      {message && <div className="banner">{message}</div>}

      {!!stuck.length && (
        <section className="card">
          <h3>Vom Server abgelehnte Eingaben</h3>
          <p className="muted">Diese Werte sind lokal erhalten, wurden aber nicht angenommen. Sie werden bei jedem Abgleich erneut versucht – oder du verwirfst sie bewusst (die Zeile springt auf den alten Wert zurück).</p>
          <ul className="plain">
            {stuck.map((s) => (
              <li key={`${s.dsKey}-${s.id}`} className="pkg">
                <div className="pkg-main"><b>{s.dsKey} · Zeile {s.id}</b><span className="muted">{s.fields}: {s.error}</span></div>
                <button className="danger" disabled={busy} onClick={() => void confirmDialog("Diese Eingabe wirklich verwerfen?", { ok: "Verwerfen", danger: true }).then((yes): unknown => yes && run(() => discardOutboxEntry(s.dsKey, s.id).then(() => "Verworfen.")))}>Verwerfen</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!!actions.length && (
        <section className="card">
          <h3>Vorgemerkte Aktionen</h3>
          <ul className="plain">
            {actions.map((a) => (
              <li key={a.aid} className="pkg">
                <div className="pkg-main"><b>{a.title}</b><span className="muted">{when(a.ts)}{a.error ? ` · ${a.error}` : ""}</span></div>
                <div className="pkg-meta">
                  <span className={`chip ${a.status === "failed" ? "off" : "warn"}`}>{a.status === "failed" ? "fehlgeschlagen" : "wartet"}</span>
                  {a.status === "failed" && <button onClick={() => void retryAction(a.aid!)}>Wiederholen</button>}
                  <button className="danger" onClick={() => void confirmDialog("Aktion verwerfen?", { ok: "Verwerfen", danger: true }).then((yes): unknown => yes && discardAction(a.aid!))}>Verwerfen</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h3>Sicherungsdatei (automatisch)</h3>
        <p className="muted">{MIRROR_TEXT[mirror?.state ?? "none"]}{mirror?.name ? ` Datei: ${mirror.name}.` : ""}{mirror?.error ? ` (${mirror.error})` : ""} Letzte Aktualisierung: {when(mirror?.lastWrite)}.</p>
        <div className="inline-form">
          {mirrorSupported() && mirror?.state !== "ok" && mirror?.state !== "needs-permission" && <button className="primary" disabled={busy} onClick={() => void run(async () => { await connectMirror(); return "Sicherungsdatei verbunden."; })}>Datei wählen …</button>}
          {mirror?.state === "needs-permission" && <button className="primary" onClick={() => void run(async () => { await renewMirrorPermission(); return "Erlaubnis erneuert."; })}>Zugriff erlauben</button>}
          {(mirror?.state === "ok" || mirror?.state === "error") && <button onClick={() => void run(async () => ((await writeMirror()) ? "Jetzt geschrieben." : "Konnte nicht geschrieben werden."))}>Jetzt schreiben</button>}
          {mirror && ["ok", "error", "needs-permission"].includes(mirror.state) && <button className="danger" onClick={() => void run(() => disconnectMirror().then(() => "Getrennt."))}>Trennen</button>}
        </div>
      </section>

      <section className="card">
        <h3>Sicherung von Hand</h3>
        <div className="inline-form">
          <button disabled={busy} onClick={() => void download()}>Sicherung herunterladen</button>
          <label className="upload-inline button">Sicherung einspielen …
            <input type="file" accept=".json,application/json" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          <button disabled={busy} title="Falls die Warteschlange beschädigt wurde: nicht abgeglichene Eintragungen aus dem Journal neu vormerken" onClick={() => void fromJournal()}>Aus Journal wiederherstellen</button>
        </div>
        <p className="muted">Eine Sicherung enthält alle noch nicht abgeglichenen Daten, deine Werkzeug-Dateien (ohne Projekt) und die Vorlagen auf diesem Gerät. Einspielen ergänzt nur und überschreibt nichts Neueres; es ist gefahrlos mehrfach möglich.</p>
      </section>
    </div>
  );
}
