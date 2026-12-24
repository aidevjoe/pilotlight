import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const appVersion = JSON.parse(readFileSync(path.resolve(rootDir, "package.json"), "utf8"))
  .version as string;

/**
 * 构建后基于 dist/index.html 与 dist/sw.js 计算确定性构建指纹，
 * 同步注入 index.html 的 <meta name="pilotlight-build"> 与 sw.js 的 SW_BUILD/CACHE，
 * 实现自动回收旧版静态缓存并杜绝同版本误弹 PWA 更新横幅。
 */
function pilotlightSwVersionPlugin(): Plugin {
  return {
    name: "pilotlight-sw-version",
    apply: "build",
    closeBundle() {
      const distDir = path.resolve(rootDir, "dist");
      const indexHtmlPath = path.join(distDir, "index.html");
      const swPath = path.join(distDir, "sw.js");
      if (!existsSync(indexHtmlPath) || !existsSync(swPath)) return;

      const indexHtml = readFileSync(indexHtmlPath, "utf8");
      const swSource = readFileSync(swPath, "utf8");
      const digest = createHash("sha256")
        .update(appVersion)
        .update("\0")
        .update(indexHtml)
        .update("\0")
        .update(swSource)
        .digest("hex")
        .slice(0, 10);
      const buildId = `${appVersion}-${digest}`;

      const nextSw = swSource.replaceAll("__PILOTLIGHT_SW_BUILD__", buildId);
      writeFileSync(swPath, nextSw, "utf8");

      const metaTag = `<meta name="pilotlight-build" content="${buildId}" />`;
      const nextHtml = indexHtml.includes('name="pilotlight-build"')
        ? indexHtml.replace(/<meta\s+name="pilotlight-build"\s+content="[^"]*"\s*\/?>/, metaTag)
        : indexHtml.replace("</head>", `    ${metaTag}\n  </head>`);
      writeFileSync(indexHtmlPath, nextHtml, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), pilotlightSwVersionPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  resolve: {
    alias: {
      "@pilot/contracts": path.resolve(rootDir, "../../packages/contracts/src/index.ts"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8765",
      "/healthz": "http://127.0.0.1:8765",
      "/ws": {
        target: "ws://127.0.0.1:8765",
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "react-vendor";
          }
          if (id.includes("node_modules/lucide-react/")) {
            return "icons-vendor";
          }
          if (id.includes("node_modules/@codemirror/") || id.includes("node_modules/@lezer/")) {
            return "codemirror-vendor";
          }
          return undefined;
        },
      },
    },
  },
});
