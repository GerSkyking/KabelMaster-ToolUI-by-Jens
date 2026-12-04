import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { registerSW } from "virtual:pwa-register";
import { App } from "./App";
import { AuthProvider } from "./auth";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./install"; // Installations-Ereignis früh abfangen
import "./styles.css"; // Tokens, Bedienelemente, App-Hülle, Bereiche
import "./planning.css"; // Einkauf, Whiteboard, Kalender, Tagesbericht

registerSW({ immediate: true });
// Browser bitten, den lokalen Speicher (Offline-Daten, nicht übertragene Änderungen) nicht von selbst zu löschen
void navigator.storage?.persist?.().catch(() => undefined);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ErrorBoundary><App /></ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
