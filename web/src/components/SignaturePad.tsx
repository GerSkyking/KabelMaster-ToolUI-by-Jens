// Unterschreiben mit Finger, Stift oder Maus. Ergebnis ist ein PNG mit durchsichtigem Hintergrund und schwarzer Schrift.
import { PointerEvent, useRef, useState } from "react";

const W = 600, H = 200;

export function SignaturePad({ title, name: initial, onSave, onCancel }: {
  title: string; name: string; onSave: (name: string, image: string) => void; onCancel: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [name, setName] = useState(initial);
  const [drawn, setDrawn] = useState(false);

  const at = (e: PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - box.left) * W) / box.width, y: ((e.clientY - box.top) * H) / box.height };
  };
  const line = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.lineWidth = 3.5;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = "#000"; // wird auf weißes Papier gedruckt
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x + 0.1, to.y);
    ctx.stroke();
  };
  const down = (e: PointerEvent) => {
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    last.current = at(e);
    line(last.current, last.current);
    setDrawn(true);
  };
  const move = (e: PointerEvent) => {
    if (!last.current) return;
    const next = at(e);
    line(last.current, next);
    last.current = next;
  };
  const clear = () => {
    canvas.current!.getContext("2d")!.clearRect(0, 0, W, H);
    setDrawn(false);
  };

  return (
    <div className="signature-pad">
      <h4>{title}</h4>
      <label className="field">Name<input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
      <canvas ref={canvas} width={W} height={H} aria-label="Unterschriftenfeld"
        onPointerDown={down} onPointerMove={move} onPointerUp={() => (last.current = null)} onPointerCancel={() => (last.current = null)} />
      <div className="inline-form">
        <button type="button" className="primary" disabled={!drawn || !name.trim()} onClick={() => onSave(name.trim(), canvas.current!.toDataURL("image/png"))}>Übernehmen</button>
        <button type="button" disabled={!drawn} onClick={clear}>Neu zeichnen</button>
        <button type="button" onClick={onCancel}>Abbrechen</button>
      </div>
    </div>
  );
}
