import { AsyncLocalStorage } from "node:async_hooks";
import type {
  ApprovalAsyncReceipt,
  ApprovalAsyncRequest,
  ApprovalCallbackContext,
  ApprovalWaitRequest,
  ApprovalWaitResult,
  DeviceApi,
  DeviceInfo,
  DeviceKey,
  HumanInterventionOptions,
  HumanInterventionResult,
  ImageMatchOptions,
  ImageMatchResult,
  ImageMatchWaitOptions,
  InputTextOptions,
  NodeMatcher,
  NotifyMessage,
  ScreenApi,
  ScreenNode,
  ScreenReadOptions,
  ScreenSnapshot,
  ScreenWaitOptions,
  ScriptAiApi,
  ScriptAiAskOptions,
  ScriptAiCapabilities,
  ScriptAiLocateOptions,
  ScriptAiLocateResult,
  ScriptAiResult,
  ScriptAiVisionOptions,
  ScriptArtifactInfo,
  ScriptContext,
  ScriptEnvEntry,
  ScriptEnvStatus,
  ScriptEnvWriteOptions,
  ScriptLogApi,
  ScriptRunInfo,
  ScriptSshApi,
  ScrollDirection,
  ScrollUntilOptions,
  ShellResult,
  SshExecOptions,
  SshExecResult,
} from "@pilot/script-sdk";
import { createCryptoApi } from "./crypto-api.js";
import { createHttpApi } from "./http-client.js";
import {
  MAX_AI_IMAGE_BYTES,
  MAX_APPROVAL_ATTACHMENT_BYTES,
  MAX_APPROVAL_ATTACHMENT_STRING_CHARS,
  MAX_APPROVAL_ATTACHMENTS,
  MAX_APPROVAL_TOTAL_BYTES,
  MAX_APPROVAL_URL_CHARS,
  MAX_ARTIFACT_FILE_BYTES,
} from "./limits.js";
import { buildReadOpts, matchesNodeLocal, matchPattern } from "./matcher.js";
import { RpcError, type ScriptRunInitInfo, type WorkerRpcClient } from "./protocol.js";

const stepStackStorage = new AsyncLocalStorage<readonly string[]>();

export function getCurrentStepPath(): string | undefined {
  const stack = stepStackStorage.getStore();
  return stack && stack.length > 0 ? stack.join(" / ") : undefined;
}

function createScriptLogApi(
  rpc: WorkerRpcClient,
  bindings?: Readonly<Record<string, unknown>>,
): ScriptLogApi {
  const mergeMeta = (meta?: Record<string, unknown>): Record<string, unknown> | undefined => {
    if (!bindings && !meta) return undefined;
    const merged = { ...(bindings ?? {}), ...(meta ?? {}) };
    return Object.keys(merged).length > 0 ? merged : undefined;
  };

  const emitLog = (
    level: "debug" | "info" | "warn" | "error",
    kind: "log" | "action" | "decision" | "step",
    message: string,
    meta?: Record<string, unknown>,
    reason?: string,
    stepOverride?: string,
    tsOverride?: number,
  ) => {
    const step = stepOverride ?? getCurrentStepPath();
    const mergedMeta = mergeMeta(meta);
    rpc.send({
      type: "log",
      ts: tsOverride ?? Date.now(),
      level,
      kind,
      message: String(message ?? ""),
      ...(reason !== undefined && reason !== "" ? { reason: String(reason) } : {}),
      ...(step ? { step } : {}),
      ...(mergedMeta ? { meta: mergedMeta } : {}),
    });
  };

  const redact = (secret: string): void => {
    if (typeof secret !== "string" || secret.trim().length < 4) return;
    rpc.send({ type: "log-redact", secret });
  };

  const api: ScriptLogApi = {
    debug: (message, meta) => emitLog("debug", "log", message, meta),
    info: (message, meta) => emitLog("info", "log", message, meta),
    warn: (message, meta) => emitLog("warn", "log", message, meta),
    error: (message, meta) => emitLog("error", "log", message, meta),
    act: (action, reason, meta) => emitLog("info", "action", action, meta, reason),
    decide: (decision, reason, meta) => emitLog("info", "decision", decision, meta, reason),
    async step<T>(
      title: string,
      fn: () => Promise<T> | T,
      meta?: Record<string, unknown>,
    ): Promise<T> {
      const cleanTitle = String(title ?? "").trim() || "step";
      const parentStack = stepStackStorage.getStore() ?? [];
      const nextStack = [...parentStack, cleanTitle];
      const stepPath = nextStack.join(" / ");
      const startedAt = Date.now();
      emitLog(
        "info",
        "step",
        cleanTitle,
        { ...(meta ?? {}), status: "start" },
        undefined,
        stepPath,
        startedAt,
      );
      try {
        const result = await stepStackStorage.run(nextStack, () => fn());
        const durationMs = Math.max(0, Date.now() - startedAt);
        emitLog(
          "info",
          "step",
          cleanTitle,
          { ...(meta ?? {}), status: "ok", durationMs },
          undefined,
          stepPath,
        );
        return result;
      } catch (err) {
        const durationMs = Math.max(0, Date.now() - startedAt);
        const errMsg = err instanceof Error ? err.message : String(err);
        emitLog(
          "error",
          "step",
          cleanTitle,
          { ...(meta ?? {}), status: "error", durationMs },
          errMsg,
          stepPath,
        );
        throw err;
      }
    },
    child(extraBindings: Record<string, unknown>): ScriptLogApi {
      const nextBindings =
        extraBindings && typeof extraBindings === "object" && !Array.isArray(extraBindings)
          ? Object.freeze({ ...(bindings ?? {}), ...extraBindings })
          : bindings;
      return createScriptLogApi(rpc, nextBindings);
    },
    redact,
  };

  return api;
}

function createDeviceApi(rpc: WorkerRpcClient): DeviceApi {
  return {
    click: (x, y) => rpc.call<void>("device.click", { x, y }),
    async longClick(x, y, durationMs = 600): Promise<void> {
      const durationSec = Math.max(0.1, durationMs / 1000);
      await rpc.call<void>("device.swipe", {
        x1: x,
        y1: y,
        x2: x,
        y2: y,
        durationSec,
        mode: "drag",
      });
    },
    async doubleClick(x, y, intervalMs = 80): Promise<void> {
      await rpc.call<void>("device.click", { x, y });
      await rpc.sleep(Math.max(20, intervalMs));
      await rpc.call<void>("device.click", { x, y });
    },
    swipe: (x1, y1, x2, y2, durationSec, mode) =>
      rpc.call<void>("device.swipe", { x1, y1, x2, y2, durationSec, mode }),
    swipePoints: (points, durationSec, mode) =>
      rpc.call<void>("device.swipePoints", { points, durationSec, mode }),
    async scroll(
      direction: ScrollDirection,
      distance = 0.5,
      mode: "drag" | "fling" = "drag",
    ): Promise<void> {
      const { width, height } = await rpc.call<{ width: number; height: number }>("device.size");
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
      await rpc.call<void>("device.swipe", { x1, y1, x2, y2, durationSec: 0.45, mode });
    },
    back: () => rpc.call<void>("device.back"),
    home: () => rpc.call<void>("device.home"),
    pressKey: (key: DeviceKey) => rpc.call<void>("device.pressKey", { key }),
    app: {
      start: (packageName, url) => rpc.call<void>("device.app.start", { packageName, url }),
      stop: (packageName) => rpc.call<void>("device.app.stop", { packageName }),
      openUrl: (url, packageName) => rpc.call<void>("device.app.openUrl", { url, packageName }),
      async waitFor(packageName, timeoutMs = 8000): Promise<boolean> {
        const deadline = Date.now() + Math.max(0, timeoutMs);
        while (true) {
          if (rpc.signal.aborted) {
            throw new RpcError("ABORTED", "Script execution aborted");
          }
          const current = await rpc.call<string>("device.currentApp");
          if (matchPattern(current, packageName)) {
            return true;
          }
          if (Date.now() >= deadline) {
            return false;
          }
          await rpc.sleep(Math.min(300, Math.max(20, deadline - Date.now())));
        }
      },
    },
    clipboard: {
      get: () => rpc.call<string>("device.clipboard.get"),
      set: (text) => rpc.call<void>("device.clipboard.set", { text }),
    },
    async inputText(text: string, options?: InputTextOptions): Promise<void> {
      if (options?.clear) {
        await rpc.call<void>("device.clearText");
      }
      await rpc.call<void>("device.inputText", { text });
    },
    clearText: () => rpc.call<void>("device.clearText"),
    shell: (command) => rpc.call<ShellResult>("device.shell", { command }),
    info: () => rpc.call<DeviceInfo>("device.info"),
    size: () => rpc.call<{ width: number; height: number }>("device.size"),
    currentApp: () => rpc.call<string>("device.currentApp"),
    async screenshot(): Promise<Uint8Array> {
      const b64 = await rpc.call<string>("device.screenshot");
      return new Uint8Array(Buffer.from(b64, "base64"));
    },
  };
}

function createScreenApi(rpc: WorkerRpcClient, device: DeviceApi): ScreenApi {
  const readScreen = (options?: ScreenReadOptions) =>
    rpc.call<ScreenSnapshot>("screen.read", { options: buildReadOpts(options) });

  const screen: ScreenApi = {
    read: readScreen,
    async find(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null> {
      const snap = await readScreen(options);
      return snap.nodes.find((node) => matchesNodeLocal(node, matcher, snap)) ?? null;
    },
    async findAll(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode[]> {
      const snap = await readScreen(options);
      return snap.nodes.filter((node) => matchesNodeLocal(node, matcher, snap));
    },
    async click(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null> {
      const node = await screen.find(matcher, options);
      if (!node) return null;
      await device.click(node.center.x, node.center.y);
      return node;
    },
    async waitFor(
      matcher: NodeMatcher,
      options: ScreenWaitOptions = {},
    ): Promise<ScreenNode | null> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      while (true) {
        if (rpc.signal.aborted) {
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
        await rpc.sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async waitAndClick(
      matcher: NodeMatcher,
      options: ScreenWaitOptions = {},
    ): Promise<ScreenNode | null> {
      const node = await screen.waitFor(matcher, options);
      if (!node) return null;
      await device.click(node.center.x, node.center.y);
      return node;
    },
    async waitGone(matcher: NodeMatcher, options: ScreenWaitOptions = {}): Promise<boolean> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      while (true) {
        if (rpc.signal.aborted) {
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
        await rpc.sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async waitAny<K extends string>(
      matchers: Record<K, NodeMatcher>,
      options: ScreenWaitOptions = {},
    ): Promise<{ key: K; node: ScreenNode } | null> {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 300;
      const deadline = Date.now() + timeoutMs;
      const readOpts = buildReadOpts(options);
      const entries = Object.entries(matchers) as Array<[K, NodeMatcher]>;
      while (true) {
        if (rpc.signal.aborted) {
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
        await rpc.sleep(Math.min(intervalMs, Math.max(10, deadline - Date.now())));
      }
    },
    async scrollUntil(
      matcher: NodeMatcher,
      options: ScrollUntilOptions = {},
    ): Promise<ScreenNode | null> {
      const direction = options.direction ?? "down";
      const maxSwipes = Math.max(0, Math.floor(options.maxSwipes ?? 6));
      const distance = options.distance ?? 0.5;
      const settleMs = options.settleMs ?? 450;
      const mode = options.mode ?? "drag";
      const readOpts = buildReadOpts(options);

      for (let attempt = 0; attempt <= maxSwipes; attempt++) {
        if (rpc.signal.aborted) {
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
          await rpc.sleep(settleMs);
        }
      }
      return null;
    },
    async findAllImages(
      template: string | Uint8Array,
      options?: ImageMatchOptions,
    ): Promise<ImageMatchResult[]> {
      const encoded =
        template instanceof Uint8Array
          ? { __bytesBase64: Buffer.from(template).toString("base64") }
          : template;
      return rpc.call<ImageMatchResult[]>("screen.findAllImages", {
        template: encoded,
        options,
      });
    },
    async findImage(template: string | Uint8Array, options?: ImageMatchOptions) {
      const hits = await screen.findAllImages(template, { ...options, maxResults: 1 });
      return hits[0] ?? null;
    },
    async waitImage(template: string | Uint8Array, options: ImageMatchWaitOptions = {}) {
      const timeoutMs = options.timeoutMs ?? 5000;
      const intervalMs = options.intervalMs ?? 350;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        if (rpc.signal.aborted) {
          throw new RpcError("ABORTED", "Script execution aborted");
        }
        const hit = await screen.findImage(template, options);
        if (hit) return hit;
        if (Date.now() >= deadline) return null;
        await rpc.sleep(Math.min(intervalMs, Math.max(20, deadline - Date.now())));
      }
    },
    hierarchy: () => rpc.call<string>("screen.hierarchy"),
  };

  return screen;
}

function encodeApprovalRequestAttachments<T extends { attachments?: readonly unknown[] }>(
  request: T,
  methodName: string,
): T {
  if (!request || typeof request !== "object" || !Array.isArray(request.attachments)) {
    return request;
  }
  if (request.attachments.length > MAX_APPROVAL_ATTACHMENTS) {
    throw new Error(`${methodName}() supports at most ${MAX_APPROVAL_ATTACHMENTS} attachments`);
  }
  let totalInlineBytes = 0;
  const encoded = request.attachments.map((item, idx) => {
    if (!item || typeof item !== "object") {
      return item;
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.url === "string" && obj.url.trim().length > MAX_APPROVAL_URL_CHARS) {
      throw new Error(
        `${methodName}() attachment[${idx}] url exceeds maximum length (${MAX_APPROVAL_URL_CHARS} chars)`,
      );
    }
    if (obj.data instanceof Uint8Array) {
      if (obj.data.byteLength > MAX_APPROVAL_ATTACHMENT_BYTES) {
        throw new Error(
          `${methodName}() attachment[${idx}] (${obj.data.byteLength} bytes) exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
        );
      }
      totalInlineBytes += obj.data.byteLength;
      if (totalInlineBytes > MAX_APPROVAL_TOTAL_BYTES) {
        throw new Error(
          `${methodName}() total inline attachments size (${totalInlineBytes} bytes) exceeds maximum limit (${MAX_APPROVAL_TOTAL_BYTES} bytes)`,
        );
      }
      return {
        ...obj,
        data: { __bytesBase64: Buffer.from(obj.data).toString("base64") },
      };
    }
    if (typeof obj.data === "string") {
      if (obj.data.length > MAX_APPROVAL_ATTACHMENT_STRING_CHARS) {
        throw new Error(
          `${methodName}() attachment[${idx}] exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
        );
      }
      const commaIdx = obj.data.indexOf(",");
      const b64Len =
        obj.data.startsWith("data:") && commaIdx >= 0
          ? obj.data.length - commaIdx - 1
          : obj.data.length;
      totalInlineBytes += Math.floor((b64Len * 3) / 4);
      if (totalInlineBytes > MAX_APPROVAL_TOTAL_BYTES) {
        throw new Error(
          `${methodName}() total inline attachments size (${totalInlineBytes} bytes) exceeds maximum limit (${MAX_APPROVAL_TOTAL_BYTES} bytes)`,
        );
      }
    }
    return obj;
  });
  return { ...request, attachments: encoded };
}

function createAiApi(rpc: WorkerRpcClient): ScriptAiApi {
  const encodeImageOption = (
    image: Uint8Array | undefined,
    methodName: string,
  ): { __bytesBase64: string } | undefined => {
    if (image === undefined) return undefined;
    if (!(image instanceof Uint8Array)) {
      throw new TypeError(`${methodName} expects options.image to be a Uint8Array`);
    }
    if (image.byteLength > MAX_AI_IMAGE_BYTES) {
      throw new Error(
        `${methodName} image (${image.byteLength} bytes) exceeds maximum size (${MAX_AI_IMAGE_BYTES} bytes)`,
      );
    }
    return { __bytesBase64: Buffer.from(image).toString("base64") };
  };

  return {
    capabilities: () => rpc.call<ScriptAiCapabilities>("ai.capabilities"),
    ask: <T = unknown>(prompt: string, options?: ScriptAiAskOptions) =>
      rpc.call<ScriptAiResult<T>>("ai.ask", { prompt, options }),
    vision: <T = unknown>(prompt: string, options?: ScriptAiVisionOptions) => {
      const { image, ...rest } = options ?? {};
      const encodedImage = encodeImageOption(image, "ctx.ai.vision");
      return rpc.call<ScriptAiResult<T>>("ai.vision", {
        prompt,
        options: {
          ...rest,
          ...(encodedImage ? { image: encodedImage } : {}),
        },
      });
    },
    locate: (target: string, options?: ScriptAiLocateOptions) => {
      const { image, ...rest } = options ?? {};
      const encodedImage = encodeImageOption(image, "ctx.ai.locate");
      return rpc.call<ScriptAiLocateResult>("ai.locate", {
        target,
        options: {
          ...rest,
          ...(encodedImage ? { image: encodedImage } : {}),
        },
      });
    },
  };
}

export function createScriptContext(
  rpc: WorkerRpcClient,
  params: Record<string, unknown>,
  runInfo?: ScriptRunInitInfo,
): ScriptContext {
  const device = createDeviceApi(rpc);
  const screen = createScreenApi(rpc, device);

  const setOutput = (data: Record<string, unknown>): void => {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new TypeError("ctx.run.setOutput(data) requires a plain key-value object");
    }
    rpc.send({ type: "run-output", data });
  };

  const saveArtifact = async (
    name: string,
    content: Uint8Array | string,
    mimeType?: string,
  ): Promise<ScriptArtifactInfo> => {
    if (typeof name !== "string" || !name.trim()) {
      throw new TypeError(
        "ctx.run.saveArtifact(name, content, mimeType?) requires a non-empty name",
      );
    }
    let encoded: string | { __bytesBase64: string };
    if (content instanceof Uint8Array) {
      if (content.byteLength > MAX_ARTIFACT_FILE_BYTES) {
        throw new Error(
          `Artifact '${name}' (${content.byteLength} bytes) exceeds maximum file size (${MAX_ARTIFACT_FILE_BYTES} bytes)`,
        );
      }
      encoded = { __bytesBase64: Buffer.from(content).toString("base64") };
    } else if (typeof content === "string") {
      const byteLen = Buffer.byteLength(content, "utf8");
      if (byteLen > MAX_ARTIFACT_FILE_BYTES) {
        throw new Error(
          `Artifact '${name}' (${byteLen} bytes) exceeds maximum file size (${MAX_ARTIFACT_FILE_BYTES} bytes)`,
        );
      }
      encoded = content;
    } else {
      throw new TypeError(
        "ctx.run.saveArtifact(name, content, mimeType?) expects content to be string or Uint8Array",
      );
    }
    return rpc.call<ScriptArtifactInfo>("run.saveArtifact", {
      name,
      content: encoded,
      ...(mimeType !== undefined ? { mimeType } : {}),
    });
  };

  const resolvedRun: ScriptRunInfo = Object.freeze({
    runId: runInfo?.runId ?? "",
    ...(runInfo?.entryId !== undefined ? { entryId: runInfo.entryId } : {}),
    dryRun: Boolean(runInfo?.dryRun),
    startedAt: runInfo?.startedAt ?? Date.now(),
    targetKind: runInfo?.targetKind ?? "device",
    targetId: runInfo?.targetId ?? "",
    pilotVersion: runInfo?.pilotVersion ?? "",
    ...(runInfo?.account
      ? {
          account: Object.freeze({
            envId: runInfo.account.envId,
            envName: runInfo.account.envName,
            ...(runInfo.account.remark !== undefined ? { remark: runInfo.account.remark } : {}),
            ...(runInfo.account.tags ? { tags: Object.freeze([...runInfo.account.tags]) } : {}),
          }),
        }
      : {}),
    setOutput,
    saveArtifact,
  });

  const resolvedApproval: ApprovalCallbackContext | undefined = runInfo?.approval
    ? Object.freeze({
        approvalId: runInfo.approval.approvalId,
        action: runInfo.approval.action,
        ...(runInfo.approval.values
          ? { values: Object.freeze({ ...runInfo.approval.values }) }
          : {}),
        ...(runInfo.approval.payload
          ? { payload: Object.freeze({ ...runInfo.approval.payload }) }
          : {}),
        ...(runInfo.approval.resolvedBy !== undefined
          ? { resolvedBy: runInfo.approval.resolvedBy }
          : {}),
        ...(runInfo.approval.sourceRunId !== undefined
          ? { sourceRunId: runInfo.approval.sourceRunId }
          : {}),
        ...(runInfo.approval.selfCallback ? { selfCallback: true } : {}),
      })
    : undefined;

  return {
    device,
    screen,
    sleep: rpc.sleep,
    sleepRandom: rpc.sleepRandom,
    waitForHuman: (message: string, options?: HumanInterventionOptions) =>
      rpc.call<HumanInterventionResult>("human.wait", { message, options }),
    signal: rpc.signal,
    run: resolvedRun,
    log: createScriptLogApi(rpc),
    store: {
      get: <T = unknown>(key: string) => rpc.call<T | undefined>("store.get", { key }),
      set: <T = unknown>(key: string, value: T, options?: { ttlSec?: number }) =>
        rpc.call<void>("store.set", { key, value, options }),
      delete: (key: string) => rpc.call<boolean>("store.delete", { key }),
      list: (prefix?: string) => rpc.call<Record<string, unknown>>("store.list", { prefix }),
    },
    env: {
      get: (name: string) => rpc.call<string | undefined>("env.get", { name }),
      list: (name: string) => rpc.call<ScriptEnvEntry[]>("env.list", { name }),
      markStatus: (id: string, status: ScriptEnvStatus, message?: string) =>
        rpc.call<void>("env.markStatus", { id, status, message }),
      markCurrent: (status: ScriptEnvStatus, message?: string) =>
        rpc.call<void>("env.markCurrent", { status, message }),
      set: (name: string, value: string, options?: ScriptEnvWriteOptions) =>
        rpc.call<ScriptEnvEntry>("env.set", { name, value, options }),
      setCurrent: (value: string) => rpc.call<ScriptEnvEntry>("env.setCurrent", { value }),
    },
    notify: {
      send: (message: string | NotifyMessage) =>
        rpc.call<void>("notify.send", {
          message: typeof message === "string" ? { body: message } : message,
        }),
    },
    interact: {
      waitForApproval: (request: ApprovalWaitRequest) =>
        rpc.call<ApprovalWaitResult>("interact.waitForApproval", {
          request: encodeApprovalRequestAttachments(request, "ctx.interact.waitForApproval"),
        }),
      requestApproval: (request: ApprovalAsyncRequest) =>
        rpc.call<ApprovalAsyncReceipt>("interact.requestApproval", {
          request: encodeApprovalRequestAttachments(request, "ctx.interact.requestApproval"),
        }),
    },
    http: createHttpApi(rpc),
    crypto: createCryptoApi(),
    ai: createAiApi(rpc),
    ssh: {
      exec: (target: string, command: string, options?: SshExecOptions) =>
        rpc.call<SshExecResult>("ssh.exec", {
          target,
          command,
          ...(options ? { options } : {}),
        }),
    } satisfies ScriptSshApi,
    ...(resolvedApproval ? { approval: resolvedApproval } : {}),
    params: Object.freeze({ ...params }),
  };
}
