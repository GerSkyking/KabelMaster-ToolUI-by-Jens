// Konto: Zwei-Faktor-Anmeldung, Benachrichtigungen auf diesem Gerät, Dateiformat für Tabellen.
import { FormEvent, useEffect, useState } from "react";
import { TableFormat, api, errorText, setTableFormat, tableFormat } from "../api";
import { useAuth } from "../auth";
import { currentSubscription, disablePush, enablePush, pushSupported } from "../push";
import { qrSvg } from "../qr";

export function TwoFactorCard() {
  const { user } = useAuth();
  const [on, setOn] = useState(!!user?.totp);
  const [setup, setSetup] = useState<{ secret: string; svg: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  useEffect(() => void api<{ totp: boolean }>("/api/auth/me").then((me) => setOn(me.totp)).catch(() => undefined), []);
  if (user?.provider !== "local" && user?.provider !== "ldap") return null; // sonst regelt das der Anmeldedienst

  const run = async (fn: () => Promise<void>) => {
    setError("");
    try { await fn(); setCode(""); } catch (e) { setError(errorText(e)); }
  };
  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ secret: string; uri: string }>("/api/auth/2fa/setup", { method: "POST", body: { password } });
      setPassword("");
      setSetup({ secret: r.secret, svg: await qrSvg(r.uri) });
    });
  };
  const enable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ recovery_codes: string[] }>("/api/auth/2fa/enable", { method: "POST", body: { code } });
      setCodes(r.recovery_codes);
      setSetup(null);
      setOn(true);
    });
  };
  const disable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api("/api/auth/2fa/disable", { method: "POST", body: { code } });
      setOn(false);
      setCodes(null);
    });
  };
  const codeField = (
    <input required inputMode="text" autoComplete="one-time-code" aria-label="Code" placeholder="Code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
  );

  return (
    <section className="card">
      <h2>Zwei-Faktor-Anmeldung <span className={`chip ${on ? "ok" : ""}`}>{on ? "an" : "aus"}</span></h2>
      {error && <p className="error">{error}</p>}
      {codes && (
        <div className="banner warn">
          <div>
            <p><b>Wiederherstellungscodes – jetzt notieren, sie werden nur einmal angezeigt.</b> Jeder gilt einmal, falls das Handy fehlt.</p>
            <ul className="recovery">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
            <button type="button" onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>Kopieren</button>{" "}
            <button type="button" onClick={() => setCodes(null)}>Notiert</button>
          </div>
        </div>
      )}
      {!on && !setup && (
        <>
          <p className="muted">Beim Anmelden wird zusätzlich ein Code aus einer Authenticator-App verlangt (z. B. Aegis, Google oder Microsoft Authenticator).</p>
          <form className="inline-form" onSubmit={start}>
            <label>Passwort <input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button className="primary">Einrichten</button>
          </form>
        </>
      )}
      {!on && setup && (
        <>
          <p>1. Code mit der Authenticator-App scannen (oder den Schlüssel abtippen). 2. Den angezeigten 6-stelligen Code eingeben.</p>
          <div className="qr-row">
            <img className="qr" alt="QR-Code für die Authenticator-App" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.svg)}`} />
            <code>{setup.secret}</code>
          </div>
          <form className="inline-form" onSubmit={enable}>{codeField}<button className="primary">Einschalten</button><button type="button" onClick={() => setSetup(null)}>Abbrechen</button></form>
        </>
      )}
      {on && (
        <form className="inline-form" onSubmit={disable}>
          <span className="muted">Zum Ausschalten einen aktuellen Code eingeben:</span>
          {codeField}
          <button className="danger">Ausschalten</button>
        </form>
      )}
    </section>
  );
}

export function PushCard() {
  const [on, setOn] = useState<boolean | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const supported = pushSupported();

  useEffect(() => void currentSubscription().then((s) => setOn(!!s)).catch(() => setOn(false)), []);

  const run = async (fn: () => Promise<void>) => {
    setError("");
    setMessage("");
    try { await fn(); } catch (e) { setError(errorText(e)); }
  };

  return (
    <section className="card">
      <h2>Benachrichtigungen auf diesem Gerät {supported && <span className={`chip ${on ? "ok" : ""}`}>{on ? "an" : "aus"}</span>}</h2>
      <p className="muted">Bei Erwähnungen, zugewiesenen Mängeln und fehlenden Berichten. Am iPhone erst die App zum Home-Bildschirm hinzufügen und von dort öffnen.</p>
      {!supported && <p className="muted">Dieser Browser kann hier keine Benachrichtigungen empfangen (nötig ist eine HTTPS-Adresse).</p>}
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
      {supported && (
        <div className="row-buttons">
          {on ? (
            <>
              <button type="button" onClick={() => void run(async () => {
                const r = await api<{ sent: number }>("/api/push/test", { method: "POST" });
                setMessage(r.sent ? "Probe gesendet." : "Es konnte nichts zugestellt werden.");
              })}>Probe senden</button>
              <button type="button" onClick={() => void run(async () => { await disablePush(); setOn(false); })}>Ausschalten</button>
            </>
          ) : (
            <button type="button" className="primary" disabled={on === null} onClick={() => void run(async () => { await enablePush(); setOn(true); })}>Einschalten</button>
          )}
        </div>
      )}
    </section>
  );
}

export function FormatCard() {
  const [format, setFormat] = useState<TableFormat>(tableFormat);
  const choose = (value: TableFormat) => { setTableFormat(value); setFormat(value); };
  return (
    <section className="card">
      <h2>Tabellen herunterladen als</h2>
      <div className="format-choice" role="radiogroup" aria-label="Dateiformat">
        <label className="check"><input type="radio" name="table-format" checked={format === "xlsx"} onChange={() => choose("xlsx")} /> Excel (.xlsx)</label>
        <label className="check"><input type="radio" name="table-format" checked={format === "ods"} onChange={() => choose("ods")} /> LibreOffice (.ods)</label>
      </div>
      <p className="muted small">Gilt für dieses Gerät. Das Bautagebuch bleibt immer in der Firmenvorlage (.xlsx). Bei .ods fehlen Druckeinstellungen; ohne Verbindung wird Excel geliefert.</p>
    </section>
  );
}
