import { compareSemver, isPlainObject, isValidSemver, STRICT_SEMVER_RE } from "@pilot/contracts";
import {
  ALL_SCRIPT_PERMISSIONS,
  type ScriptEntryDescriptor,
  type ScriptManifest,
  type ScriptParamPropertySchema,
  type ScriptParamsSchema,
  type ScriptPermission,
  type ScriptPlatform,
  type ScriptTargetApp,
  type ScriptTaskKindOption,
  type ScriptTriggerMode,
} from "@pilot/script-sdk";

const VALID_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const VALID_SEMVER_RE = STRICT_SEMVER_RE;
const VALID_VERSION_RE = VALID_SEMVER_RE;

export interface PilotCompatibilityResult {
  compatible: boolean;
  requiredPilotVersion?: string;
  currentPilotVersion?: string;
}

/**
 * 校验脚本声明的最低主程序版本 `minPilotVersion` 与当前运行宿主版本的兼容性。
 * 当任一方为空或非标准 SemVer（如开发态占位）时返回兼容，避免误拦。
 */
export function checkMinPilotVersion(
  minPilotVersion: string | undefined,
  currentPilotVersion: string | undefined,
): PilotCompatibilityResult {
  const required = typeof minPilotVersion === "string" ? minPilotVersion.trim() : "";
  const current = typeof currentPilotVersion === "string" ? currentPilotVersion.trim() : "";
  if (!required || !isValidSemver(required, { allowLeadingV: true })) {
    return {
      compatible: true,
      ...(current ? { currentPilotVersion: current } : {}),
    };
  }
  if (!current || !isValidSemver(current, { allowLeadingV: true })) {
    return {
      compatible: true,
      requiredPilotVersion: required,
      ...(current ? { currentPilotVersion: current } : {}),
    };
  }
  return {
    compatible: compareSemver(current, required) >= 0,
    requiredPilotVersion: required,
    currentPilotVersion: current,
  };
}
const VALID_ENTRY_EXT_RE = /\.(?:ts|mts|js|mjs)$/i;
const VALID_EXPORT_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const VALID_TRIGGER_MODES = new Set<ScriptTriggerMode>(["standard", "cooldown"]);
const VALID_PLATFORMS = new Set<ScriptPlatform>(["android", "ios", "headless"]);
const VALID_PARAM_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
const PERMISSION_SET = new Set<string>(ALL_SCRIPT_PERMISSIONS);

export class ManifestValidationError extends Error {
  readonly field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.name = "ManifestValidationError";
    this.field = field;
  }
}

function assertNonEmptyString(obj: Record<string, unknown>, field: string, maxLen = 256): string {
  const val = obj[field];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new ManifestValidationError(`manifest.${field} must be a non-empty string`, field);
  }
  if (val.length > maxLen) {
    throw new ManifestValidationError(`manifest.${field} exceeds max length ${maxLen}`, field);
  }
  return val.trim();
}

function assertOptionalString(
  obj: Record<string, unknown>,
  field: string,
  maxLen = 512,
): string | undefined {
  const val = obj[field];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "string") {
    throw new ManifestValidationError(`manifest.${field} must be a string`, field);
  }
  if (val.length > maxLen) {
    throw new ManifestValidationError(`manifest.${field} exceeds max length ${maxLen}`, field);
  }
  return val;
}

function assertOptionalHttpUrl(obj: Record<string, unknown>, field: string): string | undefined {
  const raw = assertOptionalString(obj, field, 512);
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ManifestValidationError(`manifest.${field} must be a valid http/https URL`, field);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ManifestValidationError(`manifest.${field} must use http or https protocol`, field);
  }
  return parsed.toString();
}

function validateEntryPath(entry: string): string {
  const normalized = entry.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("\0") || /^[A-Za-z]:/.test(normalized)) {
    throw new ManifestValidationError("manifest.entry must be a relative path", "entry");
  }
  const segments = normalized.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new ManifestValidationError(
      "manifest.entry must not contain empty, '.' or '..' segments",
      "entry",
    );
  }
  if (!VALID_ENTRY_EXT_RE.test(normalized)) {
    throw new ManifestValidationError(
      "manifest.entry must end with .ts, .mts, .js, or .mjs",
      "entry",
    );
  }
  return normalized;
}

function validateParamProperty(name: string, raw: unknown): ScriptParamPropertySchema {
  if (!isPlainObject(raw)) {
    throw new ManifestValidationError(
      `manifest.params.properties.${name} must be an object`,
      "params",
    );
  }
  if (typeof raw.type !== "string" || !VALID_PARAM_TYPES.has(raw.type)) {
    throw new ManifestValidationError(
      `manifest.params.properties.${name}.type is invalid`,
      "params",
    );
  }
  const prop: ScriptParamPropertySchema = {
    type: raw.type as ScriptParamPropertySchema["type"],
  };
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string") {
      throw new ManifestValidationError(`params.${name}.title must be string`, "params");
    }
    prop.title = raw.title;
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") {
      throw new ManifestValidationError(`params.${name}.description must be string`, "params");
    }
    prop.description = raw.description;
  }
  if (raw.placeholder !== undefined) {
    if (typeof raw.placeholder !== "string") {
      throw new ManifestValidationError(`params.${name}.placeholder must be string`, "params");
    }
    if (raw.placeholder.length > 256) {
      throw new ManifestValidationError(
        `params.${name}.placeholder exceeds max length 256`,
        "params",
      );
    }
    prop.placeholder = raw.placeholder;
  }
  if (raw.default !== undefined) {
    prop.default = raw.default;
  }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum)) {
      throw new ManifestValidationError(`params.${name}.enum must be array`, "params");
    }
    prop.enum = raw.enum;
  }
  if (raw.minimum !== undefined) {
    if (typeof raw.minimum !== "number") {
      throw new ManifestValidationError(`params.${name}.minimum must be number`, "params");
    }
    prop.minimum = raw.minimum;
  }
  if (raw.maximum !== undefined) {
    if (typeof raw.maximum !== "number") {
      throw new ManifestValidationError(`params.${name}.maximum must be number`, "params");
    }
    prop.maximum = raw.maximum;
  }
  if (raw.minLength !== undefined) {
    if (typeof raw.minLength !== "number") {
      throw new ManifestValidationError(`params.${name}.minLength must be number`, "params");
    }
    prop.minLength = raw.minLength;
  }
  if (raw.maxLength !== undefined) {
    if (typeof raw.maxLength !== "number") {
      throw new ManifestValidationError(`params.${name}.maxLength must be number`, "params");
    }
    prop.maxLength = raw.maxLength;
  }
  return prop;
}

function validateParamsSchema(raw: unknown): ScriptParamsSchema | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw) || raw.type !== "object" || !isPlainObject(raw.properties)) {
    throw new ManifestValidationError(
      "manifest.params must be a JSON Schema object with type='object' and properties",
      "params",
    );
  }
  const properties: Record<string, ScriptParamPropertySchema> = {};
  for (const [key, val] of Object.entries(raw.properties)) {
    properties[key] = validateParamProperty(key, val);
  }
  let required: string[] | undefined;
  if (raw.required !== undefined) {
    if (!Array.isArray(raw.required) || raw.required.some((r) => typeof r !== "string")) {
      throw new ManifestValidationError("manifest.params.required must be string[]", "params");
    }
    required = [...raw.required];
  }
  return {
    type: "object",
    properties,
    required,
    additionalProperties:
      typeof raw.additionalProperties === "boolean" ? raw.additionalProperties : undefined,
  };
}

function validateTargetApp(raw: unknown): ScriptTargetApp | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new ManifestValidationError("manifest.targetApp must be an object", "targetApp");
  }
  const id = assertNonEmptyString(raw, "id", 64);
  if (!VALID_ID_RE.test(id)) {
    throw new ManifestValidationError(
      "manifest.targetApp.id must match ^[a-z0-9][a-z0-9._-]{1,63}$",
      "targetApp",
    );
  }
  const name = assertNonEmptyString(raw, "name", 64);
  return {
    id,
    name,
    androidPkg: assertOptionalString(raw, "androidPkg", 128),
    iosBundleId: assertOptionalString(raw, "iosBundleId", 128),
  };
}

function validateTags(raw: unknown): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new ManifestValidationError("manifest.tags must be an array of strings", "tags");
  }
  if (raw.length > 16) {
    throw new ManifestValidationError("manifest.tags must contain at most 16 items", "tags");
  }
  const tags: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string" || t.trim().length === 0 || t.trim().length > 32) {
      throw new ManifestValidationError("Each tag must be a string (1..32 chars)", "tags");
    }
    tags.push(t.trim());
  }
  return tags;
}

function validateTriggerMode(raw: unknown, field: string): ScriptTriggerMode | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string" || !VALID_TRIGGER_MODES.has(raw as ScriptTriggerMode)) {
    throw new ManifestValidationError(`${field} must be "standard" or "cooldown"`, field);
  }
  return raw as ScriptTriggerMode;
}

function validatePlatforms(raw: unknown, field: string): ScriptPlatform[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ManifestValidationError(`${field} must be a non-empty array`, field);
  }
  const seen = new Set<ScriptPlatform>();
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_PLATFORMS.has(item as ScriptPlatform)) {
      throw new ManifestValidationError(
        `${field} items must be "android", "ios", or "headless"`,
        field,
      );
    }
    seen.add(item as ScriptPlatform);
  }
  return [...seen];
}

function validateTaskKinds(raw: unknown, field: string): ScriptTaskKindOption[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new ManifestValidationError(`${field} must be an array`, field);
  }
  if (raw.length > 64) {
    throw new ManifestValidationError(`${field} supports at most 64 items`, field);
  }
  const seen = new Set<string>();
  const kinds: ScriptTaskKindOption[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ManifestValidationError(`${field} items must be objects { id, label }`, field);
    }
    const id = assertNonEmptyString(item, "id", 64);
    const label = assertNonEmptyString(item, "label", 64);
    if (seen.has(id)) {
      throw new ManifestValidationError(`Duplicate taskKind id '${id}' in ${field}`, field);
    }
    seen.add(id);
    kinds.push({ id, label });
  }
  return kinds;
}

const VALID_ACCOUNT_ENV_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

function validateAccountEnv(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ManifestValidationError(`${field} must be a string`, field);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!VALID_ACCOUNT_ENV_RE.test(trimmed)) {
    throw new ManifestValidationError(
      `${field} must be a valid env variable name (e.g. MY_COOKIE)`,
      field,
    );
  }
  return trimmed;
}

function validateAllowedEnv(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new ManifestValidationError(`${field} must be an array of env variable names`, field);
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !VALID_ACCOUNT_ENV_RE.test(item.trim())) {
      throw new ManifestValidationError(
        `${field} contains invalid env variable name: ${String(item)}`,
        field,
      );
    }
    const clean = item.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      deduped.push(clean);
    }
  }
  if (deduped.length > 50) {
    throw new ManifestValidationError(`${field} supports at most 50 env variable names`, field);
  }
  return deduped.length > 0 ? deduped : undefined;
}

export function resolveEffectiveAllowedEnv(
  manifest: Pick<ScriptManifest, "accountEnv" | "allowedEnv" | "entries">,
  entry?: Pick<ScriptEntryDescriptor, "accountEnv" | "allowedEnv">,
): string[] {
  const set = new Set<string>();
  if (manifest.accountEnv) set.add(manifest.accountEnv);
  for (const name of manifest.allowedEnv ?? []) set.add(name);
  if (entry) {
    if (entry.accountEnv) set.add(entry.accountEnv);
    for (const name of entry.allowedEnv ?? []) set.add(name);
  } else {
    for (const item of manifest.entries ?? []) {
      if (item.accountEnv) set.add(item.accountEnv);
      for (const name of item.allowedEnv ?? []) set.add(name);
    }
  }
  return Array.from(set);
}

function validateEntries(raw: unknown): ScriptEntryDescriptor[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ManifestValidationError("manifest.entries must be a non-empty array", "entries");
  }
  if (raw.length > 64) {
    throw new ManifestValidationError("manifest.entries supports at most 64 entries", "entries");
  }
  const seenIds = new Set<string>();
  const entries: ScriptEntryDescriptor[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ManifestValidationError(
        "Each entry in manifest.entries must be an object",
        "entries",
      );
    }
    const id = assertNonEmptyString(item, "id", 64);
    if (!VALID_ID_RE.test(id)) {
      throw new ManifestValidationError(
        `entries[].id '${id}' must match ^[a-z0-9][a-z0-9._-]{1,63}$`,
        "entries",
      );
    }
    if (seenIds.has(id)) {
      throw new ManifestValidationError(
        `Duplicate entry id '${id}' in manifest.entries`,
        "entries",
      );
    }
    seenIds.add(id);

    const name = assertNonEmptyString(item, "name", 100);
    const exportName = assertOptionalString(item, "exportName", 64);
    if (exportName !== undefined && !VALID_EXPORT_NAME_RE.test(exportName)) {
      throw new ManifestValidationError(
        `entries[].exportName '${exportName}' is not a valid JS identifier`,
        "entries",
      );
    }
    if (item.defaultEnabled !== undefined && typeof item.defaultEnabled !== "boolean") {
      throw new ManifestValidationError("entries[].defaultEnabled must be boolean", "entries");
    }
    if (item.defaultInQueue !== undefined && typeof item.defaultInQueue !== "boolean") {
      throw new ManifestValidationError("entries[].defaultInQueue must be boolean", "entries");
    }

    entries.push({
      id,
      name,
      exportName,
      description: assertOptionalString(item, "description", 512),
      triggerMode: validateTriggerMode(item.triggerMode, "entries[].triggerMode"),
      platforms: validatePlatforms(item.platforms, "entries[].platforms"),
      taskKinds: validateTaskKinds(item.taskKinds, "entries[].taskKinds"),
      defaultEnabled: item.defaultEnabled,
      defaultInQueue: item.defaultInQueue,
      params: validateParamsSchema(item.params),
      accountEnv: validateAccountEnv(item.accountEnv, "entries[].accountEnv"),
      allowedEnv: validateAllowedEnv(item.allowedEnv, "entries[].allowedEnv"),
    });
  }
  return entries;
}

export function resolveScriptEntry(
  manifest: ScriptManifest,
  entryId?: string,
): {
  entry?: ScriptEntryDescriptor;
  exportName?: string;
  paramsSchema?: ScriptParamsSchema;
  platforms?: ScriptPlatform[];
  taskKinds?: ScriptTaskKindOption[];
  accountEnv?: string;
  allowedEnv: string[];
} {
  if (!entryId) {
    return {
      entry: undefined,
      exportName: undefined,
      paramsSchema: manifest.params,
      platforms: manifest.platforms,
      taskKinds: manifest.taskKinds,
      accountEnv: manifest.accountEnv,
      allowedEnv: resolveEffectiveAllowedEnv(manifest),
    };
  }
  const entry = manifest.entries?.find((e) => e.id === entryId);
  if (!entry) {
    throw new ManifestValidationError(
      `Script '${manifest.id}' does not define entry '${entryId}'`,
      "entries",
    );
  }
  return {
    entry,
    exportName: entry.exportName ?? entry.id,
    paramsSchema: entry.params ?? manifest.params,
    platforms: entry.platforms ?? manifest.platforms,
    taskKinds: entry.taskKinds ?? manifest.taskKinds,
    accountEnv: entry.accountEnv ?? manifest.accountEnv,
    allowedEnv: resolveEffectiveAllowedEnv(manifest, entry),
  };
}

export function parseManifest(raw: unknown): ScriptManifest {
  if (!isPlainObject(raw)) {
    throw new ManifestValidationError("manifest.json must be a JSON object");
  }

  const id = assertNonEmptyString(raw, "id", 64);
  if (!VALID_ID_RE.test(id)) {
    throw new ManifestValidationError("manifest.id must match ^[a-z0-9][a-z0-9._-]{1,63}$", "id");
  }

  const name = assertNonEmptyString(raw, "name", 100);
  const version = assertNonEmptyString(raw, "version", 64);
  if (!VALID_VERSION_RE.test(version)) {
    throw new ManifestValidationError("manifest.version must be semver (e.g. 1.0.0)", "version");
  }

  const entry = validateEntryPath(assertNonEmptyString(raw, "entry", 200));

  if (!Array.isArray(raw.permissions)) {
    throw new ManifestValidationError("manifest.permissions must be an array", "permissions");
  }
  const seen = new Set<ScriptPermission>();
  for (const perm of raw.permissions) {
    if (typeof perm !== "string" || !PERMISSION_SET.has(perm)) {
      throw new ManifestValidationError(
        `Invalid permission '${String(perm)}' in manifest.permissions`,
        "permissions",
      );
    }
    seen.add(perm as ScriptPermission);
  }

  let timeoutMs: number | undefined;
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < 100 ||
      raw.timeoutMs > 3_600_000
    ) {
      throw new ManifestValidationError(
        "manifest.timeoutMs must be an integer between 100 and 3600000",
        "timeoutMs",
      );
    }
    timeoutMs = raw.timeoutMs;
  }

  let minPilotVersion: string | undefined;
  if (raw.minPilotVersion !== undefined) {
    if (typeof raw.minPilotVersion !== "string") {
      throw new ManifestValidationError(
        "manifest.minPilotVersion must be a semver string (e.g. 0.8.0)",
        "minPilotVersion",
      );
    }
    const trimmedMin = raw.minPilotVersion.trim();
    if (trimmedMin) {
      if (!VALID_VERSION_RE.test(trimmedMin)) {
        throw new ManifestValidationError(
          "manifest.minPilotVersion must be semver (e.g. 0.8.0)",
          "minPilotVersion",
        );
      }
      minPilotVersion = trimmedMin;
    }
  }

  if (raw.defaultInQueue !== undefined && typeof raw.defaultInQueue !== "boolean") {
    throw new ManifestValidationError("manifest.defaultInQueue must be boolean", "defaultInQueue");
  }

  const permissions = [...seen];
  const entries = validateEntries(raw.entries);
  const accountEnv = validateAccountEnv(raw.accountEnv, "manifest.accountEnv");
  const allowedEnv = validateAllowedEnv(raw.allowedEnv, "manifest.allowedEnv");
  const manifestObj: ScriptManifest = {
    id,
    name,
    version,
    entry,
    permissions,
    ...(minPilotVersion ? { minPilotVersion } : {}),
    params: validateParamsSchema(raw.params),
    author: assertOptionalString(raw, "author", 128),
    authorUrl: assertOptionalHttpUrl(raw, "authorUrl"),
    repository: assertOptionalHttpUrl(raw, "repository"),
    description: assertOptionalString(raw, "description", 1024),
    icon: assertOptionalString(raw, "icon", 256),
    timeoutMs,
    targetApp: validateTargetApp(raw.targetApp),
    tags: validateTags(raw.tags),
    triggerMode: validateTriggerMode(raw.triggerMode, "manifest.triggerMode"),
    defaultInQueue: raw.defaultInQueue,
    platforms: validatePlatforms(raw.platforms, "manifest.platforms"),
    taskKinds: validateTaskKinds(raw.taskKinds, "manifest.taskKinds"),
    entries,
    accountEnv,
    allowedEnv,
  };
  if (
    (permissions.includes("env.read") ||
      permissions.includes("env.status") ||
      permissions.includes("env.write")) &&
    resolveEffectiveAllowedEnv(manifestObj).length === 0
  ) {
    throw new ManifestValidationError(
      "Scripts requesting 'env.read', 'env.status', or 'env.write' must declare 'accountEnv' or 'allowedEnv' (least-privilege env allowlist)",
      "allowedEnv",
    );
  }
  return manifestObj;
}

function checkParamType(value: unknown, schema: ScriptParamPropertySchema, key: string): void {
  const actualType = Array.isArray(value) ? "array" : typeof value;
  if (schema.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new ManifestValidationError(`Param '${key}' must be an integer`, key);
    }
  } else if (schema.type === "object") {
    if (!isPlainObject(value)) {
      throw new ManifestValidationError(`Param '${key}' must be an object`, key);
    }
  } else if (actualType !== schema.type) {
    throw new ManifestValidationError(`Param '${key}' must be of type ${schema.type}`, key);
  }

  if (schema.enum && !schema.enum.includes(value)) {
    throw new ManifestValidationError(`Param '${key}' must be one of allowed enum values`, key);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      throw new ManifestValidationError(`Param '${key}' must be >= ${schema.minimum}`, key);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      throw new ManifestValidationError(`Param '${key}' must be <= ${schema.maximum}`, key);
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      throw new ManifestValidationError(
        `Param '${key}' length must be >= ${schema.minLength}`,
        key,
      );
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      throw new ManifestValidationError(
        `Param '${key}' length must be <= ${schema.maxLength}`,
        key,
      );
    }
  }
}

export function validateScriptParams(
  schema: ScriptParamsSchema | undefined,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  if (!schema) {
    return { ...params };
  }
  const resolved: Record<string, unknown> = { ...params };
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (resolved[key] === undefined && propSchema.default !== undefined) {
      resolved[key] = propSchema.default;
    }
    if (resolved[key] !== undefined) {
      checkParamType(resolved[key], propSchema, key);
    }
  }
  if (schema.required) {
    for (const reqKey of schema.required) {
      if (resolved[reqKey] === undefined) {
        throw new ManifestValidationError(`Missing required param '${reqKey}'`, reqKey);
      }
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(resolved)) {
      if (!(key in schema.properties)) {
        throw new ManifestValidationError(`Unknown param '${key}'`, key);
      }
    }
  }
  return resolved;
}
