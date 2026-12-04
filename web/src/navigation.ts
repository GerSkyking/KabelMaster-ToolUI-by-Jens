// Navigation: eine Quelle für Kopfzeile (Desktop), Tab-Leiste und „Mehr“ (Handy). Bereiche hängen an Funktionen der Ausgabe.
import { Edition, hasFeature } from "./edition";

/** Gruppen im „Mehr“-Menü: Arbeit auf der Baustelle, Daten und Geräte, Konto und Hilfe. */
export type NavGroup = "main" | "site" | "data" | "system";
export const GROUP_LABEL: Record<NavGroup, string> = { main: "Arbeiten", site: "Baustelle", data: "Daten & Gerät", system: "Konto & Hilfe" };

export interface NavItem { to: string; label: string; icon: string; feature: string; group: NavGroup; primary?: boolean; adminOnly?: boolean }

export const NAV: NavItem[] = [
  { to: "/", label: "Projekte", icon: "projects", feature: "projects", group: "main", primary: true },
  { to: "/heute", label: "Heute", icon: "today", feature: "today", group: "main", primary: true },
  { to: "/tools", label: "Werkzeuge", icon: "templates", feature: "tools", group: "main", primary: true },
  { to: "/excel", label: "Excel-Tools", icon: "tools", feature: "tools", group: "main", primary: true },
  { to: "/shop", label: "Einkauf", icon: "shop", feature: "shop", group: "site", primary: true },
  { to: "/schedule", label: "Kalender", icon: "schedule", feature: "schedule", group: "site" },
  { to: "/worklog", label: "Tagesbericht", icon: "worklog", feature: "worklog", group: "site" },
  { to: "/board", label: "Whiteboard", icon: "board", feature: "board", group: "site" },
  { to: "/templates", label: "Vorlagen", icon: "templates", feature: "templates", group: "data" },
  { to: "/backup", label: "Sicherung", icon: "backup", feature: "projects", group: "data" },
  { to: "/packages", label: "Pakete & Updates", icon: "packages", feature: "projects", group: "data" },
  { to: "/account", label: "Konto", icon: "account", feature: "projects", group: "system" },
  { to: "/admin", label: "Verwaltung", icon: "admin", feature: "admin", group: "system", adminOnly: true },
  { to: "/help", label: "Hilfe", icon: "help", feature: "projects", group: "system" },
  { to: "/neu", label: "Was ist neu", icon: "packages", feature: "projects", group: "system" },
];

export function visibleNav(edition: Edition, isAdmin: boolean): NavItem[] {
  return NAV.filter((i) => hasFeature(edition, i.feature) && (!i.adminOnly || isAdmin));
}

/** Untere Tab-Leiste am Handy: die ersten drei Hauptbereiche (oder weniger) plus „Mehr“. */
export function tabBarItems(items: NavItem[]): NavItem[] {
  return items.filter((i) => i.primary).slice(0, 3);
}

/** Kopfzeile am Desktop: alle Hauptbereiche direkt, der Rest im „Mehr“-Menü. */
export function headerItems(items: NavItem[]): NavItem[] {
  return items.filter((i) => i.primary);
}

/** Einträge nach Gruppe, in der Reihenfolge der Gruppen. */
export function grouped(items: NavItem[]): [NavGroup, NavItem[]][] {
  return (Object.keys(GROUP_LABEL) as NavGroup[]).map((g) => [g, items.filter((i) => i.group === g)] as [NavGroup, NavItem[]]).filter(([, list]) => list.length > 0);
}
