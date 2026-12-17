import {
  renderWebhookResponseTemplate,
  type ScheduleDefinition,
  WEBHOOK_BLOCKED_HEADERS,
  type WebhookParamCoercionType,
  type WebhookParamMapping,
  type WebhookParamMappingRule,
  type WebhookResponseMode,
} from "@pilot/contracts";
import type {
  ScriptParamPropertySchema,
  ScriptParamsSchema,
} from "../../../components/scripts/ScriptParamsForm.js";
import type { ScriptListItem, ScriptPlatformItem } from "../../../lib/api/client.js";
import type { WebhookItem } from "../../../lib/api/types.js";

export type RuleSourceKind = "body" | "query" | "header" | "wholeBody" | "rawBody";

export interface DraftMappingRule {
  id: string;
  target: string;
  sourceKind: RuleSourceKind;
  sourcePath: string;
  type: WebhookParamCoercionType;
  required: boolean;
  defaultValueText: string;
}

export interface KeyValueParamRow {
  id: string;
  key: string;
  valueText: string;
}

export interface FlattenedPayloadField {
  path: string;
  sourceKind: RuleSourceKind;
  sourcePath: string;
  sourceExpr: string;
  suggestedTarget: string;
  inferredType: WebhookParamCoercionType;
  previewValue: string;
  depth: number;
  isContainer: boolean;
}

export const DEFAULT_SAMPLE_PAYLOAD = JSON.stringify(
  {
    event: "push",
    repository: { name: "pilotlight", branch: "main" },
    count: 3,
  },
  null,
  2,
);

let draftRuleSeq = 0;
export function nextRuleId(): string {
  draftRuleSeq += 1;
  return `wh-rule-${draftRuleSeq}`;
}

let kvRowSeq = 0;
export function nextKvRowId(): string {
  kvRowSeq += 1;
  return `wh-kv-${kvRowSeq}`;
}

export function parseScriptActivityId(
  activityId: string,
): { scriptId: string; entryId?: string } | null {
  if (!activityId.startsWith("script:")) return null;
  const rest = activityId.slice("script:".length);
  if (!rest) return null;
  const sepIdx = rest.indexOf(":");
  if (sepIdx < 0) return { scriptId: rest };
  const scriptId = rest.slice(0, sepIdx).trim();
  const entryId = rest.slice(sepIdx + 1).trim();
  if (!scriptId) return null;
  return { scriptId, entryId: entryId || undefined };
}

export function getEffectiveScriptPlatforms(
  script?: ScriptListItem,
  entryId?: string,
): ScriptPlatformItem[] | undefined {
  if (!script) return undefined;
  if (entryId) {
    const entry = script.entries?.find((e) => e.id === entryId);
    if (entry?.platforms && entry.platforms.length > 0) {
      return entry.platforms;
    }
  }
  return script.platforms && script.platforms.length > 0 ? script.platforms : undefined;
}

export interface ResolvedScheduleContext {
  compatibleDevicePlatforms?: Array<"android" | "ios">;
  schema?: ScriptParamsSchema;
  paramSources: Record<string, string[]>;
  scriptStepCount: number;
}

export function resolveScheduleContext(
  schedule: ScheduleDefinition | undefined,
  scripts: ScriptListItem[],
): ResolvedScheduleContext {
  if (!schedule) {
    return { paramSources: {}, scriptStepCount: 0 };
  }
  let compatibleDevicePlatforms: Array<"android" | "ios"> | undefined;
  const stepSchemas: Array<{ schema: ScriptParamsSchema; label: string }> = [];
  let scriptStepCount = 0;

  for (const step of schedule.steps) {
    const parsed = parseScriptActivityId(step);
    if (!parsed) continue;
    const script = scripts.find((s) => s.scriptId === parsed.scriptId);
    if (!script) continue;
    scriptStepCount += 1;
    const entry = parsed.entryId ? script.entries?.find((e) => e.id === parsed.entryId) : undefined;

    const effectivePlats = getEffectiveScriptPlatforms(script, parsed.entryId);
    if (effectivePlats && effectivePlats.length > 0) {
      const devPlats = effectivePlats.filter(
        (p): p is "android" | "ios" => p === "android" || p === "ios",
      );
      if (compatibleDevicePlatforms === undefined) {
        compatibleDevicePlatforms = [...new Set(devPlats)];
      } else {
        compatibleDevicePlatforms = compatibleDevicePlatforms.filter((p) => devPlats.includes(p));
      }
    }

    const stepSchema = entry?.params ?? script.params;
    if (stepSchema?.properties && Object.keys(stepSchema.properties).length > 0) {
      const stepLabel = entry ? `${script.name} / ${entry.name}` : script.name;
      stepSchemas.push({ schema: stepSchema, label: stepLabel });
    }
  }

  if (stepSchemas.length === 0) {
    return { compatibleDevicePlatforms, paramSources: {}, scriptStepCount };
  }
  if (stepSchemas.length === 1) {
    return {
      compatibleDevicePlatforms,
      schema: stepSchemas[0]?.schema,
      paramSources: {},
      scriptStepCount,
    };
  }

  const mergedProps: Record<string, ScriptParamPropertySchema> = {};
  const mergedRequired = new Set<string>();
  const paramSources: Record<string, string[]> = {};
  for (const item of stepSchemas) {
    for (const [key, prop] of Object.entries(item.schema.properties ?? {})) {
      if (!(key in mergedProps)) {
        mergedProps[key] = prop;
      }
      const list = paramSources[key] ?? [];
      if (!list.includes(item.label)) {
        list.push(item.label);
      }
      paramSources[key] = list;
    }
    for (const reqKey of item.schema.required ?? []) {
      mergedRequired.add(reqKey);
    }
  }

  return {
    compatibleDevicePlatforms,
    schema: {
      type: "object",
      properties: mergedProps,
      ...(mergedRequired.size > 0 ? { required: [...mergedRequired] } : {}),
    },
    paramSources,
    scriptStepCount,
  };
}

export function parseRuleSource(source: string): {
  sourceKind: RuleSourceKind;
  sourcePath: string;
} {
  const trimmed = source.trim();
  if (trimmed === "$body") return { sourceKind: "wholeBody", sourcePath: "" };
  if (trimmed === "rawBody") return { sourceKind: "rawBody", sourcePath: "" };
  if (trimmed.startsWith("body.")) {
    return { sourceKind: "body", sourcePath: trimmed.slice("body.".length) };
  }
  if (trimmed.startsWith("query.")) {
    return { sourceKind: "query", sourcePath: trimmed.slice("query.".length) };
  }
  if (trimmed.startsWith("header.")) {
    return { sourceKind: "header", sourcePath: trimmed.slice("header.".length) };
  }
  return { sourceKind: "body", sourcePath: trimmed };
}

export function formatRuleSource(sourceKind: RuleSourceKind, sourcePath: string): string {
  const clean = sourcePath.trim();
  if (sourceKind === "wholeBody") return "$body";
  if (sourceKind === "rawBody") return "rawBody";
  if (!clean) return "";
  if (sourceKind === "query") return `query.${clean}`;
  if (sourceKind === "header") return `header.${clean}`;
  return `body.${clean}`;
}

export function serializeParamValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function parseTypedValueText(text: string, type: WebhookParamCoercionType): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (type === "string") return text;
  if (type === "number") {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (type === "boolean") {
    const lower = trimmed.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    return trimmed;
  }
  if (
    trimmed === "true" ||
    trimmed === "false" ||
    trimmed === "null" ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    /^-?\d+(\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return text;
}

export function toDraftRules(rules: WebhookParamMappingRule[]): DraftMappingRule[] {
  return rules.map((r) => {
    const parsed = parseRuleSource(r.source);
    return {
      id: nextRuleId(),
      target: r.target,
      sourceKind: parsed.sourceKind,
      sourcePath: parsed.sourcePath,
      type: r.type ?? "auto",
      required: Boolean(r.required),
      defaultValueText: serializeParamValue(r.defaultValue),
    };
  });
}

export function fromDraftRules(rules: DraftMappingRule[]): WebhookParamMappingRule[] {
  const out: WebhookParamMappingRule[] = [];
  for (const r of rules) {
    const target = r.target.trim();
    const source = formatRuleSource(r.sourceKind, r.sourcePath);
    if (!target || !source) continue;
    const defVal = parseTypedValueText(r.defaultValueText, r.type);
    out.push({
      target,
      source,
      type: r.type,
      ...(r.required ? { required: true } : {}),
      ...(defVal !== undefined ? { defaultValue: defVal } : {}),
    });
  }
  return out;
}

export function isDraftRuleIncomplete(rule: DraftMappingRule): boolean {
  const target = rule.target.trim();
  const source = formatRuleSource(rule.sourceKind, rule.sourcePath);
  return !target || !source;
}

export function recordToKvRows(record: Record<string, unknown> | undefined): KeyValueParamRow[] {
  if (!record) return [];
  return Object.entries(record).map(([key, val]) => ({
    id: nextKvRowId(),
    key,
    valueText: serializeParamValue(val),
  }));
}

export function kvRowsToRecord(rows: KeyValueParamRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    const parsed = parseTypedValueText(row.valueText, "auto");
    out[k] = parsed === undefined ? "" : parsed;
  }
  return out;
}

export function cleanDefaultParams(
  values: Record<string, unknown>,
  schema?: ScriptParamsSchema,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const props = schema?.properties;
  for (const [k, v] of Object.entries(values)) {
    const key = k.trim();
    if (!key) continue;
    if (v === undefined || v === null) continue;
    if (typeof v === "string" && v === "" && props?.[key]) continue;
    out[key] = v;
  }
  return out;
}

export function schemaTypeToCoercion(prop?: ScriptParamPropertySchema): WebhookParamCoercionType {
  if (!prop) return "auto";
  if (prop.type === "string") return "string";
  if (prop.type === "number" || prop.type === "integer") return "number";
  if (prop.type === "boolean") return "boolean";
  return "auto";
}

export function sampleValueForSchemaProp(key: string, prop: ScriptParamPropertySchema): unknown {
  if (prop.default !== undefined) return prop.default;
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return prop.enum[0];
  if (prop.type === "boolean") return true;
  if (prop.type === "integer") return prop.minimum ?? 1;
  if (prop.type === "number") return prop.minimum ?? 1;
  if (prop.placeholder?.trim()) return prop.placeholder.trim();
  return `<${key}>`;
}

export function parseDryRunQuery(raw: string): {
  query: Record<string, unknown>;
  queryParamsObj?: Record<string, unknown>;
} {
  const trimmed = raw.trim().replace(/^\?/, "");
  if (!trimmed) return { query: {} };
  const sp = new URLSearchParams(trimmed);
  const query: Record<string, unknown> = {};
  let queryParamsObj: Record<string, unknown> | undefined;
  for (const [k, v] of sp.entries()) {
    query[k] = v;
    if (k === "params") {
      try {
        const parsed = JSON.parse(v);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          queryParamsObj = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore invalid JSON in dry-run query params
      }
    }
  }
  return { query, queryParamsObj };
}

export function parseDryRunHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) headers[key] = val;
  }
  return headers;
}

export function serializeHeadersText(headers: Record<string, string>): string {
  return Object.entries(headers)
    .filter(([k]) => !WEBHOOK_BLOCKED_HEADERS.has(k.toLowerCase()))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

export function serializeQueryText(query: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) {
      for (const item of v) sp.append(k, String(item));
    } else if (v !== undefined && v !== null) {
      sp.set(k, String(v));
    }
  }
  return sp.toString();
}

function inferCoercionTypeFromValue(value: unknown): WebhookParamCoercionType {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "string";
  if (value !== null && typeof value === "object") return "json";
  return "auto";
}

function formatCompactPreview(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") {
    return value.length > 36 ? `"${value.slice(0, 36)}…"` : `"${value}"`;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return `{${keys.length} fields}`;
  }
  return String(value);
}

const MAX_FLATTEN_FIELDS = 80;
const MAX_FLATTEN_DEPTH = 5;

export function flattenJsonPayloadFields(root: unknown): FlattenedPayloadField[] {
  const out: FlattenedPayloadField[] = [];
  if (!root || typeof root !== "object") return out;

  const walk = (node: unknown, prefix: string, depth: number) => {
    if (out.length >= MAX_FLATTEN_FIELDS || depth > MAX_FLATTEN_DEPTH) return;
    if (Array.isArray(node)) {
      const limit = Math.min(node.length, 3);
      for (let i = 0; i < limit; i++) {
        if (out.length >= MAX_FLATTEN_FIELDS) break;
        const item = node[i];
        const path = prefix ? `${prefix}.${i}` : String(i);
        const isObj = Boolean(item && typeof item === "object");
        const leafName = prefix ? (prefix.split(".").pop() ?? `item_${i}`) : `item_${i}`;
        out.push({
          path,
          sourceKind: "body",
          sourcePath: path,
          sourceExpr: `body.${path}`,
          suggestedTarget: leafName,
          inferredType: inferCoercionTypeFromValue(item),
          previewValue: formatCompactPreview(item),
          depth,
          isContainer: isObj,
        });
        if (isObj) walk(item, path, depth + 1);
      }
      return;
    }

    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (out.length >= MAX_FLATTEN_FIELDS) break;
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        const path = prefix ? `${prefix}.${k}` : k;
        const isObj = Boolean(v && typeof v === "object");
        out.push({
          path,
          sourceKind: "body",
          sourcePath: path,
          sourceExpr: `body.${path}`,
          suggestedTarget: k,
          inferredType: inferCoercionTypeFromValue(v),
          previewValue: formatCompactPreview(v),
          depth,
          isContainer: isObj,
        });
        if (isObj) walk(v, path, depth + 1);
      }
    }
  };

  walk(root, "", 0);
  return out;
}

const FORBIDDEN_SAMPLE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function setNestedSampleValue(
  root: Record<string, unknown>,
  parts: string[],
  value: unknown,
): void {
  if (parts.length === 0) return;
  if (parts.some((p) => !p || FORBIDDEN_SAMPLE_KEYS.has(p))) return;
  let cursor: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i] ?? "";
    const nextSeg = parts[i + 1] ?? "";
    const nextIsIndex = /^\d+$/.test(nextSeg);
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(seg)) return;
      const idx = Number(seg);
      if (idx < 0 || idx > 10) return;
      while (cursor.length <= idx) cursor.push(undefined);
      if (cursor[idx] === undefined || typeof cursor[idx] !== "object" || cursor[idx] === null) {
        cursor[idx] = nextIsIndex ? [] : {};
      }
      cursor = cursor[idx] as Record<string, unknown> | unknown[];
    } else {
      const existing = cursor[seg];
      if (existing === undefined || typeof existing !== "object" || existing === null) {
        cursor[seg] = nextIsIndex ? [] : {};
      }
      cursor = cursor[seg] as Record<string, unknown> | unknown[];
    }
  }
  const last = parts[parts.length - 1] ?? "";
  if (Array.isArray(cursor)) {
    if (!/^\d+$/.test(last)) return;
    const idx = Number(last);
    if (idx < 0 || idx > 10) return;
    while (cursor.length <= idx) cursor.push(undefined);
    if (cursor[idx] === undefined) cursor[idx] = value;
  } else if (!(last in cursor)) {
    cursor[last] = value;
  }
}

function escapeSingleQuotedShell(text: string): string {
  return text.replace(/'/g, "'\\''");
}

export interface WebhookCallExample {
  url: string;
  body: Record<string, unknown>;
  bodyJsonPretty: string;
  headers: Array<[string, string]>;
  curl: string;
}

export function buildWebhookCallExample(opts: {
  url: string;
  mapping: WebhookParamMapping;
  defaultParams?: Record<string, unknown>;
  schema?: ScriptParamsSchema;
}): WebhookCallExample {
  const { url, mapping, defaultParams, schema } = opts;
  const samplePayload: Record<string, unknown> = {};
  const queryParams = new URLSearchParams();
  const extraHeaders: Array<[string, string]> = [];
  const seenHeaders = new Set<string>();

  if (mapping.mode === "rules" || mapping.rules.length > 0) {
    for (const r of mapping.rules) {
      const schemaProp = schema?.properties?.[r.target];
      const sampleVal =
        r.defaultValue !== undefined
          ? r.defaultValue
          : schemaProp
            ? sampleValueForSchemaProp(r.target, schemaProp)
            : `<${r.target}>`;
      if (r.source.startsWith("body.")) {
        const parts = r.source.slice("body.".length).split(".").filter(Boolean);
        setNestedSampleValue(samplePayload, parts, sampleVal);
      } else if (r.source.startsWith("query.")) {
        const qKey = r.source.slice("query.".length).split(".")[0];
        if (qKey && !FORBIDDEN_SAMPLE_KEYS.has(qKey) && !queryParams.has(qKey)) {
          queryParams.set(qKey, String(sampleVal));
        }
      } else if (r.source.startsWith("header.")) {
        const hKey = r.source.slice("header.".length).trim();
        const hLower = hKey.toLowerCase();
        if (hKey && !WEBHOOK_BLOCKED_HEADERS.has(hLower) && !seenHeaders.has(hLower)) {
          seenHeaders.add(hLower);
          extraHeaders.push([hKey, String(sampleVal)]);
        }
      } else if (r.source === "$body" && Object.keys(samplePayload).length === 0) {
        samplePayload.example = sampleVal;
      }
    }
  }

  if (mapping.mode === "passthrough") {
    if (schema?.properties) {
      for (const [key, prop] of Object.entries(schema.properties)) {
        if (FORBIDDEN_SAMPLE_KEYS.has(key) || key in samplePayload) continue;
        samplePayload[key] =
          defaultParams && key in defaultParams
            ? defaultParams[key]
            : sampleValueForSchemaProp(key, prop);
      }
    }
    if (defaultParams) {
      for (const [key, val] of Object.entries(defaultParams)) {
        if (FORBIDDEN_SAMPLE_KEYS.has(key) || key in samplePayload) continue;
        samplePayload[key] = val;
      }
    }
  }

  const queryStr = queryParams.toString();
  const finalUrl = queryStr ? `${url}${url.includes("?") ? "&" : "?"}${queryStr}` : url;
  const headerFlags = [
    '-H "Content-Type: application/json"',
    ...extraHeaders.map(([k, v]) => `-H ${JSON.stringify(`${k}: ${v.replace(/[\r\n]+/g, " ")}`)}`),
  ].join(" ");
  const hasBody = Object.keys(samplePayload).length > 0;
  const bodyJsonCompact = escapeSingleQuotedShell(JSON.stringify(samplePayload));
  const curl = hasBody
    ? `curl -X POST ${JSON.stringify(finalUrl)} ${headerFlags} -d '${bodyJsonCompact}'`
    : `curl -X POST ${JSON.stringify(finalUrl)} ${headerFlags} -d '{}'`;

  return {
    url: finalUrl,
    body: samplePayload,
    bodyJsonPretty: JSON.stringify(samplePayload, null, 2),
    headers: extraHeaders,
    curl,
  };
}

export function buildSampleCurl(wh: WebhookItem, url: string, schema?: ScriptParamsSchema): string {
  return buildWebhookCallExample({
    url,
    mapping: wh.paramMapping ?? { mode: "passthrough", rules: [] },
    defaultParams: wh.defaultParams,
    schema,
  }).curl;
}

function buildSampleSyncContext(sampleSummary?: string): Record<string, unknown> {
  return {
    ok: true,
    status: "success",
    webhookId: "wh_demo",
    runId: "run_01J9DEMO",
    durationMs: 1420,
    output: {
      summary: sampleSummary ?? "Completed 3 items",
      count: 3,
    },
    artifacts: [
      {
        name: "report.png",
        url: "/api/runs/run_01J9DEMO/artifacts/art_01",
      },
    ],
    error: "",
  };
}

export function buildResponsePreview(opts: {
  waitSec: number;
  responseMode: WebhookResponseMode;
  responseTemplate: string;
  sampleSummary?: string;
}): { contentType: string; body: string } {
  const sampleContext = buildSampleSyncContext(opts.sampleSummary);
  if (opts.waitSec <= 0) {
    return {
      contentType: "application/json",
      body: JSON.stringify(
        {
          ok: true,
          runId: "run_01J9DEMO",
          status: "queued",
        },
        null,
        2,
      ),
    };
  }
  if (opts.responseMode === "output") {
    return {
      contentType: "application/json",
      body: JSON.stringify(sampleContext.output, null, 2),
    };
  }
  if (opts.responseMode === "template") {
    const tpl = opts.responseTemplate.trim();
    if (!tpl) {
      return {
        contentType: "text/plain",
        body: "",
      };
    }
    const rendered = renderWebhookResponseTemplate(tpl, sampleContext);
    if (rendered.contentType.includes("json")) {
      try {
        return {
          contentType: "application/json",
          body: JSON.stringify(JSON.parse(rendered.body), null, 2),
        };
      } catch {
        // fallback to raw
      }
    }
    return {
      contentType: rendered.contentType.split(";")[0] ?? "text/plain",
      body: rendered.body,
    };
  }
  return {
    contentType: "application/json",
    body: JSON.stringify(
      {
        ok: true,
        status: "success",
        runId: "run_01J9DEMO",
        durationMs: 1420,
        output: sampleContext.output,
        artifacts: sampleContext.artifacts,
      },
      null,
      2,
    ),
  };
}
