// Navigation: eine Quelle für Kopfzeile (Desktop), Tab-Leiste und „Mehr“ (Handy). Bereiche hängen an Funktionen der Ausgabe.
import { Edition, hasFeature } from "./edition";

export interface NavItem { to: string; label: string; icon: string; feature: string; primary?: boolean; adminOnly?: boolean }

export const NAV: NavItem[] = [
  { to: "/", label: "Projekte", icon: "projects", feature: "projects", primary: true },
  { to: "/tools", label: "Werkzeuge", icon: "templates", feature: "tools", primary: true },
  { to: "/excel", label: "Excel-Tools", icon: "tools", feature: "tools", primary: true },
  { to: "/shop", label: "Einkauf", icon: "shop", feature: "shop", primary: true },
  { to: "/schedule", label: "Kalender", icon: "schedule", feature: "schedule" },
  { to: "/board", label: "Whiteboard", icon: "board", feature: "board" },
  { to: "/worklog", label: "Tagesbericht", icon: "worklog", feature: "worklog" },
  { to: "/templates", label: "Vorlagen", icon: "templates", feature: "templates" },
  { to: "/packages", label: "Pakete", icon: "packages", feature: "projects" },
  { to: "/backup", label: "Sicherung", icon: "backup", feature: "projects" },
  { to: "/help", label: "Hilfe", icon: "help", feature: "projects" },
  { to: "/account", label: "Konto", icon: "account", feature: "projects" },
  { to: "/admin", label: "Verwaltung", icon: "admin", feature: "admin", adminOnly: true },
];

export function visibleNav(edition: Edition, isAdmin: boolean): NavItem[] {
  return NAV.filter((i) => hasFeature(edition, i.feature) && (!i.adminOnly || isAdmin));
}

/** Untere Tab-Leiste am Handy: die ersten drei Hauptbereiche (oder weniger) plus „Mehr“. */
export function tabBarItems(items: NavItem[]): NavItem[] {
  return items.filter((i) => i.primary).slice(0, 3);
}
