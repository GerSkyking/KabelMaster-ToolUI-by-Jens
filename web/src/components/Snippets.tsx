// Textbausteine einfügen und verwalten (eigene, auf Wunsch für alle sichtbar).
import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import { cacheGet, cacheSet } from "../actions";
import { SNIPPET_IDEAS } from "../snippets";
import { RemoveButton } from "./Controls";

interface Snippet { id: number; text: string; shared: boolean; owner: string; mine: boolean }

export function Snippets({ onInsert }: { onInsert: (text: string) => void }) {
  const [list, setList] = useState<Snippet[]>([]);
  const [manage, setManage] = useState(false);
  const [text, setText] = useState("");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState("");

  const load = () => api<Snippet[]>("/api/snippets")
    .then((l) => { setList(l); void cacheSet("snippets", l); })
    .catch(async () => setList((await cacheGet<Snippet[]>("snippets"))?.value ?? []));
  useEffect(() => void load(), []);

  const add = async (value: string, forAll = shared) => {
    if (!value.trim()) return;
    try {
      await api("/api/snippets", { method: "POST", body: { text: value.trim(), shared: forAll } });
      setText("");
      setError("");
      await load();
    } catch (e) { setError(errorText(e)); }
  };
  const remove = async (id: number) => {
    try { await api(`/api/snippets/${id}`, { method: "DELETE" }); await load(); } catch (e) { setError(errorText(e)); }
  };
  const ideas = SNIPPET_IDEAS.filter((i) => !list.some((s) => s.text === i));

  return (
    <div className="snippets">
      <div className="inline-form">
        <select aria-label="Textbaustein einfügen" value="" onChange={(e) => { if (e.target.value) onInsert(e.target.value); }}>
          <option value="">+ Textbaustein …</option>
          {!!list.length && <optgroup label="Meine Bausteine">{list.map((s) => <option key={s.id} value={s.text}>{s.text}</option>)}</optgroup>}
          {!!ideas.length && <optgroup label="Vorschläge">{ideas.map((i) => <option key={i} value={i}>{i}</option>)}</optgroup>}
        </select>
        <button type="button" className="link" aria-expanded={manage} onClick={() => setManage(!manage)}>Bausteine verwalten</button>
      </div>
      {manage && (
        <div className="snippet-manage">
          {error && <p className="error">{error}</p>}
          <ul className="plain">
            {list.map((s) => (
              <li key={s.id}>
                <span>{s.text} {s.shared && <span className="chip">für alle · {s.owner}</span>}</span>
                {s.mine && <RemoveButton label={`Baustein löschen: ${s.text}`} title="Löschen" onClick={() => void remove(s.id)} />}
              </li>
            ))}
          </ul>
          <div className="inline-form">
            <input aria-label="Neuer Textbaustein" placeholder="Neuer Textbaustein" maxLength={500} value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(text); } }} />
            <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />für alle</label>
            <button type="button" disabled={!text.trim()} onClick={() => void add(text)}>Speichern</button>
          </div>
        </div>
      )}
    </div>
  );
}
