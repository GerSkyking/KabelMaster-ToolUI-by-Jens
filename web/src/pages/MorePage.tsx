import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { Icon } from "../components/Icon";
import { GROUP_LABEL, NavItem, grouped } from "../navigation";

/** „Mehr“-Seite für das Handy: alle Bereiche als große Zeilen, nach Gruppen geordnet. */
export function MorePage({ items, onSignOut }: { items: NavItem[]; onSignOut: () => void }) {
  const { user } = useAuth();
  return (
    <div className="page-narrow">
      <h1>Mehr</h1>
      {grouped(items).map(([g, list]) => (
        <section className="more-section" key={g} aria-labelledby={`more-${g}`}>
          <h2 className="section-label" id={`more-${g}`}>{GROUP_LABEL[g]}</h2>
          <div className="card list-card">
            <ul className="plain more-list">
              {list.map((i) => (
                <li key={i.to}>
                  <Link to={i.to}><Icon name={i.icon} /><span>{i.label}</span><span className="chev" aria-hidden="true">›</span></Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ))}
      <section className="more-section">
        <div className="card list-card">
          <p className="muted pad-sm">Angemeldet als <b>{user?.display_name || user?.username}</b></p>
          <button className="wide-button danger" onClick={onSignOut}><Icon name="logout" size={18} /> Abmelden</button>
        </div>
      </section>
    </div>
  );
}
