// Farben, Zusatzspalten und Suchbegriffe der Farbmarkierung - im Werkzeug und beim Bearbeiten einer Vorlage.
import { useState } from "react";
import type { Config } from "./common";
import { ColorCol, ColumnKind, kindOf } from "../highlight";

const KIND_LABEL: Record<ColumnKind, string> = { color: "Farbname", empty: "leer", len: "=ABS(Von-Bis)", from: "Von", to: "Bis" };

export function HighlightPanels({ config, update }: { config: Config; update: (p: Config) => void }) {
  const colors: Config[] = config.colors;
  const ccols: Config[] = config.color_columns;
  const terms: Config[] = config.color_search_terms;
  // Spalten mit dem Farbnamen gibt es nur noch aus älteren Vorlagen; neue Zusatzspalten sind leer oder Autosumme.
  const nameCols = ccols.filter((c) => kindOf(c as ColorCol) === "color");

  const nextId = (list: Config[]) => Math.max(0, ...list.map((c) => c.id)) + 1;
  const setColor = (id: number, change: Config) => update({ colors: colors.map((c) => (c.id === id ? { ...c, ...change } : c)) });
  const setTerm = (i: number, change: Config) => update({ color_search_terms: terms.map((t, j) => (j === i ? { ...t, ...change } : t)) });
  const [bulk, setBulk] = useState("");
  const [bulkColor, setBulkColor] = useState(colors[0]?.id ?? 1);

  return (
    <>
          <section className="card">
            <h3>Farben</h3>
            {colors.map((c) => (
              <div className="color-row" key={c.id}>
                <input type="color" aria-label="Farbe" value={c.color_hex} onChange={(e) => setColor(c.id, { color_hex: e.target.value })} />
                <input aria-label="Name der Farbe" value={c.name} onChange={(e) => setColor(c.id, { name: e.target.value })} />
                <label>Deckkraft<input type="range" min={0} max={100} value={100 - c.alpha} onChange={(e) => setColor(c.id, { alpha: 100 - Number(e.target.value) })} /></label>
                {nameCols.length > 0 && <select aria-label={`Farbspalte für ${c.name}`} value={c.column_id ?? ""} onChange={(e) => setColor(c.id, { column_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">keine Spalte</option>
                  {nameCols.map((cc) => <option key={cc.id} value={cc.id}>{cc.name}</option>)}
                </select>}
                <button className="icon danger" aria-label="Farbe entfernen" onClick={() => update({ colors: colors.filter((x) => x.id !== c.id), color_search_terms: terms.filter((t) => t.color_id !== c.id) })}>✕</button>
              </div>
            ))}
            <button onClick={() => update({ colors: [...colors, { id: nextId(colors), name: `Farbe ${colors.length + 1}`, color_hex: "#00AAFF", alpha: 30, column_id: null }] })}>+ Farbe</button>
          </section>
          <section className="card">
            <h3>Zusatzspalten</h3>
            <p className="muted small">Leere Spalten hinter den Daten, z. B. zum Ausfüllen auf dem Ausdruck. Die Autosumme legt „Gezogene Länge“, „Von“ und „Bis“ an:
              in Excel rechnet „Gezogene Länge“ =ABS(Von-Bis), im PDF bleiben alle drei leer.</p>
            {ccols.length > 0 && (
              <ul className="plain item-list">
                {ccols.map((cc) => (
                  <li className="item-row" key={cc.id}>
                    <span className="item-title">
                      <input aria-label="Name der Zusatzspalte" value={cc.name} onChange={(e) => update({ color_columns: ccols.map((x) => (x.id === cc.id ? { ...x, name: e.target.value } : x)) })} />
                      <span className="chip">{KIND_LABEL[kindOf(cc as ColorCol)]}</span>
                    </span>
                    <button className="icon" aria-label={cc.group !== undefined ? `Autosumme mit ${cc.name} entfernen` : `Spalte ${cc.name} entfernen`} title={cc.group !== undefined ? "Entfernt alle drei Spalten der Autosumme" : "Spalte entfernen"}
                      onClick={() => {
                        const gone = (x: Config) => x.id === cc.id || (cc.group !== undefined && x.group === cc.group);
                        update({ color_columns: ccols.filter((x) => !gone(x)), colors: colors.map((c) => (ccols.some((x) => gone(x) && x.id === c.column_id) ? { ...c, column_id: null } : c)) });
                      }}>✕</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="row-buttons">
              <button onClick={() => update({ color_columns: [...ccols, { id: nextId(ccols), name: `Spalte ${ccols.filter((c) => kindOf(c as ColorCol) === "empty").length + 1}`, width_px: 100, kind: "empty" }] })}>+ Spalte</button>
              <button onClick={() => {
                const id = nextId(ccols);
                const group = Math.max(0, ...ccols.map((c) => Number(c.group ?? 0))) + 1;
                update({ color_columns: [...ccols,
                  { id, name: "Gezogene Länge", width_px: 110, kind: "len", group },
                  { id: id + 1, name: "Von", width_px: 70, kind: "from", group },
                  { id: id + 2, name: "Bis", width_px: 70, kind: "to", group }] });
              }}>+ Autosumme (Gezogene Länge, Von, Bis)</button>
            </div>
          </section>
          <section className="card">
            <h3>Suchbegriffe mit Farbe</h3>
            <div className="inline-form">
              <textarea rows={2} aria-label="Neue Suchbegriffe" placeholder="Begriffe (eine Zeile pro Begriff)" value={bulk} onChange={(e) => setBulk(e.target.value)} />
              <select aria-label="Farbe der neuen Begriffe" value={bulkColor} onChange={(e) => setBulkColor(Number(e.target.value))}>{colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              <button disabled={!bulk.trim()} onClick={() => {
                const add = bulk.split(/\r?\n/).map((t) => t.trim()).filter(Boolean).map((term) => ({ term, enabled: true, color_id: bulkColor }));
                update({ color_search_terms: [...terms, ...add] });
                setBulk("");
              }}>Hinzufügen</button>
            </div>
            <ul className="plain term-grid with-select">
              {terms.map((t, i) => (
                <li key={i}>
                  <label className="check"><input type="checkbox" checked={t.enabled} onChange={(e) => setTerm(i, { enabled: e.target.checked })} />
                    <span className="swatch-dot" style={{ background: colors.find((c) => c.id === t.color_id)?.color_hex }} /><span className="term-text">{t.term}</span></label>
                  <select aria-label={`Farbe für ${t.term}`} value={t.color_id} onChange={(e) => setTerm(i, { color_id: Number(e.target.value) })}>{colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <button className="icon" aria-label={`${t.term} entfernen`} onClick={() => update({ color_search_terms: terms.filter((_, j) => j !== i) })}>✕</button>
                </li>
              ))}
            </ul>
            <label>Ganze Zeile färben ab Treffern gleicher Farbe
              <input type="number" min={1} className="narrow" value={config.color_min_matches} onChange={(e) => update({ color_min_matches: Number(e.target.value) })} />
            </label>
          </section>
    </>
  );
}
