import { ReactNode, useEffect, useId, useRef, useState } from "react";

/**
 * Aufklappmenü für selten gebrauchte Befehle und Bereiche.
 * Schließt bei Klick außerhalb, bei Escape und nach jeder Auswahl; die Pfeiltasten wandern durch die Einträge.
 */
export function Menu({ label, children, align = "end", className = "", buttonClassName = "", title }: {
  label: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  className?: string;
  buttonClassName?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); root.current?.querySelector<HTMLButtonElement>(".menu-trigger")?.focus(); }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    root.current?.querySelector<HTMLElement>(".menu-pop a, .menu-pop button:not(:disabled)")?.focus();
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const onPopKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = Array.from(root.current?.querySelectorAll<HTMLElement>(".menu-pop a, .menu-pop button:not(:disabled)") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return (
    <div className={`menu ${className}`} ref={root}>
      <button type="button" className={`menu-trigger ${buttonClassName}`} aria-haspopup="true" aria-expanded={open} aria-controls={id}
        title={title} onClick={() => setOpen((v) => !v)}>
        {label}<svg className="menu-caret" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={`menu-pop ${align}`} id={id} onKeyDown={onPopKey} onClick={(e) => { if ((e.target as HTMLElement).closest("a, button")) setOpen(false); }}>
          {children}
        </div>
      )}
    </div>
  );
}
