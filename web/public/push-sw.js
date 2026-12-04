/* Benachrichtigungen anzeigen und beim Antippen die passende Seite öffnen (wird in den Service Worker geladen). */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  event.waitUntil(self.registration.showNotification(data.title || "UW Kabel-Master", {
    body: data.body || "", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: data.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin + "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => "focus" in c);
    if (!open) return self.clients.openWindow(url);
    return open.focus().then((c) => ("navigate" in c ? c.navigate(url) : null)).catch(() => self.clients.openWindow(url));
  }));
});
