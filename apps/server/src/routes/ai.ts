import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AI_REASONING_MODES,
  AI_TIERS,
  AI_USAGE_WINDOWS,
  type AiProviderModel,
  type AiReasoningMode,
  type AiTier,
  type AiUsageWindowKey,
  makeAiModelEntryId,
  toAiProviderPublicView,
  ValidationError,
} from "@pilot/contracts";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  sendJson,
} from "../http-utils.js";
import { Router } from "../router.js";

const VALID_TIERS = new Set<string>(AI_TIERS);
const VALID_REASONING_MODES = new Set<string>(AI_REASONING_MODES);
const VALID_USAGE_WINDOWS = new Set<string>(AI_USAGE_WINDOWS);
const MAX_MODELS_PER_PROVIDER = 100;

function parseUsageWindow(raw: string | null): AiUsageWindowKey {
  const clean = raw?.trim();
  if (!clean) return "allTime";
  if (!VALID_USAGE_WINDOWS.has(clean)) {
    throw new ValidationError(`Query window must be one of ${AI_USAGE_WINDOWS.join(" | ")}`);
  }
  return clean as AiUsageWindowKey;
}

/** 校验 OpenAI 兼容接口地址（允许 http/https，包含本机 Ollama/vLLM 与局域网部署）。 */
export function assertAiBaseUrl(raw: unknown): string {
  const value = assertStringField(raw, "baseUrl", 512).trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ValidationError("Field baseUrl must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError("Field baseUrl must use http:// or https:// protocol");
  }
  return value.replace(/\/+$/, "");
}

function parseIntInRange(
  raw: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new ValidationError(`Field ${field} must be an integer between ${min} and ${max}`);
  }
  return num;
}

function parseOptionalMaxTokens(raw: unknown, fallback: number | undefined): number | undefined {
  if (raw === undefined) return fallback;
  if (raw === null || raw === "") return undefined;
  return parseIntInRange(raw, "maxTokens", 64, 32768, 2048);
}

function parseTier(raw: unknown, fallback: AiTier = "balanced"): AiTier {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" || !VALID_TIERS.has(raw)) {
    throw new ValidationError(`Field tier must be one of ${AI_TIERS.join(" | ")}`);
  }
  return raw as AiTier;
}

function parseReasoningMode(raw: unknown, fallback: AiReasoningMode = "auto"): AiReasoningMode {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" || !VALID_REASONING_MODES.has(raw)) {
    throw new ValidationError(
      `Field reasoningMode must be one of ${AI_REASONING_MODES.join(" | ")}`,
    );
  }
  return raw as AiReasoningMode;
}

function parseProviderModels(providerId: string, raw: unknown): AiProviderModel[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError("Field models must be a non-empty array");
  }
  if (raw.length > MAX_MODELS_PER_PROVIDER) {
    throw new ValidationError(`Field models cannot exceed ${MAX_MODELS_PER_PROVIDER} items`);
  }
  const seenModels = new Set<string>();
  const seenIds = new Set<string>();
  const models: AiProviderModel[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError(`models[${i}] must be an object`);
    }
    const obj = item as Record<string, unknown>;
    const model = assertStringField(obj.model, `models[${i}].model`, 256).trim();
    if (seenModels.has(model)) {
      throw new ValidationError(`Duplicate model '${model}' in provider`);
    }
    seenModels.add(model);

    const rawId = assertOptionalStringField(obj.id, `models[${i}].id`, 256)?.trim();
    const id = rawId || makeAiModelEntryId(providerId, model);
    if (seenIds.has(id)) {
      throw new ValidationError(`Duplicate model id '${id}' in provider`);
    }
    seenIds.add(id);

    const label = assertOptionalStringField(obj.label, `models[${i}].label`, 128)?.trim();
    const supportsVision =
      assertOptionalBooleanField(obj.supportsVision, `models[${i}].supportsVision`) ?? false;
    const tier = parseTier(obj.tier, "balanced");
    const reasoningMode = parseReasoningMode(obj.reasoningMode, "auto");
    const priority = parseIntInRange(obj.priority, `models[${i}].priority`, 0, 1000, 100);
    const maxTokens = parseOptionalMaxTokens(obj.maxTokens, undefined);
    const enabled = assertOptionalBooleanField(obj.enabled, `models[${i}].enabled`) ?? true;
    const lastTestOk = assertOptionalBooleanField(obj.lastTestOk, `models[${i}].lastTestOk`);
    const lastTestError = assertOptionalStringField(
      obj.lastTestError,
      `models[${i}].lastTestError`,
      500,
    )?.trim();

    models.push({
      id,
      model,
      ...(label ? { label } : {}),
      supportsVision,
      tier,
      reasoningMode,
      priority,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      enabled,
      ...(lastTestOk !== undefined
        ? {
            lastTestAt: Date.now(),
            lastTestOk,
            ...(lastTestOk ? {} : lastTestError ? { lastTestError } : {}),
          }
        : {}),
    });
  }
  return models;
}

const aiRouter = new Router()
  .get("/api/ai/providers", ({ res, ctx, url }) => {
    const items = ctx.aiProviderRepo.list().map(toAiProviderPublicView);
    const routing = ctx.aiProviderRepo.getRoutingConfig();
    const capabilities = ctx.aiService.getCapabilities();
    const usageWindow = parseUsageWindow(url.searchParams.get("window"));
    const usage = ctx.aiProviderRepo.getUsageSummary(Date.now(), usageWindow);
    sendJson(res, 200, { items, routing, capabilities, usage });
  })
  .get("/api/ai/usage", ({ res, ctx, url }) => {
    const usageWindow = parseUsageWindow(url.searchParams.get("window"));
    const usage = ctx.aiProviderRepo.getUsageSummary(Date.now(), usageWindow);
    sendJson(res, 200, { usage });
  })
  .get("/api/ai/providers/:id/reveal", ({ req, res, ctx, params }) => {
    const providerId = (params.id ?? "").trim();
    if (!providerId) {
      throw new ValidationError("AI provider ID cannot be empty");
    }
    const existing = ctx.aiProviderRepo.getById(providerId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `AI provider '${providerId}' not found` });
      return;
    }
    recordAudit(ctx, req, {
      category: "ai",
      action: "ai.provider_reveal",
      resourceType: "ai_provider",
      resourceId: existing.providerId,
      resourceName: existing.name,
      summary: `Revealed API key of AI provider "${existing.name}"`,
    });
    sendJson(res, 200, { providerId: existing.providerId, apiKey: existing.apiKey });
  })
  .post("/api/ai/models", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const providerId = assertOptionalStringField(body.providerId, "providerId", 128)?.trim();
    const existing = providerId ? ctx.aiProviderRepo.getById(providerId) : undefined;
    const rawBaseUrl = body.baseUrl !== undefined ? body.baseUrl : existing?.baseUrl;
    const baseUrl = assertAiBaseUrl(rawBaseUrl);
    const incomingKey = assertOptionalStringField(body.apiKey, "apiKey", 1024)?.trim();
    const apiKey = incomingKey || existing?.apiKey || "";
    const models = await ctx.aiService.listModels({ baseUrl, apiKey });
    sendJson(res, 200, { models });
  })
  .post("/api/ai/providers", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const providerId =
      assertOptionalStringField(body.providerId, "providerId", 128)?.trim() ||
      `ai-${randomUUID().slice(0, 8)}`;
    const name = assertStringField(body.name, "name", 128).trim();
    const baseUrl = assertAiBaseUrl(body.baseUrl);
    const apiKey = assertOptionalStringField(body.apiKey, "apiKey", 1024)?.trim() ?? "";
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;
    const timeoutMs = parseIntInRange(body.timeoutMs, "timeoutMs", 3_000, 120_000, 30_000);
    const models = parseProviderModels(providerId, body.models);

    const existing = ctx.aiProviderRepo.getById(providerId);
    const saved = ctx.aiProviderRepo.upsert({
      providerId,
      name,
      baseUrl,
      apiKey: apiKey || existing?.apiKey || "",
      timeoutMs,
      enabled,
      models,
    });

    recordAudit(ctx, req, {
      category: "ai",
      action: "ai.provider_save",
      resourceType: "ai_provider",
      resourceId: saved.providerId,
      resourceName: saved.name,
      summary: `${existing ? "Updated" : "Created"} AI provider "${saved.name}" (${saved.models.length} models)`,
      detail: {
        isNew: !existing,
        enabled: saved.enabled,
        models: saved.models.map((m) => m.model),
      },
    });

    sendJson(res, existing ? 200 : 201, {
      item: toAiProviderPublicView(saved),
      routing: ctx.aiProviderRepo.getRoutingConfig(),
      capabilities: ctx.aiService.getCapabilities(),
    });
  })
  .put("/api/ai/providers/:id", async ({ req, res, ctx, params }) => {
    const providerId = (params.id ?? "").trim();
    if (!providerId) {
      throw new ValidationError("AI provider ID cannot be empty");
    }
    const existing = ctx.aiProviderRepo.getById(providerId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `AI provider '${providerId}' not found` });
      return;
    }

    const body = await readJsonBody<Record<string, unknown>>(req);
    const name =
      body.name !== undefined ? assertStringField(body.name, "name", 128).trim() : existing.name;
    const baseUrl = body.baseUrl !== undefined ? assertAiBaseUrl(body.baseUrl) : existing.baseUrl;
    const clearApiKey = assertOptionalBooleanField(body.clearApiKey, "clearApiKey") === true;
    const incomingKey = assertOptionalStringField(body.apiKey, "apiKey", 1024)?.trim();
    const apiKey = clearApiKey ? "" : incomingKey ? incomingKey : existing.apiKey;
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? existing.enabled;
    const timeoutMs = parseIntInRange(
      body.timeoutMs,
      "timeoutMs",
      3_000,
      120_000,
      existing.timeoutMs,
    );
    const models =
      body.models !== undefined ? parseProviderModels(providerId, body.models) : existing.models;

    const saved = ctx.aiProviderRepo.upsert({
      providerId,
      name,
      baseUrl,
      apiKey,
      timeoutMs,
      enabled,
      models,
    });

    recordAudit(ctx, req, {
      category: "ai",
      action: "ai.provider_save",
      resourceType: "ai_provider",
      resourceId: saved.providerId,
      resourceName: saved.name,
      summary: `Updated AI provider "${saved.name}" (${saved.models.length} models)`,
      detail: {
        isNew: false,
        enabled: saved.enabled,
        models: saved.models.map((m) => m.model),
      },
    });

    sendJson(res, 200, {
      item: toAiProviderPublicView(saved),
      routing: ctx.aiProviderRepo.getRoutingConfig(),
      capabilities: ctx.aiService.getCapabilities(),
    });
  })
  .delete("/api/ai/providers/:id", ({ req, res, ctx, params }) => {
    const providerId = (params.id ?? "").trim();
    if (!providerId) {
      throw new ValidationError("AI provider ID cannot be empty");
    }
    const existing = ctx.aiProviderRepo.getById(providerId);
    const deleted = ctx.aiProviderRepo.delete(providerId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "ai",
        action: "ai.provider_delete",
        resourceType: "ai_provider",
        resourceId: providerId,
        resourceName: existing?.name ?? providerId,
        summary: `Deleted AI provider "${existing?.name ?? providerId}"`,
        detail: { models: existing?.models.map((m) => m.model) ?? [] },
      });
    }
    sendJson(res, 200, {
      deleted,
      providerId,
      routing: ctx.aiProviderRepo.getRoutingConfig(),
      capabilities: ctx.aiService.getCapabilities(),
    });
  })
  .post("/api/ai/providers/test", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const providerId = assertOptionalStringField(body.providerId, "providerId", 128)?.trim();
    const existing = providerId ? ctx.aiProviderRepo.getById(providerId) : undefined;
    const baseUrl = assertAiBaseUrl(body.baseUrl !== undefined ? body.baseUrl : existing?.baseUrl);
    const model = assertStringField(body.model, "model", 256).trim();
    const name =
      assertOptionalStringField(body.name, "name", 128)?.trim() || existing?.name || model;
    const clearApiKey = assertOptionalBooleanField(body.clearApiKey, "clearApiKey") === true;
    const incomingKey = assertOptionalStringField(body.apiKey, "apiKey", 1024)?.trim();
    const apiKey = clearApiKey ? "" : incomingKey ? incomingKey : (existing?.apiKey ?? "");
    const supportsVision =
      assertOptionalBooleanField(body.supportsVision, "supportsVision") ?? false;
    const reasoningMode = parseReasoningMode(body.reasoningMode, "auto");
    const timeoutMs = parseIntInRange(
      body.timeoutMs,
      "timeoutMs",
      3_000,
      120_000,
      existing?.timeoutMs ?? 30_000,
    );
    const skipVision = assertOptionalBooleanField(body.skipVision, "skipVision") === true;
    const probeVision = assertOptionalBooleanField(body.probeVision, "probeVision") === true;

    const result = await ctx.aiService.testProviderConfig(
      {
        name,
        baseUrl,
        apiKey,
        model,
        supportsVision,
        reasoningMode,
        timeoutMs,
      },
      { skipVision, probeVision },
    );
    sendJson(res, 200, { result });
  })
  .post("/api/ai/providers/:id/test", async ({ req, res, ctx, params }) => {
    const providerId = (params.id ?? "").trim();
    if (!providerId) {
      throw new ValidationError("AI provider ID cannot be empty");
    }
    const existing = ctx.aiProviderRepo.getById(providerId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `AI provider '${providerId}' not found` });
      return;
    }
    const body = await readJsonBody<{ modelId?: string; skipVision?: boolean }>(req).catch(
      (): { modelId?: string; skipVision?: boolean } => ({}),
    );
    const modelId =
      typeof body.modelId === "string" && body.modelId.trim() ? body.modelId.trim() : undefined;
    const result = await ctx.aiService.testProvider(providerId, {
      modelId,
      skipVision: body.skipVision === true,
    });
    const updated = ctx.aiProviderRepo.getById(providerId);
    recordAudit(ctx, req, {
      category: "ai",
      action: "ai.provider_test",
      resourceType: "ai_provider",
      resourceId: providerId,
      resourceName: existing.name,
      summary: `Tested AI model "${result.model}" on "${existing.name}" (${result.ok ? "ok" : "failed"}, ${result.latencyMs}ms)`,
      detail: {
        ok: result.ok,
        model: result.model,
        ...(result.modelEntryId ? { modelEntryId: result.modelEntryId } : {}),
        latencyMs: result.latencyMs,
        visionTested: result.visionTested,
        visionOk: result.visionOk,
        ...(result.error ? { error: result.error } : {}),
      },
    });
    sendJson(res, 200, {
      result,
      ...(updated ? { item: toAiProviderPublicView(updated) } : {}),
    });
  })
  .put("/api/ai/routing", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const current = ctx.aiProviderRepo.getRoutingConfig();
    const defaultTextModelIds =
      assertOptionalStringArray(body.defaultTextModelIds, "defaultTextModelIds", 100) ??
      current.defaultTextModelIds;
    const defaultVisionModelIds =
      assertOptionalStringArray(body.defaultVisionModelIds, "defaultVisionModelIds", 100) ??
      current.defaultVisionModelIds;
    const enableFallback =
      assertOptionalBooleanField(body.enableFallback, "enableFallback") ?? current.enableFallback;
    const maxCallsPerRun = parseIntInRange(
      body.maxCallsPerRun,
      "maxCallsPerRun",
      1,
      200,
      current.maxCallsPerRun,
    );
    const defaultTimeoutMs = parseIntInRange(
      body.defaultTimeoutMs,
      "defaultTimeoutMs",
      3_000,
      120_000,
      current.defaultTimeoutMs,
    );

    const saved = ctx.aiProviderRepo.saveRoutingConfig({
      defaultTextModelIds,
      defaultVisionModelIds,
      enableFallback,
      maxCallsPerRun,
      defaultTimeoutMs,
    });

    recordAudit(ctx, req, {
      category: "ai",
      action: "ai.routing_save",
      resourceType: "ai_routing",
      resourceId: "default",
      resourceName: "AI Routing Policy",
      summary: `Updated AI routing policy (fallback=${saved.enableFallback}, maxCallsPerRun=${saved.maxCallsPerRun})`,
      detail: { ...saved },
    });

    sendJson(res, 200, {
      routing: saved,
      capabilities: ctx.aiService.getCapabilities(),
    });
  });

export function routeAiRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return aiRouter.handle(req, res, ctx, method, url);
}
