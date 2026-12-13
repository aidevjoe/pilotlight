import { ValidationError } from "./errors.js";

export type WebhookActionKind = "script" | "schedule";
export type WebhookParamMappingMode = "passthrough" | "rules";
export type WebhookParamCoercionType = "auto" | "string" | "number" | "boolean" | "json";
export type WebhookResponseMode = "standard" | "output" | "template";

export const MAX_WEBHOOK_WAIT_SEC = 120;
export const MAX_WEBHOOK_MAPPING_RULES = 50;
export const MAX_WEBHOOK_RESPONSE_TEMPLATE_LEN = 4000;
export const MAX_WEBHOOK_RAW_BODY_PARAM_LEN = 64 * 1024;
export const WEBHOOK_CAPTURE_TTL_MS = 60_000;
export const WEBHOOK_CAPTURE_RESULT_TTL_MS = 5 * 60_000;

export const WEBHOOK_RESERVED_CONTROL_KEYS: ReadonlySet<string> = new Set([
  "targetId",
  "waitSec",
  "params",
]);

export const WEBHOOK_BLOCKED_HEADERS: ReadonlySet<string> = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
]);

const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const VALID_MAPPING_MODES: ReadonlySet<string> = new Set(["passthrough", "rules"]);
const VALID_COERCION_TYPES: ReadonlySet<string> = new Set([
  "auto",
  "string",
  "number",
  "boolean",
  "json",
]);
const VALID_RESPONSE_MODES: ReadonlySet<string> = new Set(["standard", "output", "template"]);

export interface WebhookParamMappingRule {
  target: string;
  source: string;
  type?: WebhookParamCoercionType;
  required?: boolean;
  defaultValue?: unknown;
}

export interface WebhookParamMapping {
  mode: WebhookParamMappingMode;
  rules: WebhookParamMappingRule[];
}

export const DEFAULT_WEBHOOK_PARAM_MAPPING: WebhookParamMapping = {
  mode: "passthrough",
  rules: [],
};

export interface WebhookCapturedRequest {
  capturedAt: number;
  method: string;
  contentType: string;
  body: unknown;
  rawBody: string;
  query: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface WebhookCaptureState {
  status: "idle" | "listening" | "captured";
  expiresAt?: number;
  captured?: WebhookCapturedRequest;
}

export interface WebhookParamResolveInput {
  defaultParams?: Record<string, unknown>;
  mapping?: WebhookParamMapping;
  body?: unknown;
  rawBody?: string;
  query?: Record<string, unknown>;
  queryParamsObj?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
}

export type WebhookParamResolveResult =
  | {
      ok: true;
      params: Record<string, unknown>;
      mappedKeys: string[];
    }
  | {
      ok: false;
      code: "WEBHOOK_PARAM_MISSING" | "WEBHOOK_PARAM_INVALID";
      field: string;
      message: string;
    };

export interface WebhookRenderedResponse {
  contentType: string;
  body: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasForbiddenSegment(pathText: string): boolean {
  const segments = pathText.split(".");
  return segments.some((seg) => FORBIDDEN_PATH_SEGMENTS.has(seg));
}

function assignSafeEntries(
  target: Record<string, unknown>,
  source: Record<string, unknown> | undefined,
  excludeKeys?: ReadonlySet<string>,
): void {
  if (!source) return;
  for (const [key, val] of Object.entries(source)) {
    if (FORBIDDEN_PATH_SEGMENTS.has(key)) continue;
    if (excludeKeys?.has(key)) continue;
    target[key] = val;
  }
}

export function normalizeWebhookWaitSec(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_WEBHOOK_WAIT_SEC, Math.floor(num));
}

export function validateWebhookWaitSec(raw: unknown, field = "defaultWaitSec"): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new ValidationError(`Field ${field} must be a finite number`);
  }
  if (raw < 0 || raw > MAX_WEBHOOK_WAIT_SEC) {
    throw new ValidationError(`Field ${field} must be between 0 and ${MAX_WEBHOOK_WAIT_SEC}`);
  }
  return Math.floor(raw);
}

export function normalizeWebhookResponseMode(raw: unknown): WebhookResponseMode {
  if (typeof raw === "string" && VALID_RESPONSE_MODES.has(raw)) {
    return raw as WebhookResponseMode;
  }
  return "standard";
}

export function validateWebhookResponseMode(raw: unknown): WebhookResponseMode {
  if (raw === undefined || raw === null) return "standard";
  if (typeof raw !== "string" || !VALID_RESPONSE_MODES.has(raw)) {
    throw new ValidationError('responseMode must be "standard", "output", or "template"');
  }
  return raw as WebhookResponseMode;
}

export function validateWebhookResponseTemplate(
  raw: unknown,
  mode: WebhookResponseMode,
): string | undefined {
  if (raw === undefined || raw === null) {
    if (mode === "template") {
      throw new ValidationError('responseTemplate is required when responseMode is "template"');
    }
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ValidationError("Field responseTemplate must be a string");
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_WEBHOOK_RESPONSE_TEMPLATE_LEN) {
    throw new ValidationError(
      `Field responseTemplate exceeds max length of ${MAX_WEBHOOK_RESPONSE_TEMPLATE_LEN}`,
    );
  }
  if (!trimmed) {
    if (mode === "template") {
      throw new ValidationError('responseTemplate is required when responseMode is "template"');
    }
    return undefined;
  }
  return trimmed;
}

export function normalizeWebhookParamMapping(raw: unknown): WebhookParamMapping {
  if (!isPlainObject(raw)) {
    return { mode: "passthrough", rules: [] };
  }
  const mode: WebhookParamMappingMode =
    typeof raw.mode === "string" && VALID_MAPPING_MODES.has(raw.mode)
      ? (raw.mode as WebhookParamMappingMode)
      : "passthrough";
  const rules: WebhookParamMappingRule[] = [];
  if (Array.isArray(raw.rules)) {
    for (const item of raw.rules) {
      if (rules.length >= MAX_WEBHOOK_MAPPING_RULES) break;
      if (!isPlainObject(item)) continue;
      const target = typeof item.target === "string" ? item.target.trim() : "";
      const source = typeof item.source === "string" ? item.source.trim() : "";
      if (!target || !source) continue;
      if (FORBIDDEN_PATH_SEGMENTS.has(target) || hasForbiddenSegment(source)) continue;
      const type: WebhookParamCoercionType =
        typeof item.type === "string" && VALID_COERCION_TYPES.has(item.type)
          ? (item.type as WebhookParamCoercionType)
          : "auto";
      const rule: WebhookParamMappingRule = {
        target,
        source,
        type,
      };
      if (typeof item.required === "boolean" && item.required) {
        rule.required = true;
      }
      if (item.defaultValue !== undefined) {
        rule.defaultValue = item.defaultValue;
      }
      rules.push(rule);
    }
  }
  return { mode, rules };
}

export function validateWebhookParamMapping(raw: unknown): WebhookParamMapping {
  if (raw === undefined || raw === null) {
    return { mode: "passthrough", rules: [] };
  }
  if (!isPlainObject(raw)) {
    throw new ValidationError("Field paramMapping must be an object");
  }
  const modeRaw = raw.mode ?? "passthrough";
  if (typeof modeRaw !== "string" || !VALID_MAPPING_MODES.has(modeRaw)) {
    throw new ValidationError('paramMapping.mode must be "passthrough" or "rules"');
  }
  const rawRules = raw.rules ?? [];
  if (!Array.isArray(rawRules)) {
    throw new ValidationError("Field paramMapping.rules must be an array");
  }
  if (rawRules.length > MAX_WEBHOOK_MAPPING_RULES) {
    throw new ValidationError(
      `Field paramMapping.rules supports at most ${MAX_WEBHOOK_MAPPING_RULES} rules`,
    );
  }
  const rules: WebhookParamMappingRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const item = rawRules[i];
    if (!isPlainObject(item)) {
      throw new ValidationError(`paramMapping.rules[${i}] must be an object`);
    }
    const target = typeof item.target === "string" ? item.target.trim() : "";
    const source = typeof item.source === "string" ? item.source.trim() : "";
    if (!target || target.length > 128) {
      throw new ValidationError(
        `paramMapping.rules[${i}].target must be a non-empty string (<=128 chars)`,
      );
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(target)) {
      throw new ValidationError(`paramMapping.rules[${i}].target uses a forbidden key: ${target}`);
    }
    if (!source || source.length > 256) {
      throw new ValidationError(
        `paramMapping.rules[${i}].source must be a non-empty string (<=256 chars)`,
      );
    }
    if (hasForbiddenSegment(source)) {
      throw new ValidationError(
        `paramMapping.rules[${i}].source contains a forbidden path segment`,
      );
    }
    const typeRaw = item.type ?? "auto";
    if (typeof typeRaw !== "string" || !VALID_COERCION_TYPES.has(typeRaw)) {
      throw new ValidationError(
        `paramMapping.rules[${i}].type must be one of auto, string, number, boolean, json`,
      );
    }
    if (item.required !== undefined && typeof item.required !== "boolean") {
      throw new ValidationError(`paramMapping.rules[${i}].required must be a boolean`);
    }
    const rule: WebhookParamMappingRule = {
      target,
      source,
      type: typeRaw as WebhookParamCoercionType,
      ...(item.required ? { required: true } : {}),
      ...(item.defaultValue !== undefined ? { defaultValue: item.defaultValue } : {}),
    };
    rules.push(rule);
  }
  return { mode: modeRaw as WebhookParamMappingMode, rules };
}

/**
 * 安全读取对象/数组中的点路径字段（支持数字数组索引，严格阻止原型链污染字段）。
 */
export function lookupSafeDotPath(root: unknown, dotPath: string): unknown {
  if (!dotPath) return undefined;
  const parts = dotPath.split(".");
  let current: unknown = root;
  for (const part of parts) {
    if (!part || FORBIDDEN_PATH_SEGMENTS.has(part)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(part)) return undefined;
      const idx = Number(part);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === "object") {
      const rec = current as Record<string, unknown>;
      if (!Object.hasOwn(rec, part)) return undefined;
      current = rec[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function lookupHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  headerName: string,
): string | undefined {
  if (!headers) return undefined;
  const normalized = headerName.trim().toLowerCase();
  if (!normalized || WEBHOOK_BLOCKED_HEADERS.has(normalized)) {
    return undefined;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === normalized) {
      if (Array.isArray(v)) return v.join(", ");
      return typeof v === "string" ? v : undefined;
    }
  }
  return undefined;
}

function extractWebhookSourceValue(source: string, input: WebhookParamResolveInput): unknown {
  const trimmed = source.trim();
  if (!trimmed) return undefined;
  if (trimmed === "$body") return input.body;
  if (trimmed === "$query") {
    const safeQuery: Record<string, unknown> = {};
    assignSafeEntries(safeQuery, input.query);
    return safeQuery;
  }
  if (trimmed === "rawBody") {
    const raw = input.rawBody ?? "";
    return raw.length > MAX_WEBHOOK_RAW_BODY_PARAM_LEN
      ? raw.slice(0, MAX_WEBHOOK_RAW_BODY_PARAM_LEN)
      : raw;
  }
  if (trimmed.startsWith("body.")) {
    return lookupSafeDotPath(input.body, trimmed.slice("body.".length));
  }
  if (trimmed.startsWith("query.")) {
    const rest = trimmed.slice("query.".length);
    if (!rest || hasForbiddenSegment(rest)) return undefined;
    if (input.query && Object.hasOwn(input.query, rest)) {
      return input.query[rest];
    }
    return lookupSafeDotPath(input.query, rest);
  }
  if (trimmed.startsWith("header.")) {
    return lookupHeader(input.headers, trimmed.slice("header.".length));
  }
  return lookupSafeDotPath(input.body, trimmed);
}

function coerceWebhookParamValue(
  value: unknown,
  type: WebhookParamCoercionType,
  field: string,
): { ok: true; value: unknown } | { ok: false; message: string } {
  if (type === "auto") {
    return { ok: true, value };
  }
  if (type === "string") {
    if (typeof value === "string") return { ok: true, value };
    if (typeof value === "number" || typeof value === "boolean") {
      return { ok: true, value: String(value) };
    }
    try {
      return { ok: true, value: JSON.stringify(value) };
    } catch {
      return { ok: false, message: `Field "${field}" cannot be converted to string` };
    }
  }
  if (type === "number") {
    if (typeof value === "number") {
      return Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, message: `Field "${field}" must be a finite number` };
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) {
        return { ok: false, message: `Field "${field}" must be a valid number` };
      }
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        return { ok: true, value: parsed };
      }
    }
    return { ok: false, message: `Field "${field}" cannot be converted to number` };
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return { ok: true, value };
    if (typeof value === "number") {
      if (value === 1) return { ok: true, value: true };
      if (value === 0) return { ok: true, value: false };
    }
    if (typeof value === "string") {
      const lower = value.trim().toLowerCase();
      if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
        return { ok: true, value: true };
      }
      if (lower === "false" || lower === "0" || lower === "no" || lower === "off") {
        return { ok: true, value: false };
      }
    }
    return { ok: false, message: `Field "${field}" cannot be converted to boolean` };
  }
  if (type === "json") {
    if (typeof value === "string") {
      try {
        return { ok: true, value: JSON.parse(value) };
      } catch {
        return { ok: false, message: `Field "${field}" is not valid JSON` };
      }
    }
    return { ok: true, value };
  }
  return { ok: true, value };
}

/**
 * 确定性地将外部 Webhook 请求（Body / Query / Header）按配置映射为脚本 params。
 * 优先级：defaultParams < 模式合并（passthrough / rules）< 显式映射规则（rules）。
 */
export function resolveWebhookParams(input: WebhookParamResolveInput): WebhookParamResolveResult {
  const mapping = normalizeWebhookParamMapping(input.mapping);
  const params: Record<string, unknown> = {};

  // 1. 默认参数基线
  assignSafeEntries(params, input.defaultParams);

  const bodyObj = isPlainObject(input.body) ? input.body : undefined;
  const bodyParamsObj =
    bodyObj && isPlainObject(bodyObj.params)
      ? (bodyObj.params as Record<string, unknown>)
      : undefined;

  // 2. passthrough 模式直接透传顶层 query / body 字段（跳过保留控制键），兼容 params 子对象
  if (mapping.mode === "passthrough") {
    assignSafeEntries(params, input.query, WEBHOOK_RESERVED_CONTROL_KEYS);
    assignSafeEntries(params, input.queryParamsObj);
    assignSafeEntries(params, bodyObj, WEBHOOK_RESERVED_CONTROL_KEYS);
    assignSafeEntries(params, bodyParamsObj);
  }
  // mapping.mode === "rules": 不自动合入未声明的 body/query，仅保留 defaultParams + 下方 rules

  // 3. 依次应用显式规则（支持覆盖模式合并值或默认值）
  for (const rule of mapping.rules) {
    const rawVal = extractWebhookSourceValue(rule.source, input);
    const isMissing = rawVal === undefined || rawVal === null || rawVal === "";
    if (isMissing) {
      if (rule.defaultValue !== undefined) {
        params[rule.target] = rule.defaultValue;
        continue;
      }
      if (rule.required) {
        return {
          ok: false,
          code: "WEBHOOK_PARAM_MISSING",
          field: rule.target,
          message: `Required webhook parameter "${rule.target}" (from "${rule.source}") is missing`,
        };
      }
      continue;
    }

    const coerced = coerceWebhookParamValue(rawVal, rule.type ?? "auto", rule.target);
    if (!coerced.ok) {
      return {
        ok: false,
        code: "WEBHOOK_PARAM_INVALID",
        field: rule.target,
        message: coerced.message,
      };
    }
    params[rule.target] = coerced.value;
  }

  return {
    ok: true,
    params,
    mappedKeys: Object.keys(params),
  };
}

function formatTemplateStringValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const PLACEHOLDER_PATH_RE = /^[a-zA-Z0-9_.-]+$/;

function renderJsonAwareTemplate(
  template: string,
  context: Record<string, unknown>,
): string | null {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < template.length) {
    const ch = template[i] ?? "";
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        i += 1;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "{" && template[i + 1] === "{") {
        const endIdx = template.indexOf("}}", i + 2);
        if (endIdx !== -1) {
          const inner = template.slice(i + 2, endIdx).trim();
          if (PLACEHOLDER_PATH_RE.test(inner)) {
            const val = lookupSafeDotPath(context, inner);
            const strVal = formatTemplateStringValue(val);
            out += JSON.stringify(strVal).slice(1, -1);
            i = endIdx + 2;
            continue;
          }
        }
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "{" && template[i + 1] === "{") {
      const endIdx = template.indexOf("}}", i + 2);
      if (endIdx !== -1) {
        const inner = template.slice(i + 2, endIdx).trim();
        if (PLACEHOLDER_PATH_RE.test(inner)) {
          const val = lookupSafeDotPath(context, inner);
          out += val === undefined ? "null" : JSON.stringify(val);
          i = endIdx + 2;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }

  try {
    JSON.parse(out);
    return out;
  } catch {
    return null;
  }
}

/**
 * 渲染自定义 Webhook 同步响应模板（零 eval，支持 JSON 感知自动转义与纯文本降级）。
 */
export function renderWebhookResponseTemplate(
  template: string,
  context: Record<string, unknown>,
): WebhookRenderedResponse {
  const trimmed = template.trim();
  const looksLikeJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));

  if (looksLikeJson) {
    const renderedJson = renderJsonAwareTemplate(trimmed, context);
    if (renderedJson !== null) {
      return {
        contentType: "application/json; charset=utf-8",
        body: renderedJson,
      };
    }
  }

  const plain = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, pathExpr: string) => {
    const val = lookupSafeDotPath(context, pathExpr);
    return formatTemplateStringValue(val);
  });

  return {
    contentType: "text/plain; charset=utf-8",
    body: plain,
  };
}
