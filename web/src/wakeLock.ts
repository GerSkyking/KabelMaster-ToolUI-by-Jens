// Bildschirm eingeschaltet lassen, solange am Kabelzug eingetragen wird (Screen Wake Lock API).
import { useEffect, useState } from "react";

const KEY = "cable-wakelock";
export const wakeLockSupported = () => typeof navigator !== "undefined" && "wakeLock" in navigator;

export function useWakeLock(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => { try { return localStorage.getItem(KEY) !== "0"; } catch { return true; } });
  useEffect(() => {
    if (!on || !wakeLockSupported()) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    const request = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        lock = await navigator.wakeLock.request("screen");
        if (stopped) void lock.release();
      } catch { /* z. B. Akkusparmodus: dann eben nicht */ }
    };
    void request();
    document.addEventListener("visibilitychange", request); // beim Zurückkehren neu anfordern
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", request);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
  const change = (value: boolean) => {
    setOn(value);
    try { localStorage.setItem(KEY, value ? "1" : "0"); } catch { /* egal */ }
  };
  return [on, change];
}
