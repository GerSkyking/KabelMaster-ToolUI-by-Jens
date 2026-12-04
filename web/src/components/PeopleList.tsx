// Vorschlagsliste für ein Eingabefeld (list="…"); Warnungen, wenn ein Verzeichnis nicht antwortet.
import { DirectoryPerson, personLabel } from "../people";

export function PeopleList({ id, people, by }: { id: string; people: DirectoryPerson[]; by: "username" | "name" }) {
  return (
    <datalist id={id}>
      {people.map((p) => (by === "username"
        ? <option key={p.username} value={p.username}>{p.name}</option>
        : <option key={p.username} value={personLabel(p)}>{p.username}</option>))}
    </datalist>
  );
}

export function DirectoryWarnings({ warnings }: { warnings: string[] }) {
  return warnings.length ? <p className="warn small" role="status">{warnings.join(" ")}</p> : null;
}
