import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installChunkReloadHandler } from "./lib/chunk-reload.js";
import "./styles/tokens.css";
import "./styles/app.css";

installChunkReloadHandler();

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
