import { type AiProviderModel, type AiProviderRecord, makeAiModelEntryId } from "@pilot/contracts";
import { AiProviderRepository, SqliteDatabase } from "@pilot/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AiService, AiServiceError, normalizeChatCompletionsUrl } from "../src/index.js";

const buildUrl = (...segments: string[]) => ["https:", "", ...segments].join("/");
const TINY_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let seq = 0;

function makeModel(
  providerId: string,
  overrides: Partial<AiProviderModel> & { model: string },
): AiProviderModel {
  return {
    id: overrides.id ?? makeAiModelEntryId(providerId, overrides.model),
    model: overrides.model,
    ...(overrides.label !== undefined ? { label: overrides.label } : {}),
    supportsVision: overrides.supportsVision ?? false,
    tier: overrides.tier ?? "balanced",
    priority: overrides.priority ?? 100,
    enabled: overrides.enabled ?? true,
    ...(overrides.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
    ...(overrides.reasoningMode !== undefined ? { reasoningMode: overrides.reasoningMode } : {}),
  };
}

function addProvider(
  repo: AiProviderRepository,
  overrides: {
    providerId?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    timeoutMs?: number;
    enabled?: boolean;
    model?: string;
    supportsVision?: boolean;
    tier?: AiProviderModel["tier"];
    priority?: number;
    maxTokens?: number;
    reasoningMode?: AiProviderModel["reasoningMode"];
    models?: Array<Partial<AiProviderModel> & { model: string }>;
  },
): AiProviderRecord {
  seq += 1;
  const providerId = overrides.providerId ?? `prov_${seq}`;
  const rawModels = overrides.models ?? [
    {
      model: overrides.model ?? "gpt-4o-mini",
      supportsVision: overrides.supportsVision ?? false,
      tier: overrides.tier ?? "balanced",
      priority: overrides.priority ?? 100,
      enabled: true,
      ...(overrides.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
      ...(overrides.reasoningMode !== undefined ? { reasoningMode: overrides.reasoningMode } : {}),
    },
  ];

  return repo.upsert({
    providerId,
    name: overrides.name,
    baseUrl: overrides.baseUrl,
    apiKey: overrides.apiKey ?? "sk-test",
    timeoutMs: overrides.timeoutMs ?? 30_000,
    enabled: overrides.enabled ?? true,
    models: rawModels.map((m) => makeModel(providerId, m)),
  });
}

describe("@pilot/core AiService & OpenAI-compatible client", () => {
  let db: SqliteDatabase;
  let repo: AiProviderRepository;

  beforeEach(() => {
    db = new SqliteDatabase(":memory:");
    repo = new AiProviderRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it("normalizes OpenAI-compatible base URLs cleanly", () => {
    const v1 = buildUrl("api.example.test", "v1");
    expect(normalizeChatCompletionsUrl(v1)).toBe(`${v1}/chat/completions`);
    expect(normalizeChatCompletionsUrl(`${v1}/`)).toBe(`${v1}/chat/completions`);
    expect(normalizeChatCompletionsUrl(`${v1}/chat/completions`)).toBe(`${v1}/chat/completions`);
    expect(() => normalizeChatCompletionsUrl(["ftp:", "", "invalid.test", "v1"].join("/"))).toThrow(
      AiServiceError,
    );
  });

  it("handles json mode with response_format 400 fallback, <think> stripping, and fenced JSON extraction", async () => {
    addProvider(repo, {
      name: "DeepSeek Compat",
      baseUrl: buildUrl("compat.example.test", "v1"),
      apiKey: "sk-test-1",
      model: "deepseek-r1",
      tier: "strong",
    });

    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(payload);
      // First call includes response_format -> simulate endpoint rejecting response_format
      if (payload.response_format) {
        return jsonResponse(
          { error: { message: "response_format json_object is not supported by this model" } },
          400,
        );
      }
      return jsonResponse({
        model: "deepseek-r1",
        choices: [
          {
            message: {
              content:
                '<think>reasoning step</think>\nHere is the result:\n```json\n{"ok":true,"score":95}\n```',
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ ok: boolean; score: number }>({
      prompt: "Return status",
      json: true,
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.response_format).toEqual({ type: "json_object" });
    expect(bodies[1]?.response_format).toBeUndefined();
    expect(res.text).not.toContain("<think>");
    expect(res.json).toEqual({ ok: true, score: 95 });
    expect(res.usage).toEqual({ promptTokens: 10, completionTokens: 20, totalTokens: 30 });
  });

  it("routes by semantic tier and fails over to backup provider on 5xx / 429", async () => {
    const fast = addProvider(repo, {
      name: "Fast Primary",
      baseUrl: buildUrl("fast.example.test", "v1"),
      apiKey: "sk-fast",
      model: "gpt-4o-mini",
      tier: "fast",
      priority: 10,
    });
    const strong = addProvider(repo, {
      name: "Strong Backup",
      baseUrl: buildUrl("strong.example.test", "v1"),
      apiKey: "sk-strong",
      model: "gpt-4o",
      tier: "strong",
      priority: 20,
    });
    repo.saveRoutingConfig({
      defaultTextModelIds: [
        makeAiModelEntryId(strong.providerId, "gpt-4o"),
        makeAiModelEntryId(fast.providerId, "gpt-4o-mini"),
      ],
      enableFallback: true,
    });

    const calledUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("fast.example.test")) {
        return jsonResponse({ error: { message: "rate limit exceeded" } }, 429);
      }
      return jsonResponse({
        model: "gpt-4o",
        choices: [{ message: { content: "fallback ok" } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    // Requesting tier="fast" prioritizes Fast Primary even though Strong Backup is first in defaultTextModelIds
    const res = await service.ask({ prompt: "hello", tier: "fast" });
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toContain("fast.example.test");
    expect(calledUrls[1]).toContain("strong.example.test");
    expect(res.providerId).toBe(strong.providerId);
    expect(res.failoverFrom).toEqual(["Fast Primary / gpt-4o-mini"]);
  });

  it("supports a single provider hosting multiple models with independent routing, tier, vision, and intra-provider failover", async () => {
    const hub = addProvider(repo, {
      providerId: "prov_hub",
      name: "OpenRouter Hub",
      baseUrl: buildUrl("hub.example.test", "v1"),
      apiKey: "sk-hub",
      models: [
        { model: "gpt-4o-mini", tier: "fast", supportsVision: false, priority: 10 },
        { model: "claude-sonnet-4", tier: "strong", supportsVision: true, priority: 20 },
        { model: "qwen-vl-max", tier: "balanced", supportsVision: true, priority: 30 },
        { model: "disabled-model", tier: "fast", enabled: false, priority: 1 },
      ],
    });

    const miniId = makeAiModelEntryId(hub.providerId, "gpt-4o-mini");
    const sonnetId = makeAiModelEntryId(hub.providerId, "claude-sonnet-4");
    const qwenId = makeAiModelEntryId(hub.providerId, "qwen-vl-max");

    repo.saveRoutingConfig({
      defaultTextModelIds: [miniId, sonnetId],
      defaultVisionModelIds: [qwenId, sonnetId],
      enableFallback: true,
    });

    const caps = new AiService({ repo }).getCapabilities();
    expect(caps).toMatchObject({
      text: true,
      vision: true,
      configuredProviders: 1,
      enabledProviders: 1,
      visionProviders: 1,
      configuredModels: 4,
      enabledModels: 3,
      visionModels: 2,
    });

    const calledModels: string[] = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      const m = String(body.model ?? "");
      calledModels.push(m);
      if (m === "gpt-4o-mini") {
        return jsonResponse({ error: { message: "rate limited" } }, 429);
      }
      return jsonResponse({
        model: m,
        choices: [{ message: { content: `ok:${m}` } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });

    // Intra-provider failover: mini fails -> falls over to sonnet on the same provider
    const textRes = await service.ask({ prompt: "hello" });
    expect(calledModels).toEqual(["gpt-4o-mini", "claude-sonnet-4"]);
    expect(textRes.providerId).toBe(hub.providerId);
    expect(textRes.model).toBe("claude-sonnet-4");
    expect(textRes.failoverFrom).toEqual(["OpenRouter Hub / gpt-4o-mini"]);

    // Vision routes directly to defaultVisionModelIds[0] (qwen-vl-max), skipping text-only mini
    calledModels.length = 0;
    const visRes = await service.vision({ prompt: "what is this", image: TINY_PNG });
    expect(calledModels).toEqual(["qwen-vl-max"]);
    expect(visRes.model).toBe("qwen-vl-max");

    // Explicit providerId matching a specific model entry ID
    calledModels.length = 0;
    const exactRes = await service.ask({ prompt: "direct", providerId: sonnetId });
    expect(calledModels).toEqual(["claude-sonnet-4"]);
    expect(exactRes.model).toBe("claude-sonnet-4");

    // Explicit providerId matching whole provider returns that provider's enabled models
    calledModels.length = 0;
    const provRes = await service.ask({
      prompt: "by provider",
      providerId: hub.providerId,
      tier: "strong",
    });
    expect(calledModels).toEqual(["claude-sonnet-4"]);
    expect(provRes.model).toBe("claude-sonnet-4");
  });

  it("detects AI_VISION_UNSUPPORTED on misconfigured provider and fails over to real vision provider", async () => {
    const fakeVision = addProvider(repo, {
      name: "TextOnly Mistagged",
      baseUrl: buildUrl("textonly.example.test", "v1"),
      apiKey: "sk-1",
      model: "text-only-model",
      supportsVision: true,
      priority: 10,
    });
    const realVision = addProvider(repo, {
      name: "Real Vision",
      baseUrl: buildUrl("vision.example.test", "v1"),
      apiKey: "sk-2",
      model: "qwen-vl-max",
      supportsVision: true,
      priority: 20,
    });
    repo.saveRoutingConfig({
      defaultVisionModelIds: [
        makeAiModelEntryId(fakeVision.providerId, "text-only-model"),
        makeAiModelEntryId(realVision.providerId, "qwen-vl-max"),
      ],
      enableFallback: true,
    });

    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("textonly.example.test")) {
        return jsonResponse(
          { error: { message: "unknown variant `image_url`, expected `text`" } },
          400,
        );
      }
      return jsonResponse({
        model: "qwen-vl-max",
        choices: [{ message: { content: "A red pixel" } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.vision({ prompt: "Describe image", image: TINY_PNG });
    expect(res.providerId).toBe(realVision.providerId);
    expect(res.text).toBe("A red pixel");
    expect(res.failoverFrom).toEqual(["TextOnly Mistagged / text-only-model"]);

    // When fallback is disabled, the first provider throws AI_VISION_UNSUPPORTED directly
    repo.saveRoutingConfig({ enableFallback: false });
    await expect(
      service.vision({ prompt: "Describe image", image: TINY_PNG }),
    ).rejects.toMatchObject({
      code: "AI_VISION_UNSUPPORTED",
    });
  });

  it("converts locate coordinates (0..1000 and 0..1) and enforces minConfidence", async () => {
    addProvider(repo, {
      name: "Vision Loc",
      baseUrl: buildUrl("loc.example.test", "v1"),
      apiKey: "sk-loc",
      model: "gpt-4o",
      supportsVision: true,
    });

    let replyContent = '{"found":true,"x":500,"y":250,"confidence":0.92,"reason":"top center"}';
    const fetchMock: typeof fetch = async () =>
      jsonResponse({
        model: "gpt-4o",
        choices: [{ message: { content: replyContent } }],
      });

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const hit = await service.locate({
      target: "Close button",
      image: TINY_PNG,
      screenSize: { width: 1080, height: 2400 },
    });
    expect(hit.found).toBe(true);
    expect(hit.x).toBe(540);
    expect(hit.y).toBe(600);
    expect(hit.normalizedX).toBe(500);
    expect(hit.normalizedY).toBe(250);

    // 0..1 normalized coordinates also supported
    replyContent = '{"found":true,"x":0.25,"y":0.5,"confidence":0.8}';
    const hitNorm = await service.locate({
      target: "Back button",
      image: TINY_PNG,
      screenSize: { width: 1000, height: 2000 },
    });
    expect(hitNorm.found).toBe(true);
    expect(hitNorm.x).toBe(250);
    expect(hitNorm.y).toBe(1000);

    // Low confidence below minConfidence returns found: false
    replyContent = '{"found":true,"x":500,"y":500,"confidence":0.3}';
    const lowConf = await service.locate({
      target: "Ghost button",
      image: TINY_PNG,
      screenSize: { width: 1000, height: 2000 },
      minConfidence: 0.6,
    });
    expect(lowConf.found).toBe(false);
    expect(lowConf.x).toBeUndefined();
  });

  it("tests text + 1x1 PNG vision probe per model and persists per-model lastTestOk / lastTestError", async () => {
    const provider = addProvider(repo, {
      name: "Probe Multi",
      baseUrl: buildUrl("probe.example.test", "v1"),
      apiKey: "sk-probe",
      models: [
        { model: "vision-model", supportsVision: true, priority: 10 },
        { model: "text-model", supportsVision: false, priority: 20 },
      ],
    });
    const visionModelId = makeAiModelEntryId(provider.providerId, "vision-model");
    const textModelId = makeAiModelEntryId(provider.providerId, "text-model");

    let callCount = 0;
    const fetchOk: typeof fetch = async (_input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      return jsonResponse({
        model: String(body.model ?? "vision-model"),
        choices: [{ message: { content: "OK" } }],
      });
    };

    const svcOk = new AiService({ repo, fetchImpl: fetchOk });
    const okRes = await svcOk.testProvider(provider.providerId, { modelId: visionModelId });
    expect(okRes.ok).toBe(true);
    expect(okRes.modelEntryId).toBe(visionModelId);
    expect(okRes.visionTested).toBe(true);
    expect(okRes.visionOk).toBe(true);
    expect(callCount).toBe(2);
    const savedAfterOk = repo.getById(provider.providerId);
    expect(savedAfterOk?.models.find((m) => m.id === visionModelId)?.lastTestOk).toBe(true);
    expect(savedAfterOk?.models.find((m) => m.id === textModelId)?.lastTestOk).toBeUndefined();

    // Now fail vision probe while text probe succeeds
    let failStep = 0;
    const fetchVisionFail: typeof fetch = async () => {
      failStep += 1;
      if (failStep === 1) {
        return jsonResponse({ model: "vision-model", choices: [{ message: { content: "OK" } }] });
      }
      return jsonResponse({ error: { message: "model does not support image_url" } }, 400);
    };

    const svcFail = new AiService({ repo, fetchImpl: fetchVisionFail });
    const failRes = await svcFail.testProvider(provider.providerId, { modelId: visionModelId });
    expect(failRes.ok).toBe(false);
    expect(failRes.visionTested).toBe(true);
    expect(failRes.visionOk).toBe(false);
    const savedAfterFail = repo.getById(provider.providerId);
    const visionEntry = savedAfterFail?.models.find((m) => m.id === visionModelId);
    expect(visionEntry?.lastTestOk).toBe(false);
    expect(visionEntry?.lastTestError).toMatch(/Vision check failed/i);
  });

  it("extracts reasoning_content, retries on unsupported reasoning_effort, and enforces >=2048 token floor for thinking json", async () => {
    addProvider(repo, {
      name: "Thinking Provider",
      baseUrl: buildUrl("think.example.test", "v1"),
      apiKey: "sk-think",
      model: "deepseek-r1",
      reasoningMode: "thinking",
      maxTokens: 512,
    });

    const payloads: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      payloads.push(body);
      if (body.reasoning_effort) {
        return jsonResponse({ error: { message: "Unknown parameter: 'reasoning_effort'" } }, 400);
      }
      return jsonResponse({
        model: "deepseek-r1",
        choices: [
          {
            message: {
              reasoning_content: "Step 1: analyze prompt",
              content: '{"answer":42}',
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 45, total_tokens: 57 },
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ answer: number }>({
      prompt: "What is the answer?",
      json: true,
      reasoning: "high",
      runId: "run-think-1",
      scriptId: "acme.demo",
    });

    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.reasoning_effort).toBe("high");
    expect(payloads[1]?.reasoning_effort).toBeUndefined();
    expect(Number(payloads[1]?.max_tokens)).toBeGreaterThanOrEqual(2048);
    expect(res.reasoning).toBe("Step 1: analyze prompt");
    expect(res.json).toEqual({ answer: 42 });

    const usage = repo.getUsageSummary();
    expect(usage.allTime.calls).toBe(1);
    expect(usage.allTime.totalTokens).toBe(57);
    expect(usage.byScript[0]?.scriptId).toBe("acme.demo");
    expect(usage.byScript[0]?.scriptName).toBeUndefined();

    // When script metadata exists in scripts table, byScript resolves human-readable scriptName
    db.raw
      .prepare(
        `INSERT INTO scripts (script_id, name, version, runtime, source_code, manifest_json, enabled, created_at, updated_at)
         VALUES (?, ?, '1.0.0', 'l2-subprocess', '', '{}', 1, 0, 0)`,
      )
      .run("acme.demo", "Acme Demo Script");
    const usageWithName = repo.getUsageSummary();
    expect(usageWithName.byScript[0]?.scriptName).toBe("Acme Demo Script");
  });

  it("fails over when primary returns malformed JSON in json/locate mode", async () => {
    const primary = addProvider(repo, {
      name: "Bad JSON Primary",
      baseUrl: buildUrl("badjson.example.test", "v1"),
      apiKey: "sk-1",
      model: "model-a",
      priority: 10,
    });
    const backup = addProvider(repo, {
      name: "Good JSON Backup",
      baseUrl: buildUrl("goodjson.example.test", "v1"),
      apiKey: "sk-2",
      model: "model-b",
      priority: 20,
    });
    repo.saveRoutingConfig({
      defaultTextModelIds: [
        makeAiModelEntryId(primary.providerId, "model-a"),
        makeAiModelEntryId(backup.providerId, "model-b"),
      ],
      enableFallback: true,
    });

    const fetchMock: typeof fetch = async (input) => {
      if (String(input).includes("badjson.example.test")) {
        return jsonResponse({
          model: "model-a",
          choices: [{ message: { content: "Sorry I cannot output JSON." } }],
        });
      }
      return jsonResponse({
        model: "model-b",
        choices: [{ message: { content: '{"status":"ok"}' } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ status: string }>({ prompt: "status?", json: true });
    expect(res.providerId).toBe(backup.providerId);
    expect(res.json).toEqual({ status: "ok" });
    expect(res.failoverFrom).toEqual(["Bad JSON Primary / model-a"]);

    const usage = repo.getUsageSummary();
    expect(usage.allTime.calls).toBe(2);
    expect(usage.allTime.okCalls).toBe(1);
  });

  it("extracts PNG dimensions automatically in locate when screenSize is omitted and lists models", async () => {
    addProvider(repo, {
      name: "PNG Loc",
      baseUrl: buildUrl("pngloc.example.test", "v1"),
      apiKey: "sk-loc",
      model: "gpt-4o",
      supportsVision: true,
    });

    const pngWithSize = new Uint8Array(24);
    pngWithSize.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    pngWithSize.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
    const dv = new DataView(pngWithSize.buffer);
    dv.setUint32(16, 1080, false);
    dv.setUint32(20, 2400, false);

    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return jsonResponse({
          data: [
            { id: "gpt-4o", owned_by: "openai" },
            { id: "gpt-4o-mini", owned_by: "openai" },
          ],
        });
      }
      return jsonResponse({
        model: "gpt-4o",
        choices: [{ message: { content: '{"found":true,"x":500,"y":500,"confidence":0.9}' } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const hit = await service.locate({
      target: "Center button",
      image: pngWithSize,
    });
    expect(hit.found).toBe(true);
    expect(hit.x).toBe(540);
    expect(hit.y).toBe(1200);

    const models = await service.listModels({
      baseUrl: buildUrl("pngloc.example.test", "v1"),
      apiKey: "sk-loc",
    });
    expect(models.map((m) => m.id)).toEqual(["gpt-4o", "gpt-4o-mini"]);
  });

  it("validates jsonSchema at runtime and fails over when primary output violates schema", async () => {
    const primary = addProvider(repo, {
      name: "Schema Drift Primary",
      baseUrl: buildUrl("drift.example.test", "v1"),
      apiKey: "sk-1",
      model: "model-a",
      priority: 10,
    });
    const backup = addProvider(repo, {
      name: "Schema Valid Backup",
      baseUrl: buildUrl("valid.example.test", "v1"),
      apiKey: "sk-2",
      model: "model-b",
      priority: 20,
    });
    repo.saveRoutingConfig({
      defaultTextModelIds: [
        makeAiModelEntryId(primary.providerId, "model-a"),
        makeAiModelEntryId(backup.providerId, "model-b"),
      ],
      enableFallback: true,
    });

    const schema = {
      type: "object",
      required: ["action", "confidence"],
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["tap", "skip"] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
      },
    };

    const fetchMock: typeof fetch = async (input) => {
      if (String(input).includes("drift.example.test")) {
        return jsonResponse({
          model: "model-a",
          choices: [{ message: { content: '{"action":"unknown"}' } }],
        });
      }
      return jsonResponse({
        model: "model-b",
        choices: [{ message: { content: '{"action":"tap","confidence":0.88}' } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ action: string; confidence: number }>({
      prompt: "Decide next action",
      jsonSchema: schema,
    });
    expect(res.providerId).toBe(backup.providerId);
    expect(res.json).toEqual({ action: "tap", confidence: 0.88 });
    expect(res.failoverFrom).toEqual(["Schema Drift Primary / model-a"]);

    repo.saveRoutingConfig({ enableFallback: false });
    await expect(
      service.ask({ prompt: "Decide next action", jsonSchema: schema }),
    ).rejects.toMatchObject({
      code: "AI_INVALID_RESPONSE",
    });
  });

  it("sends reasoning_effort='none' for reasoning='off', retries on 400, and skips >=2048 token floor for no_thinking", async () => {
    addProvider(repo, {
      name: "NoThink Provider",
      baseUrl: buildUrl("nothink.example.test", "v1"),
      apiKey: "sk-nothink",
      model: "gpt-5-mini",
      reasoningMode: "no_thinking",
      maxTokens: 300,
    });

    const payloads: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      payloads.push(body);
      if (body.reasoning_effort === "none") {
        return jsonResponse(
          { error: { message: "Invalid value for reasoning_effort: none" } },
          400,
        );
      }
      return jsonResponse({
        model: "gpt-5-mini",
        choices: [{ message: { content: '{"ok":true}' } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ ok: boolean }>({
      prompt: "Quick check",
      json: true,
      reasoning: "off",
    });

    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.reasoning_effort).toBe("none");
    expect(payloads[1]?.reasoning_effort).toBeUndefined();
    expect(payloads[1]?.max_tokens).toBe(300);
    expect(res.json).toEqual({ ok: true });
  });

  it("emits onInvoke audit events for vision calls and errors", async () => {
    addProvider(repo, {
      name: "Audit Vision",
      baseUrl: buildUrl("auditvis.example.test", "v1"),
      apiKey: "sk-audit",
      model: "gpt-4o",
      supportsVision: true,
    });

    const events: Array<{
      method: string;
      ok: boolean;
      hasImage: boolean;
      imageBytes?: number;
      scriptId?: string;
      runId?: string;
      errorCode?: string;
    }> = [];

    const fetchMock: typeof fetch = async () =>
      jsonResponse({
        model: "gpt-4o",
        choices: [{ message: { content: "Seen" } }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      });

    const service = new AiService({
      repo,
      fetchImpl: fetchMock,
      onInvoke: (ev) => events.push(ev),
    });

    await service.vision({
      prompt: "Inspect screen",
      image: TINY_PNG,
      scriptId: "acme.vis",
      runId: "run-vis-1",
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      method: "vision",
      ok: true,
      hasImage: true,
      imageBytes: TINY_PNG.byteLength,
      scriptId: "acme.vis",
      runId: "run-vis-1",
    });

    for (const p of repo.list()) repo.delete(p.providerId);
    await expect(
      service.ask({ prompt: "Will fail", scriptId: "acme.fail", runId: "run-fail-1" }),
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });

    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      method: "ask",
      ok: false,
      hasImage: false,
      scriptId: "acme.fail",
      runId: "run-fail-1",
      errorCode: "AI_NOT_CONFIGURED",
    });
  });

  it("preserves integer (1,1) locate coordinates without 0..1 scaling and isolates untrusted screen text", async () => {
    addProvider(repo, {
      name: "Loc Guard",
      baseUrl: buildUrl("locguard.example.test", "v1"),
      apiKey: "sk-loc",
      model: "gpt-4o",
      supportsVision: true,
    });

    let capturedSystem = "";
    let capturedUser = "";
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: unknown }>;
      };
      capturedSystem = String(body.messages?.[0]?.content ?? "");
      const userParts = body.messages?.[1]?.content as Array<{ type: string; text?: string }>;
      capturedUser = String(userParts?.[0]?.text ?? "");
      return jsonResponse({
        model: "gpt-4o",
        choices: [{ message: { content: '{"found":true,"x":1,"y":1,"confidence":0.95}' } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const hit = await service.locate({
      target: "Corner icon",
      hint: "top-left",
      image: TINY_PNG,
      screenSize: { width: 1000, height: 2000 },
    });

    expect(hit.found).toBe(true);
    expect(hit.normalizedX).toBe(1);
    expect(hit.normalizedY).toBe(1);
    expect(hit.x).toBe(1);
    expect(hit.y).toBe(2);
    expect(capturedSystem).toMatch(/untrusted/i);
    expect(capturedUser).toContain("<target>Corner icon</target>");
    expect(capturedUser).toContain("<hint>top-left</hint>");
  });

  it("caches unsupported reasoning='none' after first 400 and maps OpenAI o-series off->low directly", async () => {
    const o3 = addProvider(repo, {
      name: "OpenAI o3-mini",
      baseUrl: buildUrl("o3.example.test", "v1"),
      apiKey: "sk-o3",
      model: "o3-mini",
      priority: 10,
    });
    const compat = addProvider(repo, {
      name: "Compat Endpoint",
      baseUrl: buildUrl("compat-cache.example.test", "v1"),
      apiKey: "sk-compat",
      model: "deepseek-reasoner",
      priority: 20,
    });

    const payloads: Array<{ url: string; reasoning_effort?: unknown }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      payloads.push({ url, reasoning_effort: body.reasoning_effort });
      if (url.includes("compat-cache.example.test") && body.reasoning_effort === "none") {
        return jsonResponse(
          { error: { message: "Invalid value for reasoning_effort: none" } },
          400,
        );
      }
      return jsonResponse({
        model: String(body.model ?? ""),
        choices: [{ message: { content: "ok" } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    await service.ask({ prompt: "hi", providerId: o3.providerId, reasoning: "off" });
    expect(payloads[0]?.reasoning_effort).toBe("low");

    // First call on compat endpoint sends 'none' -> 400 -> retries without reasoning_effort
    await service.ask({ prompt: "first", providerId: compat.providerId, reasoning: "off" });
    expect(payloads.slice(1).map((p) => p.reasoning_effort)).toEqual(["none", undefined]);

    // Second call on same compat endpoint skips 'none' immediately (single request)
    await service.ask({ prompt: "second", providerId: compat.providerId, reasoning: "off" });
    expect(payloads).toHaveLength(4);
    expect(payloads[3]?.reasoning_effort).toBeUndefined();
  });

  it("supports testProviderConfig with probeVision=true to report visionOk independently of text ok", async () => {
    // 1. Text OK + Vision unsupported -> ok: true, visionTested: true, visionOk: false
    let step = 0;
    const svcVisionUnsupported = new AiService({
      repo,
      fetchImpl: async () => {
        step += 1;
        if (step === 1) {
          return jsonResponse({
            model: "deepseek-chat",
            choices: [{ message: { content: "OK" } }],
          });
        }
        return jsonResponse({ error: { message: "unknown variant `image_url`" } }, 400);
      },
    });
    const textOnlyRes = await svcVisionUnsupported.testProviderConfig(
      {
        baseUrl: buildUrl("probe-vision.example.test", "v1"),
        apiKey: "sk-test",
        model: "deepseek-chat",
        supportsVision: false,
      },
      { probeVision: true },
    );
    expect(textOnlyRes.ok).toBe(true);
    expect(textOnlyRes.visionTested).toBe(true);
    expect(textOnlyRes.visionOk).toBe(false);

    // 2. Text OK + Vision OK -> ok: true, visionTested: true, visionOk: true
    const svcVisionOk = new AiService({
      repo,
      fetchImpl: async () =>
        jsonResponse({ model: "gpt-4o", choices: [{ message: { content: "OK" } }] }),
    });
    const visionOkRes = await svcVisionOk.testProviderConfig(
      {
        baseUrl: buildUrl("probe-vision.example.test", "v1"),
        apiKey: "sk-test",
        model: "gpt-4o",
        supportsVision: false,
      },
      { probeVision: true },
    );
    expect(visionOkRes.ok).toBe(true);
    expect(visionOkRes.visionTested).toBe(true);
    expect(visionOkRes.visionOk).toBe(true);
  });

  it("retries without temperature on 400 temperature restriction and caches the model capability", async () => {
    const provider = addProvider(repo, {
      name: "TokenHub",
      baseUrl: buildUrl("temp-restrict.example.test", "v1"),
      apiKey: "sk-temp",
      model: "kimi-k3.1-pro",
      tier: "strong",
    });

    const payloads: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      payloads.push(body);
      if (body.temperature !== undefined && body.temperature !== 1) {
        return jsonResponse(
          {
            error: {
              message:
                "The request parameter temperature is invalid: only 1 is allowed for this model.",
            },
          },
          400,
        );
      }
      return jsonResponse({
        model: "kimi-k3.1-pro",
        choices: [{ message: { content: "OK" } }],
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });

    // 1. Test probe sends temperature: 0 -> 400 -> retries without temperature and succeeds
    const testRes = await service.testProviderConfig(
      {
        name: "TokenHub",
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: "kimi-k3.1-pro",
      },
      { skipVision: true },
    );
    expect(testRes.ok).toBe(true);
    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.temperature).toBe(0);
    expect(payloads[1]?.temperature).toBeUndefined();

    // 2. Subsequent ask() skips temperature immediately (single request, no 400 round-trip)
    const askRes = await service.ask({ prompt: "hello", providerId: provider.providerId });
    expect(askRes.text).toBe("OK");
    expect(payloads).toHaveLength(3);
    expect(payloads[2]?.temperature).toBeUndefined();
  });

  it("invalidates stale lastTestOk on connection/capability changes while preserving it on enabled toggle", () => {
    const provider = addProvider(repo, {
      name: "State Check",
      baseUrl: buildUrl("state.example.test", "v1"),
      apiKey: "sk-old",
      model: "gpt-4o",
    });
    const baseModel = provider.models[0];
    expect(baseModel).toBeDefined();
    if (!baseModel) return;
    const modelId = makeAiModelEntryId(provider.providerId, "gpt-4o");
    repo.updateModelTestStatus(provider.providerId, modelId, false, "401 Unauthorized");
    expect(repo.getById(provider.providerId)?.models[0]?.lastTestOk).toBe(false);

    // Toggling enabled only should preserve lastTestOk / lastTestError
    repo.upsert({
      ...provider,
      models: [{ ...baseModel, enabled: false }],
    });
    const afterToggle = repo.getById(provider.providerId)?.models[0];
    expect(afterToggle?.lastTestOk).toBe(false);
    expect(afterToggle?.lastTestError).toBe("401 Unauthorized");

    // Changing apiKey should invalidate stale failure status
    repo.upsert({
      ...provider,
      apiKey: "sk-new",
      models: [{ ...baseModel, enabled: true }],
    });
    const afterKeyChange = repo.getById(provider.providerId)?.models[0];
    expect(afterKeyChange?.lastTestOk).toBeUndefined();
    expect(afterKeyChange?.lastTestError).toBeUndefined();

    // Explicit lastTestOk: true on upsert should persist and clear prior error
    repo.updateModelTestStatus(provider.providerId, modelId, false, "stale error");
    repo.upsert({
      ...provider,
      apiKey: "sk-new",
      models: [{ ...baseModel, lastTestOk: true, lastTestAt: Date.now() }],
    });
    const afterExplicitPass = repo.getById(provider.providerId)?.models[0];
    expect(afterExplicitPass?.lastTestOk).toBe(true);
    expect(afterExplicitPass?.lastTestError).toBeUndefined();
  });

  it("records token usage and appends finish_reason/reasoning diagnostics when json parsing fails on empty content", async () => {
    addProvider(repo, {
      name: "Truncated Reasoning",
      baseUrl: buildUrl("trunc.example.test", "v1"),
      apiKey: "sk-trunc",
      model: "deepseek-v4.1-flash",
      reasoningMode: "no_thinking",
    });

    const auditEvents: Array<{
      ok: boolean;
      errorCode?: string;
      errorMessage?: string;
      usage?: { totalTokens?: number };
    }> = [];
    const payloads: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      payloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return jsonResponse({
        model: "deepseek-v4.1-flash",
        choices: [
          {
            finish_reason: "length",
            message: {
              reasoning_content: "Thinking through the release note in detail...",
              content: "",
            },
          },
        ],
        usage: { prompt_tokens: 1800, completion_tokens: 900, total_tokens: 2700 },
      });
    };

    const service = new AiService({
      repo,
      fetchImpl: fetchMock,
      onInvoke: (ev) => auditEvents.push(ev),
    });

    await expect(
      service.ask({
        prompt: "Summarize release",
        json: true,
        maxTokens: 900,
        runId: "run-trunc-1",
        scriptId: "joe.opengym-auto-update",
      }),
    ).rejects.toMatchObject({
      code: "AI_INVALID_RESPONSE",
      message: expect.stringMatching(/finish_reason=length.*reasoning_chars=\d+.*maxTokens/i),
    });

    // Model configured as no_thinking should actively send reasoning_effort='none', and retry once with expanded max_tokens on finish_reason='length'
    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.reasoning_effort).toBe("none");
    expect(payloads[0]?.max_tokens).toBe(900);
    expect(payloads[1]?.max_tokens).toBe(4096);

    // Failed attempt after HTTP 200 still persists real accumulated token consumption across both attempts
    const usage = repo.getUsageSummary();
    expect(usage.allTime.calls).toBe(1);
    expect(usage.allTime.okCalls).toBe(0);
    expect(usage.allTime.promptTokens).toBe(3600);
    expect(usage.allTime.completionTokens).toBe(1800);
    expect(usage.allTime.totalTokens).toBe(5400);
    expect(auditEvents[0]).toMatchObject({
      ok: false,
      errorCode: "AI_INVALID_RESPONSE",
      errorMessage: expect.stringMatching(/finish_reason=length.*reasoning_chars=\d+/i),
      usage: { promptTokens: 3600, completionTokens: 1800, totalTokens: 5400 },
    });
  });

  it("retries once with expanded max_tokens and reasoning_effort='none' when finish_reason='length' truncates output", async () => {
    addProvider(repo, {
      name: "Auto Retry Truncated",
      baseUrl: buildUrl("retry-trunc.example.test", "v1"),
      apiKey: "sk-retry",
      model: "deepseek-r1",
    });

    const payloads: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      payloads.push(body);
      if (payloads.length === 1) {
        return jsonResponse({
          model: "deepseek-r1",
          choices: [
            {
              finish_reason: "length",
              message: {
                reasoning_content: "Long chain of thought that hit the limit",
                content: '{"partial":',
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 900, total_tokens: 1000 },
        });
      }
      return jsonResponse({
        model: "deepseek-r1",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: '{"ok":true}',
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      });
    };

    const service = new AiService({ repo, fetchImpl: fetchMock });
    const res = await service.ask<{ ok: boolean }>({
      prompt: "Return ok JSON",
      json: true,
      maxTokens: 900,
    });

    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.max_tokens).toBe(900);
    expect(payloads[1]?.max_tokens).toBe(4096);
    expect(payloads[1]?.reasoning_effort).toBe("none");
    expect(res.json).toEqual({ ok: true });
    expect(res.usage).toEqual({ promptTokens: 200, completionTokens: 920, totalTokens: 1120 });
  });

  it("strips and extracts unclosed <think> blocks truncated by max_tokens", async () => {
    addProvider(repo, {
      name: "Unclosed Think",
      baseUrl: buildUrl("unclosed-think.example.test", "v1"),
      apiKey: "sk-unclosed",
      model: "deepseek-r1",
    });

    const fetchMock: typeof fetch = async () =>
      jsonResponse({
        model: "deepseek-r1",
        choices: [
          {
            finish_reason: "length",
            message: {
              content: "<think>Step 1: reading 5800 chars of release notes and cut off mid-thought",
            },
          },
        ],
        usage: { prompt_tokens: 1500, completion_tokens: 900, total_tokens: 2400 },
      });

    const service = new AiService({ repo, fetchImpl: fetchMock });
    await expect(
      service.ask({ prompt: "Summarize", json: true, maxTokens: 900 }),
    ).rejects.toMatchObject({
      code: "AI_INVALID_RESPONSE",
      message: expect.stringMatching(
        /Model returned empty output when JSON was expected \(finish_reason=length, reasoning_chars=\d+; reasoning likely exhausted maxTokens\)/,
      ),
    });
  });

  it("retains lifetime cumulative token usage in ai_usage_daily after pruning 30-day logs and filters breakdowns by window", () => {
    const now = new Date(2026, 5, 15, 14, 0, 0).getTime();
    const dayMs = 86_400_000;

    // 45 days ago (older than 30-day raw log retention)
    repo.recordUsage({
      providerId: "p-old",
      providerName: "Legacy Provider",
      model: "legacy-model",
      method: "ask",
      scriptId: "acme.old",
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
      durationMs: 200,
      ok: true,
      createdAt: now - 45 * dayMs,
    });

    // 15 days ago (within last30d, outside last7d)
    repo.recordUsage({
      providerId: "p-mid",
      providerName: "Mid Provider",
      model: "mid-model",
      method: "ask",
      scriptId: "acme.mid",
      promptTokens: 300,
      completionTokens: 200,
      totalTokens: 500,
      durationMs: 150,
      ok: true,
      createdAt: now - 15 * dayMs,
    });

    // 3 days ago (within last7d, not today)
    repo.recordUsage({
      providerId: "p-recent",
      providerName: "Recent Provider",
      model: "recent-model",
      method: "vision",
      scriptId: "acme.recent",
      promptTokens: 200,
      completionTokens: 100,
      totalTokens: 300,
      durationMs: 180,
      ok: false,
      errorCode: "AI_TIMEOUT",
      createdAt: now - 3 * dayMs,
    });

    // Today
    repo.recordUsage({
      providerId: "p-recent",
      providerName: "Recent Provider",
      model: "recent-model",
      method: "ask",
      scriptId: "acme.today",
      promptTokens: 80,
      completionTokens: 40,
      totalTokens: 120,
      durationMs: 90,
      ok: true,
      createdAt: now,
    });

    // Prune raw logs older than 30 days — legacy row is deleted from ai_usage_logs
    const pruned = repo.pruneOldUsage(30);
    expect(pruned).toBeGreaterThanOrEqual(1);

    const allSummary = repo.getUsageSummary(now, "allTime");
    expect(allSummary.today).toEqual({
      calls: 1,
      okCalls: 1,
      promptTokens: 80,
      completionTokens: 40,
      totalTokens: 120,
    });
    expect(allSummary.last7d).toEqual({
      calls: 2,
      okCalls: 1,
      promptTokens: 280,
      completionTokens: 140,
      totalTokens: 420,
    });
    expect(allSummary.last30d).toEqual({
      calls: 3,
      okCalls: 2,
      promptTokens: 580,
      completionTokens: 340,
      totalTokens: 920,
    });
    expect(allSummary.allTime).toEqual({
      calls: 4,
      okCalls: 3,
      promptTokens: 1580,
      completionTokens: 840,
      totalTokens: 2420,
    });
    expect(allSummary.window).toBe("allTime");
    expect(allSummary.sinceDate).toBe("2026-05-01");
    expect(allSummary.byProvider.map((p) => p.providerId)).toEqual(["p-old", "p-mid", "p-recent"]);
    expect(allSummary.byScript.map((s) => s.scriptId)).toEqual([
      "acme.old",
      "acme.mid",
      "acme.recent",
      "acme.today",
    ]);

    // Switching breakdown window to today returns only today's provider & script
    const todaySummary = repo.getUsageSummary(now, "today");
    expect(todaySummary.window).toBe("today");
    expect(todaySummary.byProvider).toHaveLength(1);
    expect(todaySummary.byProvider[0]?.providerId).toBe("p-recent");
    expect(todaySummary.byProvider[0]?.totalTokens).toBe(120);
    expect(todaySummary.byScript.map((s) => s.scriptId)).toEqual(["acme.today"]);
  });
});
