/** Adressen eines Projekts: Link, der die Navigation in der Karten-App startet. */
export interface Places { site_address: string; hotel_name: string; hotel_address: string }

/** Google-Maps-Routenlink: öffnet am Handy die Karten-App mit dem Ziel, sonst die Webseite. */
export const routeUrl = (address: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address.trim())}`;
