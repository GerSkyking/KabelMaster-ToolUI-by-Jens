// Angemeldete Geräte (Konto): ansehen und einzeln oder alle anderen abmelden, z. B. bei verlorenem Handy.
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { deviceName } from "../deviceName";
import { confirmDialog } from "../dialog";
import { deWhen } from "../planning";

interface Session { id: string; user_agent: string; ip: string; created_at: string; last_seen: string; current: boolean }

export function DevicesCard() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setSessions(await api<Session[]>("/api/account/sessions")); setError(""); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => void load(), [load]);

  const end = async (path: string, method: "DELETE" | "POST", question: string) => {
    if (!(await confirmDialog(question, { ok: "Abmelden", danger: true }))) return;
    try { await api(path, { method }); await load(); } catch (e) { setError(errorText(e)); }
  };

  return (
    <section className="card">
      <h2>Angemeldete Geräte</h2>
      {error && <p className="error">{error}</p>}
      <ul className="item-list">
        {sessions?.map((s) => (
          <li key={s.id}>
            <div className="item-row">
              <div className="item-main">
                <b>{deviceName(s.user_agent)}</b> {s.current && <span className="chip ok">dieses Gerät</span>}
                <div className="muted small">zuletzt {deWhen(s.last_seen)} · angemeldet {deWhen(s.created_at)} · {s.ip}</div>
              </div>
              {!s.current && <div className="item-actions"><button className="danger" onClick={() => void end(`/api/account/sessions/${s.id}`, "DELETE", `${deviceName(s.user_agent)} abmelden?`)}>Abmelden</button></div>}
            </div>
          </li>
        ))}
      </ul>
      <div className="row-buttons">
        <button onClick={() => void end("/api/account/sessions/end-others", "POST", "Alle anderen Geräte abmelden?")}>Alle anderen abmelden</button>
      </div>
      <p className="muted small">Ein abgemeldetes Gerät braucht beim nächsten Kontakt wieder Passwort bzw. Anmeldung. Bereits offline gespeicherte Daten bleiben darauf liegen. API-Keys sind davon nicht betroffen.</p>
    </section>
  );
}
