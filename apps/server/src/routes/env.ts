import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type TargetKind,
  ValidationError,
} from "@pilot/contracts";
import type { EnvVarRecord, EnvVarStatus } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { parseOptionalRecovery } from "../validation/recovery.js";

const VALID_STATUSES = new Set<EnvVarStatus>(["active", "expired", "invalid"]);
const VALID_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const MAX_ENV_VALUE_LENGTH = 64 * 1024;

export function assertValidEnvName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name || !VALID_NAME_RE.test(name)) {
    throw new ValidationError(
      "Invalid env var name (must start with a letter or '_', max 128 chars, alphanumeric/._- only)",
    );
  }
  return name;
}

export function assertValidEnvValue(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ValidationError("value must be a string");
  }
  if (raw.length > MAX_ENV_VALUE_LENGTH) {
    throw new ValidationError(`value exceeds maximum length of ${MAX_ENV_VALUE_LENGTH} characters`);
  }
  return raw;
}

export function maskEnvValue(value: string): string {
  if (!value) return "";
  if (value.length <= 2) {
    return "•".repeat(12);
  }
  if (value.length <= 8) {
    return `${value.slice(0, 1)}${"•".repeat(10)}${value.slice(-1)}`;
  }
  return `${value.slice(0, 3)}${"•".repeat(6)}${value.slice(-3)}`;
}

export function toMaskedEnvItem(item: EnvVarRecord): EnvVarRecord & { masked: true } {
  return {
    ...item,
    value: maskEnvValue(item.value),
    masked: true,
  };
}

function parseOptionalStatus(raw: unknown): EnvVarStatus | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const s = String(raw);
  if (VALID_STATUSES.has(s as EnvVarStatus)) return s as EnvVarStatus;
  throw new ValidationError(`Invalid env status: ${s} (expected active, expired, or invalid)`);
}

function parseOptionalTags(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ValidationError("tags must be an array of strings");
  }
  return raw.map((t) => String(t).trim()).filter(Boolean);
}

function parseTargetKind(raw: unknown): TargetKind | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const s = String(raw);
  if (s === "device" || s === "headless") return s;
  throw new ValidationError(`Invalid targetKind: ${s} (expected "device" or "headless")`);
}

export async function routeEnvRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  // ── Management API: /api/env ───────────────────────────────────────────────

  if (method === "GET" && pathname === "/api/env") {
    const name = url.searchParams.get("name")?.trim() || undefined;
    const status = parseOptionalStatus(url.searchParams.get("status") ?? undefined);
    const enabledParam = url.searchParams.get("enabled");
    const enabled =
      enabledParam === "true" || enabledParam === "1"
        ? true
        : enabledParam === "false" || enabledParam === "0"
          ? false
          : undefined;
    const search = url.searchParams.get("search")?.trim() || undefined;
    const allBindingRefs = ctx.scriptMetaRepo.listEnvBindingRefs();
    const scriptNameMap = new Map(ctx.scriptRepo.list().map((s) => [s.scriptId, s.name]));
    const refsByEnvId = new Map<string, typeof allBindingRefs>();
    const refsByName = new Map<string, typeof allBindingRefs>();
    for (const ref of allBindingRefs) {
      if (ref.targetEnvId) {
        const list = refsByEnvId.get(ref.targetEnvId);
        if (list) list.push(ref);
        else refsByEnvId.set(ref.targetEnvId, [ref]);
      } else if (ref.targetName) {
        const list = refsByName.get(ref.targetName);
        if (list) list.push(ref);
        else refsByName.set(ref.targetName, [ref]);
      }
    }
    const items = ctx.envRepo.list({ name, status, enabled, search }).map((rec) => {
      const matched = [...(refsByEnvId.get(rec.id) ?? []), ...(refsByName.get(rec.name) ?? [])];
      const boundScripts = matched.map((ref) => ({
        scriptId: ref.scriptId,
        scriptName: scriptNameMap.get(ref.scriptId) ?? ref.scriptId,
        slotName: ref.slotName,
        mode: (ref.targetEnvId ? "id" : "name") as "id" | "name",
      }));
      return {
        ...toMaskedEnvItem(rec),
        boundScripts,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/env") {
    const body = await readJsonBody<{
      name?: string;
      value?: string;
      remark?: string;
      tags?: string[];
      enabled?: boolean;
      sortOrder?: number;
    }>(req);
    const name = assertValidEnvName(body.name);
    const value = assertValidEnvValue(body.value);
    const item = ctx.envRepo.create({
      name,
      value,
      remark: typeof body.remark === "string" ? body.remark : "",
      tags: parseOptionalTags(body.tags),
      enabled: body.enabled !== false,
      sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : undefined,
    });
    recordAudit(ctx, req, {
      category: "env",
      action: "env.create",
      resourceType: "env_var",
      resourceId: item.id,
      resourceName: item.name,
      summary: `Created env var "${item.name}"`,
      detail: { enabled: item.enabled, remark: item.remark || undefined, tags: item.tags },
    });
    sendJson(res, 201, { item: toMaskedEnvItem(item) });
    return true;
  }

  if (method === "POST" && pathname === "/api/env/batch-create") {
    const body = await readJsonBody<{
      items?: Array<{
        name?: string;
        value?: string;
        remark?: string;
        tags?: string[];
        enabled?: boolean;
      }>;
      skipDuplicate?: boolean;
    }>(req);
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new ValidationError("items (non-empty array) is required");
    }
    if (body.items.length > 200) {
      throw new ValidationError("At most 200 env items can be imported at once");
    }
    const skipDuplicate = body.skipDuplicate === true;
    const existingSet = new Set<string>();
    if (skipDuplicate) {
      for (const existing of ctx.envRepo.list()) {
        existingSet.add(`${existing.name}\0${existing.value}`);
      }
    }
    const validated = body.items.map((entry) => ({
      name: assertValidEnvName(entry.name),
      value: assertValidEnvValue(entry.value),
      remark: typeof entry.remark === "string" ? entry.remark : "",
      tags: parseOptionalTags(entry.tags),
      enabled: entry.enabled !== false,
    }));
    const createdItems = [];
    let skipped = 0;
    for (const entry of validated) {
      const dedupeKey = `${entry.name}\0${entry.value}`;
      if (skipDuplicate && existingSet.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      const created = ctx.envRepo.create(entry);
      createdItems.push(toMaskedEnvItem(created));
      if (skipDuplicate) {
        existingSet.add(dedupeKey);
      }
    }
    recordAudit(ctx, req, {
      category: "env",
      action: "env.batch_create",
      resourceType: "env_var",
      summary: `Imported ${createdItems.length} env var(s) (skipped ${skipped})`,
      detail: {
        created: createdItems.length,
        skipped,
        names: Array.from(new Set(createdItems.map((i) => i.name))).slice(0, 20),
      },
    });
    sendJson(res, 201, {
      created: createdItems.length,
      skipped,
      items: createdItems,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/env/batch-toggle") {
    const body = await readJsonBody<{ ids?: string[]; enabled?: boolean }>(req);
    if (!Array.isArray(body.ids) || typeof body.enabled !== "boolean") {
      throw new ValidationError("ids (string[]) and enabled (boolean) are required");
    }
    const ids = body.ids.map((id) => String(id));
    const updated = ctx.envRepo.batchSetEnabled(ids, body.enabled);
    recordAudit(ctx, req, {
      category: "env",
      action: "env.batch_toggle",
      resourceType: "env_var",
      summary: `${body.enabled ? "Enabled" : "Disabled"} ${updated} env var(s)`,
      detail: { enabled: body.enabled, requested: ids.length, updated },
    });
    sendJson(res, 200, { updated });
    return true;
  }

  if (method === "POST" && pathname === "/api/env/reorder") {
    const body = await readJsonBody<{ name?: string; orderedIds?: string[] }>(req);
    const name = assertValidEnvName(body.name);
    if (!Array.isArray(body.orderedIds)) {
      throw new ValidationError("orderedIds (string[]) is required");
    }
    const items = ctx.envRepo
      .reorder(
        name,
        body.orderedIds.map((id) => String(id)),
      )
      .map(toMaskedEnvItem);
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/env/reset-status") {
    const body = await readJsonBody<{ ids?: string[] }>(req);
    if (!Array.isArray(body.ids)) {
      throw new ValidationError("ids (string[]) is required");
    }
    const ids = body.ids.map((id) => String(id));
    const updated = ctx.envRepo.resetStatus(ids);
    recordAudit(ctx, req, {
      category: "env",
      action: "env.reset_status",
      resourceType: "env_var",
      summary: `Reset status for ${updated} env var(s)`,
      detail: { requested: ids.length, updated },
    });
    sendJson(res, 200, { updated });
    return true;
  }

  const revealMatch = /^\/api\/env\/([^/]+)\/reveal$/.exec(pathname);
  if (method === "GET" && revealMatch?.[1]) {
    const id = safeDecodeURIComponent(revealMatch[1], "id");
    const item = ctx.envRepo.getById(id);
    if (!item) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `Env var not found: ${id}` });
      return true;
    }
    recordAudit(ctx, req, {
      category: "env",
      action: "env.reveal",
      resourceType: "env_var",
      resourceId: item.id,
      resourceName: item.name,
      summary: `Revealed plaintext value of env var "${item.name}"`,
      detail: { remark: item.remark || undefined },
    });
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 200, { id: item.id, value: item.value });
    return true;
  }

  const itemMatch = /^\/api\/env\/([^/]+)$/.exec(pathname);
  if (itemMatch?.[1]) {
    const id = safeDecodeURIComponent(itemMatch[1], "id");
    if (method === "PATCH") {
      const body = await readJsonBody<{
        name?: string;
        value?: string;
        remark?: string;
        tags?: string[];
        enabled?: boolean;
        sortOrder?: number;
        status?: EnvVarStatus;
        statusMessage?: string;
      }>(req);
      const updated = ctx.envRepo.update(id, {
        ...(body.name !== undefined ? { name: assertValidEnvName(body.name) } : {}),
        ...(body.value !== undefined ? { value: assertValidEnvValue(body.value) } : {}),
        ...(body.remark !== undefined ? { remark: String(body.remark) } : {}),
        ...(body.tags !== undefined ? { tags: parseOptionalTags(body.tags) } : {}),
        ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: Number(body.sortOrder) } : {}),
        ...(body.status !== undefined ? { status: parseOptionalStatus(body.status) } : {}),
        ...(body.statusMessage !== undefined ? { statusMessage: String(body.statusMessage) } : {}),
      });
      if (!updated) {
        sendJson(res, 404, { error: "NOT_FOUND", message: `Env var not found: ${id}` });
        return true;
      }
      const changedFields = Object.keys(body).filter(
        (k) => (body as Record<string, unknown>)[k] !== undefined,
      );
      recordAudit(ctx, req, {
        category: "env",
        action: "env.update",
        resourceType: "env_var",
        resourceId: updated.id,
        resourceName: updated.name,
        summary: `Updated env var "${updated.name}" (${changedFields.join(", ") || "fields"})`,
        detail: { changedFields },
      });
      sendJson(res, 200, { item: toMaskedEnvItem(updated) });
      return true;
    }

    if (method === "DELETE") {
      const existing = ctx.envRepo.getById(id);
      const deleted = ctx.envRepo.delete(id);
      if (!deleted) {
        sendJson(res, 404, { error: "NOT_FOUND", message: `Env var not found: ${id}` });
        return true;
      }
      recordAudit(ctx, req, {
        category: "env",
        action: "env.delete",
        resourceType: "env_var",
        resourceId: id,
        resourceName: existing?.name,
        summary: `Deleted env var "${existing?.name ?? id}"`,
        detail: existing?.remark ? { remark: existing.remark } : undefined,
      });
      sendJson(res, 200, { deleted: true, id });
      return true;
    }
  }

  // ── OpenAPI Endpoints (Bearer Token / Session authenticated) ───────────────

  if (method === "PUT" && pathname === "/api/open/env/upsert") {
    const body = await readJsonBody<{
      id?: string;
      name?: string;
      value?: string;
      remark?: string;
      tags?: string[];
      enabled?: boolean;
    }>(req);
    const name = assertValidEnvName(body.name);
    const value = assertValidEnvValue(body.value);
    const { record, created } = ctx.envRepo.upsertByNameAndRemark({
      id: typeof body.id === "string" ? body.id : undefined,
      name,
      value,
      remark: typeof body.remark === "string" ? body.remark : "",
      tags: parseOptionalTags(body.tags),
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    });
    recordAudit(ctx, req, {
      category: "env",
      action: "env.open_upsert",
      resourceType: "env_var",
      resourceId: record.id,
      resourceName: record.name,
      summary: `${created ? "Created" : "Updated"} env var "${record.name}" via Open API`,
      detail: { created, remark: record.remark || undefined },
    });
    sendJson(res, created ? 201 : 200, { item: toMaskedEnvItem(record), created });
    return true;
  }

  if (method === "POST" && pathname === "/api/open/runs/trigger") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const scriptId = assertStringField(body.scriptId, "scriptId");
    const rawTargetId = assertOptionalStringField(body.targetId, "targetId", 128)?.trim();
    const entryId = assertOptionalStringField(body.entryId, "entryId");
    const params = assertOptionalPlainObject(body.params, "params");
    const busyPolicy =
      body.busyPolicy === "queue" || body.busyPolicy === "reject" ? body.busyPolicy : undefined;
    const targetKind =
      parseTargetKind(body.targetKind) ??
      (!rawTargetId || isHeadlessTargetId(rawTargetId) ? "headless" : "device");
    const targetId =
      targetKind === "headless"
        ? rawTargetId || DEFAULT_HEADLESS_POOL_ID
        : assertStringField(body.targetId, "targetId", 128).trim();
    const recovery = targetKind === "headless" ? parseOptionalRecovery(body.recovery) : undefined;
    const item = await ctx.runManager.startScriptRun({
      targetKind,
      targetId,
      scriptId,
      entryId,
      dryRun: Boolean(body.dryRun),
      params,
      busyPolicy,
      recovery,
    });
    sendJson(res, 202, { item });
    return true;
  }

  return false;
}
