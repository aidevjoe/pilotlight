import crypto from "node:crypto";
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

const VALUE_FLAGS = new Set(["--entry", "--platform", "--params", "--texts", "--app", "--env"]);
const scriptArg = args.find(
  (a, i) => !a.startsWith("-") && !VALUE_FLAGS.has(args[i - 1] ?? ""),
);

if (!scriptArg) {
  console.error(
    "用法: npm run dev:run -- <scripts/目录> [--entry <exportName>] [--platform android|ios|headless] [--headless] [--dry-run] [--app <pkg>] [--texts '文本1,文本2'] [--env '{\"API_TOKEN\":\"demo\"}'] [--params '{\"dryRun\":true}']",
  );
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

const effectivePlatforms = matchedEntry?.platforms ?? manifest.platforms;
const isHeadlessOnlyManifest =
  Array.isArray(effectivePlatforms) &&
  effectivePlatforms.length === 1 &&
  effectivePlatforms[0] === "headless";

const platformArg = readArg("--platform")?.trim();
const headlessFlag = args.includes("--headless");
if (platformArg && !["android", "ios", "headless"].includes(platformArg)) {
  console.error(`不支持的 --platform 值: ${platformArg}（应为 android | ios | headless）`);
  process.exit(1);
}
if (headlessFlag && platformArg && platformArg !== "headless") {
  console.error(`参数冲突：--headless 不能与 --platform ${platformArg} 同时使用`);
  process.exit(1);
}

const platform =
  headlessFlag || platformArg === "headless"
    ? "headless"
    : platformArg === "ios"
      ? "ios"
      : platformArg === "android"
        ? "android"
        : isHeadlessOnlyManifest
          ? "headless"
          : "android";
const isHeadless = platform === "headless";
const targetKind = isHeadless ? "headless" : "device";
const targetId = isHeadless ? "headless:default" : `${platform}:mock-01`;
const dryRunFlag = args.includes("--dry-run");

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
const dryRun = dryRunFlag || params.dryRun === true;
if (
  dryRunFlag &&
  params.dryRun === undefined &&
  (manifest.params?.properties?.dryRun?.type === "boolean" ||
    matchedEntry?.params?.properties?.dryRun?.type === "boolean")
) {
  params.dryRun = true;
}

const rawEnvArg = readArg("--env");
const envEntriesByName = new Map();
if (rawEnvArg) {
  const parsedEnv = JSON.parse(rawEnvArg);
  if (parsedEnv && typeof parsedEnv === "object" && !Array.isArray(parsedEnv)) {
    let seq = 1;
    for (const [name, val] of Object.entries(parsedEnv)) {
      const list = Array.isArray(val) ? val : [val];
      envEntriesByName.set(
        name,
        list.map((item) => {
          const id = `mock-env-${seq++}`;
          if (item && typeof item === "object" && "value" in item) {
            return {
              id: String(item.id ?? id),
              name,
              value: String(item.value),
              remark: item.remark ? String(item.remark) : undefined,
              status: item.status ?? "active",
            };
          }
          return { id, name, value: String(item), status: "active" };
        }),
      );
    }
  }
}

const texts = (readArg("--texts") ?? "立即签到,跳过")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let currentApp = readArg("--app") ?? manifest.targetApp?.androidPkg ?? "com.example.demo";

function createHeadlessUnsupportedProxy(namespace) {
  const makeError = (method) => {
    const err = new Error(
      `Method '${method}' requires a physical device and is not available in headless mode`,
    );
    err.name = "HeadlessUnsupportedError";
    err.code = "UNSUPPORTED_IN_HEADLESS";
    return err;
  };
  const wrap = (prefix) =>
    new Proxy(
      async () => {
        throw makeError(prefix);
      },
      {
        get(_target, prop) {
          if (prop === "then") return undefined;
          return wrap(`${prefix}.${String(prop)}`);
        },
        apply() {
          return Promise.reject(makeError(prefix));
        },
      },
    );
  return wrap(namespace);
}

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
            contents:
              "export function defineScript(def) { return def; }\n" +
              "export function defineHeadlessScript(def) { return def; }\n" +
              "export function defineDeviceScript(def) { return def; }\n",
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
  const startedAt = Date.now();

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

  const mockHttpFetch = async (url, opts = {}) => {
    const method = (opts.method ?? "GET").toUpperCase();
    console.log(`[MOCK http.fetch] ${method} ${url}`);
    return {
      ok: true,
      status: 200,
      headers: { "content-type": "application/json" },
      text: "{}",
      bodyBase64: opts.responseType === "bytes" ? Buffer.from("{}").toString("base64") : undefined,
      bytes: opts.responseType === "bytes" ? new Uint8Array(Buffer.from("{}")) : undefined,
    };
  };

  const createMockHttpClient = (sessionOpts = {}) => {
    const baseUrl = sessionOpts.baseUrl ? String(sessionOpts.baseUrl).replace(/\/+$/, "") : "";
    const resolveUrl = (url) => {
      if (!baseUrl || /^https?:\/\//i.test(url)) return url;
      return `${baseUrl}/${String(url).replace(/^\/+/, "")}`;
    };
    const fetchFn = (url, opts = {}) => mockHttpFetch(resolveUrl(url), opts);
    return {
      fetch: fetchFn,
      async getJson(url, opts = {}) {
        const res = await fetchFn(url, { ...opts, method: "GET" });
        return JSON.parse(res.text || "{}");
      },
      async postJson(url, body, opts = {}) {
        const res = await fetchFn(url, { ...opts, method: "POST", body: JSON.stringify(body) });
        return JSON.parse(res.text || "{}");
      },
      async postForm(url, fields, opts = {}) {
        const res = await fetchFn(url, {
          ...opts,
          method: "POST",
          body: new URLSearchParams(fields).toString(),
        });
        return res;
      },
      async postMultipart(url, _parts, opts = {}) {
        return fetchFn(url, { ...opts, method: "POST" });
      },
    };
  };

  const mockHttpBase = createMockHttpClient();
  const mockCrypto = {
    md5: (data, encoding = "hex") => crypto.createHash("md5").update(data).digest(encoding),
    sha1: (data, encoding = "hex") => crypto.createHash("sha1").update(data).digest(encoding),
    sha256: (data, encoding = "hex") => crypto.createHash("sha256").update(data).digest(encoding),
    sha512: (data, encoding = "hex") => crypto.createHash("sha512").update(data).digest(encoding),
    hmac: (algorithm, key, data, encoding = "hex") =>
      crypto.createHmac(algorithm, key).update(data).digest(encoding),
    aesEncrypt(plaintext, key, opts = {}) {
      const alg = opts.algorithm ?? "aes-256-gcm";
      const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(key, "utf8");
      const ivBuf = opts.iv
        ? Buffer.isBuffer(opts.iv)
          ? opts.iv
          : Buffer.from(opts.iv, "utf8")
        : crypto.randomBytes(alg.includes("gcm") ? 12 : 16);
      const cipher = crypto.createCipheriv(alg, keyBuf, ivBuf);
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const encoding = opts.encoding ?? "base64";
      return {
        ciphertext: encrypted.toString(encoding),
        iv: ivBuf.toString(encoding),
        tag: alg.includes("gcm") ? cipher.getAuthTag().toString(encoding) : undefined,
      };
    },
    aesDecrypt(ciphertext, key, iv, opts = {}) {
      const alg = opts.algorithm ?? "aes-256-gcm";
      const encoding = opts.encoding ?? "base64";
      const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(key, "utf8");
      const ivBuf = Buffer.isBuffer(iv) ? iv : Buffer.from(iv, encoding);
      const decipher = crypto.createDecipheriv(alg, keyBuf, ivBuf);
      if (alg.includes("gcm") && opts.tag) {
        decipher.setAuthTag(Buffer.from(opts.tag, encoding));
      }
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(ciphertext, encoding)),
        decipher.final(),
      ]);
      return decrypted.toString("utf8");
    },
    rsaEncrypt(plaintext, publicKeyPem, opts = {}) {
      const padding =
        opts.padding === "pkcs1"
          ? crypto.constants.RSA_PKCS1_PADDING
          : crypto.constants.RSA_PKCS1_OAEP_PADDING;
      const encrypted = crypto.publicEncrypt(
        { key: publicKeyPem, padding, oaepHash: opts.oaepHash ?? "sha256" },
        Buffer.from(plaintext, "utf8"),
      );
      return encrypted.toString(opts.encoding ?? "base64");
    },
    randomUUID: () => crypto.randomUUID(),
    randomBytes: (size, encoding = "hex") => crypto.randomBytes(size).toString(encoding),
  };

  const mockDevice = {
    async click(x, y) {
      console.log(`[MOCK device.click] (${x}, ${y})`);
    },
    async longClick(x, y, durationMs = 600) {
      console.log(`[MOCK device.longClick] (${x}, ${y}) ${durationMs}ms`);
    },
    async doubleClick(x, y) {
      console.log(`[MOCK device.doubleClick] (${x}, ${y})`);
    },
    async swipe(x1, y1, x2, y2, durationSec = 0.5) {
      console.log(`[MOCK device.swipe] (${x1},${y1}) -> (${x2},${y2}) in ${durationSec}s`);
    },
    async swipePoints(points, durationSec = 0.5) {
      console.log(`[MOCK device.swipePoints] ${points.length} pts in ${durationSec}s`);
    },
    async scroll(direction, distance = 0.5) {
      console.log(`[MOCK device.scroll] ${direction} (${distance})`);
    },
    async back() {
      console.log("[MOCK device.back]");
    },
    async home() {
      currentApp = "com.android.systemui";
      console.log("[MOCK device.home]");
    },
    async pressKey(key) {
      console.log(`[MOCK device.pressKey] ${key}`);
    },
    app: {
      async start(pkg, url) {
        currentApp = pkg;
        console.log(`[MOCK device.app.start] ${pkg}${url ? ` (${url})` : ""}`);
      },
      async stop(pkg) {
        console.log(`[MOCK device.app.stop] ${pkg}`);
      },
      async openUrl(url, pkg) {
        console.log(`[MOCK device.app.openUrl] ${url}${pkg ? ` (${pkg})` : ""}`);
      },
      async waitFor(pkgOrRegex) {
        console.log(`[MOCK device.app.waitFor] ${String(pkgOrRegex)}`);
        return true;
      },
    },
    clipboard: {
      async get() {
        return "";
      },
      async set(text) {
        console.log(`[MOCK device.clipboard.set] ${text}`);
      },
    },
    async inputText(text) {
      console.log(`[MOCK device.inputText] ${text}`);
    },
    async clearText() {
      console.log("[MOCK device.clearText]");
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
  };

  const mockScreen = {
    async read(opts) {
      return buildSnapshot(opts?.source ?? "auto");
    },
    async find(matcher) {
      return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
    },
    async findAll(matcher) {
      return buildSnapshot("auto").nodes.filter((n) => matchNode(n, matcher));
    },
    async click(matcher) {
      const hit = buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
      if (hit) console.log(`[MOCK screen.click] "${hit.text}" @ (${hit.center.x}, ${hit.center.y})`);
      return hit;
    },
    async waitFor(matcher) {
      return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
    },
    async waitAndClick(matcher) {
      const hit = buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
      if (hit) console.log(`[MOCK screen.waitAndClick] "${hit.text}" @ (${hit.center.x}, ${hit.center.y})`);
      return hit;
    },
    async waitGone() {
      return true;
    },
    async waitAny(matchers) {
      const nodes = buildSnapshot("auto").nodes;
      for (const [key, matcher] of Object.entries(matchers)) {
        const hit = nodes.find((n) => matchNode(n, matcher));
        if (hit) return { key, node: hit };
      }
      return null;
    },
    async scrollUntil(matcher) {
      return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
    },
    async hierarchy() {
      return `<hierarchy>${texts.map((t) => `<node text="${t}" />`).join("")}</hierarchy>`;
    },
  };

  const ctx = {
    device: isHeadless ? createHeadlessUnsupportedProxy("device") : mockDevice,
    screen: isHeadless ? createHeadlessUnsupportedProxy("screen") : mockScreen,
    async sleep(ms) {
      await new Promise((r) => setTimeout(r, Math.min(ms, 50)));
    },
    async sleepRandom(minMs, maxMs) {
      const ms = minMs + Math.random() * Math.max(0, maxMs - minMs);
      await new Promise((r) => setTimeout(r, Math.min(ms, 50)));
    },
    async waitForHuman(message, opts = {}) {
      console.log(`[MOCK waitForHuman] ${opts.title ? `${opts.title}: ` : ""}${message}`);
      return { resumed: true, action: "continue", waitedMs: 0 };
    },
    signal: abortController.signal,
    run: {
      runId: `mock-run-${startedAt}`,
      entryId: matchedEntry?.id,
      dryRun,
      targetKind,
      targetId,
      startedAt,
    },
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
        const rec = kvStore.get(key);
        if (!rec) return undefined;
        if (rec.expiresAt && Date.now() > rec.expiresAt) {
          kvStore.delete(key);
          return undefined;
        }
        return rec.value;
      },
      async set(key, value, opts) {
        const expiresAt = opts?.ttlSec ? Date.now() + opts.ttlSec * 1000 : undefined;
        kvStore.set(key, { value, expiresAt });
      },
      async delete(key) {
        kvStore.delete(key);
      },
      async list(prefix = "") {
        const out = {};
        const now = Date.now();
        for (const [k, rec] of kvStore.entries()) {
          if (rec.expiresAt && now > rec.expiresAt) {
            kvStore.delete(k);
            continue;
          }
          if (!prefix || k.startsWith(prefix)) {
            out[k] = rec.value;
          }
        }
        return out;
      },
    },
    env: {
      async get(name) {
        const list = envEntriesByName.get(name) ?? [];
        return list.find((e) => e.status === "active")?.value;
      },
      async list(name) {
        const list = envEntriesByName.get(name) ?? [];
        return list.filter((e) => e.status === "active").map((e) => ({ ...e }));
      },
      async markStatus(id, status, message) {
        console.log(`[MOCK env.markStatus] id=${id} status=${status}${message ? ` (${message})` : ""}`);
        for (const list of envEntriesByName.values()) {
          const hit = list.find((e) => e.id === id);
          if (hit) hit.status = status;
        }
      },
    },
    notify: {
      async send(msg) {
        const payload = typeof msg === "string" ? { body: msg } : msg;
        console.log("[MOCK notify.send]", payload);
      },
    },
    http: {
      ...mockHttpBase,
      createSession(opts = {}) {
        return createMockHttpClient(opts);
      },
    },
    crypto: mockCrypto,
    params,
  };

  console.log(
    `\n=== 本地模拟运行: ${manifest.id} (export=${entryExport}, platform=${platform}, targetKind=${targetKind}, targetId=${targetId}${dryRun ? ", dryRun=true" : ""}) ===`,
  );
  const result = await runFn(ctx);
  console.log("\n=== 返回结果 ===");
  console.log(JSON.stringify(result, null, 2));
} finally {
  fs.rmSync(tmpBundle, { force: true });
}
