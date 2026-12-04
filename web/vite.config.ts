import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "UW Kabel-Master ToolUI by Jens",
        short_name: "UW Kabel-Master",
        description: "Kabelzug und Listen - auch offline",
        lang: "de",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#f5f5f7",
        theme_color: "#0071e3",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // App-Shell offline verfÃ¼gbar; API-Aufrufe laufen nie Ã¼ber den Cache (Offline-Daten liegen in IndexedDB)
        navigateFallback: "/index.html",
        importScripts: ["push-sw.js"], // Benachrichtigungen empfangen
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest}"],
      },
    }),
  ],
  build: {
    // Ältere Tablets und Handys weiter unterstützen (Vite 8 würde sonst z. B. Safari erst ab 16.4 bedienen)
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: "vendor", test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|idb)[\\/]/ }] } } },
  },
  server: { proxy: { "/api": "http://localhost:8000" } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});

