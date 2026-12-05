// Baustelle und Hotel eines Projekts: ein Tipp startet die Navigation; die Adressen werden direkt hier gepflegt.
import { FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { Places, routeUrl } from "../places";
import { Icon } from "./Icon";

export function RouteLink({ label, address, name }: { label: string; address: string; name?: string }) {
  return (
    <a className="button route" href={routeUrl(address)} target="_blank" rel="noreferrer" title={`Navigation starten: ${address}`}>
      <Icon name="route" size={18} />
      <span><b>{label}</b><small>{name ? `${name} · ${address}` : address}</small></span>
    </a>
  );
}

function PlaceFields({ form, onChange }: { form: Places; onChange: (form: Places) => void }) {
  const set = (patch: Partial<Places>) => onChange({ ...form, ...patch });
  return (
    <div className="inline-form">
      <label>Adresse der Baustelle<input value={form.site_address} maxLength={300} placeholder="Straße, PLZ Ort" onChange={(e) => set({ site_address: e.target.value })} /></label>
      <label>Hotel (Name)<input value={form.hotel_name} maxLength={200} onChange={(e) => set({ hotel_name: e.target.value })} /></label>
      <label>Adresse des Hotels<input value={form.hotel_address} maxLength={300} placeholder="Straße, PLZ Ort" onChange={(e) => set({ hotel_address: e.target.value })} /></label>
    </div>
  );
}

/** Adressen unter „Einstellungen“: immer sichtbar, ändern darf, wer im Projekt bearbeiten darf. */
export function AddressCard({ projectId, places, canEdit, onSaved }: { projectId: number; places: Places; canEdit: boolean; onSaved: () => void }) {
  const { site_address, hotel_name, hotel_address } = places;
  const [form, setForm] = useState<Places>({ site_address, hotel_name, hotel_address });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => setForm({ site_address, hotel_name, hotel_address }), [site_address, hotel_name, hotel_address]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/projects/${projectId}/places`, { method: "PUT", body: form });
      setError("");
      setMessage("Adressen gespeichert.");
      onSaved();
    } catch (err) {
      setMessage("");
      setError(errorText(err));
    }
  };

  return (
    <section className="card">
      <h2>Adressen</h2>
      {error && <p className="error">{error}</p>}
      {message && <p className="ok">{message}</p>}
      {canEdit && (
        <form onSubmit={(e) => void save(e)}>
          <PlaceFields form={form} onChange={(next) => { setForm(next); setMessage(""); }} />
          <div className="inline-form"><button className="primary">Adressen speichern</button></div>
        </form>
      )}
      <div className="place-bar">
        {site_address && <RouteLink label="Zur Baustelle" address={site_address} />}
        {hotel_address && <RouteLink label="Zum Hotel" address={hotel_address} name={hotel_name} />}
      </div>
      {!canEdit && !site_address && !hotel_address && <p className="muted">Noch keine Adresse eingetragen.</p>}
    </section>
  );
}

export function PlaceBar({ projectId, places, canEdit, onSaved }: { projectId: number; places: Places; canEdit: boolean; onSaved: () => void }) {
  const [form, setForm] = useState<Places | null>(null);
  const [error, setError] = useState("");
  const empty = !places.site_address && !places.hotel_address;
  if (empty && !canEdit) return null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/api/projects/${projectId}/places`, { method: "PUT", body: form });
      setForm(null);
      setError("");
      onSaved();
    } catch (err) {
      setError(errorText(err));
    }
  };

  if (form) {
    return (
      <form className="card" onSubmit={(e) => void save(e)}>
        <h3>Adressen</h3>
        {error && <p className="error">{error}</p>}
        <PlaceFields form={form} onChange={setForm} />
        <div className="inline-form">
          <button className="primary">Speichern</button>
          <button type="button" onClick={() => { setForm(null); setError(""); }}>Abbrechen</button>
        </div>
      </form>
    );
  }
  return (
    <div className="place-bar">
      {places.site_address && <RouteLink label="Zur Baustelle" address={places.site_address} />}
      {places.hotel_address && <RouteLink label="Zum Hotel" address={places.hotel_address} name={places.hotel_name} />}
      {canEdit && <button type="button" onClick={() => setForm({ ...places })}>{empty ? "Baustellen- und Hoteladresse eintragen" : "Adressen ändern"}</button>}
    </div>
  );
}
