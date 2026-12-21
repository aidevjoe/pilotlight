/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installChunkReloadHandler } from "./lib/chunk-reload.js";
import { preloadLocale } from "./lib/i18n/index.js";
import "./styles/tokens.css";
import "./styles/app.css";

installChunkReloadHandler();

// iOS WebKit 默认不触发 CSS :active 伪类，挂一个空的 passive touchstart 监听器即可启用原生按压反馈
if (typeof document !== "undefined") {
  document.addEventListener("touchstart", () => {}, { passive: true });
}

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

        // Standalone PWA 切回前台时节流检查新版本，避免长期驻留后台感知不到更新
        const SW_UPDATE_THROTTLE_MS = 5 * 60 * 1000;
        let lastUpdateCheckAt = Date.now();
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible") return;
          const now = Date.now();
          if (now - lastUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
          lastUpdateCheckAt = now;
          void registration.update().catch(() => {});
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
