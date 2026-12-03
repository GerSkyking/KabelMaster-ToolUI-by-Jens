// Farben, Farbspalten und Suchbegriffe der Farbmarkierung - im Werkzeug und beim Bearbeiten einer Vorlage.
import { useState } from "react";
import type { Config } from "./common";

export function HighlightPanels({ config, update }: { config: Config; update: (p: Config) => void }) {
  const colors: Config[] = config.colors;
  const ccols: Config[] = config.color_columns;
  const terms: Config[] = config.color_search_terms;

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
                <select aria-label={`Farbspalte für ${c.name}`} value={c.column_id ?? ""} onChange={(e) => setColor(c.id, { column_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">keine Spalte</option>
                  {ccols.map((cc) => <option key={cc.id} value={cc.id}>{cc.name}</option>)}
                </select>
                <button className="icon danger" aria-label="Farbe entfernen" onClick={() => update({ colors: colors.filter((x) => x.id !== c.id), color_search_terms: terms.filter((t) => t.color_id !== c.id) })}>✕</button>
              </div>
            ))}
            <button onClick={() => update({ colors: [...colors, { id: nextId(colors), name: `Farbe ${colors.length + 1}`, color_hex: "#00AAFF", alpha: 30, column_id: null }] })}>+ Farbe</button>
          </section>
          <section className="card">
            <h3>Farbspalten (zusätzliche Ausgabespalten mit dem Farbnamen)</h3>
            {ccols.map((cc) => (
              <div className="inline-form" key={cc.id}>
                <input aria-label="Name der Farbspalte" value={cc.name} onChange={(e) => update({ color_columns: ccols.map((x) => (x.id === cc.id ? { ...x, name: e.target.value } : x)) })} />
                <button className="icon" aria-label={`Farbspalte ${cc.name} entfernen`} onClick={() => update({ color_columns: ccols.filter((x) => x.id !== cc.id), colors: colors.map((c) => (c.column_id === cc.id ? { ...c, column_id: null } : c)) })}>✕</button>
              </div>
            ))}
            <button onClick={() => update({ color_columns: [...ccols, { id: nextId(ccols), name: `Farbe ${ccols.length + 1}`, width_px: 100 }] })}>+ Farbspalte</button>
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
