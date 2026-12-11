import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import type { DeviceEvalSnippetLogItem } from "../../../lib/api/types.js";
import type { CodeEditorLanguage } from "../CodeEditor.js";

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
  ok: boolean;
  durationMs: number;
  output?: unknown;
  error?: string;
  logs: Array<DeviceEvalSnippetLogItem & { _key: string }>;
  snippetPreview: string;
}

export type EditorTab = "code" | "meta" | "params";

export const HEADLESS_DEBUG_TARGET = DEFAULT_HEADLESS_POOL_ID;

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
