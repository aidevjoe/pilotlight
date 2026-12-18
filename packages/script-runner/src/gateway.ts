import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isPlainObject,
  LOG_KINDS,
  LOG_LEVELS,
  type LogKind,
  type LogLevel,
  meetsLogLevel,
} from "@pilot/contracts";
import type {
  ApprovalAsyncReceipt,
  ApprovalAsyncRequest,
  ApprovalAttachmentInput,
  ApprovalFieldSpec,
  ApprovalWaitRequest,
  ApprovalWaitResult,
  DeviceInfo,
  DeviceKey,
  HttpRequestOptions,
  HttpResponse,
  HumanInterventionOptions,
  HumanInterventionResult,
  ImageMatchOptions,
  NormalizedRegion,
  NotifyMessage,
  ScreenReadOptions,
  ScreenSnapshot,
  ScreenSource,
  ScriptAiCapabilities,
  ScriptAiLocateResult,
  ScriptAiReasoningEffort,
  ScriptAiResult,
  ScriptAiTier,
  ScriptArtifactInfo,
  ScriptEnvEntry,
  ScriptEnvStatus,
  ScriptEnvWriteOptions,
  ScriptManifest,
  ScriptPermission,
  ScriptStoreSetOptions,
  ShellResult,
  SshExecOptions,
  SshExecResult,
} from "@pilot/script-sdk";
import {
  BlockedAddressError,
  type GuardedFetchPolicy,
  MIN_HTTP_TIMEOUT_MS,
  performGuardedFetch,
  resolveHttpTimeoutMs,
} from "./http-fetch.js";
import {
  MAX_AI_IMAGE_BYTES,
  MAX_AI_PROMPT_CHARS,
  MAX_APPROVAL_ATTACHMENT_BYTES,
  MAX_APPROVAL_ATTACHMENT_STRING_CHARS,
  MAX_APPROVAL_ATTACHMENTS,
  MAX_APPROVAL_CAPTION_CHARS,
  MAX_APPROVAL_TOTAL_BYTES,
  MAX_APPROVAL_URL_CHARS,
  MAX_ARTIFACT_FILE_BYTES,
} from "./worker/limits.js";

export { MAX_AI_IMAGE_BYTES, MAX_AI_PROMPT_CHARS, MAX_ARTIFACT_FILE_BYTES };

export type TemplateMatcherFn = (
  screenshot: Uint8Array,
  template: Uint8Array,
  options?: ImageMatchOptions & {
    templateCacheKey?: string;
    logicalSize?: { width: number; height: number };
  },
) => Promise<Array<{ score: number; mode?: string; [key: string]: unknown }>>;

const DEFAULT_MAX_CALLS_PER_SECOND = 120;
const DEFAULT_MAX_CALLS_TOTAL = 5000;
const DEFAULT_MAX_LOG_ENTRIES = 5000;
const DEFAULT_MAX_LOGS_PER_SECOND = 200;
const DEFAULT_MAX_AI_CALLS_PER_RUN = 15;

/** 单条日志字段长度/字节保护上限，防止单条大 JSON 撑爆 DB 与 SSE。 */
export const MAX_LOG_MESSAGE_CHARS = 8 * 1024;
export const MAX_LOG_REASON_CHARS = 2 * 1024;
export const MAX_LOG_STEP_CHARS = 256;
export const MAX_LOG_META_BYTES = 16 * 1024;
const RAW_LOG_TEXT_HARD_CAP = 128 * 1024;

const VALID_LOG_LEVEL_SET = new Set<string>(LOG_LEVELS);
const VALID_LOG_KIND_SET = new Set<string>(LOG_KINDS);

/** 单次运行结构化产出 JSON 最大字节数（64 KB）。 */
export const MAX_RUN_OUTPUT_BYTES = 64 * 1024;
/** 单条环境变量写回值最大字节数（64 KB）。 */
export const MAX_ENV_VALUE_BYTES = 64 * 1024;
/** 单次运行最多保存的附件数量。 */
export const MAX_RUN_ARTIFACTS_COUNT = 10;
/** 单次运行所有附件累计最大字节数（64 MiB）。 */
export const MAX_RUN_ARTIFACTS_TOTAL_BYTES = 64 * 1024 * 1024;

function sanitizeJsonValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }
  if (depth >= 8) {
    return "[MaxDepth]";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Uint8Array) {
    return `[Uint8Array(${value.byteLength})]`;
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    if (Array.isArray(value)) {
      const out = value.map((item) => {
        const cleaned = sanitizeJsonValue(item, depth + 1, seen);
        return cleaned === undefined ? null : cleaned;
      });
      seen.delete(value);
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      const cleaned = sanitizeJsonValue(v, depth + 1, seen);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

/**
 * 将结构化产出清理为合法 JSON 对象并限制在 `maxBytes` 内（默认 64 KB）。
 * 超出上限时优先保留前面的键值并丢弃超限键，必要时截断超长字符串。
 */
export function clampRunOutput(
  raw: Record<string, unknown>,
  maxBytes = MAX_RUN_OUTPUT_BYTES,
): { data: Record<string, unknown>; truncated: boolean } {
  const cleaned = sanitizeJsonValue(raw);
  if (!isPlainObject(cleaned)) {
    return { data: {}, truncated: false };
  }
  const fullJson = JSON.stringify(cleaned);
  if (Buffer.byteLength(fullJson, "utf8") <= maxBytes) {
    return { data: cleaned, truncated: false };
  }

  const kept: Record<string, unknown> = {};
  let truncated = false;
  for (const [k, v] of Object.entries(cleaned)) {
    const candidate = { ...kept, [k]: v };
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= maxBytes) {
      kept[k] = v;
      continue;
    }
    truncated = true;
    if (typeof v === "string") {
      const baseBytes =
        Buffer.byteLength(JSON.stringify(kept), "utf8") + Buffer.byteLength(k, "utf8") + 32;
      const remain = maxBytes - baseBytes;
      if (remain > 32) {
        let slice = v.slice(0, Math.min(v.length, remain));
        while (
          slice.length > 0 &&
          Buffer.byteLength(JSON.stringify({ ...kept, [k]: `${slice}…` }), "utf8") > maxBytes
        ) {
          slice = slice.slice(0, Math.floor(slice.length * 0.75));
        }
        if (slice.length > 0) {
          kept[k] = `${slice}…`;
        }
      }
    }
  }
  return { data: kept, truncated };
}

/**
 * 合并 `ctx.run.setOutput(...)` 与脚本返回值中的结构化产出（支持 `outcome.data` 与 `outcome.output`）。
 */
export function extractStructuredRunOutput(
  setOutputData: Record<string, unknown> | undefined,
  returnValue: unknown,
  maxBytes = MAX_RUN_OUTPUT_BYTES,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = {};
  if (setOutputData && isPlainObject(setOutputData)) {
    Object.assign(merged, setOutputData);
  }
  if (isPlainObject(returnValue)) {
    if (isPlainObject(returnValue.data)) {
      Object.assign(merged, returnValue.data);
    }
    if (isPlainObject(returnValue.output)) {
      Object.assign(merged, returnValue.output);
    }
  }
  if (Object.keys(merged).length === 0) {
    return undefined;
  }
  const clamped = clampRunOutput(merged, maxBytes);
  return Object.keys(clamped.data).length > 0 ? clamped.data : undefined;
}

const ARTIFACT_EXT_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".json": "application/json",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".xml": "application/xml",
  ".html": "text/html",
  ".pdf": "application/pdf",
};

/** 校验并规范化附件名，防止路径穿越和控制字符。 */
export function sanitizeArtifactName(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    throw new Error("Artifact name must not be empty");
  }
  if (trimmed.length > 120) {
    throw new Error("Artifact name must be at most 120 characters");
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    /[\\/\0\r\n]/.test(trimmed)
  ) {
    throw new Error(
      `Invalid artifact name '${trimmed}': must be a plain filename without path separators`,
    );
  }
  return trimmed;
}

export function isTextMimeType(mimeType: string): boolean {
  const base = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    base.startsWith("text/") ||
    base === "application/json" ||
    base === "application/xml" ||
    base === "application/javascript"
  );
}

/** 结合显式声明、二进制魔数与扩展名推断附件 MIME 类型。 */
export function inferArtifactMimeType(
  name: string,
  content: Uint8Array | string,
  explicit?: string,
): string {
  if (explicit?.trim()) {
    const clean = explicit.trim().replace(/[\r\n]/g, "");
    if (clean.length > 128) {
      throw new Error("Artifact mimeType must be at most 128 characters");
    }
    return clean;
  }
  const ext = path.extname(name).toLowerCase();
  if (content instanceof Uint8Array) {
    if (
      content.byteLength >= 4 &&
      content[0] === 0x89 &&
      content[1] === 0x50 &&
      content[2] === 0x4e &&
      content[3] === 0x47
    ) {
      return "image/png";
    }
    if (
      content.byteLength >= 3 &&
      content[0] === 0xff &&
      content[1] === 0xd8 &&
      content[2] === 0xff
    ) {
      return "image/jpeg";
    }
    if (
      content.byteLength >= 4 &&
      content[0] === 0x47 &&
      content[1] === 0x49 &&
      content[2] === 0x46 &&
      content[3] === 0x38
    ) {
      return "image/gif";
    }
    if (
      content.byteLength >= 12 &&
      content[0] === 0x52 &&
      content[1] === 0x49 &&
      content[2] === 0x46 &&
      content[3] === 0x46 &&
      content[8] === 0x57 &&
      content[9] === 0x45 &&
      content[10] === 0x42 &&
      content[11] === 0x50
    ) {
      return "image/webp";
    }
    return ARTIFACT_EXT_MIME[ext] ?? "application/octet-stream";
  }
  return ARTIFACT_EXT_MIME[ext] ?? "text/plain";
}

/** 把配置值收敛为合法正整数；非有限数/非数值一律回退默认值，避免 NaN 让限流静默失效。 */
function toPositiveInt(value: unknown, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const floored = Math.floor(num);
  return floored >= 1 ? floored : fallback;
}

export class PermissionDeniedError extends Error {
  readonly code = "PERMISSION_DENIED";
  readonly permission: ScriptPermission;

  constructor(permission: ScriptPermission, method: string) {
    super(`Permission '${permission}' is required to call '${method}'`);
    this.name = "PermissionDeniedError";
    this.permission = permission;
  }
}

export class RateLimitError extends Error {
  readonly code = "RATE_LIMITED";

  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}

export class HeadlessUnsupportedError extends Error {
  readonly code = "UNSUPPORTED_IN_HEADLESS";

  constructor(method: string) {
    super(`Method '${method}' requires a physical device and is not available in headless mode`);
    this.name = "HeadlessUnsupportedError";
  }
}

export interface DeviceHandle {
  click(x: number, y: number): Promise<void>;
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec?: number,
    mode?: "drag" | "fling",
  ): Promise<void>;
  swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec?: number,
    mode?: "drag" | "fling",
  ): Promise<void>;
  back(): Promise<void>;
  home(): Promise<void>;
  pressKey(key: DeviceKey): Promise<void>;
  startApp(packageName: string, url?: string): Promise<void>;
  stopApp(packageName: string): Promise<void>;
  openUrl?(url: string, packageName?: string): Promise<void>;
  inputText(text: string): Promise<void>;
  clearText?(): Promise<void>;
  getClipboard?(): Promise<string>;
  setClipboard?(text: string): Promise<void>;
  shell(command: string): Promise<ShellResult>;
  info(): Promise<DeviceInfo>;
  size(): Promise<{ width: number; height: number }>;
  currentApp(): Promise<string>;
  screenshot(): Promise<Uint8Array>;
  readScreen(options?: ScreenReadOptions): Promise<ScreenSnapshot>;
  hierarchy(): Promise<string>;
}

/**
 * 运行模式，由装配层注入到各副作用边界（设备、KV、通知）。
 * - `live`：副作用真实生效；
 * - `dryRun`：物理动作与持久化写入不生效，读取保持真实（见 KvStoreHandle 的 overlay）。
 */
export type RunMode = "live" | "dryRun";

export interface StoreHandle {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: ScriptStoreSetOptions): Promise<void>;
  delete(key: string): Promise<boolean>;
  list?(prefix?: string): Promise<Record<string, unknown>>;
}

export interface EnvHandle {
  get(name: string): Promise<string | undefined>;
  list(name: string): Promise<ScriptEnvEntry[]>;
  markStatus(id: string, status: ScriptEnvStatus, message?: string): Promise<void>;
  markCurrent?(status: ScriptEnvStatus, message?: string): Promise<void>;
  set?(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry>;
  setCurrent?(value: string): Promise<ScriptEnvEntry>;
  getCurrentEnvName?(): string | undefined;
  getNameById?(id: string): Promise<string | undefined>;
}

export class InMemoryEnvHandle implements EnvHandle {
  private readonly items: Array<{
    id: string;
    name: string;
    value: string;
    remark?: string;
    tags?: string[];
    enabled: boolean;
    status: ScriptEnvStatus;
    statusMessage?: string;
  }>;
  private scopedEnvId?: string;

  constructor(
    initial: Array<{
      id: string;
      name: string;
      value: string;
      remark?: string;
      tags?: string[];
      enabled?: boolean;
      status?: ScriptEnvStatus;
    }> = [],
    options?: { scopedEnvId?: string },
  ) {
    this.items = initial.map((item) => ({
      ...item,
      enabled: item.enabled !== false,
      status: item.status ?? "active",
    }));
    this.scopedEnvId = options?.scopedEnvId;
  }

  private toEntry(item: {
    id: string;
    name: string;
    value: string;
    remark?: string;
    status: ScriptEnvStatus;
  }): ScriptEnvEntry {
    return {
      id: item.id,
      name: item.name,
      value: item.value,
      ...(item.remark ? { remark: item.remark } : {}),
      status: item.status,
    };
  }

  async get(name: string): Promise<string | undefined> {
    return this.items.find((i) => i.name === name && i.enabled)?.value;
  }

  async list(name: string): Promise<ScriptEnvEntry[]> {
    return this.items.filter((i) => i.name === name && i.enabled).map((i) => this.toEntry(i));
  }

  async markStatus(id: string, status: ScriptEnvStatus, message?: string): Promise<void> {
    const found = this.items.find((i) => i.id === id);
    if (found) {
      found.status = status;
      found.statusMessage = message;
    }
  }

  async markCurrent(status: ScriptEnvStatus, message?: string): Promise<void> {
    if (!this.scopedEnvId) {
      throw new Error("ctx.env.markCurrent() is only available inside an accountEnv script run");
    }
    await this.markStatus(this.scopedEnvId, status, message);
  }

  getCurrentEnvName(): string | undefined {
    if (!this.scopedEnvId) return undefined;
    return this.items.find((i) => i.id === this.scopedEnvId)?.name;
  }

  async set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry> {
    if (options?.id) {
      const found = this.items.find((i) => i.id === options.id);
      if (!found) {
        throw new Error(`Env variable '${options.id}' not found`);
      }
      if (found.name !== name) {
        throw new Error(`Env variable '${options.id}' belongs to '${found.name}', not '${name}'`);
      }
      found.value = value;
      found.status = "active";
      found.statusMessage = "";
      if (options.remark !== undefined) found.remark = options.remark;
      if (options.tags !== undefined) found.tags = [...options.tags];
      if (options.enabled !== undefined) found.enabled = options.enabled;
      return this.toEntry(found);
    }

    if (this.scopedEnvId && options?.remark === undefined) {
      const scoped = this.items.find((i) => i.id === this.scopedEnvId && i.name === name);
      if (scoped) {
        scoped.value = value;
        scoped.status = "active";
        scoped.statusMessage = "";
        if (options?.tags !== undefined) scoped.tags = [...options.tags];
        if (options?.enabled !== undefined) scoped.enabled = options.enabled;
        return this.toEntry(scoped);
      }
    }

    if (options?.remark !== undefined) {
      const existing = this.items.find(
        (i) => i.name === name && (i.remark ?? "") === options.remark,
      );
      if (existing) {
        existing.value = value;
        existing.status = "active";
        existing.statusMessage = "";
        if (options.tags !== undefined) existing.tags = [...options.tags];
        if (options.enabled !== undefined) existing.enabled = options.enabled;
        return this.toEntry(existing);
      }
      const created = {
        id: randomUUID(),
        name,
        value,
        remark: options.remark,
        tags: options.tags ? [...options.tags] : undefined,
        enabled: options.enabled ?? true,
        status: "active" as ScriptEnvStatus,
        statusMessage: "",
      };
      this.items.push(created);
      return this.toEntry(created);
    }

    const sameName = this.items.filter((i) => i.name === name);
    if (sameName.length === 1 && sameName[0]) {
      sameName[0].value = value;
      sameName[0].status = "active";
      sameName[0].statusMessage = "";
      if (options?.tags !== undefined) sameName[0].tags = [...options.tags];
      if (options?.enabled !== undefined) sameName[0].enabled = options.enabled;
      return this.toEntry(sameName[0]);
    }

    const blankRemark = sameName.find((i) => (i.remark ?? "") === "");
    if (blankRemark) {
      blankRemark.value = value;
      blankRemark.status = "active";
      blankRemark.statusMessage = "";
      if (options?.tags !== undefined) blankRemark.tags = [...options.tags];
      if (options?.enabled !== undefined) blankRemark.enabled = options.enabled;
      return this.toEntry(blankRemark);
    }

    const created = {
      id: randomUUID(),
      name,
      value,
      remark: "",
      tags: options?.tags ? [...options.tags] : undefined,
      enabled: options?.enabled ?? true,
      status: "active" as ScriptEnvStatus,
      statusMessage: "",
    };
    this.items.push(created);
    return this.toEntry(created);
  }

  async setCurrent(value: string): Promise<ScriptEnvEntry> {
    if (!this.scopedEnvId) {
      throw new Error(
        "ctx.env.setCurrent() is only available inside an accountEnv or cross-modal recovery script run",
      );
    }
    const found = this.items.find((i) => i.id === this.scopedEnvId);
    if (!found) {
      throw new Error(`Current account env '${this.scopedEnvId}' not found`);
    }
    found.value = value;
    found.status = "active";
    found.statusMessage = "";
    return this.toEntry(found);
  }

  async getNameById(id: string): Promise<string | undefined> {
    return this.items.find((i) => i.id === id)?.name;
  }

  getRaw(id: string) {
    return this.items.find((i) => i.id === id);
  }
}

export interface NotifyHandle {
  send(message: NotifyMessage): Promise<void>;
}

export interface InteractHandle {
  waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult>;
  requestApproval(request: ApprovalAsyncRequest): Promise<ApprovalAsyncReceipt>;
}

export interface ScriptLogEntry {
  ts?: number;
  level: LogLevel;
  kind?: LogKind;
  message: string;
  reason?: string;
  step?: string;
  meta?: Record<string, unknown>;
}

export interface LogHandle {
  log(entry: ScriptLogEntry): void;
}

function clampLogText(text: string, maxChars: number, originalLength: number): string {
  if (text.length <= maxChars && originalLength <= RAW_LOG_TEXT_HARD_CAP) {
    return text;
  }
  const omitted = Math.max(0, originalLength - maxChars);
  return `${text.slice(0, maxChars)}…[truncated ${omitted} chars]`;
}

export interface FakeDeviceAction {
  type: string;
  args: Record<string, unknown>;
}

export class FakeDeviceHandle implements DeviceHandle {
  readonly actions: FakeDeviceAction[] = [];
  mockDeviceInfo: Omit<DeviceInfo, "width" | "height"> = {
    deviceId: "fake:device-1",
    platform: "android",
    name: "Fake Device",
  };
  mockSize = { width: 1080, height: 2400 };
  mockCurrentApp = "com.demo.app";
  mockClipboard = "";
  mockHierarchy = '<hierarchy><node text="Demo" /></hierarchy>';
  mockScreenshot = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  mockShellResult: ShellResult = { exitCode: 0, stdout: "ok\n", stderr: "" };
  mockSnapshot: ScreenSnapshot = {
    width: 1080,
    height: 2400,
    packageName: "com.demo.app",
    source: "mixed",
    capturedAt: Date.now(),
    nodes: [
      {
        text: "确认执行",
        bounds: [400, 1200, 680, 1280],
        center: { x: 540, y: 1240 },
        source: "ocr",
        score: 0.98,
        clickable: true,
      },
    ],
  };

  async click(x: number, y: number): Promise<void> {
    this.actions.push({ type: "click", args: { x, y } });
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec?: number,
    mode?: "drag" | "fling",
  ): Promise<void> {
    this.actions.push({ type: "swipe", args: { x1, y1, x2, y2, durationSec, mode } });
  }

  async swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec?: number,
    mode?: "drag" | "fling",
  ): Promise<void> {
    this.actions.push({ type: "swipePoints", args: { points, durationSec, mode } });
  }

  async back(): Promise<void> {
    this.actions.push({ type: "back", args: {} });
  }

  async home(): Promise<void> {
    this.actions.push({ type: "home", args: {} });
  }

  async pressKey(key: DeviceKey): Promise<void> {
    this.actions.push({ type: "pressKey", args: { key } });
  }

  async startApp(packageName: string, url?: string): Promise<void> {
    this.mockCurrentApp = packageName;
    this.actions.push({ type: "startApp", args: { packageName, url } });
  }

  async stopApp(packageName: string): Promise<void> {
    this.actions.push({ type: "stopApp", args: { packageName } });
  }

  async openUrl(url: string, packageName?: string): Promise<void> {
    if (packageName) {
      this.mockCurrentApp = packageName;
    }
    this.actions.push({ type: "openUrl", args: { url, packageName } });
  }

  async inputText(text: string): Promise<void> {
    this.actions.push({ type: "inputText", args: { text } });
  }

  async clearText(): Promise<void> {
    this.actions.push({ type: "clearText", args: {} });
  }

  async getClipboard(): Promise<string> {
    this.actions.push({ type: "getClipboard", args: {} });
    return this.mockClipboard;
  }

  async setClipboard(text: string): Promise<void> {
    this.mockClipboard = text;
    this.actions.push({ type: "setClipboard", args: { text } });
  }

  async shell(command: string): Promise<ShellResult> {
    this.actions.push({ type: "shell", args: { command } });
    return { ...this.mockShellResult };
  }

  async info(): Promise<DeviceInfo> {
    this.actions.push({ type: "info", args: {} });
    return {
      ...this.mockDeviceInfo,
      width: this.mockSize.width,
      height: this.mockSize.height,
    };
  }

  async size(): Promise<{ width: number; height: number }> {
    this.actions.push({ type: "size", args: {} });
    return { ...this.mockSize };
  }

  async currentApp(): Promise<string> {
    this.actions.push({ type: "currentApp", args: {} });
    return this.mockCurrentApp;
  }

  async screenshot(): Promise<Uint8Array> {
    this.actions.push({ type: "screenshot", args: {} });
    return new Uint8Array(this.mockScreenshot);
  }

  async readScreen(options?: ScreenReadOptions): Promise<ScreenSnapshot> {
    this.actions.push({ type: "readScreen", args: { options } });
    return {
      ...this.mockSnapshot,
      capturedAt: Date.now(),
      nodes: this.mockSnapshot.nodes.map((n) => ({ ...n })),
    };
  }

  async hierarchy(): Promise<string> {
    this.actions.push({ type: "hierarchy", args: {} });
    return this.mockHierarchy;
  }
}

export class InMemoryStoreHandle implements StoreHandle {
  private readonly data = new Map<string, { value: unknown; expiresAt?: number }>();

  async get(key: string): Promise<unknown> {
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.data.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: unknown, options?: ScriptStoreSetOptions): Promise<void> {
    const ttlSec = options?.ttlSec;
    const expiresAt =
      typeof ttlSec === "number" && Number.isFinite(ttlSec) && ttlSec > 0
        ? Date.now() + ttlSec * 1000
        : undefined;
    this.data.set(key, { value, expiresAt });
  }

  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }

  async list(prefix?: string): Promise<Record<string, unknown>> {
    const now = Date.now();
    const out: Record<string, unknown> = {};
    for (const [k, entry] of this.data.entries()) {
      if (entry.expiresAt !== undefined && now >= entry.expiresAt) {
        this.data.delete(k);
        continue;
      }
      if (prefix && !k.startsWith(prefix)) continue;
      out[k] = entry.value;
    }
    return out;
  }
}

export class InMemoryNotifyHandle implements NotifyHandle {
  readonly messages: NotifyMessage[] = [];

  async send(message: NotifyMessage): Promise<void> {
    this.messages.push(message);
  }
}

export class InMemoryInteractHandle implements InteractHandle {
  readonly approvalWaits: ApprovalWaitRequest[] = [];
  readonly approvalAsyncs: ApprovalAsyncRequest[] = [];

  async waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult> {
    this.approvalWaits.push(request);
    const values: Record<string, unknown> = {};
    for (const f of request.fields ?? []) {
      if (f.default !== undefined) {
        values[f.id] = f.default;
      }
    }
    return {
      approvalId: randomUUID(),
      status: "resolved",
      action: request.actions[0]?.id,
      ...(request.fields?.length ? { values } : {}),
      resolvedBy: "in-memory",
      waitedMs: 0,
    };
  }

  async requestApproval(request: ApprovalAsyncRequest): Promise<ApprovalAsyncReceipt> {
    this.approvalAsyncs.push(request);
    return {
      approvalId: randomUUID(),
      expiresAt: Date.now() + (request.ttlMs ?? 86_400_000),
    };
  }
}

export interface GatewayRequest {
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface GatewayResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

export interface ArtifactSaveInput {
  name: string;
  content: Uint8Array;
  mimeType: string;
}

export interface ArtifactHandle {
  save(input: ArtifactSaveInput): Promise<ScriptArtifactInfo>;
  getById?(artifactId: string): Promise<(ScriptArtifactInfo & { content: Uint8Array }) | undefined>;
}

export class InMemoryArtifactHandle implements ArtifactHandle {
  readonly items: Array<ScriptArtifactInfo & { content: Uint8Array }> = [];

  async save(input: ArtifactSaveInput): Promise<ScriptArtifactInfo> {
    const info: ScriptArtifactInfo = {
      artifactId: randomUUID(),
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.content.byteLength,
    };
    this.items.push({ ...info, content: new Uint8Array(input.content) });
    return info;
  }

  async getById(
    artifactId: string,
  ): Promise<(ScriptArtifactInfo & { content: Uint8Array }) | undefined> {
    const found = this.items.find((i) => i.artifactId === artifactId);
    return found ? { ...found, content: new Uint8Array(found.content) } : undefined;
  }
}

export interface HumanInterventionHandle {
  waitForHuman(
    message: string,
    options?: HumanInterventionOptions,
  ): Promise<HumanInterventionResult>;
}

export interface AiHandle {
  capabilities():
    | Promise<{ text: boolean; vision: boolean; tiers?: readonly ScriptAiTier[] }>
    | { text: boolean; vision: boolean; tiers?: readonly ScriptAiTier[] };
  ask(input: {
    prompt: string;
    system?: string;
    json?: boolean;
    jsonSchema?: Record<string, unknown>;
    tier?: ScriptAiTier;
    reasoning?: ScriptAiReasoningEffort;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ScriptAiResult>;
  vision(input: {
    prompt: string;
    image: Uint8Array;
    mimeType?: string;
    system?: string;
    json?: boolean;
    jsonSchema?: Record<string, unknown>;
    tier?: ScriptAiTier;
    reasoning?: ScriptAiReasoningEffort;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ScriptAiResult>;
  locate(input: {
    target: string;
    hint?: string;
    image: Uint8Array;
    mimeType?: string;
    screenSize?: { width: number; height: number };
    minConfidence?: number;
    tier?: ScriptAiTier;
    reasoning?: ScriptAiReasoningEffort;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ScriptAiLocateResult>;
}

export interface SshExecGatewayInput {
  target: string;
  command: string;
  options?: SshExecOptions;
  scriptId?: string;
  signal?: AbortSignal;
  registerSecret: (secret: string | undefined) => void;
  redactText: (text: string) => string;
}

export interface SshHandle {
  exec(input: SshExecGatewayInput): Promise<SshExecResult>;
}

export class InMemorySshHandle implements SshHandle {
  readonly calls: Array<{
    target: string;
    command: string;
    options?: SshExecOptions;
    scriptId?: string;
  }> = [];
  handler?: (input: SshExecGatewayInput) => Promise<SshExecResult> | SshExecResult;

  async exec(input: SshExecGatewayInput): Promise<SshExecResult> {
    this.calls.push({
      target: input.target,
      command: input.command,
      ...(input.options ? { options: input.options } : {}),
      ...(input.scriptId !== undefined ? { scriptId: input.scriptId } : {}),
    });
    if (this.handler) {
      return await this.handler(input);
    }
    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 0,
      truncated: false,
    };
  }
}

export interface CapabilityGatewayOptions {
  manifest: Pick<ScriptManifest, "id" | "permissions" | "accountEnv" | "allowedEnv" | "entries">;
  /** 当前真实运行脚本 ID（用于 SSH 主机白名单校验；匿名代码片段评估显式传 undefined）。 */
  scriptId?: string;
  /** 物理设备句柄；headless 无设备模式下不传入，调用 device/screen RPC 时将拒绝。 */
  device?: DeviceHandle;
  store?: StoreHandle;
  env?: EnvHandle;
  notify?: NotifyHandle;
  interact?: InteractHandle;
  human?: HumanInterventionHandle;
  artifacts?: ArtifactHandle;
  ai?: AiHandle;
  ssh?: SshHandle;
  /** 单次运行允许调用 ctx.ai.ask / vision / locate 的最大总次数（默认 15）。 */
  maxAiCallsPerRun?: number;
  logger?: LogHandle;
  signal?: AbortSignal;
  rateLimit?: {
    maxCallsPerSecond?: number;
    maxCallsTotal?: number;
  };
  /** 单次运行允许输出的脚本日志最大条数；超限后同时截断 gateway.logs 与下游 logger，仅保留小额 error/lifecycle 应急预算。 */
  maxLogEntries?: number;
  /** 单次运行脚本日志的最低记录级别（默认 `debug`，即全部保留）。 */
  logLevel?: LogLevel;
  /** 脚本日志滑动 1s 窗口限速上限（默认 200 条/秒，error 与 lifecycle 豁免）。 */
  maxLogsPerSecond?: number;
  /** ctx.http.fetch 的出站安全策略（默认拒绝回环/私网地址，响应体上限 2 MiB）。 */
  httpPolicy?: GuardedFetchPolicy;
  /** 脚本解压安装目录，用于安全解析 screen.findImage("assets/xxx.png") 相对路径。 */
  scriptDir?: string;
  /** 可选：注入模板匹配器，未注入时仅在调用 screen.findAllImages 时按需动态加载。 */
  templateMatcher?: TemplateMatcherFn;
  /** 可选：覆盖本次运行允许访问的环境变量名白名单（默认由 manifest.accountEnv + manifest.allowedEnv 推导）。 */
  allowedEnv?: readonly string[];
  /** 可选：运行启动时预注册到脱敏器的敏感值列表（例如异步审批密码字段透传）。 */
  initialSecrets?: readonly string[];
}

export class CapabilityGateway {
  private readonly permissions: Set<ScriptPermission>;
  private readonly allowedEnvNames: Set<string>;
  private readonly device?: DeviceHandle;
  private readonly store: StoreHandle;
  private readonly env: EnvHandle;
  private readonly notify: NotifyHandle;
  private readonly interact: InteractHandle;
  private readonly human?: HumanInterventionHandle;
  private readonly scriptId?: string;
  private readonly artifacts: ArtifactHandle;
  private readonly ai?: AiHandle;
  private readonly ssh?: SshHandle;
  private readonly maxAiCallsPerRun: number;
  private readonly logger?: LogHandle;
  private readonly signal?: AbortSignal;
  private readonly maxCallsPerSecond: number;
  private readonly maxCallsTotal: number;
  private readonly maxLogEntries: number;
  private readonly maxEmergencyErrorLogs: number;
  private readonly minLogLevel: LogLevel;
  private readonly maxLogsPerSecond: number;
  private readonly httpPolicy: GuardedFetchPolicy;
  private readonly scriptDir?: string;
  private readonly templateMatcher?: TemplateMatcherFn;
  private readonly recentTimestamps: number[] = [];
  private readonly recentLogTimestamps: number[] = [];
  private readonly secretsToRedact = new Set<string>();
  private runOutput: Record<string, unknown> = {};
  private runOutputTruncatedWarned = false;
  private artifactCount = 0;
  private artifactTotalBytes = 0;
  private aiCallsUsed = 0;
  private totalCalls = 0;
  private emittedLogCount = 0;
  private emergencyErrorLogCount = 0;
  private logLimitNoticeEmitted = false;
  private rateDroppedCount = 0;
  private lastRateLimitNoticeAt = 0;

  readonly logs: ScriptLogEntry[] = [];

  /** 增量合并 `ctx.run.setOutput(...)` 写入的结构化产出，自动脱敏并执行 64 KB 上限保护。 */
  mergeRunOutput(patch: Record<string, unknown>): void {
    if (!isPlainObject(patch)) return;
    const redacted = this.redactUnknown(patch);
    const merged = { ...this.runOutput, ...(isPlainObject(redacted) ? redacted : {}) };
    const { data, truncated } = clampRunOutput(merged, MAX_RUN_OUTPUT_BYTES);
    this.runOutput = data;
    if (truncated && !this.runOutputTruncatedWarned) {
      this.runOutputTruncatedWarned = true;
      this.emitLog({
        level: "warn",
        message: `Structured run output exceeded ${Math.round(MAX_RUN_OUTPUT_BYTES / 1024)} KB limit and was truncated`,
      });
    }
  }

  /** 读取当前累积的结构化产出（无键时返回 `undefined`）。 */
  getRunOutput(): Record<string, unknown> | undefined {
    if (Object.keys(this.runOutput).length === 0) {
      return undefined;
    }
    return { ...this.runOutput };
  }

  /** 动态注册额外需要脱敏的敏感字符串（供 `ctx.log.redact(secret)` 调用）。 */
  addRedactedSecret(secret: string): void {
    this.registerSecret(secret);
  }

  private registerSecret(value: string | undefined): void {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length >= 4) {
      this.secretsToRedact.add(trimmed);
      if (trimmed.length >= 6) {
        const encoded = encodeURIComponent(trimmed);
        if (encoded !== trimmed) {
          this.secretsToRedact.add(encoded);
        }
      }
    }
  }

  redactText(text: string): string {
    if (this.secretsToRedact.size === 0 || !text) return text;
    let out = text;
    const sorted = [...this.secretsToRedact].sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      if (out.includes(secret)) {
        out = out.split(secret).join("***");
      }
    }
    return out;
  }

  redactUnknown<T>(value: T, depth = 0): T {
    if (this.secretsToRedact.size === 0 || depth > 8) return value;
    if (typeof value === "string") return this.redactText(value) as T;
    if (Array.isArray(value)) {
      return value.map((item) => this.redactUnknown(item, depth + 1)) as T;
    }
    if (value && typeof value === "object") {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        copy[k] = this.redactUnknown(v, depth + 1);
      }
      return copy as T;
    }
    return value;
  }

  private normalizeLogEntry(entry: ScriptLogEntry): ScriptLogEntry {
    const level: LogLevel = VALID_LOG_LEVEL_SET.has(entry.level) ? entry.level : "info";
    const kind: LogKind = entry.kind && VALID_LOG_KIND_SET.has(entry.kind) ? entry.kind : "log";
    const ts =
      typeof entry.ts === "number" && Number.isFinite(entry.ts) ? Math.floor(entry.ts) : undefined;

    const rawMsg = String(entry.message ?? "");
    const safeRawMsg =
      rawMsg.length > RAW_LOG_TEXT_HARD_CAP ? rawMsg.slice(0, RAW_LOG_TEXT_HARD_CAP) : rawMsg;
    const message = clampLogText(this.redactText(safeRawMsg), MAX_LOG_MESSAGE_CHARS, rawMsg.length);

    let reason: string | undefined;
    if (entry.reason !== undefined) {
      const rawReason = String(entry.reason);
      const safeRawReason =
        rawReason.length > RAW_LOG_TEXT_HARD_CAP
          ? rawReason.slice(0, RAW_LOG_TEXT_HARD_CAP)
          : rawReason;
      reason = clampLogText(this.redactText(safeRawReason), MAX_LOG_REASON_CHARS, rawReason.length);
    }

    let step: string | undefined;
    if (entry.step !== undefined) {
      const rawStep = String(entry.step).trim();
      if (rawStep) {
        const safeRawStep =
          rawStep.length > RAW_LOG_TEXT_HARD_CAP
            ? rawStep.slice(0, RAW_LOG_TEXT_HARD_CAP)
            : rawStep;
        step = clampLogText(this.redactText(safeRawStep), MAX_LOG_STEP_CHARS, rawStep.length);
      }
    }

    let meta: Record<string, unknown> | undefined;
    if (isPlainObject(entry.meta)) {
      const redactedMeta = this.redactUnknown(entry.meta);
      if (isPlainObject(redactedMeta)) {
        const clamped = clampRunOutput(redactedMeta, MAX_LOG_META_BYTES);
        meta = clamped.data;
        if (clamped.truncated) {
          meta._truncated = true;
        }
      }
    }

    return {
      ...(ts !== undefined ? { ts } : {}),
      level,
      kind,
      message,
      ...(reason !== undefined ? { reason } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(meta !== undefined && Object.keys(meta).length > 0 ? { meta } : {}),
    };
  }

  emitLog(entry: ScriptLogEntry): void {
    const safeEntry = this.normalizeLogEntry(entry);
    const level = safeEntry.level;
    const kind = safeEntry.kind ?? "log";
    const isCritical = level === "error" || kind === "lifecycle";

    // 1. 级别过滤（lifecycle 事件始终保留）
    if (kind !== "lifecycle" && !meetsLogLevel(level, this.minLogLevel)) {
      return;
    }

    // 2. 硬性总条数保护：超限后同时停止写入 gateway.logs 与下游 logger，
    //    但为 error / lifecycle 保留小额应急预算，确保末尾失败/异常原因可见。
    if (this.emittedLogCount >= this.maxLogEntries) {
      if (!this.logLimitNoticeEmitted) {
        this.logLimitNoticeEmitted = true;
        const notice: ScriptLogEntry = {
          level: "warn",
          kind: "lifecycle",
          message: `Log limit reached (${this.maxLogEntries} entries); non-error logs omitted`,
        };
        this.logs.push(notice);
        this.logger?.log(notice);
      }
      if (!isCritical || this.emergencyErrorLogCount >= this.maxEmergencyErrorLogs) {
        return;
      }
      this.emergencyErrorLogCount += 1;
      this.logs.push(safeEntry);
      this.logger?.log(safeEntry);
      return;
    }

    // 3. 高频限速保护（滑动 1s 窗口；error 与 lifecycle 豁免）
    if (!isCritical) {
      const now = Date.now();
      const cutoff = now - 1000;
      while (this.recentLogTimestamps[0] !== undefined && this.recentLogTimestamps[0] < cutoff) {
        this.recentLogTimestamps.shift();
      }
      if (this.recentLogTimestamps.length >= this.maxLogsPerSecond) {
        this.rateDroppedCount += 1;
        if (now - this.lastRateLimitNoticeAt >= 5000) {
          const dropped = this.rateDroppedCount;
          this.rateDroppedCount = 0;
          this.lastRateLimitNoticeAt = now;
          const notice: ScriptLogEntry = {
            level: "warn",
            kind: "lifecycle",
            message: `Log rate limit reached (${this.maxLogsPerSecond}/s); throttling high-frequency logs`,
            meta: { dropped },
          };
          this.logs.push(notice);
          this.logger?.log(notice);
        }
        return;
      }
      this.recentLogTimestamps.push(now);
    }

    this.emittedLogCount += 1;
    this.logs.push(safeEntry);
    this.logger?.log(safeEntry);
  }

  constructor(options: CapabilityGatewayOptions) {
    this.permissions = new Set(options.manifest.permissions);
    const derivedEnv = new Set<string>();
    if (options.allowedEnv) {
      for (const n of options.allowedEnv) {
        if (n.trim()) derivedEnv.add(n.trim());
      }
    } else {
      if (options.manifest.accountEnv) derivedEnv.add(options.manifest.accountEnv);
      for (const n of options.manifest.allowedEnv ?? []) {
        if (n.trim()) derivedEnv.add(n.trim());
      }
      for (const entry of options.manifest.entries ?? []) {
        if (entry.accountEnv) derivedEnv.add(entry.accountEnv);
        for (const n of entry.allowedEnv ?? []) {
          if (n.trim()) derivedEnv.add(n.trim());
        }
      }
    }
    this.allowedEnvNames = derivedEnv;
    this.device = options.device;
    this.store = options.store ?? new InMemoryStoreHandle();
    this.env = options.env ?? new InMemoryEnvHandle();
    this.notify = options.notify ?? new InMemoryNotifyHandle();
    this.interact = options.interact ?? new InMemoryInteractHandle();
    this.human = options.human;
    if (options.initialSecrets) {
      for (const secret of options.initialSecrets) {
        this.registerSecret(secret);
      }
    }
    this.scriptId = "scriptId" in options ? options.scriptId : options.manifest.id;
    this.artifacts = options.artifacts ?? new InMemoryArtifactHandle();
    this.ai = options.ai;
    this.ssh = options.ssh;
    this.maxAiCallsPerRun = toPositiveInt(options.maxAiCallsPerRun, DEFAULT_MAX_AI_CALLS_PER_RUN);
    this.logger = options.logger;
    this.signal = options.signal;
    this.maxCallsPerSecond = toPositiveInt(
      options.rateLimit?.maxCallsPerSecond,
      DEFAULT_MAX_CALLS_PER_SECOND,
    );
    this.maxCallsTotal = toPositiveInt(options.rateLimit?.maxCallsTotal, DEFAULT_MAX_CALLS_TOTAL);
    this.maxLogEntries = toPositiveInt(options.maxLogEntries, DEFAULT_MAX_LOG_ENTRIES);
    this.maxEmergencyErrorLogs = Math.min(50, Math.max(1, Math.floor(this.maxLogEntries * 0.1)));
    this.minLogLevel =
      options.logLevel && VALID_LOG_LEVEL_SET.has(options.logLevel) ? options.logLevel : "debug";
    this.maxLogsPerSecond = toPositiveInt(options.maxLogsPerSecond, DEFAULT_MAX_LOGS_PER_SECOND);
    this.httpPolicy = options.httpPolicy ?? {};
    this.scriptDir = options.scriptDir;
    this.templateMatcher = options.templateMatcher;
  }

  private resolveTemplateBytes(raw: unknown): { bytes: Uint8Array; cacheKey?: string } {
    if (raw && typeof raw === "object" && "__bytesBase64" in raw) {
      const b64 = String((raw as { __bytesBase64: unknown }).__bytesBase64 ?? "");
      return { bytes: new Uint8Array(Buffer.from(b64, "base64")) };
    }
    if (typeof raw === "string") {
      if (!this.scriptDir) {
        throw new Error(
          "Script directory is unavailable in this runtime; cannot load template image by relative path",
        );
      }
      const rootReal = fs.realpathSync(this.scriptDir);
      const candidate = path.resolve(rootReal, raw);
      if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) {
        throw new Error(`Template path escapes script directory: ${raw}`);
      }
      if (!fs.existsSync(candidate)) {
        throw new Error(`Template image file not found: ${raw}`);
      }
      const realTarget = fs.realpathSync(candidate);
      if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
        throw new Error(`Template symlink escapes script directory: ${raw}`);
      }
      const st = fs.statSync(realTarget);
      return {
        bytes: new Uint8Array(fs.readFileSync(realTarget)),
        cacheKey: `${realTarget}:${st.mtimeMs}:${st.size}`,
      };
    }
    throw new Error(
      "Template argument must be a package-relative path string or Uint8Array image bytes",
    );
  }

  private requirePermission(permission: ScriptPermission, method: string): void {
    if (!this.permissions.has(permission)) {
      throw new PermissionDeniedError(permission, method);
    }
  }

  private requireAllowedEnv(name: string, permission: ScriptPermission, method: string): void {
    if (!name || !this.allowedEnvNames.has(name)) {
      throw new PermissionDeniedError(
        permission,
        `${method} (env '${name}' is not declared in manifest allowedEnv/accountEnv)`,
      );
    }
  }

  private requireDevice(method: string): DeviceHandle {
    if (!this.device) {
      throw new HeadlessUnsupportedError(method);
    }
    return this.device;
  }

  private checkRateLimit(): void {
    const now = Date.now();
    this.totalCalls += 1;
    if (this.totalCalls > this.maxCallsTotal) {
      throw new RateLimitError(`Exceeded max total gateway calls (${this.maxCallsTotal})`);
    }
    const cutoff = now - 1000;
    while (this.recentTimestamps[0] !== undefined && this.recentTimestamps[0] < cutoff) {
      this.recentTimestamps.shift();
    }
    if (this.recentTimestamps.length >= this.maxCallsPerSecond) {
      throw new RateLimitError(`Exceeded rate limit (${this.maxCallsPerSecond} calls/s)`);
    }
    this.recentTimestamps.push(now);
  }

  async handleRequest(req: GatewayRequest): Promise<GatewayResponse> {
    try {
      if (this.signal?.aborted) {
        return {
          id: req.id,
          ok: false,
          error: { code: "ABORTED", message: "Script execution aborted" },
        };
      }

      this.checkRateLimit();
      const params = req.params ?? {};
      const result = await this.dispatch(req.method, params);
      return { id: req.id, ok: true, result };
    } catch (err) {
      if (err instanceof PermissionDeniedError) {
        return {
          id: req.id,
          ok: false,
          error: { code: err.code, message: err.message },
        };
      }
      if (err instanceof RateLimitError) {
        return {
          id: req.id,
          ok: false,
          error: { code: err.code, message: err.message },
        };
      }
      if (err instanceof BlockedAddressError) {
        return {
          id: req.id,
          ok: false,
          error: { code: err.code, message: err.message },
        };
      }
      // 保留错误自带的 code（如 RESPONSE_TOO_LARGE / BLOCKED_ADDRESS），
      // 否则脚本侧只能看到笼统的 GATEWAY_ERROR，无法区分「响应过大」与「请求本身有误」。
      const rawCode = (err as { code?: unknown } | null)?.code;
      return {
        id: req.id,
        ok: false,
        error: {
          code: typeof rawCode === "string" && rawCode ? rawCode : "GATEWAY_ERROR",
          message: this.redactText(err instanceof Error ? err.message : String(err)),
        },
      };
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "device.info":
        this.requirePermission("device.read", method);
        return this.requireDevice(method).info();
      case "device.size":
        this.requirePermission("device.read", method);
        return this.requireDevice(method).size();
      case "device.currentApp":
        this.requirePermission("device.read", method);
        return this.requireDevice(method).currentApp();
      case "device.screenshot": {
        this.requirePermission("device.read", method);
        const bytes = await this.requireDevice(method).screenshot();
        return Buffer.from(bytes).toString("base64");
      }
      case "screen.hierarchy":
        this.requirePermission("device.read", method);
        return this.requireDevice(method).hierarchy();
      case "screen.read": {
        this.requirePermission("device.read", method);
        const device = this.requireDevice(method);
        const opts = (params.options ?? {}) as ScreenReadOptions;
        let source: ScreenSource = opts.source ?? "auto";
        // 显式要 OCR 就必须有 ocr.read，否则报错——不给"悄悄降级成别的来源"的假成功
        if (source === "full" || source === "ocr") {
          this.requirePermission("ocr.read", method);
        } else if (source === "auto" && !this.permissions.has("ocr.read")) {
          // auto 只是"节点不足时可能补 OCR"，无权限就退化为纯控件树；
          // 调用方通过 Observation.source === "ui" 能看出这一帧没有 OCR 参与
          source = "tree";
        }
        const snap = await device.readScreen({ ...opts, source });
        if (opts.region && snap.width > 0 && snap.height > 0) {
          const [x1, y1, x2, y2] = opts.region as NormalizedRegion;
          return {
            ...snap,
            nodes: snap.nodes.filter((n) => {
              const rx = n.center.x / snap.width;
              const ry = n.center.y / snap.height;
              return rx >= x1 && rx <= x2 && ry >= y1 && ry <= y2;
            }),
          };
        }
        return snap;
      }
      case "screen.findAllImages": {
        this.requirePermission("device.read", method);
        const device = this.requireDevice(method);
        const started = Date.now();
        const { bytes: tplBytes, cacheKey } = this.resolveTemplateBytes(params.template);
        const [shotBytes, logicalSize] = await Promise.all([device.screenshot(), device.size()]);
        const opts = (params.options ?? {}) as ImageMatchOptions;
        const matcher =
          this.templateMatcher ?? (await import("./vision/template-matcher.js")).matchTemplateImage;
        const hits = await matcher(shotBytes, tplBytes, {
          ...opts,
          templateCacheKey: cacheKey,
          logicalSize,
        });
        this.emitLog({
          level: "debug",
          message: `Template match completed (${hits.length} hit(s) in ${Date.now() - started}ms)`,
          meta: {
            template: typeof params.template === "string" ? params.template : "<bytes>",
            hits: hits.length,
            topScore: hits[0]?.score,
            mode: hits[0]?.mode ?? opts.mode ?? "auto",
          },
        });
        return hits;
      }
      case "device.click":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).click(Number(params.x), Number(params.y));
        return null;
      case "device.swipe":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).swipe(
          Number(params.x1),
          Number(params.y1),
          Number(params.x2),
          Number(params.y2),
          params.durationSec !== undefined ? Number(params.durationSec) : undefined,
          params.mode === "drag" || params.mode === "fling" ? params.mode : undefined,
        );
        return null;
      case "device.swipePoints":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).swipePoints(
          params.points as ReadonlyArray<readonly [number, number]>,
          params.durationSec !== undefined ? Number(params.durationSec) : undefined,
          params.mode === "drag" || params.mode === "fling" ? params.mode : undefined,
        );
        return null;
      case "device.back":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).back();
        return null;
      case "device.home":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).home();
        return null;
      case "device.app.start":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).startApp(
          String(params.packageName),
          params.url !== undefined ? String(params.url) : undefined,
        );
        return null;
      case "device.app.stop":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).stopApp(String(params.packageName));
        return null;
      case "device.app.openUrl": {
        this.requirePermission("device.input", method);
        const device = this.requireDevice(method);
        if (device.openUrl) {
          await device.openUrl(
            String(params.url),
            params.packageName !== undefined ? String(params.packageName) : undefined,
          );
        } else if (params.packageName) {
          await device.startApp(String(params.packageName), String(params.url));
        } else {
          throw new Error(
            "Current device driver does not support openUrl without a package/bundle ID",
          );
        }
        return null;
      }
      case "device.inputText":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).inputText(String(params.text));
        return null;
      case "device.clearText": {
        this.requirePermission("device.input", method);
        const device = this.requireDevice(method);
        if (device.clearText) {
          await device.clearText();
        } else {
          await device.pressKey("delete");
        }
        return null;
      }
      case "device.clipboard.get": {
        this.requirePermission("device.read", method);
        const device = this.requireDevice(method);
        if (!device.getClipboard) {
          throw new Error("Current device driver does not support reading the clipboard");
        }
        return await device.getClipboard();
      }
      case "device.clipboard.set": {
        this.requirePermission("device.input", method);
        const device = this.requireDevice(method);
        if (!device.setClipboard) {
          throw new Error("Current device driver does not support writing to the clipboard");
        }
        await device.setClipboard(String(params.text ?? ""));
        return null;
      }
      case "device.pressKey":
        this.requirePermission("device.input", method);
        await this.requireDevice(method).pressKey(params.key as DeviceKey);
        return null;
      case "device.shell":
        this.requirePermission("device.shell", method);
        return this.requireDevice(method).shell(String(params.command));
      case "store.get":
        this.requirePermission("kv.rw", method);
        return this.store.get(String(params.key));
      case "store.set":
        this.requirePermission("kv.rw", method);
        await this.store.set(
          String(params.key),
          params.value,
          params.options as ScriptStoreSetOptions | undefined,
        );
        return null;
      case "store.delete":
        this.requirePermission("kv.rw", method);
        return this.store.delete(String(params.key));
      case "store.list":
        this.requirePermission("kv.rw", method);
        if (!this.store.list) {
          return {};
        }
        return this.store.list(typeof params.prefix === "string" ? params.prefix : undefined);
      case "env.get": {
        this.requirePermission("env.read", method);
        const name = String(params.name ?? "").trim();
        this.requireAllowedEnv(name, "env.read", method);
        const value = await this.env.get(name);
        this.registerSecret(value);
        return value;
      }
      case "env.list": {
        this.requirePermission("env.read", method);
        const name = String(params.name ?? "").trim();
        this.requireAllowedEnv(name, "env.read", method);
        const entries = await this.env.list(name);
        for (const item of entries) {
          this.registerSecret(item.value);
        }
        return entries;
      }
      case "env.markStatus": {
        this.requirePermission("env.status", method);
        const id = String(params.id ?? "").trim();
        if (this.allowedEnvNames.size === 0 || !this.env.getNameById) {
          throw new PermissionDeniedError(
            "env.status",
            `${method} (env '${id}' cannot be verified against manifest allowedEnv/accountEnv)`,
          );
        }
        const targetName = id ? await this.env.getNameById(id) : undefined;
        if (!targetName || !this.allowedEnvNames.has(targetName)) {
          throw new PermissionDeniedError(
            "env.status",
            `${method} (env '${targetName ?? id}' is not in manifest allowedEnv/accountEnv)`,
          );
        }
        const status = String(params.status ?? "active");
        if (status !== "active" && status !== "expired" && status !== "invalid") {
          throw new Error(`Invalid env status: ${status}`);
        }
        await this.env.markStatus(
          id,
          status,
          typeof params.message === "string" ? this.redactText(params.message) : undefined,
        );
        return null;
      }
      case "env.markCurrent": {
        this.requirePermission("env.status", method);
        if (!this.env?.markCurrent) {
          throw new Error(
            "ctx.env.markCurrent() is only available inside an accountEnv script run",
          );
        }
        const currentEnvName = this.env.getCurrentEnvName?.();
        if (currentEnvName) {
          this.requireAllowedEnv(currentEnvName, "env.status", method);
        }
        const status = String(params.status ?? "active");
        if (status !== "active" && status !== "expired" && status !== "invalid") {
          throw new Error(`Invalid env status: ${status}`);
        }
        await this.env.markCurrent(
          status,
          typeof params.message === "string" ? this.redactText(params.message) : undefined,
        );
        return null;
      }
      case "env.set": {
        this.requirePermission("env.write", method);
        const name = String(params.name ?? "").trim();
        this.requireAllowedEnv(name, "env.write", method);
        if (typeof params.value !== "string" || params.value.trim().length === 0) {
          throw new Error("ctx.env.set() requires a non-empty string value");
        }
        if (Buffer.byteLength(params.value, "utf8") > MAX_ENV_VALUE_BYTES) {
          throw new Error(
            `ctx.env.set() value exceeds maximum size (${MAX_ENV_VALUE_BYTES} bytes)`,
          );
        }
        if (!this.env.set) {
          throw new Error("Current runtime does not support ctx.env.set()");
        }
        const rawOpts = isPlainObject(params.options) ? params.options : undefined;
        const writeOpts: ScriptEnvWriteOptions | undefined = rawOpts
          ? {
              ...(typeof rawOpts.id === "string" && rawOpts.id.trim()
                ? { id: rawOpts.id.trim() }
                : {}),
              ...(typeof rawOpts.remark === "string" ? { remark: rawOpts.remark } : {}),
              ...(Array.isArray(rawOpts.tags)
                ? { tags: rawOpts.tags.map((t) => String(t).trim()).filter(Boolean) }
                : {}),
              ...(typeof rawOpts.enabled === "boolean" ? { enabled: rawOpts.enabled } : {}),
            }
          : undefined;
        if (writeOpts?.id && this.env.getNameById) {
          const existingName = await this.env.getNameById(writeOpts.id);
          if (existingName && existingName !== name) {
            throw new PermissionDeniedError(
              "env.write",
              `${method} (env id '${writeOpts.id}' belongs to '${existingName}', not '${name}')`,
            );
          }
        }
        this.registerSecret(params.value);
        const updated = await this.env.set(name, params.value, writeOpts);
        this.registerSecret(updated.value);
        return updated;
      }
      case "env.setCurrent": {
        this.requirePermission("env.write", method);
        if (typeof params.value !== "string" || params.value.trim().length === 0) {
          throw new Error("ctx.env.setCurrent() requires a non-empty string value");
        }
        if (Buffer.byteLength(params.value, "utf8") > MAX_ENV_VALUE_BYTES) {
          throw new Error(
            `ctx.env.setCurrent() value exceeds maximum size (${MAX_ENV_VALUE_BYTES} bytes)`,
          );
        }
        if (!this.env.setCurrent) {
          throw new Error(
            "ctx.env.setCurrent() is only available inside an accountEnv or cross-modal recovery script run",
          );
        }
        const currentEnvName = this.env.getCurrentEnvName?.();
        if (currentEnvName) {
          this.requireAllowedEnv(currentEnvName, "env.write", method);
        }
        this.registerSecret(params.value);
        const updated = await this.env.setCurrent(params.value);
        this.registerSecret(updated.value);
        return updated;
      }
      case "notify.send": {
        this.requirePermission("notify.send", method);
        const rawMsg = params.message as NotifyMessage;
        let safeActionUrl: string | undefined;
        if (typeof rawMsg.actionUrl === "string") {
          const trimmed = this.redactText(rawMsg.actionUrl).trim();
          if (
            trimmed.length > 0 &&
            trimmed.length <= 2048 &&
            (trimmed.startsWith("/#/") || trimmed.startsWith("#/") || /^https?:\/\//i.test(trimmed))
          ) {
            safeActionUrl = trimmed;
          }
        }
        const safeMsg: NotifyMessage = {
          ...(typeof rawMsg.title === "string" ? { title: this.redactText(rawMsg.title) } : {}),
          body: typeof rawMsg.body === "string" ? this.redactText(rawMsg.body) : "",
          ...(rawMsg.level ? { level: rawMsg.level } : {}),
          ...(safeActionUrl ? { actionUrl: safeActionUrl } : {}),
        };
        await this.notify.send(safeMsg);
        return null;
      }
      case "interact.waitForApproval": {
        this.requirePermission("notify.send", method);
        const rawReq = params.request as ApprovalWaitRequest | undefined;
        if (!rawReq || typeof rawReq !== "object") {
          throw new Error("ctx.interact.waitForApproval() requires a request object");
        }
        const safeFields = this.sanitizeApprovalFields(rawReq.fields);
        const safeAttachments = this.sanitizeApprovalAttachments(
          rawReq.attachments,
          "ctx.interact.waitForApproval",
        );
        const safeReq: ApprovalWaitRequest = {
          ...rawReq,
          title: this.redactText(String(rawReq.title ?? "")),
          body: this.redactText(String(rawReq.body ?? "")),
          actions: Array.isArray(rawReq.actions)
            ? rawReq.actions.map((a) => ({
                id: String(a.id ?? "").trim(),
                label: this.redactText(String(a.label ?? "").trim()),
                ...(a.style ? { style: a.style } : {}),
                ...(typeof a.confirm === "boolean" ? { confirm: a.confirm } : {}),
                ...(typeof a.skipValidation === "boolean"
                  ? { skipValidation: a.skipValidation }
                  : {}),
              }))
            : [],
          ...(safeFields ? { fields: safeFields } : {}),
          ...(safeAttachments ? { attachments: safeAttachments } : {}),
        };
        const result = await this.interact.waitForApproval(safeReq);
        if (result.status === "resolved" && result.values && safeFields) {
          for (const field of safeFields) {
            if (field.type === "password") {
              const rawVal = result.values[field.id];
              if (typeof rawVal === "string") {
                this.registerSecret(rawVal);
              }
            }
          }
        }
        return result;
      }
      case "interact.requestApproval": {
        this.requirePermission("notify.send", method);
        const rawReq = params.request as ApprovalAsyncRequest | undefined;
        if (!rawReq || typeof rawReq !== "object") {
          throw new Error("ctx.interact.requestApproval() requires a request object");
        }
        const safeFields = this.sanitizeApprovalFields(rawReq.fields);
        const safeAttachments = this.sanitizeApprovalAttachments(
          rawReq.attachments,
          "ctx.interact.requestApproval",
        );
        const safeReq: ApprovalAsyncRequest = {
          ...rawReq,
          title: this.redactText(String(rawReq.title ?? "")),
          body: this.redactText(String(rawReq.body ?? "")),
          ...(rawReq.payload !== undefined
            ? { payload: this.redactUnknown(rawReq.payload) as Record<string, unknown> }
            : {}),
          actions: Array.isArray(rawReq.actions)
            ? rawReq.actions.map((a) => ({
                id: String(a.id ?? "").trim(),
                label: this.redactText(String(a.label ?? "").trim()),
                ...(a.style ? { style: a.style } : {}),
                ...(typeof a.confirm === "boolean" ? { confirm: a.confirm } : {}),
                ...(typeof a.skipValidation === "boolean"
                  ? { skipValidation: a.skipValidation }
                  : {}),
                ...(typeof a.callback === "boolean" ? { callback: a.callback } : {}),
                ...(a.runScript
                  ? {
                      runScript: {
                        ...a.runScript,
                        ...(a.runScript.params !== undefined
                          ? {
                              params: this.redactUnknown(a.runScript.params) as Record<
                                string,
                                unknown
                              >,
                            }
                          : {}),
                      },
                    }
                  : {}),
              }))
            : [],
          ...(safeFields ? { fields: safeFields } : {}),
          ...(safeAttachments ? { attachments: safeAttachments } : {}),
        };
        return await this.interact.requestApproval(safeReq);
      }
      case "http.fetch": {
        this.requirePermission("http.outbound", method);
        return await this.executeHttpFetch(
          String(params.url ?? ""),
          params.options as
            | (Omit<HttpRequestOptions, "body"> & { body?: string | { __bytesBase64: string } })
            | undefined,
        );
      }
      case "human.wait": {
        const message = String(
          params.message ?? "Manual action required on current screen before resuming",
        );
        const options = (params.options ?? {}) as HumanInterventionOptions;
        if (!this.human) {
          if (!this.device) {
            throw new HeadlessUnsupportedError(method);
          }
          throw new Error("Current runtime does not support ctx.waitForHuman()");
        }
        return await this.human.waitForHuman(message, options);
      }
      case "log.emit": {
        const ts =
          typeof params.ts === "number" && Number.isFinite(params.ts) ? params.ts : undefined;
        const level = (params.level ?? "info") as LogLevel;
        const kind = (params.kind ?? "log") as LogKind;
        const message = String(params.message ?? "");
        const reason = typeof params.reason === "string" ? params.reason : undefined;
        const step = typeof params.step === "string" ? params.step : undefined;
        const meta = params.meta as Record<string, unknown> | undefined;
        this.emitLog({ ts, level, kind, message, reason, step, meta });
        return null;
      }
      case "run.saveArtifact": {
        const safeName = sanitizeArtifactName(String(params.name ?? ""));
        const rawContent = params.content;
        const explicitMime = typeof params.mimeType === "string" ? params.mimeType : undefined;
        let bytes: Uint8Array;
        let mimeType: string;
        if (rawContent && typeof rawContent === "object" && "__bytesBase64" in rawContent) {
          const decoded = new Uint8Array(
            Buffer.from(
              String((rawContent as { __bytesBase64: unknown }).__bytesBase64 ?? ""),
              "base64",
            ),
          );
          mimeType = inferArtifactMimeType(safeName, decoded, explicitMime);
          if (isTextMimeType(mimeType) && this.secretsToRedact.size > 0) {
            const text = this.redactText(Buffer.from(decoded).toString("utf8"));
            bytes = new Uint8Array(Buffer.from(text, "utf8"));
          } else {
            bytes = decoded;
          }
        } else if (typeof rawContent === "string") {
          mimeType = inferArtifactMimeType(safeName, rawContent, explicitMime);
          const safeText = this.redactText(rawContent);
          bytes = new Uint8Array(Buffer.from(safeText, "utf8"));
        } else {
          throw new Error("run.saveArtifact requires content to be a string or Uint8Array");
        }
        if (bytes.byteLength > MAX_ARTIFACT_FILE_BYTES) {
          throw new Error(
            `Artifact '${safeName}' (${bytes.byteLength} bytes) exceeds maximum file size (${MAX_ARTIFACT_FILE_BYTES} bytes)`,
          );
        }
        if (this.artifactCount >= MAX_RUN_ARTIFACTS_COUNT) {
          throw new Error(
            `Run artifact count limit reached (max ${MAX_RUN_ARTIFACTS_COUNT} artifacts per run)`,
          );
        }
        if (this.artifactTotalBytes + bytes.byteLength > MAX_RUN_ARTIFACTS_TOTAL_BYTES) {
          throw new Error(
            `Run total artifacts size limit reached (max ${MAX_RUN_ARTIFACTS_TOTAL_BYTES} bytes per run)`,
          );
        }
        // 在异步 I/O 之前同步预占配额，防止并发 Promise.all 调用绕过上限；保存失败时回滚配额
        this.artifactCount += 1;
        this.artifactTotalBytes += bytes.byteLength;
        try {
          return await this.artifacts.save({
            name: safeName,
            content: bytes,
            mimeType,
          });
        } catch (err) {
          this.artifactCount = Math.max(0, this.artifactCount - 1);
          this.artifactTotalBytes = Math.max(0, this.artifactTotalBytes - bytes.byteLength);
          throw err;
        }
      }
      case "ai.capabilities": {
        if (!this.permissions.has("ai.invoke") || !this.ai) {
          return {
            text: false,
            vision: false,
            remainingCalls: 0,
            maxCallsPerRun: 0,
            tiers: [],
          } satisfies ScriptAiCapabilities;
        }
        const caps = await this.ai.capabilities();
        return {
          text: Boolean(caps.text),
          vision: Boolean(caps.vision),
          remainingCalls: Math.max(0, this.maxAiCallsPerRun - this.aiCallsUsed),
          maxCallsPerRun: this.maxAiCallsPerRun,
          tiers: Array.isArray(caps.tiers) ? [...caps.tiers] : [],
        } satisfies ScriptAiCapabilities;
      }
      case "ai.ask": {
        this.requirePermission("ai.invoke", method);
        if (!this.ai) {
          const err = new Error(
            "No AI provider is configured. Add an OpenAI-compatible provider in Settings → AI.",
          ) as Error & { code?: string };
          err.code = "AI_NOT_CONFIGURED";
          throw err;
        }
        const rawPrompt = String(params.prompt ?? "").trim();
        if (!rawPrompt) {
          throw new Error("ctx.ai.ask() requires a non-empty prompt string");
        }
        if (rawPrompt.length > MAX_AI_PROMPT_CHARS) {
          throw new Error(`ctx.ai.ask() prompt exceeds ${MAX_AI_PROMPT_CHARS} characters`);
        }
        const opts = isPlainObject(params.options) ? params.options : {};
        const rawSystem = typeof opts.system === "string" ? opts.system : undefined;
        if (rawSystem && rawSystem.length > MAX_AI_PROMPT_CHARS) {
          throw new Error(`ctx.ai.ask() system prompt exceeds ${MAX_AI_PROMPT_CHARS} characters`);
        }
        this.consumeAiQuota(method);
        const reasoning = this.parseAiReasoning(opts.reasoning);
        const result = await this.ai.ask({
          prompt: this.redactText(rawPrompt),
          ...(rawSystem ? { system: this.redactText(rawSystem) } : {}),
          ...(opts.json === true ? { json: true } : {}),
          ...(isPlainObject(opts.jsonSchema) ? { jsonSchema: opts.jsonSchema } : {}),
          ...(this.parseAiTier(opts.tier) ? { tier: this.parseAiTier(opts.tier) } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(typeof opts.temperature === "number" ? { temperature: opts.temperature } : {}),
          ...(typeof opts.maxTokens === "number" ? { maxTokens: opts.maxTokens } : {}),
          ...(typeof opts.timeoutMs === "number" ? { timeoutMs: opts.timeoutMs } : {}),
          signal: this.signal,
        });
        if (result.failoverFrom?.length) {
          this.emitLog({
            level: "warn",
            message: `AI ask failed over from [${result.failoverFrom.join(", ")}] to ${result.providerName} (${result.model})`,
            meta: {
              failoverFrom: result.failoverFrom,
              providerName: result.providerName,
              model: result.model,
            },
          });
        }
        this.emitLog({
          level: "debug",
          message: `AI ask completed via ${result.providerName} (${result.model}) in ${result.durationMs}ms`,
          meta: {
            providerName: result.providerName,
            model: result.model,
            durationMs: result.durationMs,
            ...(result.usage ? { usage: result.usage } : {}),
            aiCallsUsed: this.aiCallsUsed,
          },
        });
        return result;
      }
      case "ai.vision": {
        this.requirePermission("ai.invoke", method);
        if (!this.ai) {
          const err = new Error(
            "No vision-capable AI provider is configured. Add one in Settings → AI.",
          ) as Error & { code?: string };
          err.code = "AI_VISION_NOT_CONFIGURED";
          throw err;
        }
        const rawPrompt = String(params.prompt ?? "").trim();
        if (!rawPrompt) {
          throw new Error("ctx.ai.vision() requires a non-empty prompt string");
        }
        if (rawPrompt.length > MAX_AI_PROMPT_CHARS) {
          throw new Error(`ctx.ai.vision() prompt exceeds ${MAX_AI_PROMPT_CHARS} characters`);
        }
        const opts = isPlainObject(params.options) ? params.options : {};
        const rawSystem = typeof opts.system === "string" ? opts.system : undefined;
        if (rawSystem && rawSystem.length > MAX_AI_PROMPT_CHARS) {
          throw new Error(
            `ctx.ai.vision() system prompt exceeds ${MAX_AI_PROMPT_CHARS} characters`,
          );
        }
        let imageBytes = this.decodeAiImageParam(opts.image, method);
        if (!imageBytes) {
          this.requirePermission("device.read", method);
          imageBytes = await this.requireDevice(method).screenshot();
          if (imageBytes.byteLength > MAX_AI_IMAGE_BYTES) {
            throw new Error(
              `Device screenshot (${imageBytes.byteLength} bytes) exceeds AI image limit (${MAX_AI_IMAGE_BYTES} bytes)`,
            );
          }
        }
        this.consumeAiQuota(method);
        const reasoning = this.parseAiReasoning(opts.reasoning);
        const result = await this.ai.vision({
          prompt: this.redactText(rawPrompt),
          image: imageBytes,
          ...(typeof opts.mimeType === "string" ? { mimeType: opts.mimeType } : {}),
          ...(rawSystem ? { system: this.redactText(rawSystem) } : {}),
          ...(opts.json === true ? { json: true } : {}),
          ...(isPlainObject(opts.jsonSchema) ? { jsonSchema: opts.jsonSchema } : {}),
          ...(this.parseAiTier(opts.tier) ? { tier: this.parseAiTier(opts.tier) } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(typeof opts.temperature === "number" ? { temperature: opts.temperature } : {}),
          ...(typeof opts.maxTokens === "number" ? { maxTokens: opts.maxTokens } : {}),
          ...(typeof opts.timeoutMs === "number" ? { timeoutMs: opts.timeoutMs } : {}),
          signal: this.signal,
        });
        if (result.failoverFrom?.length) {
          this.emitLog({
            level: "warn",
            message: `AI vision failed over from [${result.failoverFrom.join(", ")}] to ${result.providerName} (${result.model})`,
            meta: {
              failoverFrom: result.failoverFrom,
              providerName: result.providerName,
              model: result.model,
            },
          });
        }
        this.emitLog({
          level: "debug",
          message: `AI vision completed via ${result.providerName} (${result.model}) in ${result.durationMs}ms`,
          meta: {
            providerName: result.providerName,
            model: result.model,
            durationMs: result.durationMs,
            imageBytes: imageBytes.byteLength,
            ...(result.usage ? { usage: result.usage } : {}),
            aiCallsUsed: this.aiCallsUsed,
          },
        });
        return result;
      }
      case "ai.locate": {
        this.requirePermission("ai.invoke", method);
        if (!this.ai) {
          const err = new Error(
            "No vision-capable AI provider is configured. Add one in Settings → AI.",
          ) as Error & { code?: string };
          err.code = "AI_VISION_NOT_CONFIGURED";
          throw err;
        }
        const rawTarget = String(params.target ?? "").trim();
        if (!rawTarget) {
          throw new Error("ctx.ai.locate() requires a non-empty target description");
        }
        if (rawTarget.length > 2048) {
          throw new Error("ctx.ai.locate() target description exceeds 2048 characters");
        }
        const opts = isPlainObject(params.options) ? params.options : {};
        const rawHint = typeof opts.hint === "string" ? opts.hint.trim() : undefined;
        if (rawHint && rawHint.length > 4096) {
          throw new Error("ctx.ai.locate() hint exceeds 4096 characters");
        }
        let imageBytes = this.decodeAiImageParam(opts.image, method);
        let screenSize: { width: number; height: number } | undefined;
        if (!imageBytes) {
          this.requirePermission("device.read", method);
          const device = this.requireDevice(method);
          const [shot, size] = await Promise.all([device.screenshot(), device.size()]);
          imageBytes = shot;
          screenSize = size;
          if (imageBytes.byteLength > MAX_AI_IMAGE_BYTES) {
            throw new Error(
              `Device screenshot (${imageBytes.byteLength} bytes) exceeds AI image limit (${MAX_AI_IMAGE_BYTES} bytes)`,
            );
          }
        } else if (this.device && this.permissions.has("device.read")) {
          try {
            screenSize = await this.device.size();
          } catch {
            // 自定义图片定位时若设备尺寸不可用，仍返回归一化坐标
          }
        }
        this.consumeAiQuota(method);
        const reasoning = this.parseAiReasoning(opts.reasoning);
        const result = await this.ai.locate({
          target: this.redactText(rawTarget),
          ...(rawHint ? { hint: this.redactText(rawHint) } : {}),
          image: imageBytes,
          ...(typeof opts.mimeType === "string" ? { mimeType: opts.mimeType } : {}),
          ...(screenSize ? { screenSize } : {}),
          ...(typeof opts.minConfidence === "number" ? { minConfidence: opts.minConfidence } : {}),
          ...(this.parseAiTier(opts.tier) ? { tier: this.parseAiTier(opts.tier) } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(typeof opts.timeoutMs === "number" ? { timeoutMs: opts.timeoutMs } : {}),
          signal: this.signal,
        });
        if (result.failoverFrom?.length) {
          this.emitLog({
            level: "warn",
            message: `AI locate failed over from [${result.failoverFrom.join(", ")}] to ${result.providerName} (${result.model})`,
            meta: {
              failoverFrom: result.failoverFrom,
              providerName: result.providerName,
              model: result.model,
            },
          });
        }
        this.emitLog({
          level: "debug",
          message: result.found
            ? `AI locate hit (${result.x ?? result.normalizedX}, ${result.y ?? result.normalizedY}) conf=${result.confidence.toFixed(2)} via ${result.providerName} (${result.durationMs}ms)`
            : `AI locate missed conf=${result.confidence.toFixed(2)} via ${result.providerName} (${result.durationMs}ms)`,
          meta: {
            target: this.redactText(rawTarget),
            found: result.found,
            confidence: result.confidence,
            providerName: result.providerName,
            model: result.model,
            durationMs: result.durationMs,
            ...(result.usage ? { usage: result.usage } : {}),
            aiCallsUsed: this.aiCallsUsed,
          },
        });
        return result;
      }
      case "ssh.exec": {
        this.requirePermission("ssh.exec", method);
        if (!this.ssh) {
          const err = new Error(
            "SSH execution is not configured in this runtime. Add an SSH host profile in Settings → SSH Hosts.",
          ) as Error & { code?: string };
          err.code = "SSH_NOT_CONFIGURED";
          throw err;
        }
        const target = String(params.target ?? "").trim();
        if (!target) {
          throw new Error("ctx.ssh.exec() requires a non-empty target profile name");
        }
        const command = String(params.command ?? "");
        if (!command.trim()) {
          throw new Error("ctx.ssh.exec() requires a non-empty command string");
        }
        if (Buffer.byteLength(command, "utf8") > 64 * 1024) {
          throw new Error("ctx.ssh.exec() command exceeds maximum size (64 KiB)");
        }
        const rawOpts = isPlainObject(params.options) ? params.options : undefined;
        let envMap: Record<string, string> | undefined;
        if (rawOpts?.env !== undefined) {
          if (!isPlainObject(rawOpts.env)) {
            throw new Error("ctx.ssh.exec() options.env must be a plain key-value object");
          }
          envMap = {};
          for (const [k, v] of Object.entries(rawOpts.env)) {
            envMap[k] = String(v ?? "");
          }
        }
        const sshOptions: SshExecOptions | undefined = rawOpts
          ? {
              ...(typeof rawOpts.cwd === "string" ? { cwd: rawOpts.cwd } : {}),
              ...(typeof rawOpts.timeoutMs === "number" ? { timeoutMs: rawOpts.timeoutMs } : {}),
              ...(envMap ? { env: envMap } : {}),
              ...(typeof rawOpts.maxOutputBytes === "number"
                ? { maxOutputBytes: rawOpts.maxOutputBytes }
                : {}),
            }
          : undefined;
        const rawResult = await this.ssh.exec({
          target,
          command,
          ...(sshOptions ? { options: sshOptions } : {}),
          scriptId: this.scriptId,
          signal: this.signal,
          registerSecret: (secret) => this.registerSecret(secret),
          redactText: (text) => this.redactText(text),
        });
        const result: SshExecResult = {
          exitCode: rawResult.exitCode,
          ...(rawResult.signal ? { signal: rawResult.signal } : {}),
          stdout: this.redactText(rawResult.stdout),
          stderr: this.redactText(rawResult.stderr),
          durationMs: rawResult.durationMs,
          truncated: rawResult.truncated,
          ...(rawResult.dryRun ? { dryRun: true } : {}),
        };
        this.emitLog({
          level: "debug",
          kind: "action",
          message: result.dryRun
            ? `SSH dry-run on '${target}' (skipped remote execution)`
            : `SSH exec on '${target}' exited with ${result.exitCode}${result.signal ? ` (${result.signal})` : ""} (${result.durationMs}ms)`,
          meta: {
            target,
            exitCode: result.exitCode,
            ...(result.signal ? { signal: result.signal } : {}),
            durationMs: result.durationMs,
            truncated: result.truncated,
            ...(result.dryRun ? { dryRun: true } : {}),
          },
        });
        return result;
      }
      default:
        throw new Error(`Unknown gateway method: ${method}`);
    }
  }

  private sanitizeApprovalAttachments(
    raw: readonly ApprovalAttachmentInput[] | undefined,
    method: string,
  ): ApprovalAttachmentInput[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    if (raw.length > MAX_APPROVAL_ATTACHMENTS) {
      throw new Error(`${method}() supports at most ${MAX_APPROVAL_ATTACHMENTS} attachments`);
    }
    let totalInlineBytes = 0;
    return raw.map((item, idx) => {
      if (!item || typeof item !== "object") {
        throw new Error(`${method}() attachment[${idx}] must be an object`);
      }
      const obj = item as unknown as Record<string, unknown>;
      const caption =
        typeof obj.caption === "string"
          ? this.redactText(obj.caption.trim()).slice(0, MAX_APPROVAL_CAPTION_CHARS)
          : undefined;
      const redactOnResolve =
        typeof obj.redactOnResolve === "boolean" ? obj.redactOnResolve : undefined;
      const rawKind = obj.kind === "image" || obj.kind === "file" ? obj.kind : undefined;
      const name = typeof obj.name === "string" ? this.redactText(obj.name.trim()) : undefined;
      const common = {
        ...(caption ? { caption } : {}),
        ...(redactOnResolve !== undefined ? { redactOnResolve } : {}),
      };
      const hasArtifact = obj.artifactId !== undefined;
      const hasQr = obj.qrText !== undefined;
      const hasUrl = obj.url !== undefined;
      const hasData = obj.data !== undefined;
      const modeCount = Number(hasArtifact) + Number(hasQr) + Number(hasUrl) + Number(hasData);
      if (modeCount !== 1) {
        throw new Error(
          `${method}() attachment[${idx}] must provide exactly one of artifactId, qrText, url, or data`,
        );
      }
      if (hasArtifact) {
        if (typeof obj.artifactId !== "string") {
          throw new Error(`${method}() attachment[${idx}].artifactId must be a string`);
        }
        return {
          artifactId: obj.artifactId.trim(),
          ...(rawKind ? { kind: rawKind } : {}),
          ...common,
        };
      }
      if (hasQr) {
        if (typeof obj.qrText !== "string") {
          throw new Error(`${method}() attachment[${idx}].qrText must be a string`);
        }
        return {
          qrText: this.redactText(obj.qrText),
          ...common,
        };
      }
      if (hasUrl) {
        if (typeof obj.url !== "string") {
          throw new Error(`${method}() attachment[${idx}].url must be a string`);
        }
        const trimmedUrl = this.redactText(obj.url.trim());
        if (trimmedUrl.length > MAX_APPROVAL_URL_CHARS) {
          throw new Error(
            `${method}() attachment[${idx}] url exceeds maximum length (${MAX_APPROVAL_URL_CHARS} chars)`,
          );
        }
        return {
          url: trimmedUrl,
          ...(rawKind ? { kind: rawKind } : {}),
          ...(name ? { name } : {}),
          ...common,
        };
      }
      const rawData = obj.data;
      let data: Uint8Array | string;
      let estimatedBytes = 0;
      if (rawData instanceof Uint8Array) {
        if (rawData.byteLength > MAX_APPROVAL_ATTACHMENT_BYTES) {
          throw new Error(
            `${method}() attachment[${idx}] (${rawData.byteLength} bytes) exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
          );
        }
        estimatedBytes = rawData.byteLength;
        data = rawData;
      } else if (rawData && typeof rawData === "object" && "__bytesBase64" in rawData) {
        const decoded = new Uint8Array(
          Buffer.from(
            String((rawData as { __bytesBase64: unknown }).__bytesBase64 ?? ""),
            "base64",
          ),
        );
        if (decoded.byteLength > MAX_APPROVAL_ATTACHMENT_BYTES) {
          throw new Error(
            `${method}() attachment[${idx}] (${decoded.byteLength} bytes) exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
          );
        }
        estimatedBytes = decoded.byteLength;
        data = decoded;
      } else if (typeof rawData === "string") {
        if (rawData.length > MAX_APPROVAL_ATTACHMENT_STRING_CHARS) {
          throw new Error(
            `${method}() attachment[${idx}] exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
          );
        }
        const commaIdx = rawData.indexOf(",");
        const b64Len =
          rawData.startsWith("data:") && commaIdx >= 0
            ? rawData.length - commaIdx - 1
            : rawData.length;
        estimatedBytes = Math.floor((b64Len * 3) / 4);
        data = rawData;
      } else {
        throw new Error(
          `${method}() attachment[${idx}] must provide exactly one of artifactId, qrText, url, or data`,
        );
      }
      totalInlineBytes += estimatedBytes;
      if (totalInlineBytes > MAX_APPROVAL_TOTAL_BYTES) {
        throw new Error(
          `${method}() total inline attachments size (${totalInlineBytes} bytes) exceeds maximum limit (${MAX_APPROVAL_TOTAL_BYTES} bytes)`,
        );
      }
      const mimeType = typeof obj.mimeType === "string" ? obj.mimeType.trim() : undefined;
      return {
        data,
        ...(mimeType ? { mimeType } : {}),
        ...(rawKind ? { kind: rawKind } : {}),
        ...(name ? { name } : {}),
        ...common,
      };
    });
  }

  private sanitizeApprovalFields(
    raw: readonly ApprovalFieldSpec[] | undefined,
  ): ApprovalFieldSpec[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    return raw.map((f) => ({
      id: String(f.id ?? "").trim(),
      label: this.redactText(String(f.label ?? "").trim()),
      type: f.type,
      ...(typeof f.description === "string" ? { description: this.redactText(f.description) } : {}),
      ...(typeof f.placeholder === "string" ? { placeholder: this.redactText(f.placeholder) } : {}),
      ...(typeof f.required === "boolean" ? { required: f.required } : {}),
      ...(f.default !== undefined
        ? {
            default:
              typeof f.default === "string"
                ? this.redactText(f.default)
                : Array.isArray(f.default)
                  ? f.default.map((v: unknown) => (typeof v === "string" ? this.redactText(v) : v))
                  : f.default,
          }
        : {}),
      ...(Array.isArray(f.options)
        ? {
            options: f.options.map((o: { value?: unknown; label?: unknown }) => ({
              value: String(o.value ?? ""),
              label: this.redactText(String(o.label ?? "")),
            })),
          }
        : {}),
    }));
  }

  private consumeAiQuota(method: string): void {
    if (this.aiCallsUsed >= this.maxAiCallsPerRun) {
      throw new RateLimitError(
        `Exceeded max AI calls per run (${this.maxAiCallsPerRun}) when calling '${method}'`,
      );
    }
    this.aiCallsUsed += 1;
  }

  private parseAiTier(raw: unknown): ScriptAiTier | undefined {
    if (raw === "fast" || raw === "balanced" || raw === "strong") {
      return raw;
    }
    return undefined;
  }

  private parseAiReasoning(raw: unknown): ScriptAiReasoningEffort | undefined {
    if (raw === "off" || raw === "low" || raw === "medium" || raw === "high") {
      return raw;
    }
    return undefined;
  }

  private decodeAiImageParam(raw: unknown, method: string): Uint8Array | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (raw instanceof Uint8Array) {
      if (raw.byteLength > MAX_AI_IMAGE_BYTES) {
        throw new Error(
          `${method} image (${raw.byteLength} bytes) exceeds maximum size (${MAX_AI_IMAGE_BYTES} bytes)`,
        );
      }
      return raw;
    }
    if (typeof raw === "object" && "__bytesBase64" in raw) {
      const b64 = String((raw as { __bytesBase64: unknown }).__bytesBase64 ?? "");
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      if (bytes.byteLength > MAX_AI_IMAGE_BYTES) {
        throw new Error(
          `${method} image (${bytes.byteLength} bytes) exceeds maximum size (${MAX_AI_IMAGE_BYTES} bytes)`,
        );
      }
      return bytes;
    }
    throw new Error(`${method} image must be a Uint8Array`);
  }

  private async executeHttpFetch(
    rawUrl: string,
    options:
      | (Omit<HttpRequestOptions, "body"> & { body?: string | { __bytesBase64: string } })
      | undefined = {},
  ): Promise<
    Omit<HttpResponse, "bytes"> & {
      bytes?: Uint8Array;
      __bytesBase64?: string;
    }
  > {
    const resolvedTimeout = resolveHttpTimeoutMs(options?.timeoutMs, this.httpPolicy);
    if (resolvedTimeout.clamped) {
      let safeUrl = rawUrl;
      try {
        const parsedUrl = new URL(rawUrl);
        safeUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
      } catch {
        // 保留原始字符串，后续校验会拒绝非法 URL，且 emitLog 会做密钥脱敏
      }
      this.emitLog({
        level: "warn",
        message: `ctx.http.fetch timeoutMs (${resolvedTimeout.requestedMs}ms) clamped to ${resolvedTimeout.timeoutMs}ms (allowed range: ${MIN_HTTP_TIMEOUT_MS}..${resolvedTimeout.maxTimeoutMs}ms)`,
        meta: {
          url: safeUrl,
          requestedTimeoutMs: resolvedTimeout.requestedMs,
          effectiveTimeoutMs: resolvedTimeout.timeoutMs,
          maxTimeoutMs: resolvedTimeout.maxTimeoutMs,
        },
      });
    }
    const rawBody = options?.body;
    const decodedBody: string | Uint8Array | undefined =
      rawBody && typeof rawBody === "object" && "__bytesBase64" in rawBody
        ? new Uint8Array(Buffer.from(String(rawBody.__bytesBase64 ?? ""), "base64"))
        : typeof rawBody === "string"
          ? rawBody
          : undefined;
    const res = await performGuardedFetch(
      rawUrl,
      { ...options, body: decodedBody },
      this.httpPolicy,
      this.signal,
    );
    if (res.bytes) {
      const { bytes, ...rest } = res;
      return {
        ...rest,
        __bytesBase64: Buffer.from(bytes).toString("base64"),
      };
    }
    return res;
  }
}
