// Einführung beim ersten Anmelden und Hinweis nach einem Update. Beides merkt sich das Gerät.
import { useState } from "react";
import { Link } from "react-router-dom";
import { APP_VERSION } from "../changelog";
import { hasFeature, useEdition } from "../edition";
import { useStored } from "../planning";
import { RemoveButton } from "./Controls";

interface Step { title: string; text: string; feature?: string }

const STEPS: Step[] = [
  { title: "Projekte und Listen", text: "Unter „Projekte“ legst du ein Projekt an, lädst die Excel- oder LibreOffice-Datei hoch und machst daraus eine Liste. In jedem Projekt führt die Leiste oben zu allen Bereichen." },
  { title: "Heute", text: "„Heute“ zeigt, was ansteht: Termine, Mängel, Erwähnungen und fehlende Berichte. Mit der Lupe oben durchsuchst du alle Projekte.", feature: "today" },
  { title: "Auf der Baustelle", text: "Listen funktionieren auch ohne Netz und gleichen sich später ab. Installiere die App über „Zum Startbildschirm hinzufügen“ im Browser-Menü." },
  { title: "Dein Konto", text: "Unter „Konto“ schaltest du die Zwei-Faktor-Anmeldung und Benachrichtigungen ein und wählst Excel oder LibreOffice für Downloads. Die „Hilfe“ erklärt alles Weitere." },
];

export function Welcome({ userId }: { userId: number }) {
  const edition = useEdition();
  const [done, setDone] = useStored<string>(`uwkm.welcome.${userId}`, "");
  const [seen, setSeen] = useStored<string>("uwkm.version", "");
  const [step, setStep] = useState(0);
  const steps = STEPS.filter((s) => !s.feature || hasFeature(edition, s.feature));
  const finish = () => { setDone("1"); setSeen(APP_VERSION); };

  if (!done) {
    const current = steps[Math.min(step, steps.length - 1)];
    return (
      <section className="card welcome" aria-label="Einführung">
        <div className="card-head">
          <h2>{current.title}</h2>
          <span className="muted small">{step + 1} / {steps.length}</span>
        </div>
        <p>{current.text}</p>
        <div className="form-actions">
          <button type="button" className="ghost" onClick={finish}>Überspringen</button>
          {step > 0 && <button type="button" onClick={() => setStep(step - 1)}>Zurück</button>}
          <button type="button" className="primary" onClick={() => (step + 1 < steps.length ? setStep(step + 1) : finish())}>
            {step + 1 < steps.length ? "Weiter" : "Los geht’s"}
          </button>
        </div>
      </section>
    );
  }
  if (seen === APP_VERSION) return null;
  return (
    <div className="banner">
      <span><b>Neu in Version {APP_VERSION}.</b> <Link to="/neu" onClick={() => setSeen(APP_VERSION)}>Ansehen</Link></span>
      <span className="spacer" />
      <RemoveButton label="Hinweis schließen" title="Schließen" onClick={() => setSeen(APP_VERSION)} />
    </div>
  );
}
