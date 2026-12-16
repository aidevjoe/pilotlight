/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installChunkReloadHandler } from "./lib/chunk-reload.js";
import { preloadLocale } from "./lib/i18n/index.js";
import "./styles/tokens.css";
import "./styles/app.css";

installChunkReloadHandler();

if (import.meta.env.PROD && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              window.dispatchEvent(new CustomEvent("pilot:sw-update"));
            }
          });
        });
      })
      .catch(() => {
        // Ignore service worker registration failures in restricted environments
      });
  });
}

const rootEl = document.getElementById("root");
if (rootEl) {
  void preloadLocale().finally(() => {
    createRoot(rootEl).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
}
