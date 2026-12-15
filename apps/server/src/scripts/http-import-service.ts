import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { ValidationError } from "@pilot/contracts";
import {
  extractHttpImportCredentials,
  formatHttpImportLabel,
  type GenerateHeadlessScriptOptions,
  generateHeadlessScript,
  type HttpImportCredential,
  type HttpImportFormat,
  type HttpImportFormatInput,
  isSensitiveHttpHeader,
  type ParsedHttpImport,
  type ParsedHttpRequest,
  parseHttpImport,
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

function sanitizeRequest(req: ParsedHttpRequest): SanitizedHttpImportRequest {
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
    ...(req.responseStatus !== undefined ? { responseStatus: req.responseStatus } : {}),
    ...(req.responseMimeType ? { responseMimeType: req.responseMimeType } : {}),
    isNoise: req.isNoise,
    ...(req.noiseReason ? { noiseReason: req.noiseReason } : {}),
    warnings: req.warnings,
  };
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

  const genOpts: GenerateHeadlessScriptOptions = {
    ...(selectedIndices ? { selectedIndices } : {}),
    scriptId,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(envName ? { envName } : {}),
    ...(useAccountEnv !== undefined ? { useAccountEnv } : {}),
    ...(impersonate !== undefined ? { impersonate } : {}),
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
