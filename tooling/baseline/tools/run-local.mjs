import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const scriptArg = args.find(
  (a, i) => !a.startsWith("-") && !["--entry", "--platform", "--params", "--texts", "--app"].includes(args[i - 1] ?? ""),
);

if (!scriptArg) {
  console.error("用法: npm run dev:run -- <scripts/目录> [--entry <exportName>] [--platform android|ios] [--app <pkg>] [--texts '文本1,文本2'] [--params '{\"dryRun\":true}']");
  process.exit(1);
}

const scriptDir = path.resolve(repoRoot, scriptArg);
const manifestPath = path.join(scriptDir, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`未找到 manifest.json: ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const entryPath = path.resolve(scriptDir, manifest.entry || "index.ts");
const entryArg = readArg("--entry");
const matchedEntry = Array.isArray(manifest.entries)
  ? manifest.entries.find((e) => e.id === entryArg || e.exportName === entryArg)
  : undefined;
const entryExport = matchedEntry?.exportName ?? entryArg ?? "default";
const platform = readArg("--platform") === "ios" ? "ios" : "android";

function extractDefaultParams(schema) {
  const out = {};
  const props = schema?.properties;
  if (props && typeof props === "object") {
    for (const [k, def] of Object.entries(props)) {
      if (def && typeof def === "object" && "default" in def) {
        out[k] = def.default;
      }
    }
  }
  return out;
}

const cliParams = JSON.parse(readArg("--params") ?? "{}");
const params = {
  ...extractDefaultParams(manifest.params),
  ...extractDefaultParams(matchedEntry?.params),
  ...cliParams,
};
const texts = (readArg("--texts") ?? "立即签到,跳过")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let currentApp = readArg("--app") ?? manifest.targetApp?.androidPkg ?? "com.example.demo";

const tmpBundle = path.join(os.tmpdir(), `pilot-local-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);

try {
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: tmpBundle,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    charset: "utf8",
    plugins: [
      {
        name: "pilot-sdk-mock-shim",
        setup(build) {
          build.onResolve({ filter: /^@pilot\/script-sdk$/ }, () => ({
            path: "pilot-script-sdk-shim",
            namespace: "pilot-sdk-shim",
          }));
          build.onLoad({ filter: /.*/, namespace: "pilot-sdk-shim" }, () => ({
            contents: "export function defineScript(def) { return def; }\n",
            loader: "js",
          }));
        },
      },
    ],
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(tmpBundle).href);
  const target = mod[entryExport] ?? mod.default;
  const runFn = typeof target === "function" ? target : target?.run;
  if (typeof runFn !== "function") {
    throw new Error(`未在 ${manifest.entry} 中找到可执行的导出 '${entryExport}'`);
  }

  const kvStore = new Map();
  const abortController = new AbortController();

  const buildSnapshot = (readSource = "auto") => ({
    width: 1080,
    height: 2400,
    packageName: currentApp,
    source: readSource === "tree" ? "ui" : readSource === "ocr" ? "ocr" : "mixed",
    capturedAt: Date.now(),
    nodes: texts.map((text, idx) => {
      const top = 300 + idx * 160;
      const bottom = top + 90;
      return {
        text,
        bounds: [240, top, 840, bottom],
        source: readSource === "tree" ? "ui" : "ocr",
        score: 0.99,
        center: { x: 540, y: Math.round((top + bottom) / 2) },
        clickable: true,
      };
    }),
  });

  const matchNode = (node, matcher) => {
    if (matcher.text !== undefined) {
      if (typeof matcher.text === "string" && node.text !== matcher.text) return false;
      if (matcher.text instanceof RegExp && !matcher.text.test(node.text)) return false;
    }
    if (matcher.textContains && !node.text.includes(matcher.textContains)) return false;
    if (matcher.clickable !== undefined && Boolean(node.clickable) !== matcher.clickable) return false;
    return true;
  };

  const ctx = {
    device: {
      async click(x, y) {
        console.log(`[MOCK device.click] (${x}, ${y})`);
      },
      async swipe(x1, y1, x2, y2, durationSec = 0.5) {
        console.log(`[MOCK device.swipe] (${x1},${y1}) -> (${x2},${y2}) in ${durationSec}s`);
      },
      async swipePoints(points, durationSec = 0.5) {
        console.log(`[MOCK device.swipePoints] ${points.length} pts in ${durationSec}s`);
      },
      async back() {
        console.log("[MOCK device.back]");
      },
      async home() {
        currentApp = "com.android.systemui";
        console.log("[MOCK device.home]");
      },
      app: {
        async start(pkg, url) {
          currentApp = pkg;
          console.log(`[MOCK device.app.start] ${pkg}${url ? ` (${url})` : ""}`);
        },
        async stop(pkg) {
          console.log(`[MOCK device.app.stop] ${pkg}`);
        },
      },
      async inputText(text) {
        console.log(`[MOCK device.inputText] ${text}`);
      },
      async shell(command) {
        console.log(`[MOCK device.shell] ${command}`);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
      async info() {
        return {
          deviceId: `${platform}:mock-01`,
          platform,
          name: platform === "ios" ? "Mock iPhone" : "Mock Android",
          width: 1080,
          height: 2400,
        };
      },
      async size() {
        return { width: 1080, height: 2400 };
      },
      async currentApp() {
        return currentApp;
      },
      async screenshot() {
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
    },
    screen: {
      async read(opts) {
        return buildSnapshot(opts?.source ?? "auto");
      },
      async find(matcher) {
        return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
      },
      async findAll(matcher) {
        return buildSnapshot("auto").nodes.filter((n) => matchNode(n, matcher));
      },
      async waitFor(matcher) {
        return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
      },
      async hierarchy() {
        return `<hierarchy>${texts.map((t) => `<node text="${t}" />`).join("")}</hierarchy>`;
      },
    },
    async sleep(ms) {
      await new Promise((r) => setTimeout(r, Math.min(ms, 50)));
    },
    signal: abortController.signal,
    log: {
      debug: (msg, meta) => console.log(`[DEBUG] ${msg}`, meta ?? ""),
      info: (msg, meta) => console.log(`[INFO]  ${msg}`, meta ?? ""),
      warn: (msg, meta) => console.log(`[WARN]  ${msg}`, meta ?? ""),
      error: (msg, meta) => console.log(`[ERROR] ${msg}`, meta ?? ""),
      act: (action, reason, meta) => console.log(`[ACT]   · ${action}｜因为${reason}`, meta ?? ""),
      decide: (decision, reason, meta) => console.log(`[DECIDE] · 判定 ${decision}｜因为${reason}`, meta ?? ""),
    },
    store: {
      async get(key) {
        return kvStore.get(key);
      },
      async set(key, value) {
        kvStore.set(key, value);
      },
      async delete(key) {
        return kvStore.delete(key);
      },
    },
    notify: {
      async send(msg) {
        const payload = typeof msg === "string" ? { body: msg } : msg;
        console.log("[MOCK notify.send]", payload);
      },
    },
    http: {
      async fetch(url, opts = {}) {
        console.log(`[MOCK http.fetch] ${opts.method ?? "GET"} ${url}`);
        // 与真实 HttpResponse 保持一致：只有 status / ok / headers / text
        return {
          ok: true,
          status: 200,
          headers: {},
          text: "{}",
        };
      },
    },
    params,
  };

  console.log(`\n=== 本地模拟运行: ${manifest.id} (export=${entryExport}, platform=${platform}) ===`);
  const result = await runFn(ctx);
  console.log("\n=== 返回结果 ===");
  console.log(JSON.stringify(result, null, 2));
} finally {
  fs.rmSync(tmpBundle, { force: true });
}
