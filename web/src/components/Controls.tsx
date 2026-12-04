// Gemeinsame Bedienelemente, damit Gleiches überall gleich aussieht.
import { useRef } from "react";
import { Icon } from "./Icon";

/** Datei wählen: immer derselbe Knopf statt der Browser-Dateifelder. */
export function FileButton({ label = "Datei wählen …", accept, multiple, disabled, primary, wide, chosen, onFiles }: {
  label?: string; accept: string; multiple?: boolean; disabled?: boolean;
  primary?: boolean; // Hauptaktion der Seite: gefüllt
  wide?: boolean;
  chosen?: string; // Name der gewählten Datei neben dem Knopf; "" = noch keine
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className={wide ? "file-button wide" : "file-button"}>
      <button type="button" className={[primary && "primary", wide && "wide-button"].filter(Boolean).join(" ") || undefined}
        disabled={disabled} onClick={() => input.current?.click()}>
        <Icon name="upload" size={18} />{label}
      </button>
      {chosen !== undefined && <span className="muted file-chosen">{chosen || "keine Datei gewählt"}</span>}
      <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = ""; // dieselbe Datei darf erneut gewählt werden
        if (files.length) onFiles(files);
      }} />
    </span>
  );
}

/** Eine Zeile aus einer Eingabeliste nehmen (noch nichts Gespeichertes löschen: dafür „Löschen“). */
export function RemoveButton({ label, title = "Entfernen", onClick }: { label: string; title?: string; onClick: () => void }) {
  return <button type="button" className="icon remove" aria-label={label} title={title} onClick={onClick}>✕</button>;
}
