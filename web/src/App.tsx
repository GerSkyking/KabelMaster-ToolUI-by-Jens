import { confirmDialog } from "./dialog";
import { ReactNode, Suspense, lazy, useEffect, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { flushActions, pruneActions } from "./actions";
import { useAuth } from "./auth";
import { PendingSummary, pendingSummary, startMirror } from "./backup";
import { onLocalChange } from "./db";
import { pruneJournal } from "./journal";
import { Icon } from "./components/Icon";
import { hasFeature, useEdition } from "./edition";
import { Menu } from "./components/Menu";
import { ProjectLayout } from "./components/ProjectBar";
import { Welcome } from "./components/Welcome";
import { GROUP_LABEL, NavItem, grouped, headerItems, tabBarItems, visibleNav } from "./navigation";
import { LoginPage } from "./pages/LoginPage";
import { MorePage } from "./pages/MorePage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { syncTemplates } from "./localTemplates";
import { backendForKey, keysWithPendingChanges, syncDataset } from "./sync";

// Selten genutzte Bereiche werden erst beim ersten Öffnen geladen (und danach offline bereitgehalten)
const lazyPage = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(async () => ({ default: (await load())[name] }));
const AccountPage = lazyPage(() => import("./pages/AccountPage"), "AccountPage");
const BackupPage = lazyPage(() => import("./pages/BackupPage"), "BackupPage");
const DatasetPage = lazyPage(() => import("./pages/DatasetPage"), "DatasetPage");
const HelpPage = lazyPage(() => import("./pages/HelpPage"), "HelpPage");
const NewsPage = lazyPage(() => import("./pages/NewsPage"), "NewsPage");
const SearchPage = lazyPage(() => import("./pages/SearchPage"), "SearchPage");
const TodayPage = lazyPage(() => import("./pages/TodayPage"), "TodayPage");
const PackagesPage = lazyPage(() => import("./pages/PackagesPage"), "PackagesPage");
const ProjectPage = lazyPage(() => import("./pages/ProjectPage"), "ProjectPage");
const SharePage = lazyPage(() => import("./pages/SharePage"), "SharePage");
const ToolsPage = lazyPage(() => import("./pages/ToolsPage"), "ToolsPage");
const ToolsFilePage = lazyPage(() => import("./pages/ToolsPage"), "ToolsFilePage");
const AdminPage = lazyPage(() => import("./pages/AdminPage"), "AdminPage");
const BoardPage = lazyPage(() => import("./pages/BoardPage"), "BoardPage");
const CablePage = lazyPage(() => import("./pages/CablePage"), "CablePage");
const ChecksPage = lazyPage(() => import("./pages/ChecksPage"), "ChecksPage");
const DefectsPage = lazyPage(() => import("./pages/DefectsPage"), "DefectsPage");
const DrumsPage = lazyPage(() => import("./pages/DrumsPage"), "DrumsPage");
const ProtocolsPage = lazyPage(() => import("./pages/ProtocolsPage"), "ProtocolsPage");
const ExcelToolsPage = lazyPage(() => import("./pages/ExcelToolsPage"), "ExcelToolsPage");
const SchedulePage = lazyPage(() => import("./pages/SchedulePage"), "SchedulePage");
const ShopPage = lazyPage(() => import("./pages/ShopPage"), "ShopPage");
const TemplatesPage = lazyPage(() => import("./pages/TemplatesPage"), "TemplatesPage");
const WorklogPage = lazyPage(() => import("./pages/WorklogPage"), "WorklogPage");

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading") return <p className="muted pad">Lade …</p>;
  if (status === "out") return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  return <>{children}</>;
}

/** Überträgt liegengebliebene Änderungen auch dann, wenn die Liste gerade nicht geöffnet ist (App neu gestartet, Seite gewechselt). */
function usePendingFlush(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const flush = async () => {
      if (stopped || !navigator.onLine) return;
      await syncTemplates().catch(() => undefined); // Vorlagen übertragen und Server-Stand offline bereithalten
      try {
        for (const key of await keysWithPendingChanges()) {
          const backend = backendForKey(key);
          if (backend) await syncDataset(backend).catch(() => undefined); // bleibt lokal gespeichert und wird später erneut versucht
        }
        await flushActions().catch(() => undefined); // vorgemerkte Aktionen (Konflikt, Rückgängig, KMK-Lauf) der Reihe nach
      } catch { /* Speicher nicht lesbar: nichts zu tun */ }
    };
    void flush();
    const timer = window.setInterval(() => void flush(), 60_000);
    const onVisible = () => document.visibilityState === "visible" && void flush();
    window.addEventListener("online", flush);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
}

/** Zeigt im Kopf, wie viele Änderungen noch auf den Abgleich warten; führt zur Sicherungsseite. */
function PendingBadge() {
  const [sum, setSum] = useState<PendingSummary | null>(null);
  useEffect(() => {
    let alive = true;
    const refresh = () => void pendingSummary().then((s) => alive && setSum(s)).catch(() => undefined);
    refresh();
    const off = onLocalChange(refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => { alive = false; off(); window.clearInterval(timer); };
  }, []);
  const n = sum ? sum.rows + sum.datasets + sum.actionsPending + sum.actionsFailed + sum.templates : 0;
  if (!n) return null;
  return <Link to="/backup" className={`pending-badge ${sum?.actionsFailed ? "bad" : ""}`} title="Noch nicht abgeglichen – zur Sicherung">{n} wartet</Link>;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function useSignOut() {
  const { logout } = useAuth();
  return async () => {
    const pending = await keysWithPendingChanges().catch(() => []);
    if (pending.length && !(await confirmDialog("Es gibt noch Änderungen, die nicht zum Server übertragen wurden (z. B. weil du offline bist). Sie bleiben auf diesem Gerät gespeichert, werden aber erst nach erneuter Anmeldung übertragen. Trotzdem abmelden?", { ok: "Abmelden" }))) return;
    await logout();
  };
}

function Shell({ children }: { children: ReactNode }) {
  const { user, offline, expired } = useAuth();
  const edition = useEdition();
  const signOut = useSignOut();
  usePendingFlush(!!user);
  useEffect(() => {
    if (!user) return;
    void pruneJournal().catch(() => undefined);
    void pruneActions().catch(() => undefined);
    return startMirror(); // hält die Sicherungsdatei (falls verbunden) aktuell
  }, [user]);
  const items = visibleNav(edition, user?.role === "admin");
  const tabs = tabBarItems(items);
  const location = useLocation();
  // Projekt- und Listenseiten gehören zum Reiter „Projekte“, nicht zu „Mehr“
  const isActive = (to: string) => (to === "/" ? location.pathname === "/" || /^\/(projects|datasets)\//.test(location.pathname) : location.pathname.startsWith(to));
  const moreActive = !tabs.some((t) => isActive(t.to));
  const primary = headerItems(items);
  const rest = items.filter((i) => !i.primary && i.to !== "/account");
  const restActive = rest.some((i) => location.pathname.startsWith(i.to));
  return (
    <>
      <header className="top">
        <Link to="/" className="brand" aria-label="Kabel-Master – Projekte"><span className="logo" aria-hidden="true">UW</span><span className="brand-name">Kabel-Master<small>ToolUI by Jens</small></span></Link>
        <nav className="top-nav" aria-label="Hauptnavigation">
          {primary.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.to === "/"} className={isActive(i.to) ? "active" : ""}>{i.label}</NavLink>
          ))}
          {rest.length > 0 && (
            <Menu label="Mehr" align="start" className="nav-more" buttonClassName={`nav-trigger${restActive ? " active" : ""}`}>
              {grouped(rest).map(([g, list]) => (
                <div className="menu-group" key={g} role="group" aria-label={GROUP_LABEL[g]}>
                  <span className="menu-group-label" aria-hidden="true">{GROUP_LABEL[g]}</span>
                  {list.map((i) => (
                    <NavLink key={i.to} to={i.to} className="menu-item"><Icon name={i.icon} size={18} />{i.label}</NavLink>
                  ))}
                </div>
              ))}
            </Menu>
          )}
        </nav>
        <span className="spacer" />
        <PendingBadge />
        <Link to="/suche" className="head-search" aria-label="Suche" title="Suche über alle Projekte"><Icon name="search" size={20} /></Link>
        {edition.edition === "light" && <span className="chip">Light</span>}
        <Menu label={<><span className="avatar" aria-hidden="true">{initials(user?.display_name || user?.username || "")}</span><span className="who-name">{user?.display_name}</span></>}
          className="user-menu" buttonClassName="ghost" title="Konto und Abmelden">
          <div className="menu-group">
            <span className="menu-group-label">Angemeldet als {user?.display_name || user?.username}</span>
            <NavLink to="/account" className="menu-item"><Icon name="account" size={18} />Konto</NavLink>
            <button type="button" className="menu-item danger" onClick={() => void signOut()}><Icon name="logout" size={18} />Abmelden</button>
          </div>
        </Menu>
      </header>
      {offline && <div className="banner warn">Offline-Modus: Der Server ist nicht erreichbar. Gespeicherte Daten und Pakete sind weiter nutzbar.</div>}
      {expired && !offline && <div className="banner warn">Die Sitzung ist abgelaufen. <Link to="/login">Neu anmelden</Link> - lokale Änderungen gehen nicht verloren.</div>}
      <main>{user && <Welcome key={user.id} userId={user.id} />}<Suspense fallback={<p className="muted pad">Lade …</p>}>{children}</Suspense></main>
      <nav className="tabbar" aria-label="Navigation">
        {tabs.map((t: NavItem) => (
          <NavLink key={t.to} to={t.to} end={t.to === "/"} className={isActive(t.to) ? "active" : ""}><Icon name={t.icon} /><span>{t.label}</span></NavLink>
        ))}
        <NavLink to="/more" className={moreActive ? "active" : ""}><Icon name="more" /><span>Mehr</span></NavLink>
      </nav>
    </>
  );
}

function Guarded({ feature, children }: { feature: string; children: ReactNode }) {
  const edition = useEdition();
  return hasFeature(edition, feature) ? <>{children}</> : <Navigate to="/" replace />;
}

function Page({ feature, children }: { feature?: string; children: ReactNode }) {
  const body = feature ? <Guarded feature={feature}>{children}</Guarded> : <>{children}</>;
  return <RequireAuth><Shell>{body}</Shell></RequireAuth>;
}

/** Gesamtansicht mit ?project=7 (alte Links, Auswahlfeld) führt in das Projekt, damit die Projektleiste sichtbar bleibt. */
function ToProject({ section, children }: { section: string; children: ReactNode }) {
  const [params] = useSearchParams();
  const id = params.get("project") ?? "";
  if (!/^\d+$/.test(id)) return <>{children}</>;
  const view = params.get("view") === "team" ? "?view=team" : "";
  return <Navigate to={`/projects/${id}/${section}${view}`} replace />;
}

function More() {
  const { user } = useAuth();
  const edition = useEdition();
  const signOut = useSignOut();
  return <MorePage items={visibleNav(edition, user?.role === "admin")} onSignOut={() => void signOut()} />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/s/:token" element={<Suspense fallback={<p className="muted pad">Lade …</p>}><SharePage /></Suspense>} />
      <Route path="/" element={<Page><ProjectsPage /></Page>} />
      <Route path="/projects/:id" element={<Page><ProjectLayout /></Page>}>
        <Route path="board" element={<Guarded feature="board"><BoardPage /></Guarded>} />
        <Route path="maengel" element={<Guarded feature="defects"><DefectsPage /></Guarded>} />
        <Route path="pruefungen" element={<Guarded feature="cables"><ChecksPage /></Guarded>} />
        <Route path="trommeln" element={<Guarded feature="cables"><DrumsPage /></Guarded>} />
        <Route path="protokolle" element={<Guarded feature="protocols"><ProtocolsPage /></Guarded>} />
        <Route path="kabel" element={<Guarded feature="cables"><CablePage /></Guarded>} />
        <Route path="shop" element={<Guarded feature="shop"><ShopPage /></Guarded>} />
        <Route path="schedule" element={<Guarded feature="schedule"><SchedulePage /></Guarded>} />
        <Route path="worklog" element={<Guarded feature="worklog"><WorklogPage /></Guarded>} />
        <Route path=":section?" element={<ProjectPage />} />
      </Route>
      <Route path="/datasets/:id" element={<Page><DatasetPage /></Page>} />
      <Route path="/excel" element={<Page feature="tools"><ExcelToolsPage /></Page>} />
      <Route path="/shop" element={<Page feature="shop"><ToProject section="shop"><ShopPage /></ToProject></Page>} />
      <Route path="/board" element={<Page feature="board"><BoardPage /></Page>} />
      <Route path="/schedule" element={<Page feature="schedule"><ToProject section="schedule"><SchedulePage /></ToProject></Page>} />
      <Route path="/worklog" element={<Page feature="worklog"><ToProject section="worklog"><WorklogPage /></ToProject></Page>} />
      <Route path="/templates" element={<Page feature="templates"><TemplatesPage /></Page>} />
      <Route path="/packages" element={<Page><PackagesPage /></Page>} />
      <Route path="/tools" element={<Page feature="tools"><ToolsPage /></Page>} />
      <Route path="/tools/:id" element={<Page feature="tools"><ToolsFilePage /></Page>} />
      <Route path="/backup" element={<Page><BackupPage /></Page>} />
      <Route path="/more" element={<Page><More /></Page>} />
      <Route path="/help" element={<Page><HelpPage /></Page>} />
      <Route path="/neu" element={<Page><NewsPage /></Page>} />
      <Route path="/suche" element={<Page><SearchPage /></Page>} />
      <Route path="/heute" element={<Page feature="today"><TodayPage /></Page>} />
      <Route path="/account" element={<Page><AccountPage /></Page>} />
      <Route path="/admin" element={<Page feature="admin"><AdminPage /></Page>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
