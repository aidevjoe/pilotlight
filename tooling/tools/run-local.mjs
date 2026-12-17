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

const VALUE_FLAGS = new Set([
  "--entry",
  "--platform",
  "--params",
  "--texts",
  "--app",
  "--env",
  "--approval",
  "--http-mock",
  "--http-record",
  "--screen-mock",
  "--expect-status",
  "--expect-output",
  "--expect-http-calls",
]);
const scriptArg = args.find(
  (a, i) => !a.startsWith("-") && !VALUE_FLAGS.has(args[i - 1] ?? ""),
);

if (!scriptArg) {
  console.error(
    'Usage: npm run dev:run -- <scripts/dir> [--entry <exportName>] [--platform android|ios|headless] [--headless] [--dry-run] [--app <pkg>] [--texts \'Text 1,Text 2\'] [--env \'{"API_TOKEN":"demo"}\'] [--params \'{"dryRun":true}\'] [--approval \'{"action":"approve","values":{},"payload":{}}\'] [--http-mock <file.json>] [--strict-http-mock] [--http-record <file.json>] [--screen-mock <file.json>] [--expect-status <status>] [--expect-output <json>] [--expect-http-calls <N|>=N>]',
  );
  process.exit(1);
}

const scriptDir = path.resolve(repoRoot, scriptArg);
const manifestPath = path.join(scriptDir, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`manifest.json not found: ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const entryPath = path.resolve(scriptDir, manifest.entry || "index.ts");
const entryArg = readArg("--entry");
const matchedEntry = Array.isArray(manifest.entries)
  ? manifest.entries.find((e) => e.id === entryArg || e.exportName === entryArg)
  : undefined;
const entryExport = matchedEntry?.exportName ?? matchedEntry?.id ?? entryArg ?? "default";

const effectivePlatforms = matchedEntry?.platforms ?? manifest.platforms;
const isHeadlessOnlyManifest =
  Array.isArray(effectivePlatforms) &&
  effectivePlatforms.length === 1 &&
  effectivePlatforms[0] === "headless";

const platformArg = readArg("--platform")?.trim();
const headlessFlag = args.includes("--headless");
if (platformArg && !["android", "ios", "headless"].includes(platformArg)) {
  console.error(`Unsupported --platform value: ${platformArg} (expected android | ios | headless)`);
  process.exit(1);
}
if (headlessFlag && platformArg && platformArg !== "headless") {
  console.error(`Conflicting flags: --headless cannot be combined with --platform ${platformArg}`);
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

const texts = (readArg("--texts") ?? "Check In,Skip")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let currentApp = readArg("--app") ?? manifest.targetApp?.androidPkg ?? "com.example.demo";

// Optional HTTP mock playback / recording fixtures
const httpMockArg = readArg("--http-mock");
const strictHttpMock = args.includes("--strict-http-mock");
const httpRecordArg = readArg("--http-record");
const httpMockRules = [];
if (httpMockArg) {
  const fixturePath = path.resolve(repoRoot, httpMockArg);
  if (!fs.existsSync(fixturePath)) {
    console.error(`HTTP mock fixture not found: ${fixturePath}`);
    process.exit(1);
  }
  const rawFixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const list = Array.isArray(rawFixture)
    ? rawFixture
    : Array.isArray(rawFixture?.rules)
      ? rawFixture.rules
      : Array.isArray(rawFixture?.entries)
        ? rawFixture.entries
        : null;
  if (!list) {
    console.error(
      `Invalid --http-mock fixture (expected array or { rules: [...] }): ${fixturePath}`,
    );
    process.exit(1);
  }
  for (const item of list) {
    if (item && typeof item === "object") {
      httpMockRules.push({ ...item, _used: false });
    }
  }
}

// Optional Screen mock fixture (single snapshot or sequence of frames)
const screenMockArg = readArg("--screen-mock");
let screenMockFrames = null;
let screenMockFrameIndex = 0;
let screenMockBaseDir = repoRoot;
if (screenMockArg) {
  const fixturePath = path.resolve(repoRoot, screenMockArg);
  if (!fs.existsSync(fixturePath)) {
    console.error(`Screen mock fixture not found: ${fixturePath}`);
    process.exit(1);
  }
  screenMockBaseDir = path.dirname(fixturePath);
  const rawFixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  if (Array.isArray(rawFixture)) {
    screenMockFrames = rawFixture;
  } else if (Array.isArray(rawFixture?.frames)) {
    screenMockFrames = rawFixture.frames;
  } else if (rawFixture && typeof rawFixture === "object") {
    screenMockFrames = [rawFixture];
  } else {
    console.error(`Invalid --screen-mock fixture: ${fixturePath}`);
    process.exit(1);
  }
}

// Optional CI assertions
const expectStatusArg = readArg("--expect-status")?.trim();
const expectOutputArg = readArg("--expect-output");
const expectOutputExpected =
  expectOutputArg !== undefined ? JSON.parse(expectOutputArg) : undefined;
const expectHttpCallsArg = readArg("--expect-http-calls")?.trim();

function matchesUrlPattern(url, rule) {
  if (rule.urlRegex) {
    const re = new RegExp(rule.urlRegex);
    return re.test(url);
  }
  if (!rule.url) return true;
  const pattern = String(rule.url);
  if (pattern.length >= 2 && pattern.startsWith("/") && pattern.lastIndexOf("/") > 0) {
    const lastSlash = pattern.lastIndexOf("/");
    const body = pattern.slice(1, lastSlash);
    const flags = pattern.slice(lastSlash + 1);
    try {
      return new RegExp(body, flags).test(url);
    } catch {
      // fall through to substring check
    }
  }
  return url === pattern || url.includes(pattern);
}

function deepSubsetMatch(actual, expected, pathPrefix = "output") {
  if (expected === null || typeof expected !== "object") {
    if (Object.is(actual, expected)) return [];
    return [`${pathPrefix}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return [`${pathPrefix}: expected array, got ${JSON.stringify(actual)}`];
    }
    if (actual.length !== expected.length) {
      return [`${pathPrefix}.length: expected ${expected.length}, got ${actual.length}`];
    }
    const errs = [];
    for (let i = 0; i < expected.length; i++) {
      errs.push(...deepSubsetMatch(actual[i], expected[i], `${pathPrefix}[${i}]`));
    }
    return errs;
  }
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
    return [`${pathPrefix}: expected object, got ${JSON.stringify(actual)}`];
  }
  const errs = [];
  for (const [key, expVal] of Object.entries(expected)) {
    errs.push(...deepSubsetMatch(actual[key], expVal, `${pathPrefix}.${key}`));
  }
  return errs;
}

function checkHttpCallsExpectation(actualCount, spec) {
  const m = /^(>=|<=|>|<|==|=)?\s*(\d+)$/.exec(spec);
  if (!m) {
    return `Invalid --expect-http-calls format '${spec}' (expected e.g. '2', '>=1', '<=5')`;
  }
  const op = m[1] || "==";
  const target = Number(m[2]);
  const ok =
    op === ">="
      ? actualCount >= target
      : op === "<="
        ? actualCount <= target
        : op === ">"
          ? actualCount > target
          : op === "<"
            ? actualCount < target
            : actualCount === target;
  return ok ? null : `HTTP call count assertion failed: expected ${spec}, got ${actualCount}`;
}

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

const tmpBundle = path.join(
  os.tmpdir(),
  `pilot-local-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`,
);

try {
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: tmpBundle,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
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
              "export const ALL_SCRIPT_PERMISSIONS = ['device.read','device.input','device.shell','ocr.read','kv.rw','env.read','env.status','env.write','notify.send','http.outbound','ai.invoke','ssh.exec'];\n" +
              "export function defineScript(def) { return def; }\n" +
              "export function defineHeadlessScript(def) { return def; }\n" +
              "export function defineDeviceScript(def) { return def; }\n" +
              "export function isPointInNormalizedRegion(point, region, screenSize) {\n" +
              "  if (!screenSize || screenSize.width <= 0 || screenSize.height <= 0) return true;\n" +
              "  const rx = point.x / screenSize.width; const ry = point.y / screenSize.height;\n" +
              "  return rx >= region[0] && rx <= region[2] && ry >= region[1] && ry <= region[3];\n" +
              "}\n" +
              "export function matchesNode(node, matcher, screenSize) {\n" +
              "  if (matcher.text !== undefined) {\n" +
              "    if (typeof matcher.text === 'string' && node.text !== matcher.text) return false;\n" +
              "    if (matcher.text instanceof RegExp) { matcher.text.lastIndex = 0; if (!matcher.text.test(node.text ?? '')) return false; }\n" +
              "  }\n" +
              "  if (matcher.textContains !== undefined && !String(node.text ?? '').includes(matcher.textContains)) return false;\n" +
              "  if (matcher.resourceId !== undefined && node.resourceId !== matcher.resourceId) return false;\n" +
              "  if (matcher.className !== undefined && node.className !== matcher.className) return false;\n" +
              "  if (matcher.contentDesc !== undefined) {\n" +
              "    if (typeof matcher.contentDesc === 'string' && node.contentDesc !== matcher.contentDesc) return false;\n" +
              "    if (matcher.contentDesc instanceof RegExp) { matcher.contentDesc.lastIndex = 0; if (!matcher.contentDesc.test(node.contentDesc ?? '')) return false; }\n" +
              "  }\n" +
              "  if (matcher.source !== undefined && node.source !== matcher.source) return false;\n" +
              "  if (matcher.clickable !== undefined && node.clickable !== matcher.clickable) return false;\n" +
              "  if (matcher.region !== undefined && screenSize && !isPointInNormalizedRegion(node.center, matcher.region, screenSize)) return false;\n" +
              "  return true;\n" +
              "}\n",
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
    throw new Error(`Executable export '${entryExport}' not found in ${manifest.entry}`);
  }

  const kvStore = new Map();
  const abortController = new AbortController();
  const startedAt = Date.now();

  let capturedOutput;
  const getCurrentScreenFrame = () => {
    if (!screenMockFrames || screenMockFrames.length === 0) return null;
    return screenMockFrames[Math.min(screenMockFrameIndex, screenMockFrames.length - 1)];
  };
  const advanceScreenFrame = () => {
    if (screenMockFrames && screenMockFrameIndex < screenMockFrames.length - 1) {
      screenMockFrameIndex++;
    }
  };

  const buildSnapshot = (readSource = "auto") => {
    const frame = getCurrentScreenFrame();
    if (frame) {
      const width = Number(frame.width) || 1080;
      const height = Number(frame.height) || 2400;
      const pkg = frame.packageName || currentApp;
      const rawNodes = Array.isArray(frame.nodes)
        ? frame.nodes.map((n, idx) => {
            const top = 300 + idx * 160;
            const bounds = Array.isArray(n.bounds) ? n.bounds : [240, top, 840, top + 90];
            return {
              text: String(n.text ?? ""),
              bounds,
              source: n.source ?? (readSource === "tree" ? "ui" : "ocr"),
              score: n.score ?? 0.99,
              center: n.center ?? {
                x: Math.round((bounds[0] + bounds[2]) / 2),
                y: Math.round((bounds[1] + bounds[3]) / 2),
              },
              clickable: n.clickable ?? true,
              ...(n.resourceId ? { resourceId: n.resourceId } : {}),
              ...(n.className ? { className: n.className } : {}),
              ...(n.contentDesc ? { contentDesc: n.contentDesc } : {}),
            };
          })
        : (Array.isArray(frame.texts) ? frame.texts : texts).map((text, idx) => {
            const top = 300 + idx * 160;
            const bottom = top + 90;
            return {
              text: String(text),
              bounds: [240, top, 840, bottom],
              source: readSource === "tree" ? "ui" : "ocr",
              score: 0.99,
              center: { x: 540, y: Math.round((top + bottom) / 2) },
              clickable: true,
            };
          });
      return {
        width,
        height,
        packageName: pkg,
        source:
          frame.source ?? (readSource === "tree" ? "ui" : readSource === "ocr" ? "ocr" : "mixed"),
        capturedAt: Date.now(),
        nodes: rawNodes,
      };
    }
    return {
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
    };
  };

  const matchNode = (node, matcher) => {
    if (matcher.text !== undefined) {
      if (typeof matcher.text === "string" && node.text !== matcher.text) return false;
      if (matcher.text instanceof RegExp && !matcher.text.test(node.text)) return false;
    }
    if (matcher.textContains && !node.text.includes(matcher.textContains)) return false;
    if (matcher.resourceId && node.resourceId !== matcher.resourceId) return false;
    if (matcher.className && node.className !== matcher.className) return false;
    if (matcher.clickable !== undefined && Boolean(node.clickable) !== matcher.clickable)
      return false;
    return true;
  };

  const VALID_IMPERSONATE_PROFILES = new Set(["chrome", "firefox", "okhttp", "ios18"]);
  const parseMockImpersonate = (raw) => {
    if (raw === undefined || raw === null || raw === false) return undefined;
    if (typeof raw === "string" && VALID_IMPERSONATE_PROFILES.has(raw)) return raw;
    const err = new Error(
      `Unsupported impersonate profile '${String(raw)}' (supported: chrome, firefox, okhttp, ios18)`,
    );
    err.name = "InvalidImpersonateProfileError";
    err.code = "INVALID_IMPERSONATE_PROFILE";
    throw err;
  };

  const httpCallLog = [];
  const recordedHttpRules = [];

  const mockHttpFetch = async (url, opts = {}) => {
    const method = (opts.method ?? "GET").toUpperCase();
    const impersonate = parseMockImpersonate(opts.impersonate);

    if (httpMockRules.length > 0) {
      const matchedIdx = httpMockRules.findIndex((rule) => {
        if (rule.once && rule._used) return false;
        if (rule.method && String(rule.method).toUpperCase() !== method) return false;
        return matchesUrlPattern(url, rule);
      });
      if (matchedIdx !== -1) {
        const rule = httpMockRules[matchedIdx];
        rule._used = true;
        if (rule.delayMs && Number(rule.delayMs) > 0) {
          await new Promise((r) => setTimeout(r, Math.min(Number(rule.delayMs), 200)));
        }
        const status = Number(rule.status ?? 200);
        const headers = {
          "content-type": "application/json",
          ...(rule.headers && typeof rule.headers === "object" ? rule.headers : {}),
        };
        let bodyBuf;
        let text;
        if (typeof rule.bodyBase64 === "string") {
          bodyBuf = Buffer.from(rule.bodyBase64, "base64");
          text = bodyBuf.toString("utf8");
        } else if (rule.json !== undefined) {
          text = JSON.stringify(rule.json);
          bodyBuf = Buffer.from(text, "utf8");
        } else {
          text = rule.text !== undefined ? String(rule.text) : "{}";
          bodyBuf = Buffer.from(text, "utf8");
        }
        httpCallLog.push({ method, url, status, source: "mock", matchedRuleIndex: matchedIdx });
        console.log(
          `[MOCK http.fetch #${matchedIdx}] ${method} ${url} -> ${status}${impersonate ? ` [impersonate=${impersonate}]` : ""}`,
        );
        return {
          ok: status >= 200 && status < 300,
          status,
          headers,
          text,
          bodyBase64: opts.responseType === "bytes" ? bodyBuf.toString("base64") : undefined,
          bytes: opts.responseType === "bytes" ? new Uint8Array(bodyBuf) : undefined,
        };
      }
      if (strictHttpMock && !httpRecordArg) {
        throw new Error(`Strict HTTP mock: no fixture rule matched ${method} ${url}`);
      }
    }

    if (httpRecordArg) {
      console.log(
        `[RECORD http.fetch] ${method} ${url}${impersonate ? ` [impersonate=${impersonate}]` : ""}`,
      );
      const liveRes = await globalThis.fetch(url, {
        method,
        headers: opts.headers,
        body: opts.body,
        signal: opts.signal,
      });
      const rawBuf = Buffer.from(await liveRes.arrayBuffer());
      const resHeaders = {};
      liveRes.headers.forEach((v, k) => {
        resHeaders[k] = v;
      });
      const contentType = resHeaders["content-type"] || "";
      const isBinary =
        opts.responseType === "bytes" ||
        /^(image|audio|video|application\/octet-stream|application\/pdf)/i.test(contentType);
      const text = isBinary ? "" : rawBuf.toString("utf8");
      let parsedJson;
      if (!isBinary && /json/i.test(contentType)) {
        try {
          parsedJson = JSON.parse(text);
        } catch {
          parsedJson = undefined;
        }
      }
      recordedHttpRules.push({
        method,
        url,
        status: liveRes.status,
        headers: resHeaders,
        ...(isBinary
          ? { bodyBase64: rawBuf.toString("base64") }
          : parsedJson !== undefined
            ? { json: parsedJson }
            : { text }),
      });
      httpCallLog.push({ method, url, status: liveRes.status, source: "live" });
      return {
        ok: liveRes.ok,
        status: liveRes.status,
        headers: resHeaders,
        text,
        bodyBase64: opts.responseType === "bytes" ? rawBuf.toString("base64") : undefined,
        bytes: opts.responseType === "bytes" ? new Uint8Array(rawBuf) : undefined,
      };
    }

    httpCallLog.push({ method, url, status: 200, source: "default" });
    console.log(
      `[MOCK http.fetch] ${method} ${url}${impersonate ? ` [impersonate=${impersonate}]` : ""}`,
    );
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
    const cookies = new Map();
    const resolveUrl = (url) => {
      if (!baseUrl || /^https?:\/\//i.test(url)) return url;
      return `${baseUrl}/${String(url).replace(/^\/+/, "")}`;
    };
    const fetchFn = (url, opts = {}) =>
      mockHttpFetch(resolveUrl(url), { impersonate: sessionOpts.impersonate, ...opts });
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
      getCookies(_url) {
        return Object.fromEntries(cookies.entries());
      },
      getCookieHeader(_url) {
        return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      },
      setCookie(_url, cookie) {
        const pair = String(cookie).split(";")[0] ?? "";
        const eq = pair.indexOf("=");
        if (eq > 0) {
          cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
      },
      clearCookies() {
        cookies.clear();
      },
    };
  };

  const toBuf = (input) =>
    input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : Buffer.from(input, "utf8");
  const resolveAesAlg = (keyBuf, alg) => {
    if (alg) return alg;
    if (keyBuf.byteLength === 16) return "aes-128-cbc";
    if (keyBuf.byteLength === 32) return "aes-256-cbc";
    throw new Error(
      `AES key must be 16 or 32 bytes when algorithm is omitted (got ${keyBuf.byteLength})`,
    );
  };

  const mockHttpBase = createMockHttpClient();
  const mockCrypto = {
    md5: (data, encoding = "hex") => crypto.createHash("md5").update(toBuf(data)).digest(encoding),
    sha1: (data, encoding = "hex") =>
      crypto.createHash("sha1").update(toBuf(data)).digest(encoding),
    sha256: (data, encoding = "hex") =>
      crypto.createHash("sha256").update(toBuf(data)).digest(encoding),
    sha512: (data, encoding = "hex") =>
      crypto.createHash("sha512").update(toBuf(data)).digest(encoding),
    hmac: (algorithm, key, data, encoding = "hex") =>
      crypto.createHmac(algorithm, toBuf(key)).update(toBuf(data)).digest(encoding),
    aesEncrypt(plaintext, key, opts = {}) {
      const keyBuf = toBuf(key);
      const alg = resolveAesAlg(keyBuf, opts.algorithm);
      const outEnc = opts.outputEncoding ?? "base64";
      const isEcb = alg.endsWith("-ecb");
      const isGcm = alg.endsWith("-gcm");
      const ivBuf = isEcb
        ? null
        : opts.iv !== undefined
          ? toBuf(opts.iv)
          : crypto.randomBytes(isGcm ? 12 : 16);
      const cipher = crypto.createCipheriv(alg, keyBuf, ivBuf);
      const encrypted = Buffer.concat([cipher.update(toBuf(plaintext)), cipher.final()]);
      const res = { ciphertext: encrypted.toString(outEnc) };
      if (ivBuf) res.iv = ivBuf.toString(outEnc);
      if (isGcm) res.authTag = cipher.getAuthTag().toString(outEnc);
      return res;
    },
    aesDecrypt(ciphertext, key, opts = {}) {
      const keyBuf = toBuf(key);
      const alg = resolveAesAlg(keyBuf, opts.algorithm);
      const inEnc = opts.inputEncoding ?? "base64";
      const isEcb = alg.endsWith("-ecb");
      const isGcm = alg.endsWith("-gcm");
      const ivBuf = isEcb
        ? null
        : opts.iv !== undefined
          ? opts.iv instanceof Uint8Array
            ? Buffer.from(opts.iv.buffer, opts.iv.byteOffset, opts.iv.byteLength)
            : Buffer.from(opts.iv, inEnc)
          : null;
      if (!isEcb && !ivBuf) {
        throw new Error(`IV is required for ${alg} decryption`);
      }
      const decipher = crypto.createDecipheriv(alg, keyBuf, ivBuf);
      if (isGcm) {
        if (!opts.authTag) {
          throw new Error(`authTag is required for ${alg} decryption`);
        }
        const tagBuf =
          opts.authTag instanceof Uint8Array
            ? Buffer.from(opts.authTag.buffer, opts.authTag.byteOffset, opts.authTag.byteLength)
            : Buffer.from(opts.authTag, inEnc);
        decipher.setAuthTag(tagBuf);
      }
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(ciphertext, inEnc)),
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
        {
          key: publicKeyPem,
          padding,
          ...(padding === crypto.constants.RSA_PKCS1_OAEP_PADDING
            ? { oaepHash: opts.oaepHash ?? "sha256" }
            : {}),
        },
        toBuf(plaintext),
      );
      return encrypted.toString(opts.outputEncoding ?? "base64");
    },
    randomUUID: () => crypto.randomUUID(),
    randomBytes: (size, encoding = "hex") => {
      const safeSize = Math.max(1, Math.min(4096, Math.floor(size)));
      return crypto.randomBytes(safeSize).toString(encoding);
    },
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
      const frame = getCurrentScreenFrame();
      if (frame?.screenshotBase64) {
        return new Uint8Array(Buffer.from(String(frame.screenshotBase64), "base64"));
      }
      if (frame?.screenshotFile) {
        const imgPath = path.resolve(screenMockBaseDir, String(frame.screenshotFile));
        if (fs.existsSync(imgPath)) {
          return new Uint8Array(fs.readFileSync(imgPath));
        }
      }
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
      if (hit) {
        console.log(`[MOCK screen.click] "${hit.text}" @ (${hit.center.x}, ${hit.center.y})`);
        advanceScreenFrame();
      }
      return hit;
    },
    async waitFor(matcher) {
      return buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
    },
    async waitAndClick(matcher) {
      const hit = buildSnapshot("auto").nodes.find((n) => matchNode(n, matcher)) ?? null;
      if (hit) {
        console.log(
          `[MOCK screen.waitAndClick] "${hit.text}" @ (${hit.center.x}, ${hit.center.y})`,
        );
        advanceScreenFrame();
      }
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
    async findImage() {
      return null;
    },
    async findAllImages() {
      return [];
    },
    async waitImage() {
      return null;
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
      if (isHeadless) {
        const err = new Error(
          "Method 'waitForHuman' requires a physical device and is not available in headless mode",
        );
        err.name = "HeadlessUnsupportedError";
        err.code = "UNSUPPORTED_IN_HEADLESS";
        throw err;
      }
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
      pilotVersion: process.env.PILOT_VERSION?.trim() || "0.0.0-local",
      setOutput(data) {
        capturedOutput = data;
        console.log("[OUTPUT]", JSON.stringify(data));
      },
      async saveArtifact(name, content, mimeType) {
        const bytes =
          content instanceof Uint8Array ? content : Buffer.from(String(content ?? ""), "utf8");
        const resolvedMime = mimeType || (typeof content === "string" ? "text/plain" : "application/octet-stream");
        console.log(`[ARTIFACT] ${name} (${resolvedMime}, ${bytes.byteLength} bytes)`);
        return {
          artifactId: `mock-artifact-${Date.now()}`,
          name,
          mimeType: resolvedMime,
          sizeBytes: bytes.byteLength,
        };
      },
    },
    log: (() => {
      const secrets = new Set();
      const stepStack = [];
      const mask = (str) => {
        let out = String(str ?? "");
        for (const s of secrets) {
          if (s && s.length >= 4) out = out.split(s).join("***");
        }
        return out;
      };
      const makeLogger = (bindings = {}) => {
        const mergeMeta = (meta) => {
          const merged = { ...bindings, ...(meta ?? {}) };
          return Object.keys(merged).length > 0 ? merged : undefined;
        };
        const stepPrefix = () => (stepStack.length > 0 ? `[${stepStack.join(" > ")}] ` : "");
        const api = {
          debug: (msg, meta) => console.log(`[DEBUG] ${stepPrefix()}${mask(msg)}`, mergeMeta(meta) ?? ""),
          info: (msg, meta) => console.log(`[INFO]  ${stepPrefix()}${mask(msg)}`, mergeMeta(meta) ?? ""),
          warn: (msg, meta) => console.log(`[WARN]  ${stepPrefix()}${mask(msg)}`, mergeMeta(meta) ?? ""),
          error: (msg, meta) => console.log(`[ERROR] ${stepPrefix()}${mask(msg)}`, mergeMeta(meta) ?? ""),
          act: (action, reason, meta) =>
            console.log(
              `[ACT]   ${stepPrefix()}${mask(action)}${reason ? ` | reason: ${mask(reason)}` : ""}`,
              mergeMeta(meta) ?? "",
            ),
          decide: (decision, reason, meta) =>
            console.log(
              `[DECIDE] ${stepPrefix()}${mask(decision)}${reason ? ` | reason: ${mask(reason)}` : ""}`,
              mergeMeta(meta) ?? "",
            ),
          async step(title, fn, meta) {
            const label = String(title ?? "").trim() || "step";
            stepStack.push(label);
            const t0 = Date.now();
            console.log(`[STEP]  ${stepPrefix()}▶ ${mask(label)}`, mergeMeta(meta) ?? "");
            try {
              const res = await fn();
              console.log(
                `[STEP]  ${stepPrefix()}✓ ${mask(label)} (${Date.now() - t0}ms)`,
                mergeMeta(meta) ?? "",
              );
              return res;
            } catch (err) {
              console.log(
                `[STEP]  ${stepPrefix()}✗ ${mask(label)} (${Date.now() - t0}ms): ${mask(err instanceof Error ? err.message : String(err))}`,
                mergeMeta(meta) ?? "",
              );
              throw err;
            } finally {
              stepStack.pop();
            }
          },
          child: (extra) => makeLogger({ ...bindings, ...(extra ?? {}) }),
          redact: (secret) => {
            if (typeof secret === "string" && secret.trim().length >= 4) {
              secrets.add(secret.trim());
            }
          },
        };
        return api;
      };
      return makeLogger();
    })(),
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
        return kvStore.delete(key);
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
        console.log(
          `[MOCK env.markStatus] id=${id} status=${status}${message ? ` (${message})` : ""}`,
        );
        for (const list of envEntriesByName.values()) {
          const hit = list.find((e) => e.id === id);
          if (hit) hit.status = status;
        }
      },
      async markCurrent(status, message) {
        console.log(
          `[MOCK env.markCurrent] status=${status}${message ? ` (${message})` : ""}`,
        );
      },
      async set(name, value, opts = {}) {
        const list = envEntriesByName.get(name) ?? [];
        const hit = opts.id ? list.find((e) => e.id === opts.id) : list[0];
        if (hit) {
          hit.value = String(value);
          hit.status = "active";
          if (opts.remark !== undefined) hit.remark = opts.remark;
          console.log(`[MOCK env.set] updated ${name} (id=${hit.id})`);
          return { ...hit };
        }
        const entry = {
          id: opts.id || `mock-env-${Date.now()}`,
          name,
          value: String(value),
          remark: opts.remark,
          status: "active",
        };
        list.push(entry);
        envEntriesByName.set(name, list);
        console.log(`[MOCK env.set] created ${name} (id=${entry.id})`);
        return { ...entry };
      },
      async setCurrent(value) {
        const accountEnv = matchedEntry?.accountEnv ?? manifest.accountEnv;
        if (!accountEnv) {
          throw new Error("ctx.env.setCurrent() requires manifest.accountEnv");
        }
        const list = envEntriesByName.get(accountEnv) ?? [];
        const hit = list[0];
        if (hit) {
          hit.value = String(value);
          hit.status = "active";
          console.log(`[MOCK env.setCurrent] updated ${accountEnv} (id=${hit.id})`);
          return { ...hit };
        }
        const entry = {
          id: `mock-env-${Date.now()}`,
          name: accountEnv,
          value: String(value),
          status: "active",
        };
        list.push(entry);
        envEntriesByName.set(accountEnv, list);
        console.log(`[MOCK env.setCurrent] created ${accountEnv} (id=${entry.id})`);
        return { ...entry };
      },
    },
    notify: {
      async send(msg) {
        const payload = typeof msg === "string" ? { body: msg } : msg;
        console.log("[MOCK notify.send]", payload);
      },
    },
    interact: {
      async waitForApproval(request) {
        const mockValues = {};
        if (Array.isArray(request?.fields)) {
          for (const field of request.fields) {
            if (field.default !== undefined) {
              mockValues[field.id] = field.default;
            } else if (field.type === "boolean") {
              mockValues[field.id] = false;
            } else if (field.type === "number") {
              mockValues[field.id] = 0;
            } else if (field.type === "multiselect") {
              mockValues[field.id] = [];
            } else if (field.type === "select") {
              mockValues[field.id] = field.options?.[0]?.value ?? "";
            } else {
              mockValues[field.id] = "";
            }
          }
        }
        console.log("[MOCK interact.waitForApproval]", {
          title: request?.title,
          fields: request?.fields?.map((f) => `${f.id}:${f.type}`),
          actions: request?.actions?.map((a) => a.id),
          timeoutMs: request?.timeoutMs,
        });
        return {
          approvalId: `mock-approval-${Date.now()}`,
          status: "resolved",
          action: request?.actions?.[0]?.id,
          ...(Object.keys(mockValues).length > 0 ? { values: mockValues } : {}),
          resolvedBy: "mock",
          waitedMs: 0,
        };
      },
      async requestApproval(request) {
        console.log("[MOCK interact.requestApproval]", {
          title: request?.title,
          fields: request?.fields?.map((f) => `${f.id}:${f.type}`),
          actions: request?.actions?.map((a) => ({
            id: a.id,
            ...(a.callback ? { callback: true } : {}),
            ...(a.runScript ? { runScript: a.runScript } : {}),
          })),
          ...(request?.payload !== undefined ? { payload: request.payload } : {}),
          ttlMs: request?.ttlMs,
        });
        return {
          approvalId: `mock-approval-${Date.now()}`,
          expiresAt: Date.now() + (request?.ttlMs ?? 86_400_000),
        };
      },
    },
    ai: {
      async capabilities() {
        return {
          text: false,
          vision: false,
          remainingCalls: 0,
          maxCallsPerRun: 0,
          tiers: [],
        };
      },
      async ask(prompt, opts = {}) {
        console.log("[MOCK ai.ask]", prompt, opts);
        const wantsJson = Boolean(opts.json || opts.jsonSchema);
        return {
          text: wantsJson ? "{}" : "[mock-ai-response]",
          ...(wantsJson ? { json: {} } : {}),
          model: "mock-text",
          providerName: "Mock AI",
          durationMs: 1,
        };
      },
      async vision(prompt, opts = {}) {
        console.log("[MOCK ai.vision]", prompt, opts);
        const wantsJson = Boolean(opts.json || opts.jsonSchema);
        return {
          text: wantsJson ? "{}" : "[mock-vision-response]",
          ...(wantsJson ? { json: {} } : {}),
          model: "mock-vision",
          providerName: "Mock AI",
          durationMs: 1,
        };
      },
      async locate(target, opts = {}) {
        console.log("[MOCK ai.locate]", target, opts);
        return {
          found: true,
          x: 540,
          y: 1200,
          normalizedX: 500,
          normalizedY: 500,
          confidence: 0.9,
          reason: "mock locate",
          model: "mock-vision",
          providerName: "Mock AI",
          durationMs: 1,
        };
      },
    },
    ssh: {
      async exec(target, command, opts = {}) {
        console.log("[MOCK ssh.exec]", { target, command, ...opts });
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 1,
          truncated: false,
          ...(dryRun ? { dryRun: true } : {}),
        };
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

  const rawApprovalArg = readArg("--approval");
  let approvalCtx;
  if (rawApprovalArg) {
    const parsedApproval = JSON.parse(rawApprovalArg);
    if (!parsedApproval || typeof parsedApproval !== "object" || Array.isArray(parsedApproval)) {
      throw new Error("--approval must be a JSON object");
    }
    approvalCtx = Object.freeze({
      approvalId: String(parsedApproval.approvalId ?? `mock-approval-${startedAt}`),
      action: String(parsedApproval.action ?? "approve"),
      ...(parsedApproval.values !== undefined ? { values: parsedApproval.values } : {}),
      ...(parsedApproval.payload !== undefined ? { payload: parsedApproval.payload } : {}),
      resolvedBy: String(parsedApproval.resolvedBy ?? "mock"),
      ...(parsedApproval.sourceRunId !== undefined
        ? { sourceRunId: String(parsedApproval.sourceRunId) }
        : {}),
    });
    ctx.approval = approvalCtx;
  }

  const useOnApproval = Boolean(approvalCtx && typeof target?.onApproval === "function");
  console.log(
    `\n=== Local mock run: ${manifest.id} (export=${entryExport}${useOnApproval ? ".onApproval" : ""}, platform=${platform}, targetKind=${targetKind}, targetId=${targetId}${dryRun ? ", dryRun=true" : ""}) ===`,
  );
  const result = useOnApproval ? await target.onApproval(ctx, approvalCtx) : await runFn(ctx);
  console.log("\n=== Result ===");
  console.log(JSON.stringify(result, null, 2));

  if (httpRecordArg) {
    const outPath = path.resolve(repoRoot, httpRecordArg);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      `${JSON.stringify(
        {
          recordedAt: new Date().toISOString(),
          scriptId: manifest.id,
          entry: entryExport,
          rules: recordedHttpRules,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    console.log(`\n[RECORD] Saved ${recordedHttpRules.length} HTTP rule(s) to ${outPath}`);
  }

  const assertionFailures = [];
  if (expectStatusArg) {
    const allowedStatuses = expectStatusArg
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const actualStatus = result?.status;
    if (!allowedStatuses.includes(String(actualStatus))) {
      assertionFailures.push(
        `Status assertion failed: expected ${allowedStatuses.join(" | ")}, got ${JSON.stringify(actualStatus)}`,
      );
    }
  }
  if (expectOutputExpected !== undefined) {
    const actualOutput = capturedOutput !== undefined ? capturedOutput : result?.output;
    assertionFailures.push(...deepSubsetMatch(actualOutput, expectOutputExpected));
  }
  if (expectHttpCallsArg) {
    const err = checkHttpCallsExpectation(httpCallLog.length, expectHttpCallsArg);
    if (err) assertionFailures.push(err);
  }

  if (assertionFailures.length > 0) {
    console.error("\n=== Assertion Failures ===");
    for (const msg of assertionFailures) {
      console.error(`  - ${msg}`);
    }
    process.exitCode = 2;
  } else if (expectStatusArg || expectOutputExpected !== undefined || expectHttpCallsArg) {
    console.log("\n=== Assertions Passed ===");
  }
} finally {
  fs.rmSync(tmpBundle, { force: true });
}
