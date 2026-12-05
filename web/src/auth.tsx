import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiError, OfflineError, api, onUnauthorized } from "./api";
import { getDb, kvGet, kvSet } from "./db";
import { disablePush } from "./push";
import { claimPending } from "./owner";
import { setTemplateUser } from "./localTemplates";

export interface User {
  id: number;
  username: string;
  display_name: string;
  email: string;
  role: "admin" | "user";
  provider: string;
  totp?: boolean;
}

export interface AuthConfig {
  local: boolean;
  ldap: boolean;
  oidc: string | null;
  oauth2: string | null;
}

interface AuthValue {
  status: "loading" | "in" | "out";
  user: User | null;
  config: AuthConfig | null;
  offline: boolean; // angemeldet aus dem lokalen Speicher, Server aktuell nicht erreichbar
  expired: boolean; // Server hat die Sitzung abgelehnt; lokal kann weitergearbeitet werden
  /** false: das Passwort stimmt, es fehlt noch der Zwei-Faktor-Code. */
  login: (username: string, password: string, code?: string) => Promise<boolean>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthValue["status"]>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [offline, setOffline] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const cfg = await api<AuthConfig>("/api/auth/config", { quiet401: true });
        if (alive) setConfig(cfg);
        void kvSet("authConfig", cfg);
      } catch {
        const cached = await kvGet<AuthConfig>("authConfig");
        if (alive && cached) setConfig(cached);
      }
      try {
        if (await kvGet<boolean>("logoutPending")) {
          // offline abgemeldet: jetzt auch die Sitzung auf dem Server beenden
          await api("/api/auth/logout", { method: "POST", quiet401: true });
          await kvSet("logoutPending", false);
        }
        const me = await api<User>("/api/auth/me", { quiet401: true });
        await claimPending(me.id); // vor dem ersten Abgleich
        void kvSet("user", me);
        if (alive) {
          setUser(me);
          setStatus("in");
        }
      } catch (e) {
        if (e instanceof OfflineError) {
          const cached = await kvGet<User>("user");
          if (cached) await claimPending(cached.id);
          if (alive) {
            setUser(cached ?? null);
            setOffline(!!cached);
            setStatus(cached ? "in" : "out");
          }
        } else if (alive) setStatus("out");
      }
    })();
    const off = onUnauthorized(() => setExpired(true));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const login = useCallback(async (username: string, password: string, code = "") => {
    try {
      const me = await api<User & { totp_required?: boolean }>("/api/auth/login", { method: "POST", body: { username, password, code }, quiet401: true });
      if (me.totp_required) return false;
      void kvSet("logoutPending", false);
      await claimPending(me.id);
      void kvSet("user", me);
      setUser(me);
      setOffline(false);
      setExpired(false);
      setStatus("in");
      return true;
    } catch (e) {
      if (e instanceof ApiError || e instanceof OfflineError) throw e;
      throw new Error("Anmeldung fehlgeschlagen");
    }
  }, []);

  const logout = useCallback(async () => {
    // nicht abgeglichene Änderungen bleiben erhalten, nur die Anmeldung wird vergessen
    await (await getDb()).delete("kv", "user");
    await Promise.race([disablePush().catch(() => {}), new Promise((done) => setTimeout(done, 3000))]);
    try {
      await api("/api/auth/logout", { method: "POST", quiet401: true });
      await kvSet("logoutPending", false);
    } catch {
      await kvSet("logoutPending", true);
    }
    setUser(null);
    setStatus("out");
  }, []);

  setTemplateUser(user); // vor den Kind-Komponenten: Vorlagen-Sichtbarkeit hängt am angemeldeten Benutzer

  const value = useMemo(
    () => ({ status, user, config, offline, expired, login, logout }),
    [status, user, config, offline, expired, login, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("AuthProvider fehlt");
  return value;
}
