import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

interface RpcResponseMsg {
  type: "rpc-response";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

interface RunInfoLike {
  runId: string;
  entryId?: string;
  dryRun: boolean;
  startedAt: number;
}

interface InitMsg {
  type: "init";
  bundlePath: string;
  entryExport?: string;
  params: Record<string, unknown>;
  runInfo?: RunInfoLike;
}

interface AbortMsg {
  type: "abort";
  reason?: string;
}

type ParentToWorkerMsg = RpcResponseMsg | InitMsg | AbortMsg;

type NormalizedRegion = readonly [number, number, number, number];
type ScrollDirection = "up" | "down" | "left" | "right";

interface NodeMatcherLike {
  text?: string | RegExp;
  textContains?: string;
  resourceId?: string;
  className?: string;
  contentDesc?: string | RegExp;
  source?: "ui" | "ocr" | "mixed";
  clickable?: boolean;
  region?: NormalizedRegion;
}

interface ScreenNodeLike {
  text: string;
  bounds: readonly [number, number, number, number];
  source: "ui" | "ocr" | "mixed";
  score: number;
  center: { x: number; y: number };
  resourceId?: string;
  className?: string;
  contentDesc?: string;
  clickable?: boolean;
}

/** 与 @pilot/script-sdk 的 ScreenSource 保持一致（worker 不引入包依赖，故本地声明）。 */
type ScreenSource = "auto" | "tree" | "ocr" | "full";

interface ScreenReadOptionsLike {
  source?: ScreenSource;
  minScore?: number;
  region?: NormalizedRegion;
}

interface ScreenWaitOptionsLike extends ScreenReadOptionsLike {
  timeoutMs?: number;
  intervalMs?: number;
}

interface ScrollUntilOptionsLike extends ScreenReadOptionsLike {
  direction?: ScrollDirection;
  maxSwipes?: number;
  distance?: number;
  settleMs?: number;
  mode?: "drag" | "fling";
}

interface ScreenSnapshotLike {
  width: number;
  height: number;
  packageName: string;
  nodes: ScreenNodeLike[];
  source: "ui" | "ocr" | "mixed";
  capturedAt: number;
}

function matchPattern(value: string | undefined, pattern: string | RegExp): boolean {
  if (value === undefined) return false;
  if (typeof pattern === "string") return value === pattern;
  pattern.lastIndex = 0;
  return pattern.test(value);
}

function matchesNodeLocal(
  node: ScreenNodeLike,
  matcher: NodeMatcherLike,
  screenSize?: { width: number; height: number },
): boolean {
  if (matcher.text !== undefined && !matchPattern(node.text, matcher.text)) return false;
  if (
    matcher.textContains !== undefined &&
    !String(node.text ?? "").includes(matcher.textContains)
  ) {
    return false;
  }
  if (matcher.resourceId !== undefined && node.resourceId !== matcher.resourceId) return false;
  if (matcher.className !== undefined && node.className !== matcher.className) return false;
  if (matcher.contentDesc !== undefined && !matchPattern(node.contentDesc, matcher.contentDesc)) {
    return false;
  }
  if (matcher.source !== undefined && node.source !== matcher.source) return false;
  if (matcher.clickable !== undefined && node.clickable !== matcher.clickable) return false;
  if (matcher.region !== undefined && screenSize && screenSize.width > 0 && screenSize.height > 0) {
    const rx = node.center.x / screenSize.width;
    const ry = node.center.y / screenSize.height;
    if (
      rx < matcher.region[0] ||
      rx > matcher.region[2] ||
      ry < matcher.region[1] ||
      ry > matcher.region[3]
    ) {
      return false;
    }
  }
  return true;
}

class RpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

/**
 * 需要封堵的内置模块：脚本发起出站请求必须走 `ctx.http.fetch()`（受 `http.outbound`
 * 权限与 SSRF 策略约束），不得直接触碰网络栈。
 */
const BLOCKED_NETWORK_BUILTINS = new Set([
  "net",
  "http",
  "https",
  "http2",
  "tls",
  "dgram",
  "dns",
  "dns/promises",
  "undici",
]);

function normalizeBuiltinId(specifier: string): string {
  return specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
}

function isBlockedNetworkBuiltin(specifier: unknown): specifier is string {
  return (
    typeof specifier === "string" && BLOCKED_NETWORK_BUILTINS.has(normalizeBuiltinId(specifier))
  );
}

function directNetworkDenied(specifier: string): RpcError {
  return new RpcError(
    "PERMISSION_DENIED",
    `Direct network access via '${specifier}' is not allowed; use ctx.http.fetch()`,
  );
}

/**
 * 在导入任何脚本代码之前封闭可以直接取到网络能力的通道。
 */
function hardenNetworkSurface(): void {
  Object.defineProperty(globalThis, "fetch", {
    configurable: false,
    writable: false,
    value: () =>
      Promise.reject(
        new RpcError(
          "PERMISSION_DENIED",
          "Permission 'http.outbound' via ctx.http.fetch() is required instead of global fetch()",
        ),
      ),
  });

  const denyGlobalNetwork = (name: string) => {
    Object.defineProperty(globalThis, name, {
      configurable: false,
      writable: false,
      value: function denied() {
        throw new RpcError(
          "PERMISSION_DENIED",
          `Direct network access via global ${name} is not allowed; use ctx.http.fetch()`,
        );
      },
    });
  };
  denyGlobalNetwork("WebSocket");
  denyGlobalNetwork("EventSource");

  const realGetBuiltinModule = process.getBuiltinModule?.bind(process);
  if (typeof realGetBuiltinModule === "function") {
    Object.defineProperty(process, "getBuiltinModule", {
      configurable: false,
      writable: false,
      value: (id: string) => {
        if (isBlockedNetworkBuiltin(id)) {
          throw directNetworkDenied(id);
        }
        return realGetBuiltinModule(id);
      },
    });
  }

  try {
    const nodeRequire = createRequire(import.meta.url);
    const NodeModule = nodeRequire("node:module") as {
      _load: (request: string, parent?: unknown, isMain?: boolean) => unknown;
    };
    const originalLoad = NodeModule._load;
    NodeModule._load = function patchedLoad(
      this: unknown,
      request: string,
      parent?: unknown,
      isMain?: boolean,
    ) {
      if (isBlockedNetworkBuiltin(request)) {
        throw directNetworkDenied(request);
      }
      return originalLoad.call(this, request, parent, isMain);
    };
  } catch {
    // 拿不到 CJS 加载器内部实现时保留已生效的 ESM 钩子防护
  }
}

const pending = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (err: Error) => void }
>();
let nextId = 1;
const abortController = new AbortController();

function send(msg: Record<string, unknown>): void {
  if (typeof process.send === "function") {
    process.send(msg);
  }
}

function rpcCall<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
  if (abortController.signal.aborted) {
    return Promise.reject(new RpcError("ABORTED", "Script execution aborted"));
  }
  const id = String(nextId++);
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
    });
    send({ type: "rpc-request", id, method, params });
  });
}

function sleep(ms: number): Promise<void> {
  if (abortController.signal.aborted) {
    return Promise.reject(new RpcError("ABORTED", "Script execution aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RpcError("ABORTED", "Script execution aborted"));
    };
    const timer = setTimeout(
      () => {
        abortController.signal.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    abortController.signal.addEventListener("abort", onAbort, { once: true });
  });
}

function sleepRandom(minMs: number, maxMs: number): Promise<void> {
  const lo = Math.max(0, Math.min(minMs, maxMs));
  const hi = Math.max(lo, Math.max(minMs, maxMs));
  const delay = lo + Math.random() * (hi - lo);
  return sleep(Math.round(delay));
}

function buildReadOpts(options?: ScreenReadOptionsLike): ScreenReadOptionsLike | undefined {
  if (!options) return undefined;
  const out: ScreenReadOptionsLike = {};
  if (options.source !== undefined) out.source = options.source;
  if (options.minScore !== undefined) out.minScore = options.minScore;
  if (options.region !== undefined) out.region = options.region;
  return Object.keys(out).length > 0 ? out : undefined;
}

function createScriptContext(params: Record<string, unknown>, runInfo?: RunInfoLike) {
  const readScreen = (options?: ScreenReadOptionsLike) =>
    rpcCall<ScreenSnapshotLike>("screen.read", { options: buildReadOpts(options) });

  const device = {
    click: (x: number, y: number) => rpcCall<void>("device.click", { x, y }),
    async longClick(x: number, y: number, durationMs = 600): Promise<void> {
      const durationSec = Math.max(0.1, durationMs / 1000);
      await rpcCall<void>("device.swipe", {
        x1: x,
        y1: y,
        x2: x,
        y2: y,
        durationSec,
        mode: "drag",
      });
    },
    async doubleClick(x: number, y: number, intervalMs = 80): Promise<void> {
      await rpcCall<void>("device.click", { x, y });
      await sleep(Math.max(20, intervalMs));
      await rpcCall<void>("device.click", { x, y });
    },
    swipe: (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      durationSec?: number,
      mode?: "drag" | "fling",
    ) => rpcCall<void>("device.swipe", { x1, y1, x2, y2, durationSec, mode }),
    swipePoints: (
      points: ReadonlyArray<readonly [number, number]>,
      durationSec?: number,
      mode?: "drag" | "fling",
    ) => rpcCall<void>("device.swipePoints", { points, durationSec, mode }),
    async scroll(
      direction: ScrollDirection,
      distance = 0.5,
      mode: "drag" | "fling" = "drag",
    ): Promise<void> {
      const { width, height } = await rpcCall<{ width: number; height: number }>("device.size");
      const ratio = Math.max(0.1, Math.min(0.8, distance));
      const half = ratio / 2;
      const cx = Math.round(width * 0.5);
      const cy = Math.round(height * 0.5);
      let x1 = cx;
      let y1 = cy;
      let x2 = cx;
      let y2 = cy;
      if (direction === "down") {
        y1 = Math.round(height * (0.5 + half));
        y2 = Math.round(height * (0.5 - half));
      } else if (direction === "up") {
        y1 = Math.round(height * (0.5 - half));
        y2 = Math.round(height * (0.5 + half));
      } else if (direction === "right") {
        x1 = Math.round(width * (0.5 + half));
        x2 = Math.round(width * (0.5 - half));
      } else {
        x1 = Math.round(width * (0.5 - half));
        x2 = Math.round(width * (0.5 + half));
      }
      await rpcCall<void>("device.swipe", { x1, y1, x2, y2, durationSec: 0.45, mode });
    },
    back: () => rpcCall<void>("device.back"),
    home: () => rpcCall<void>("device.home"),
    pressKey: (key: string) => rpcCall<void>("device.pressKey", { key }),
    app: {
      start: (packageName: string, url?: string) =>
        rpcCall<void>("device.app.start", { packageName, url }),
      stop: (packageName: string) => rpcCall<void>("device.app.stop", { packageName }),
      openUrl: (url: string, packageName?: string) =>
        rpcCall<void>("device.app.openUrl", { url, packageName }),
      async waitFor(packageName: string | RegExp, timeoutMs = 8000): Promise<boolean> {
        const deadline = Date.now() + Math.max(0, timeoutMs);
        while (true) {
          if (abortController.signal.aborted) {
            throw new RpcError("ABORTED", "Script execution aborted");
          }
          const current = await rpcCall<string>("device.currentApp");
          if (matchPattern(current, packageName)) {
            return true;
          }
          if (Date.now() >= deadline) {
            return false;
          }
          await sleep(Math.min(300, Math.max(20, deadline - Date.now())));
        }
      },
    },
    clipboard: {
      get: () => rpcCall<string>("device.clipboard.get"),
      set: (text: string) => rpcCall<void>("device.clipboard.set", { text }),
    },
    async inputText(text: string, options?: { clear?: boolean }): Promise<void> {
      if (options?.clear) {
        await rpcCall<void>("device.clearText");
      }
      await rpcCall<void>("device.inputText", { text });
    },
    clearText: () => rpcCall<void>("device.clearText"),
    shell: (command: string) =>
      rpcCall<{ exitCode: number; stdout: string; stderr: string }>("device.shell", { command }),
    info: () =>
      rpcCall<{
        deviceId: string;
        platform: "android" | "ios";
        name?: string;
        width: number;
        height: number;
      }>("device.info"),
    size: () => rpcCall<{ width: number; height: number }>("device.size"),
    currentApp: () => rpcCall<string>("device.currentApp"),
    async screenshot(): Promise<Uint8Array> {
      const b64 = await rpcCall<string>("device.screenshot");
      return new Uint8Array(Buffer.from(b64, "base64"));
    },
  };

  const screen = {
    read: readScreen,
    async find(
      matcher: NodeMatcherLike,
      options?: ScreenReadOptionsLike,
    ): Promise<ScreenNodeLike | null> {
      const snap = await readScreen(options);
      return snap.nodes.find((node) => matchesNodeLocal(node, matcher, snap)) ?? null;
    },
    async findAll(
      matcher: NodeMatcherLike,
      options?: ScreenReadOptionsLike,
    ): Promise<ScreenNodeLike[]> {
      const snap = await readScreen(options);
      return snap.nodes.filter((node) => matchesNodeLocal(node, matcher, snap));
    },
    async click(
      matcher: NodeMatcherLike,
      options?: ScreenReadOptionsLike,
    ): Promise<ScreenNodeLike | null> {
      const node = await screen.find(matcher, options);
      if (!node) return null;
      await device.click(node.center.x, node.center.y);
      return node;
    },
    async waitFor(
      matcher: NodeMatcherLike,
      options: ScreenWaitOptionsLike = {},
    ): Promise<ScreenNodeLike | null> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      while (true) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const snap = await readScreen(readOpts);
        const found = snap.nodes.find((node) => matchesNodeLocal(node, matcher, snap));
        if (found) {
          return found;
        }
        if (Date.now() >= deadline) {
          return null;
        }
        await sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async waitAndClick(
      matcher: NodeMatcherLike,
      options: ScreenWaitOptionsLike = {},
    ): Promise<ScreenNodeLike | null> {
      const node = await screen.waitFor(matcher, options);
      if (!node) return null;
      await device.click(node.center.x, node.center.y);
      return node;
    },
    async waitGone(
      matcher: NodeMatcherLike,
      options: ScreenWaitOptionsLike = {},
    ): Promise<boolean> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      while (true) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const snap = await readScreen(readOpts);
        const stillThere = snap.nodes.some((node) => matchesNodeLocal(node, matcher, snap));
        if (!stillThere) {
          return true;
        }
        if (Date.now() >= deadline) {
          return false;
        }
        await sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async waitAny<K extends string>(
      matchers: Record<K, NodeMatcherLike>,
      options: ScreenWaitOptionsLike = {},
    ): Promise<{ key: K; node: ScreenNodeLike } | null> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      const entries = Object.entries(matchers) as Array<[K, NodeMatcherLike]>;
      while (true) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const snap = await readScreen(readOpts);
        for (const [key, matcher] of entries) {
          const found = snap.nodes.find((node) => matchesNodeLocal(node, matcher, snap));
          if (found) {
            return { key, node: found };
          }
        }
        if (Date.now() >= deadline) {
          return null;
        }
        await sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async scrollUntil(
      matcher: NodeMatcherLike,
      options: ScrollUntilOptionsLike = {},
    ): Promise<ScreenNodeLike | null> {
      const direction = options.direction ?? "down";
      const maxSwipes = Math.max(0, Math.floor(options.maxSwipes ?? 6));
      const distance = options.distance ?? 0.5;
      const settleMs = options.settleMs ?? 450;
      const mode = options.mode ?? "drag";
      const readOpts = buildReadOpts(options);

      for (let attempt = 0; attempt <= maxSwipes; attempt++) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const snap = await readScreen(readOpts);
        const found = snap.nodes.find((node) => matchesNodeLocal(node, matcher, snap));
        if (found) {
          return found;
        }
        if (attempt >= maxSwipes) {
          break;
        }
        await device.scroll(direction, distance, mode);
        if (settleMs > 0) {
          await sleep(settleMs);
        }
      }
      return null;
    },
    async findAllImages(
      template: string | Uint8Array,
      options?: Record<string, unknown>,
    ): Promise<
      Array<{
        bounds: readonly [number, number, number, number];
        center: { x: number; y: number };
        score: number;
        scale: number;
        mode: "pixel" | "mask" | "edge";
      }>
    > {
      const encoded =
        template instanceof Uint8Array
          ? { __bytesBase64: Buffer.from(template).toString("base64") }
          : template;
      return rpcCall("screen.findAllImages", { template: encoded, options });
    },
    async findImage(template: string | Uint8Array, options?: Record<string, unknown>) {
      const hits = await screen.findAllImages(template, { ...options, maxResults: 1 });
      return hits[0] ?? null;
    },
    async waitImage(
      template: string | Uint8Array,
      options: { timeoutMs?: number; intervalMs?: number } & Record<string, unknown> = {},
    ) {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 350;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const hit = await screen.findImage(template, options);
        if (hit) return hit;
        if (Date.now() >= deadline) return null;
        await sleep(Math.min(intervalMs, Math.max(20, deadline - Date.now())));
      }
    },
    async findAllIcons(
      query?: string | Uint8Array,
      options?: Record<string, unknown>,
    ): Promise<
      Array<{
        label: string;
        bounds: readonly [number, number, number, number];
        center: { x: number; y: number };
        score: number;
        detectScore: number;
      }>
    > {
      const encoded =
        query instanceof Uint8Array
          ? { __bytesBase64: Buffer.from(query).toString("base64") }
          : query;
      return rpcCall("screen.findAllIcons", { query: encoded, options });
    },
    async findIcon(query: string | Uint8Array, options?: Record<string, unknown>) {
      const hits = await screen.findAllIcons(query, { ...options, maxResults: 1 });
      return hits[0] ?? null;
    },
    async waitIcon(
      query: string | Uint8Array,
      options: { timeoutMs?: number; intervalMs?: number } & Record<string, unknown> = {},
    ) {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 350;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        if (abortController.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const hit = await screen.findIcon(query, options);
        if (hit) return hit;
        if (Date.now() >= deadline) return null;
        await sleep(Math.min(intervalMs, Math.max(20, deadline - Date.now())));
      }
    },
    hierarchy: () => rpcCall<string>("screen.hierarchy"),
  };

  const emitLog = (
    level: "debug" | "info" | "warn" | "error" | "act" | "decide",
    message: string,
    meta?: Record<string, unknown>,
    reason?: string,
  ) => {
    send({ type: "log", level, message, reason, meta });
  };

  const httpFetch = (
    url: string,
    options?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    },
  ) =>
    rpcCall<{
      status: number;
      ok: boolean;
      headers: Record<string, string>;
      text: string;
    }>("http.fetch", { url, options });

  const resolvedRun: RunInfoLike = Object.freeze({
    runId: runInfo?.runId ?? "",
    ...(runInfo?.entryId !== undefined ? { entryId: runInfo.entryId } : {}),
    dryRun: Boolean(runInfo?.dryRun),
    startedAt: runInfo?.startedAt ?? Date.now(),
  });

  return {
    device,
    screen,
    sleep,
    sleepRandom,
    waitForHuman: (
      message: string,
      options?: { title?: string; timeoutMs?: number; notify?: boolean },
    ) =>
      rpcCall<{
        resumed: boolean;
        action: "continue" | "abort" | "timeout";
        note?: string;
        waitedMs: number;
      }>("human.wait", { message, options }),
    signal: abortController.signal,
    run: resolvedRun,
    log: {
      debug: (message: string, meta?: Record<string, unknown>) => emitLog("debug", message, meta),
      info: (message: string, meta?: Record<string, unknown>) => emitLog("info", message, meta),
      warn: (message: string, meta?: Record<string, unknown>) => emitLog("warn", message, meta),
      error: (message: string, meta?: Record<string, unknown>) => emitLog("error", message, meta),
      act: (action: string, reason: string, meta?: Record<string, unknown>) =>
        emitLog("act", action, meta, reason),
      decide: (decision: string, reason: string, meta?: Record<string, unknown>) =>
        emitLog("decide", decision, meta, reason),
    },
    store: {
      get: <T = unknown>(key: string) => rpcCall<T | undefined>("store.get", { key }),
      set: <T = unknown>(key: string, value: T, options?: { ttlSec?: number }) =>
        rpcCall<void>("store.set", { key, value, options }),
      delete: (key: string) => rpcCall<boolean>("store.delete", { key }),
      list: (prefix?: string) => rpcCall<Record<string, unknown>>("store.list", { prefix }),
    },
    notify: {
      send: (
        message: string | { title?: string; body: string; level?: "info" | "warn" | "error" },
      ) =>
        rpcCall<void>("notify.send", {
          message: typeof message === "string" ? { body: message } : message,
        }),
    },
    http: {
      fetch: httpFetch,
      async getJson<T = unknown>(
        url: string,
        options?: { headers?: Record<string, string>; timeoutMs?: number },
      ): Promise<T> {
        const res = await httpFetch(url, {
          ...options,
          method: "GET",
          headers: { Accept: "application/json", ...(options?.headers ?? {}) },
        });
        if (!res.ok) {
          throw new RpcError(
            "HTTP_ERROR",
            `HTTP GET ${url} failed with status ${res.status}: ${res.text.slice(0, 200)}`,
          );
        }
        return JSON.parse(res.text) as T;
      },
      async postJson<T = unknown>(
        url: string,
        body: unknown,
        options?: { headers?: Record<string, string>; timeoutMs?: number },
      ): Promise<T> {
        const res = await httpFetch(url, {
          ...options,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(options?.headers ?? {}),
          },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          throw new RpcError(
            "HTTP_ERROR",
            `HTTP POST ${url} failed with status ${res.status}: ${res.text.slice(0, 200)}`,
          );
        }
        return JSON.parse(res.text) as T;
      },
    },
    params: Object.freeze({ ...params }),
  };
}

type ScriptExportTarget =
  | { run?: (ctx: ReturnType<typeof createScriptContext>) => Promise<unknown> | unknown }
  | ((ctx: ReturnType<typeof createScriptContext>) => Promise<unknown> | unknown);

async function invokeExportTarget(
  target: ScriptExportTarget,
  ctx: ReturnType<typeof createScriptContext>,
): Promise<unknown> {
  if (target && typeof target === "object" && "run" in target && typeof target.run === "function") {
    return await target.run(ctx);
  }
  if (typeof target === "function") {
    return await target(ctx);
  }
  throw new Error("Script export must be defineScript({ run }) or a function");
}

async function runScript(
  bundlePath: string,
  params: Record<string, unknown>,
  entryExport?: string,
  runInfo?: RunInfoLike,
): Promise<void> {
  try {
    const mod = (await import(pathToFileURL(bundlePath).href)) as Record<string, unknown> & {
      default?: ScriptExportTarget;
      run?: (ctx: ReturnType<typeof createScriptContext>) => Promise<unknown> | unknown;
    };

    const ctx = createScriptContext(params, runInfo);
    let output: unknown;
    if (entryExport) {
      const target = mod[entryExport] as ScriptExportTarget | undefined;
      if (!target) {
        throw new RpcError(
          "ENTRY_EXPORT_NOT_FOUND",
          `Entry export '${entryExport}' not found in script bundle`,
        );
      }
      output = await invokeExportTarget(target, ctx);
    } else if (
      mod.default &&
      typeof mod.default === "object" &&
      "run" in mod.default &&
      typeof mod.default.run === "function"
    ) {
      output = await mod.default.run(ctx);
    } else if (typeof mod.default === "function") {
      output = await mod.default(ctx);
    } else if (typeof mod.run === "function") {
      output = await mod.run(ctx);
    } else {
      throw new Error("Script entry must export default defineScript({ run }) or a function");
    }

    send({ type: "result", ok: true, output });
  } catch (err) {
    const errorCode =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "RUNTIME_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    send({ type: "result", ok: false, errorCode, error: message });
  }
}

process.on("message", (raw: ParentToWorkerMsg) => {
  if (!raw || typeof raw !== "object") return;
  if (raw.type === "init") {
    void runScript(raw.bundlePath, raw.params ?? {}, raw.entryExport, raw.runInfo);
    return;
  }
  if (raw.type === "abort") {
    abortController.abort(new Error(raw.reason ?? "Aborted"));
    for (const [, waiter] of pending) {
      waiter.reject(new RpcError("ABORTED", "Script execution aborted"));
    }
    pending.clear();
    return;
  }
  if (raw.type === "rpc-response") {
    const waiter = pending.get(raw.id);
    if (!waiter) return;
    pending.delete(raw.id);
    if (raw.ok) {
      waiter.resolve(raw.result);
    } else {
      waiter.reject(
        new RpcError(raw.error?.code ?? "RPC_ERROR", raw.error?.message ?? "RPC failed"),
      );
    }
  }
});

// 必须在导入脚本 bundle 之前完成网络面加固（bundle 仅在收到 init 后动态 import）
hardenNetworkSurface();

send({ type: "ready" });
