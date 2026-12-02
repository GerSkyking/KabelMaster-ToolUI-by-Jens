import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { Icon } from "../components/Icon";
import { NavItem } from "../navigation";

/** „Mehr“-Seite für das Handy: alle Bereiche als große Zeilen. */
export function MorePage({ items, onSignOut }: { items: NavItem[]; onSignOut: () => void }) {
  const { user } = useAuth();
  return (
    <div className="page-narrow">
      <h1>Mehr</h1>
      <section className="card list-card">
        <ul className="plain more-list">
          {items.map((i) => (
            <li key={i.to}>
              <Link to={i.to}><Icon name={i.icon} /><span>{i.label}</span><span className="chev">›</span></Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="card list-card">
        <p className="muted pad-sm">Angemeldet als <b>{user?.display_name || user?.username}</b></p>
        <button className="wide-button danger" onClick={onSignOut}><Icon name="logout" size={18} /> Abmelden</button>
      </section>
    </div>
  );
}
