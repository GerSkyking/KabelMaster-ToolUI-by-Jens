import { CHANGELOG } from "../changelog";
import { deDay } from "../planning";

export function NewsPage() {
  return (
    <div className="page-narrow">
      <h1>Was ist neu</h1>
      {CHANGELOG.map((release) => (
        <section className="card" key={release.version}>
          <h2>Version {release.version} <small className="muted">{deDay(release.date)}</small></h2>
          <ul>{release.items.map((item) => <li key={item}>{item}</li>)}</ul>
        </section>
      ))}
    </div>
  );
}
