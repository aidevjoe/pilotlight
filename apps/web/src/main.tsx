/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installChunkReloadHandler } from "./lib/chunk-reload.js";
import { preloadLocale } from "./lib/i18n/index.js";
import { registerAppServiceWorker } from "./lib/sw-update.js";
import "./styles/tokens.css";
import "./styles/app.css";

installChunkReloadHandler();

// iOS WebKit 默认不触发 CSS :active 伪类，挂一个空的 passive touchstart 监听器即可启用原生按压反馈
if (typeof document !== "undefined") {
  document.addEventListener("touchstart", () => {}, { passive: true });
}

if (import.meta.env.PROD) {
  window.addEventListener("load", () => {
    registerAppServiceWorker();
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
