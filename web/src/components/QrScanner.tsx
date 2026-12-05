// QR-Code mit der Kamera lesen, ohne die App zu verlassen (Bibliothek „jsQR“, Apache-2.0). Alles bleibt im Gerät.
import { useEffect, useRef, useState } from "react";

function Camera({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const found = useRef(onCode);
  found.current = onCode;

  useEffect(() => {
    let stopped = false, timer = 0;
    let stream: MediaStream | null = null;
    const canvas = document.createElement("canvas");
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera");
      const [{ default: jsQR }, media] = await Promise.all([
        import("jsqr"),
        navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }),
      ]);
      stream = media;
      const el = video.current;
      if (stopped || !el) return media.getTracks().forEach((t) => t.stop());
      el.srcObject = media;
      await el.play();
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const look = () => {
        if (stopped) return;
        if (el.videoWidth) {
          // verkleinert reicht zum Erkennen und schont den Akku
          const scale = Math.min(1, 640 / el.videoWidth);
          canvas.width = Math.round(el.videoWidth * scale);
          canvas.height = Math.round(el.videoHeight * scale);
          context.drawImage(el, 0, 0, canvas.width, canvas.height);
          const image = context.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
          if (code?.data) return found.current(code.data);
        }
        timer = window.setTimeout(look, 150);
      };
      look();
    };
    start().catch(() => { if (!stopped) setError("Die Kamera ist nicht verfügbar. Bitte den Zugriff erlauben (nur über HTTPS möglich)."); });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="scanner" role="dialog" aria-modal="true" aria-label="QR-Code scannen">
      <div className="scanner-box">
        {error ? <p className="error">{error}</p> : <video ref={video} playsInline muted />}
        <button type="button" onClick={onClose}>Abbrechen</button>
      </div>
    </div>
  );
}

export function ScanButton({ onCode, label = "QR scannen" }: { onCode: (text: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{label}</button>
      {open && <Camera onClose={() => setOpen(false)} onCode={(text) => { setOpen(false); navigator.vibrate?.(30); onCode(text); }} />}
    </>
  );
}
