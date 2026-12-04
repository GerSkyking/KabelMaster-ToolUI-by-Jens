// Vorlage direkt bearbeiten (ohne Datei): dieselben Bedienfelder wie im Werkzeug.
import { RemoveButton } from "./Controls";
import { useState } from "react";
import type { LocalTemplate } from "../localTemplates";
import { ColumnPanel, Config, OutputPanel, ResultColumnFields, TermList, defaults } from "../tools/common";
import { HighlightPanels } from "../tools/HighlightPanels";

function initial(template: LocalTemplate): Config {
  const data = JSON.parse(JSON.stringify(template.data)) as Config;
  if (template.tab_id === "translate") return { mappings: [], ...data };
  const names: string[] = (data.columns ?? []).map((c: { name: string }) => c.name);
  return { ...defaults(names), ...data };
}

function TranslateFields({ config, update }: { config: Config; update: (p: Config) => void }) {
  const rows: Config[] = config.mappings;
  const set = (i: number, change: Config) => update({ mappings: rows.map((m, j) => (j === i ? { ...m, ...change } : m)) });
  return (
    <section className="card">
      <div className="fields">
        <label>Schlüsselspalte (Liste)<input value={config.key_a ?? ""} onChange={(e) => update({ key_a: e.target.value })} /></label>
        <label>Schlüsselspalte (Quelle)<input value={config.key_b ?? ""} onChange={(e) => update({ key_b: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={config.ignore_case !== false} onChange={(e) => update({ ignore_case: e.target.checked })} />Groß/Klein ignorieren</label>
      </div>
      <h4>Übertragen</h4>
      {rows.map((m, i) => (
        <div className="inline-form" key={i}>
          <input aria-label="Spalte in der Quelle" value={m.source} onChange={(e) => set(i, { source: e.target.value })} />
          <span>→</span>
          <input aria-label="Zielspalte" value={m.target} onChange={(e) => set(i, { target: e.target.value })} />
          <select aria-label="Art" value={m.mode} onChange={(e) => set(i, { mode: e.target.value })}>
            <option value="empty">nur leere</option><option value="overwrite">überschreiben</option>
          </select>
          <RemoveButton label="Zeile entfernen" onClick={() => update({ mappings: rows.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <button onClick={() => update({ mappings: [...rows, { source: "", target: "", mode: "overwrite" }] })}>+ Spalte</button>
    </section>
  );
}

export function TemplateEditor({ template, onSave, onCancel }: {
  template: LocalTemplate; onSave: (name: string, data: Config) => void; onCancel: () => void;
}) {
  const tab = template.tab_id;
  const [name, setName] = useState(template.name);
  const [config, setConfig] = useState<Config>(() => initial(template));
  const update = (partial: Config) => setConfig((c) => ({ ...c, ...partial }));
  const hasColumns = tab !== "translate" && (config.columns ?? []).length > 0;
  const kmk = config.kmk_config;
  return (
    <div className="template-editor">
      <label>Name<input className="wide" value={name} onChange={(e) => setName(e.target.value)} /></label>
      {(tab === "batch_search" || tab === "kmk") && (
        <section className="card">
          <h3>Suchbegriffe</h3>
          <TermList terms={config.batch_search_terms} onChange={(t) => update({ batch_search_terms: t })} />
          {tab === "batch_search" && <div className="fields"><ResultColumnFields config={config} update={update} /></div>}
        </section>
      )}
      {["single_search", "batch_search", "kmk"].includes(tab) && (
        <label className="check"><input type="checkbox" checked={!!config.exact_match} onChange={(e) => update({ exact_match: e.target.checked })} />Exakter Treffer (ganze Zelle)</label>
      )}
      {tab === "highlight" && <HighlightPanels config={config} update={update} />}
      {tab === "translate" && <TranslateFields config={config} update={update} />}
      {tab === "kmk" && kmk && (
        <label>Schriftgröße (pt)<input type="number" min={3} max={30} className="narrow" value={kmk.font_size_pt}
          onChange={(e) => update({ kmk_config: { ...kmk, font_size_pt: Number(e.target.value) } })} /></label>
      )}
      {tab === "cabinet" && (
        <section className="card">
          <h3>Schrank-Formate</h3>
          {(config.cabinet_config.formats as Config[]).map((f, i) => (
            <label className="check" key={f.pattern}>
              <input type="checkbox" checked={f.enabled} onChange={(e) => update({ cabinet_config: { ...config.cabinet_config,
                formats: (config.cabinet_config.formats as Config[]).map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)) } })} />
              {f.pattern}
            </label>
          ))}
        </section>
      )}
      {hasColumns && <ColumnPanel config={config} update={update} search={tab !== "highlight"} extras={tab === "highlight"} result={tab === "batch_search"} />}
      {hasColumns && tab !== "kmk" && <OutputPanel config={config} update={update} />}
      <div className="control-row">
        <button className="primary" disabled={!name.trim()} onClick={() => onSave(name, config)}>Änderungen speichern</button>
        <button onClick={onCancel}>Abbrechen</button>
      </div>
    </div>
  );
}
