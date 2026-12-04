// Benachrichtigungen auf diesem Gerät ein- und ausschalten (Web Push über den Service Worker der installierten App).
import { api } from "./api";

export const pushSupported = (): boolean =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export function keyBytes(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

const toBase64url = (buffer: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function registration(): Promise<ServiceWorkerRegistration> {
  const found = await navigator.serviceWorker.getRegistration();
  if (!found) throw new Error("Die App ist auf diesem Gerät noch nicht bereit. Seite neu laden und erneut versuchen.");
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const found = await navigator.serviceWorker.getRegistration();
  return found ? found.pushManager.getSubscription() : null;
}

export async function enablePush(): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") {
    throw new Error("Benachrichtigungen sind für diese Seite im Browser nicht erlaubt.");
  }
  const worker = await registration();
  const { key } = await api<{ key: string }>("/api/push/key");
  const existing = await worker.pushManager.getSubscription();
  const subscription = existing ?? (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource }));
  const p256dh = subscription.getKey("p256dh"), auth = subscription.getKey("auth");
  if (!p256dh || !auth) throw new Error("Der Browser hat keine Geräteschlüssel geliefert.");
  await api("/api/push/subscribe", { method: "POST", body: { endpoint: subscription.endpoint, p256dh: toBase64url(p256dh), auth: toBase64url(auth) } });
}

export async function disablePush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api("/api/push/unsubscribe", { method: "POST", body: { endpoint: subscription.endpoint } });
  await subscription.unsubscribe();
}
