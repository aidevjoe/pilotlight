import { api } from "../../../lib/api/client.js";
import type { DeviceEvalSnippetLogItem } from "../../../lib/api/types.js";
import type { Locale, TranslateFn } from "../../../lib/i18n/index.js";
import type { CodeEditorLanguage } from "../CodeEditor.js";

// 统一文档站根路径（GitHub Pages）
export const SCRIPT_DOCS_BASE_URL = "https://aidevjoe.github.io/pilotlight";

export function getScriptDocsUrl(locale: Locale): string {
  const prefix = locale === "zh-CN" ? `${SCRIPT_DOCS_BASE_URL}/zh` : SCRIPT_DOCS_BASE_URL;
  return `${prefix}/scripting/first-script`;
}

export async function downloadSdkDts(
  pushToast: (title: string, opts?: { tone?: "success" | "danger"; detail?: string }) => void,
  t: TranslateFn,
): Promise<void> {
  try {
    const dts = await api.getSdkDts();
    const blob = new Blob([dts], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pilot-script-sdk.d.ts";
    a.click();
    URL.revokeObjectURL(url);
    pushToast(t("scripts.toast.dtsDownloaded"), { tone: "success" });
  } catch (err) {
    pushToast(t("scripts.toast.dtsDownloadFailed"), { tone: "danger", detail: String(err) });
  }
}

export interface ScriptEditorFile {
  path: string;
  content: string;
}

export interface ScriptEditorAsset {
  path: string;
  sizeBytes: number;
}

export interface PermissionOptionItem {
  id: string;
  label: string;
  desc: string;
  riskLabel: string;
  riskTone: "success" | "info" | "warn";
}

export interface EvalResultState {
  mode?: "script" | "snippet";
  ok: boolean;
  durationMs: number;
  output?: unknown;
  error?: string;
  errorCode?: string;
  stack?: string;
  logs: Array<DeviceEvalSnippetLogItem & { _key: string }>;
  snippetPreview: string;
}

export type EditorTab = "code" | "meta" | "permissions" | "params";

export const DEVICE_ONLY_PERMISSIONS = new Set([
  "device.read",
  "ocr.read",
  "device.input",
  "device.shell",
]);

export const EXAMPLE_PARAMS_SCHEMA = JSON.stringify(
  {
    type: "object",
    properties: {
      targetText: {
        type: "string",
        title: "Target Button Text",
        placeholder: "e.g. Check In",
        default: "Check In",
      },
      rounds: {
        type: "integer",
        title: "Max Rounds",
        placeholder: "3",
        default: 3,
        minimum: 1,
        maximum: 20,
      },
      dryRun: {
        type: "boolean",
        title: "Dry Run",
        default: false,
      },
    },
    required: ["targetText"],
  },
  null,
  2,
);

export const EXAMPLE_HEADLESS_PARAMS_SCHEMA = JSON.stringify(
  {
    type: "object",
    properties: {
      endpointUrl: {
        type: "string",
        title: "Endpoint URL",
        placeholder: "https://httpbin.org/get",
        default: "https://httpbin.org/get",
      },
      timeoutMs: {
        type: "integer",
        title: "Request Timeout (ms)",
        placeholder: "8000",
        default: 8000,
        minimum: 1000,
        maximum: 30000,
      },
      notifyOnChange: {
        type: "boolean",
        title: "Notify on Change",
        default: true,
      },
    },
    required: ["endpointUrl"],
  },
  null,
  2,
);

export function inferCodeLanguage(filePath: string, fallback: "ts" | "js"): CodeEditorLanguage {
  if (/\.json$/i.test(filePath)) return "json";
  if (/\.(?:js|mjs|cjs)$/i.test(filePath)) return "js";
  if (/\.(?:ts|mts|cts)$/i.test(filePath)) return "ts";
  return fallback;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const PREF_WORD_WRAP = "pilotlight:editor:wordWrap";
const PREF_SIDEBAR = "pilotlight:editor:sidebar";
const PREF_CONSOLE_HEIGHT = "pilotlight:editor:consoleHeight";
const PREF_SPLIT_WIDTH = "pilotlight:editor:splitWidth";

export const DEFAULT_CONSOLE_HEIGHT = 188;
export const MIN_CONSOLE_HEIGHT = 100;
export const MAX_CONSOLE_HEIGHT = 460;

export const DEFAULT_SPLIT_WIDTH = 400;
export const WIDE_SPLIT_WIDTH = 560;
export const MIN_SPLIT_WIDTH = 320;
export const MAX_SPLIT_WIDTH = 720;

export type MetaFieldName = "scriptId" | "version" | "minPilotVersion" | "timeoutMs";

export interface EditorFieldError {
  field: MetaFieldName;
  message: string;
}

export interface ParsedErrorLocation {
  filePath: string;
  line: number;
  col: number;
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function matchFilePath(rawFile: string, files: ReadonlyArray<ScriptEditorFile>): string | null {
  const normalized = rawFile
    .replace(/^file:\/\//i, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
  const exact = files.find((f) => f.path === normalized);
  if (exact) return exact.path;
  const suffix = files.find((f) => normalized.endsWith(`/${f.path}`) || normalized === f.path);
  if (suffix) return suffix.path;
  const base = basenameOf(normalized);
  const byBase = files.find((f) => basenameOf(f.path) === base);
  return byBase?.path ?? null;
}

/**
 * 从编译错误或运行时堆栈中提取首个可定位的脚本文件与行列号。
 */
export function parseErrorLocation(
  errorText: string | null | undefined,
  files: ReadonlyArray<ScriptEditorFile>,
): ParsedErrorLocation | null {
  if (!errorText?.trim() || files.length === 0) return null;
  const patterns = [
    /\bat\s+([^\s():]+):(\d+):(\d+)\b/g,
    /\(([^\s():]+):(\d+):(\d+)\)/g,
    /\b([A-Za-z0-9_./\\-]+\.(?:ts|mts|cts|js|mjs|cjs|json)):(\d+):(\d+)\b/g,
  ];
  for (const re of patterns) {
    for (const m of errorText.matchAll(re)) {
      const rawFile = m[1];
      const line = Number(m[2]);
      const col = Number(m[3]);
      if (!rawFile || !Number.isFinite(line) || line < 1) continue;
      const resolved = matchFilePath(rawFile, files);
      if (resolved) {
        return {
          filePath: resolved,
          line,
          col: Number.isFinite(col) && col > 0 ? col - 1 : 0,
        };
      }
    }
  }
  return null;
}

export function parseEnvVarList(rawText: string): string[] {
  return Array.from(
    new Set(
      rawText
        .split(/[\s,，;；]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  );
}

function safeGetItem(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function readEditorWordWrap(): boolean {
  return safeGetItem(PREF_WORD_WRAP) === "1";
}

export function writeEditorWordWrap(enabled: boolean): void {
  safeSetItem(PREF_WORD_WRAP, enabled ? "1" : "0");
}

export function readEditorSidebarPref(): "open" | "closed" | null {
  const raw = safeGetItem(PREF_SIDEBAR);
  if (raw === "open" || raw === "closed") return raw;
  return null;
}

export function writeEditorSidebarPref(pref: "open" | "closed"): void {
  safeSetItem(PREF_SIDEBAR, pref);
}

export function readEditorConsoleHeight(): number {
  const raw = Number(safeGetItem(PREF_CONSOLE_HEIGHT));
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_CONSOLE_HEIGHT;
  return Math.max(MIN_CONSOLE_HEIGHT, Math.min(MAX_CONSOLE_HEIGHT, Math.round(raw)));
}

export function writeEditorConsoleHeight(height: number): void {
  const clamped = Math.max(MIN_CONSOLE_HEIGHT, Math.min(MAX_CONSOLE_HEIGHT, Math.round(height)));
  safeSetItem(PREF_CONSOLE_HEIGHT, String(clamped));
}

export function readEditorSplitWidth(): number | null {
  const raw = Number(safeGetItem(PREF_SPLIT_WIDTH));
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.max(MIN_SPLIT_WIDTH, Math.min(MAX_SPLIT_WIDTH, Math.round(raw)));
}

export function writeEditorSplitWidth(width: number): void {
  const clamped = Math.max(MIN_SPLIT_WIDTH, Math.min(MAX_SPLIT_WIDTH, Math.round(width)));
  safeSetItem(PREF_SPLIT_WIDTH, String(clamped));
}

/**
 * 兼容 HTTPS 与非 HTTPS 局域网环境的剪贴板复制工具。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

export function extractDefaultParamsFromSchema(
  rawJson: string,
): Record<string, unknown> | undefined {
  const trimmed = rawJson.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const props = parsed.properties;
    if (!props || typeof props !== "object" || Array.isArray(props)) return undefined;
    const defaults: Record<string, unknown> = {};
    for (const [key, propSchema] of Object.entries(props as Record<string, unknown>)) {
      if (
        propSchema &&
        typeof propSchema === "object" &&
        !Array.isArray(propSchema) &&
        "default" in propSchema
      ) {
        defaults[key] = (propSchema as { default?: unknown }).default;
      }
    }
    return Object.keys(defaults).length > 0 ? defaults : undefined;
  } catch {
    return undefined;
  }
}
