import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { ValidationError } from "@pilot/contracts";
import {
  detectDynamicHttpParams,
  extractHttpImportCredentials,
  formatHttpImportLabel,
  type GenerateHeadlessScriptOptions,
  generateHeadlessScript,
  type HttpImportCredential,
  type HttpImportDynamicParamHint,
  type HttpImportFormat,
  type HttpImportFormatInput,
  type HttpImportScriptLanguage,
  isSensitiveHttpHeader,
  isSensitiveHttpParamKey,
  maskHttpImportSecret,
  type ParsedHttpImport,
  type ParsedHttpRequest,
  parseHttpImport,
  performGuardedFetch,
  selectHttpImportRequests,
} from "@pilot/script-runner";
import type { HttpImpersonateProfile, ScriptManifest } from "@pilot/script-sdk";
import type { EnvVarRecord } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import { assertValidEnvName, assertValidEnvValue, toMaskedEnvItem } from "../routes/env.js";

const IMPORT_SESSION_TTL_MS = 10 * 60 * 1000;
const IMPORT_SESSION_SWEEP_INTERVAL_MS = 2 * 60 * 1000;
const IMPORT_SESSION_MAX_ENTRIES = 32;
const SCRIPT_ID_RE = /^[a-zA-Z0-9._-]+$/;

const VALID_IMPERSONATE_PROFILES = new Set<HttpImpersonateProfile>([
  "chrome",
  "firefox",
  "okhttp",
  "ios18",
]);

interface CachedHttpImportSession {
  importId: string;
  authScope: string;
  parsed: ParsedHttpImport;
  suggestedScriptId: string;
  createdAt: number;
  expiresAt: number;
}

const importSessions = new Map<string, CachedHttpImportSession>();
let sweepTimer: ReturnType<typeof setInterval> | undefined;

function ensureSweepTimer(): void {
  if (sweepTimer || importSessions.size === 0) return;
  sweepTimer = setInterval(() => {
    pruneImportSessions(Date.now());
    if (importSessions.size === 0 && sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = undefined;
    }
  }, IMPORT_SESSION_SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

export interface SanitizedHttpImportCredential {
  kind: HttpImportCredential["kind"];
  headerName: string;
  origin: string;
  maskedValue: string;
  suggestedEnvName: string;
}

export interface SanitizedHttpImportKeyValue {
  name: string;
  value: string;
  sensitive?: boolean;
}

export interface SanitizedHttpImportRequest {
  index: number;
  method: string;
  url: string;
  origin: string;
  hostname: string;
  pathname: string;
  contentType?: string;
  hasBody: boolean;
  headerCount: number;
  hasCredential: boolean;
  queryParams: SanitizedHttpImportKeyValue[];
  headers: SanitizedHttpImportKeyValue[];
  bodyPreview?: string;
  dynamicParams: HttpImportDynamicParamHint[];
  responseStatus?: number;
  responseMimeType?: string;
  isNoise: boolean;
  noiseReason?: string;
  warnings: string[];
}

export interface HttpImportParseResponse {
  importId: string;
  format: HttpImportFormat;
  totalCount: number;
  noiseCount: number;
  requests: SanitizedHttpImportRequest[];
  primaryCredential?: SanitizedHttpImportCredential;
  credentials: SanitizedHttpImportCredential[];
  suggestedScriptId: string;
  suggestedName: string;
  suggestedEnvName?: string;
  suggestedImpersonate?: HttpImpersonateProfile;
  suggestedBaseUrl?: string;
  warnings: string[];
}

export interface HttpImportGenerateResponse {
  manifest: ScriptManifest;
  sourceCode: string;
  warnings: string[];
  selectedCount: number;
  createdEnvVar?: EnvVarRecord & { masked: true };
}

export interface HttpImportTestResponse {
  status: number;
  ok: boolean;
  durationMs: number;
  contentType?: string;
  bodyPreview?: string;
  bodyTruncated?: boolean;
  suggestedKeywords: string[];
  error?: string;
}

function computeAuthScope(req: IncomingMessage): string {
  const cookie = typeof req.headers.cookie === "string" ? req.headers.cookie : "";
  const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
  return createHash("sha256").update(`${cookie}\0${auth}`).digest("hex");
}

function pruneImportSessions(now = Date.now()): void {
  for (const [id, session] of importSessions) {
    if (session.expiresAt <= now) {
      importSessions.delete(id);
    }
  }
  while (importSessions.size >= IMPORT_SESSION_MAX_ENTRIES) {
    const oldestKey = importSessions.keys().next().value;
    if (!oldestKey) break;
    importSessions.delete(oldestKey);
  }
}

export function clearHttpImportSessionsForTest(): void {
  importSessions.clear();
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
}

export function validateImportedScriptId(rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 64) {
    throw new ValidationError("scriptId must be between 1 and 64 characters");
  }
  if (!SCRIPT_ID_RE.test(trimmed)) {
    throw new ValidationError(
      "scriptId may only contain letters, digits, dots, underscores, and hyphens",
    );
  }
  return trimmed;
}

export function deduplicateScriptId(ctx: ControlPlaneContext, baseId: string): string {
  const normalizedBase = baseId.slice(0, 64);
  const existing = new Set(ctx.scriptRepo.list().map((s) => s.scriptId));
  if (!existing.has(normalizedBase)) return normalizedBase;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const suffixStr = `_${suffix}`;
    const candidate = `${normalizedBase.slice(0, 64 - suffixStr.length)}${suffixStr}`;
    if (!existing.has(candidate)) return candidate;
  }
  const fallbackSuffix = `_${Date.now().toString(36)}`;
  return `${normalizedBase.slice(0, 64 - fallbackSuffix.length)}${fallbackSuffix}`;
}

function sanitizeCredential(cred: HttpImportCredential): SanitizedHttpImportCredential {
  return {
    kind: cred.kind,
    headerName: cred.headerName,
    origin: cred.origin,
    maskedValue: cred.maskedValue,
    suggestedEnvName: cred.suggestedEnvName,
  };
}

function requestHasCredential(req: ParsedHttpRequest): boolean {
  for (const key of Object.keys(req.headers)) {
    if (isSensitiveHttpHeader(key)) {
      return true;
    }
  }
  return false;
}

const MAX_PREVIEW_FIELD_CHARS = 300;
const MAX_PREVIEW_BODY_CHARS = 1500;

function truncatePreview(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}… (${value.length} chars)`;
}

function redactJsonPreview(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => redactJsonPreview(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim() && isSensitiveHttpParamKey(k)) {
        out[k] = maskHttpImportSecret(v);
      } else {
        out[k] = redactJsonPreview(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function buildSanitizedQueryParams(
  rawUrl: string,
): Array<{ name: string; value: string; sensitive?: boolean }> {
  const params: Array<{ name: string; value: string; sensitive?: boolean }> = [];
  try {
    const parsedUrl = new URL(rawUrl);
    for (const [name, value] of parsedUrl.searchParams.entries()) {
      const sensitive = Boolean(value.trim() && isSensitiveHttpParamKey(name));
      params.push({
        name,
        value: sensitive
          ? maskHttpImportSecret(value)
          : truncatePreview(value, MAX_PREVIEW_FIELD_CHARS),
        ...(sensitive ? { sensitive: true } : {}),
      });
    }
  } catch {
    // ignore malformed URL
  }
  return params;
}

function buildSanitizedHeaders(
  headers: Record<string, string>,
): Array<{ name: string; value: string; sensitive?: boolean }> {
  return Object.entries(headers).map(([name, rawVal]) => {
    const sensitive = isSensitiveHttpHeader(name);
    return {
      name,
      value: sensitive
        ? maskHttpImportSecret(rawVal)
        : truncatePreview(rawVal, MAX_PREVIEW_FIELD_CHARS),
      ...(sensitive ? { sensitive: true } : {}),
    };
  });
}

function buildSanitizedBodyPreview(req: ParsedHttpRequest): string | undefined {
  if (req.multipartFields && req.multipartFields.length > 0) {
    const lines = req.multipartFields.map((field) => {
      if (field.isFile) {
        return `${field.name} = [file: ${field.filename ?? field.value}]`;
      }
      const sensitive = Boolean(field.value.trim() && isSensitiveHttpParamKey(field.name));
      const val = sensitive
        ? maskHttpImportSecret(field.value)
        : truncatePreview(field.value, MAX_PREVIEW_FIELD_CHARS);
      return `${field.name} = ${val}`;
    });
    return truncatePreview(lines.join("\n"), MAX_PREVIEW_BODY_CHARS);
  }
  if (req.formFields && Object.keys(req.formFields).length > 0) {
    const lines = Object.entries(req.formFields).map(([k, v]) => {
      const sensitive = Boolean(v.trim() && isSensitiveHttpParamKey(k));
      const val = sensitive ? maskHttpImportSecret(v) : truncatePreview(v, MAX_PREVIEW_FIELD_CHARS);
      return `${k} = ${val}`;
    });
    return truncatePreview(lines.join("\n"), MAX_PREVIEW_BODY_CHARS);
  }
  if (req.body !== undefined && req.body.length > 0) {
    const trimmed = req.body.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsedJson = JSON.parse(trimmed);
        const redacted = redactJsonPreview(parsedJson);
        return truncatePreview(JSON.stringify(redacted, null, 2), MAX_PREVIEW_BODY_CHARS);
      } catch {
        // fall through to raw text preview
      }
    }
    return truncatePreview(req.body, MAX_PREVIEW_BODY_CHARS);
  }
  return undefined;
}

function sanitizeRequest(req: ParsedHttpRequest): SanitizedHttpImportRequest {
  const bodyPreview = buildSanitizedBodyPreview(req);
  return {
    index: req.index,
    method: req.method,
    url: req.url,
    origin: req.origin,
    hostname: req.hostname,
    pathname: req.pathname,
    ...(req.contentType ? { contentType: req.contentType } : {}),
    hasBody: Boolean(
      req.body !== undefined ||
        (req.formFields && Object.keys(req.formFields).length > 0) ||
        (req.multipartFields && req.multipartFields.length > 0),
    ),
    headerCount: Object.keys(req.headers).length,
    hasCredential: requestHasCredential(req),
    queryParams: buildSanitizedQueryParams(req.url),
    headers: buildSanitizedHeaders(req.headers),
    ...(bodyPreview !== undefined ? { bodyPreview } : {}),
    dynamicParams: detectDynamicHttpParams(req),
    ...(req.responseStatus !== undefined ? { responseStatus: req.responseStatus } : {}),
    ...(req.responseMimeType ? { responseMimeType: req.responseMimeType } : {}),
    isNoise: req.isNoise,
    ...(req.noiseReason ? { noiseReason: req.noiseReason } : {}),
    warnings: req.warnings,
  };
}

function parseKeywordList(raw: unknown, fieldName: string): string[] {
  if (raw === undefined || raw === null || raw === "") return [];
  if (typeof raw === "string") {
    return raw
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") {
        throw new ValidationError(`${fieldName} must contain only strings`);
      }
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
      if (out.length >= 10) break;
    }
    return out;
  }
  throw new ValidationError(`${fieldName} must be an array of strings or a comma-separated string`);
}

export function parseFormatInput(raw: unknown): HttpImportFormatInput {
  if (raw === undefined || raw === null || raw === "") return "auto";
  if (raw === "auto" || raw === "curl" || raw === "har") return raw;
  throw new ValidationError(`Invalid format: ${String(raw)} (expected auto, curl, or har)`);
}

export function parseImpersonateOption(raw: unknown): HttpImpersonateProfile | false | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw === false || raw === "none" || raw === "off") return false;
  if (typeof raw === "string" && VALID_IMPERSONATE_PROFILES.has(raw as HttpImpersonateProfile)) {
    return raw as HttpImpersonateProfile;
  }
  throw new ValidationError(
    `Invalid impersonate profile: ${String(raw)} (expected chrome, firefox, okhttp, ios18, or false)`,
  );
}

export function parseLanguageOption(raw: unknown): HttpImportScriptLanguage | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw === "ts" || raw === "js") return raw;
  throw new ValidationError(`Invalid language: ${String(raw)} (expected ts or js)`);
}

export function parseHttpImportSession(
  ctx: ControlPlaneContext,
  req: IncomingMessage,
  body: { raw?: unknown; format?: unknown },
): HttpImportParseResponse {
  if (typeof body.raw !== "string" || !body.raw.trim()) {
    throw new ValidationError("raw (non-empty cURL command or HAR JSON) is required");
  }
  const format = parseFormatInput(body.format);
  let parsed: ParsedHttpImport;
  try {
    parsed = parseHttpImport(body.raw, { format });
  } catch (err) {
    throw new ValidationError(err instanceof Error ? err.message : String(err));
  }

  const now = Date.now();
  pruneImportSessions(now);

  const importId = `imp_${randomBytes(12).toString("hex")}`;
  const suggestedScriptId = deduplicateScriptId(ctx, parsed.suggestedScriptId);
  importSessions.set(importId, {
    importId,
    authScope: computeAuthScope(req),
    parsed,
    suggestedScriptId,
    createdAt: now,
    expiresAt: now + IMPORT_SESSION_TTL_MS,
  });
  ensureSweepTimer();

  return {
    importId,
    format: parsed.format,
    totalCount: parsed.totalCount,
    noiseCount: parsed.noiseCount,
    requests: parsed.requests.map(sanitizeRequest),
    ...(parsed.primaryCredential
      ? { primaryCredential: sanitizeCredential(parsed.primaryCredential) }
      : {}),
    credentials: parsed.credentials.map(sanitizeCredential),
    suggestedScriptId,
    suggestedName: parsed.suggestedName,
    ...(parsed.suggestedEnvName ? { suggestedEnvName: parsed.suggestedEnvName } : {}),
    ...(parsed.suggestedImpersonate ? { suggestedImpersonate: parsed.suggestedImpersonate } : {}),
    ...(parsed.suggestedBaseUrl ? { suggestedBaseUrl: parsed.suggestedBaseUrl } : {}),
    warnings: parsed.warnings,
  };
}

function findPrimaryCredentialForSelection(
  parsed: ParsedHttpImport,
  selectedIndices?: readonly number[],
): HttpImportCredential | undefined {
  const { selected } = selectHttpImportRequests(parsed, selectedIndices);
  return extractHttpImportCredentials(selected)[0];
}

export function generateHttpImportSession(
  ctx: ControlPlaneContext,
  req: IncomingMessage,
  body: {
    importId?: unknown;
    selectedIndices?: unknown;
    scriptId?: unknown;
    name?: unknown;
    description?: unknown;
    envName?: unknown;
    useAccountEnv?: unknown;
    impersonate?: unknown;
    saveExtractedEnv?: unknown;
    envRemark?: unknown;
    authExpiredKeywords?: unknown;
    successKeywords?: unknown;
    language?: unknown;
  },
): HttpImportGenerateResponse {
  const importId = typeof body.importId === "string" ? body.importId.trim() : "";
  if (!importId) {
    throw new ValidationError("importId is required");
  }

  const now = Date.now();
  const session = importSessions.get(importId);
  if (!session || session.expiresAt <= now) {
    if (session) importSessions.delete(importId);
    throw new ValidationError("Import session expired or not found; please parse the input again");
  }
  if (session.authScope !== computeAuthScope(req)) {
    throw new ValidationError("Import session does not match the current authenticated session");
  }

  let selectedIndices: number[] | undefined;
  if (body.selectedIndices !== undefined) {
    if (!Array.isArray(body.selectedIndices)) {
      throw new ValidationError("selectedIndices must be an array of request indices");
    }
    selectedIndices = body.selectedIndices.map((n) => {
      const num = Number(n);
      if (!Number.isInteger(num) || num < 0) {
        throw new ValidationError(`Invalid request index: ${String(n)}`);
      }
      return num;
    });
  }

  let scriptId: string;
  if (typeof body.scriptId === "string" && body.scriptId.trim()) {
    scriptId = validateImportedScriptId(body.scriptId);
    if (ctx.scriptRepo.getById(scriptId)) {
      throw new ValidationError(
        `Script ID "${scriptId}" already exists; choose a different scriptId to avoid overwriting it`,
      );
    }
  } else {
    scriptId = deduplicateScriptId(ctx, session.parsed.suggestedScriptId);
  }
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined;
  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim()
      : undefined;
  const envName =
    typeof body.envName === "string" && body.envName.trim()
      ? assertValidEnvName(body.envName)
      : undefined;
  const useAccountEnv = typeof body.useAccountEnv === "boolean" ? body.useAccountEnv : undefined;
  const impersonate = parseImpersonateOption(body.impersonate);
  const language = parseLanguageOption(body.language);
  const authExpiredKeywords = parseKeywordList(body.authExpiredKeywords, "authExpiredKeywords");
  const successKeywords = parseKeywordList(body.successKeywords, "successKeywords");

  const genOpts: GenerateHeadlessScriptOptions = {
    ...(selectedIndices ? { selectedIndices } : {}),
    scriptId,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(envName ? { envName } : {}),
    ...(useAccountEnv !== undefined ? { useAccountEnv } : {}),
    ...(impersonate !== undefined ? { impersonate } : {}),
    ...(language ? { language } : {}),
    ...(authExpiredKeywords.length > 0 ? { authExpiredKeywords } : {}),
    ...(successKeywords.length > 0 ? { successKeywords } : {}),
  };

  let generated: ReturnType<typeof generateHeadlessScript>;
  try {
    generated = generateHeadlessScript(session.parsed, genOpts);
  } catch (err) {
    throw new ValidationError(err instanceof Error ? err.message : String(err));
  }

  let createdEnvVar: (EnvVarRecord & { masked: true }) | undefined;
  if (body.saveExtractedEnv === true) {
    const targetCred = findPrimaryCredentialForSelection(session.parsed, selectedIndices);
    if (!targetCred) {
      throw new ValidationError("No extracted credential available to save as an env var");
    }
    const targetEnvName = assertValidEnvName(
      envName ||
        generated.manifest.accountEnv ||
        generated.manifest.allowedEnv?.[0] ||
        targetCred.suggestedEnvName,
    );
    const validValue = assertValidEnvValue(targetCred.value);
    const formatLabel = formatHttpImportLabel(session.parsed.format);
    const remark =
      typeof body.envRemark === "string" && body.envRemark.trim()
        ? body.envRemark.trim().slice(0, 200)
        : `Imported from ${formatLabel} (${generated.manifest.id})`;
    const created = ctx.envRepo.create({
      name: targetEnvName,
      value: validValue,
      remark,
      tags: ["http-import"],
      enabled: true,
    });
    recordAudit(ctx, req, {
      category: "env",
      action: "env.create",
      resourceType: "env_var",
      resourceId: created.id,
      resourceName: created.name,
      summary: `Created env var "${created.name}" from ${formatLabel} import`,
      detail: {
        source: "http-import",
        format: session.parsed.format,
        scriptId: generated.manifest.id,
        remark: created.remark || undefined,
      },
    });
    createdEnvVar = toMaskedEnvItem(created);
  }

  // 一次性消费：生成成功后立即销毁服务端明文缓存
  importSessions.delete(importId);
  if (importSessions.size === 0 && sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }

  return {
    ...generated,
    ...(createdEnvVar ? { createdEnvVar } : {}),
  };
}

const TEST_DROP_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "proxy-connection",
  "keep-alive",
  "accept-encoding",
  "transfer-encoding",
  "te",
]);

const MAX_TEST_RESPONSE_BYTES = 512 * 1024;
const MAX_TEST_BODY_PREVIEW_CHARS = 2500;

function extractSuggestedKeywords(rawText: string, contentType: string): string[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const clean = candidate.trim();
    if (!clean || clean.length > 48 || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  if (contentType.includes("json") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const priorityKeys = [
          "code",
          "errno",
          "errcode",
          "status",
          "success",
          "ok",
          "msg",
          "message",
          "errmsg",
          "error",
        ];
        for (const key of priorityKeys) {
          if (!(key in obj)) continue;
          const val = obj[key];
          if (typeof val === "number" || typeof val === "boolean") {
            push(`"${key}":${String(val)}`);
          } else if (typeof val === "string" && val.trim() && !isSensitiveHttpParamKey(key)) {
            push(val.trim());
          }
          if (out.length >= 6) break;
        }
      }
    } catch {
      // ignore non-JSON
    }
  } else if (contentType.includes("text/html") || /^<(?:!doctype\s+html|html)\b/i.test(trimmed)) {
    const title = trimmed
      .match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
      ?.replace(/\s+/g, " ")
      .trim();
    if (title) push(title);
  }
  return out;
}

function collectRequestSecrets(
  targetReq: ParsedHttpRequest,
  sessionCredentials: readonly HttpImportCredential[],
): string[] {
  const secretSet = new Set<string>();
  const add = (val: string | undefined) => {
    const trimmed = val?.trim();
    if (trimmed && trimmed.length >= 6) {
      secretSet.add(trimmed);
    }
  };
  for (const cred of sessionCredentials) {
    add(cred.value);
  }
  for (const [k, v] of Object.entries(targetReq.headers)) {
    if (isSensitiveHttpHeader(k)) add(v);
  }
  try {
    const parsedUrl = new URL(targetReq.url);
    for (const [k, v] of parsedUrl.searchParams.entries()) {
      if (isSensitiveHttpParamKey(k)) add(v);
    }
  } catch {
    // ignore malformed URL
  }
  if (targetReq.formFields) {
    for (const [k, v] of Object.entries(targetReq.formFields)) {
      if (isSensitiveHttpParamKey(k)) add(v);
    }
  }
  if (targetReq.multipartFields) {
    for (const field of targetReq.multipartFields) {
      if (!field.isFile && isSensitiveHttpParamKey(field.name)) add(field.value);
    }
  }
  return Array.from(secretSet).sort((a, b) => b.length - a.length);
}

function redactSecretStrings(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text;
  let out = text;
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join(maskHttpImportSecret(secret));
    }
  }
  return out;
}

export async function testHttpImportRequest(
  ctx: ControlPlaneContext,
  req: IncomingMessage,
  body: {
    importId?: unknown;
    requestIndex?: unknown;
    impersonate?: unknown;
  },
): Promise<HttpImportTestResponse> {
  const importId = typeof body.importId === "string" ? body.importId.trim() : "";
  if (!importId) {
    throw new ValidationError("importId is required");
  }

  const now = Date.now();
  const session = importSessions.get(importId);
  if (!session || session.expiresAt <= now) {
    if (session) importSessions.delete(importId);
    throw new ValidationError("Import session expired or not found; please parse the input again");
  }
  if (session.authScope !== computeAuthScope(req)) {
    throw new ValidationError("Import session does not match the current authenticated session");
  }

  const requestIndex = Number(body.requestIndex);
  if (!Number.isInteger(requestIndex) || requestIndex < 0) {
    throw new ValidationError("requestIndex must be a non-negative integer");
  }
  const targetReq = session.parsed.requests.find((r) => r.index === requestIndex);
  if (!targetReq) {
    throw new ValidationError(`Request #${requestIndex} not found in import session`);
  }

  if (
    targetReq.multipartFields?.some((f) => f.isFile) ||
    targetReq.body?.startsWith("__TODO_FILE__:")
  ) {
    throw new ValidationError(
      "Requests referencing local files cannot be test-run before replacing file placeholders",
    );
  }

  const impersonate = parseImpersonateOption(body.impersonate);
  const effectiveImpersonate =
    impersonate === false
      ? undefined
      : impersonate !== undefined
        ? impersonate
        : session.parsed.suggestedImpersonate;

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(targetReq.headers)) {
    const lower = k.toLowerCase();
    if (lower.startsWith(":") || TEST_DROP_HEADERS.has(lower)) continue;
    if (effectiveImpersonate && lower === "user-agent") continue;
    headers[k] = v;
  }

  let reqBody: string | undefined;
  if (targetReq.multipartFields && targetReq.multipartFields.length > 0) {
    const boundary = `----PilotImportTest${randomBytes(8).toString("hex")}`;
    const parts = targetReq.multipartFields.map(
      (f) =>
        `--${boundary}\r\nContent-Disposition: form-data; name=${JSON.stringify(f.name)}\r\n\r\n${f.value}\r\n`,
    );
    reqBody = `${parts.join("")}--${boundary}--\r\n`;
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "content-type") delete headers[k];
    }
    headers["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
  } else if (targetReq.formFields && Object.keys(targetReq.formFields).length > 0) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(targetReq.formFields)) {
      params.append(k, v);
    }
    reqBody = params.toString();
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
  } else if (targetReq.body !== undefined) {
    reqBody = targetReq.body;
  }

  const secretsToRedact = collectRequestSecrets(targetReq, session.parsed.credentials);
  const gatewayLimits = ctx.configRepo.getConfig().scriptGateway;
  const startedAt = Date.now();
  try {
    const res = await performGuardedFetch(
      targetReq.url,
      {
        method: targetReq.method,
        headers,
        ...(reqBody !== undefined ? { body: reqBody } : {}),
        ...(effectiveImpersonate ? { impersonate: effectiveImpersonate } : {}),
        timeoutMs: 15_000,
      },
      {
        maxResponseBytes: MAX_TEST_RESPONSE_BYTES,
        maxTimeoutMs: Math.min(20_000, gatewayLimits.httpMaxTimeoutMs || 20_000),
        allowProxyFakeIp: gatewayLimits.allowProxyFakeIp === true,
        ...(gatewayLimits.httpProxy?.trim()
          ? { defaultProxy: gatewayLimits.httpProxy.trim() }
          : {}),
        ...(gatewayLimits.httpNoProxy?.trim() ? { noProxy: gatewayLimits.httpNoProxy.trim() } : {}),
      },
    );
    const durationMs = Date.now() - startedAt;
    const ct = (res.headers["content-type"] ?? res.headers["Content-Type"] ?? "").toLowerCase();
    const raw = res.text ?? "";
    let bodyPreview: string | undefined;
    let bodyTruncated = false;
    let suggestedKeywords: string[] = [];

    if (raw) {
      if (/^(?:image|audio|video|font)\/|application\/(?:octet-stream|pdf|zip|gzip)/.test(ct)) {
        bodyPreview = `[${ct.split(";", 1)[0] || "binary"}, ${raw.length} chars]`;
      } else {
        const trimmed = raw.trim();
        if (trimmed) {
          suggestedKeywords = extractSuggestedKeywords(trimmed, ct).map((kw) =>
            redactSecretStrings(kw, secretsToRedact),
          );
          if (ct.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
            try {
              const parsedJson = JSON.parse(trimmed);
              const redacted = redactJsonPreview(parsedJson);
              const formatted = redactSecretStrings(
                JSON.stringify(redacted, null, 2),
                secretsToRedact,
              );
              bodyTruncated = formatted.length > MAX_TEST_BODY_PREVIEW_CHARS;
              bodyPreview = bodyTruncated
                ? `${formatted.slice(0, MAX_TEST_BODY_PREVIEW_CHARS)}… (${formatted.length} chars)`
                : formatted;
            } catch {
              const safeText = redactSecretStrings(trimmed, secretsToRedact);
              bodyTruncated = safeText.length > MAX_TEST_BODY_PREVIEW_CHARS;
              bodyPreview = bodyTruncated
                ? `${safeText.slice(0, MAX_TEST_BODY_PREVIEW_CHARS)}… (${safeText.length} chars)`
                : safeText;
            }
          } else {
            const safeText = redactSecretStrings(trimmed, secretsToRedact);
            bodyTruncated = safeText.length > MAX_TEST_BODY_PREVIEW_CHARS;
            bodyPreview = bodyTruncated
              ? `${safeText.slice(0, MAX_TEST_BODY_PREVIEW_CHARS)}… (${safeText.length} chars)`
              : safeText;
          }
        }
      }
    }

    recordAudit(ctx, req, {
      category: "script",
      action: "script.http_import_test",
      outcome: res.ok ? "success" : "failure",
      resourceType: "http_import",
      resourceId: importId,
      summary: `Tested imported ${targetReq.method} ${targetReq.origin}${targetReq.pathname} (HTTP ${res.status})`,
      detail: {
        requestIndex,
        method: targetReq.method,
        origin: targetReq.origin,
        pathname: targetReq.pathname,
        status: res.status,
        ok: res.ok,
        durationMs,
        ...(effectiveImpersonate ? { impersonate: effectiveImpersonate } : {}),
      },
    });

    return {
      status: res.status,
      ok: res.ok,
      durationMs,
      ...(ct ? { contentType: ct.split(";", 1)[0]?.trim() } : {}),
      ...(bodyPreview !== undefined ? { bodyPreview } : {}),
      ...(bodyTruncated ? { bodyTruncated: true } : {}),
      suggestedKeywords,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const safeError = redactSecretStrings(
      err instanceof Error ? err.message : String(err),
      secretsToRedact,
    );
    recordAudit(ctx, req, {
      category: "script",
      action: "script.http_import_test",
      outcome: "failure",
      resourceType: "http_import",
      resourceId: importId,
      summary: `Failed testing imported ${targetReq.method} ${targetReq.origin}${targetReq.pathname}`,
      detail: {
        requestIndex,
        method: targetReq.method,
        origin: targetReq.origin,
        pathname: targetReq.pathname,
        status: 0,
        ok: false,
        durationMs,
        error: safeError.slice(0, 300),
      },
    });
    return {
      status: 0,
      ok: false,
      durationMs,
      suggestedKeywords: [],
      error: safeError,
    };
  }
}
