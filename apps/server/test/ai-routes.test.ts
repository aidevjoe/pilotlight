import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeAiModelEntryId } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { exportConfigBackup, importConfigBackup } from "../src/config-backup.js";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

const buildRemoteUrl = (...segments: string[]) => ["https:", "", ...segments].join("/");
const buildFtpUrl = (...segments: string[]) => ["ftp:", "", ...segments].join("/");

describe("@pilot/server /api/ai routes", () => {
  let inst: ControlPlaneInstance | null = null;
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (inst) {
      await inst.close();
      inst = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  async function bootServer() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-ai-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    const baseUrl = ["http:", "", `${inst.address.host}:${inst.address.port}`].join("/");
    return { baseUrl, inst };
  }

  it("supports multi-model provider CRUD, API key masking/preservation/clearing, routing pruning, and audit logs", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    // Initially no providers configured
    const initRes = await fetch(`${baseUrl}/api/ai/providers`);
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      items: unknown[];
      capabilities: {
        text: boolean;
        vision: boolean;
        configuredModels: number;
        enabledModels: number;
      };
    };
    expect(initBody.items).toHaveLength(0);
    expect(initBody.capabilities).toMatchObject({
      text: false,
      vision: false,
      configuredModels: 0,
      enabledModels: 0,
    });

    // Reject duplicate model names within a single provider
    const dupRes = await fetch(`${baseUrl}/api/ai/providers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Duplicate Models",
        baseUrl: buildRemoteUrl("api.dup.test", "v1"),
        models: [
          { model: "deepseek-chat", tier: "fast" },
          { model: "deepseek-chat", tier: "strong" },
        ],
      }),
    });
    expect(dupRes.status).toBe(400);

    // Create multi-model provider
    const createRes = await fetch(`${baseUrl}/api/ai/providers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "DeepSeek Hub",
        baseUrl: buildRemoteUrl("api.deepseek.test", "v1"),
        apiKey: "sk-deepseek-secret-12345678",
        models: [
          {
            model: "deepseek-chat",
            supportsVision: false,
            tier: "fast",
            priority: 10,
          },
          {
            model: "deepseek-vl",
            supportsVision: true,
            tier: "balanced",
            priority: 20,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: {
        providerId: string;
        apiKeyMasked?: string;
        apiKey?: string;
        models: Array<{
          id: string;
          model: string;
          supportsVision: boolean;
          maxTokens?: number;
          reasoningMode?: string;
        }>;
      };
      capabilities: {
        configuredProviders: number;
        configuredModels: number;
        visionModels: number;
      };
    };
    const p1Id = created.item.providerId;
    const chatModelId = makeAiModelEntryId(p1Id, "deepseek-chat");
    const vlModelId = makeAiModelEntryId(p1Id, "deepseek-vl");
    expect(created.item.apiKeyMasked).toContain("••••••");
    expect(created.item.apiKeyMasked).not.toContain("secret-1234");
    expect(created.item.apiKey).toBeUndefined();
    expect(created.item.models.map((m) => m.id)).toEqual([chatModelId, vlModelId]);
    expect(created.capabilities).toMatchObject({
      configuredProviders: 1,
      configuredModels: 2,
      visionModels: 1,
    });

    // PUT without apiKey or models preserves existing key and models
    const keepKeyRes = await fetch(`${baseUrl}/api/ai/providers/${p1Id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "DeepSeek Renamed",
      }),
    });
    expect(keepKeyRes.status).toBe(200);
    const kept = (await keepKeyRes.json()) as {
      item: { name: string; apiKeyMasked?: string; models: Array<{ id: string }> };
    };
    expect(kept.item.name).toBe("DeepSeek Renamed");
    expect(kept.item.apiKeyMasked).toContain("••••••");
    expect(kept.item.models).toHaveLength(2);
    expect(srv.context.aiProviderRepo.getById(p1Id)?.apiKey).toBe("sk-deepseek-secret-12345678");

    // GET /api/ai/providers/:id/reveal returns plaintext API key and records audit log
    const revealRes = await fetch(`${baseUrl}/api/ai/providers/${p1Id}/reveal`);
    expect(revealRes.status).toBe(200);
    const revealBody = (await revealRes.json()) as { apiKey: string };
    expect(revealBody.apiKey).toBe("sk-deepseek-secret-12345678");

    // PUT with clearApiKey: true clears key
    const clearKeyRes = await fetch(`${baseUrl}/api/ai/providers/${p1Id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearApiKey: true }),
    });
    expect(clearKeyRes.status).toBe(200);
    const cleared = (await clearKeyRes.json()) as {
      item: { apiKeyMasked?: string };
    };
    expect(cleared.item.apiKeyMasked).toBeUndefined();
    expect(srv.context.aiProviderRepo.getById(p1Id)?.apiKey).toBe("");

    // Update routing config using model entry IDs (supports up to 200 maxCallsPerRun)
    const routingRes = await fetch(`${baseUrl}/api/ai/routing`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        defaultTextModelIds: [chatModelId, vlModelId],
        defaultVisionModelIds: [vlModelId],
        enableFallback: true,
        maxCallsPerRun: 200,
        defaultTimeoutMs: 45_000,
      }),
    });
    expect(routingRes.status).toBe(200);
    const routingBody = (await routingRes.json()) as {
      routing: {
        defaultTextModelIds: string[];
        defaultVisionModelIds: string[];
        maxCallsPerRun: number;
      };
    };
    expect(routingBody.routing.defaultTextModelIds).toEqual([chatModelId, vlModelId]);
    expect(routingBody.routing.defaultVisionModelIds).toEqual([vlModelId]);
    expect(routingBody.routing.maxCallsPerRun).toBe(200);

    // Update models: update maxTokens & reasoningMode on chat, remove deepseek-vl -> prunes vlModelId from routing
    const advRes = await fetch(`${baseUrl}/api/ai/providers/${p1Id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        models: [
          {
            model: "deepseek-chat",
            supportsVision: false,
            tier: "fast",
            priority: 10,
            maxTokens: 4096,
            reasoningMode: "thinking",
          },
        ],
      }),
    });
    expect(advRes.status).toBe(200);
    const advBody = (await advRes.json()) as {
      item: { models: Array<{ maxTokens?: number; reasoningMode?: string }> };
      routing: { defaultTextModelIds: string[]; defaultVisionModelIds: string[] };
    };
    expect(advBody.item.models).toHaveLength(1);
    expect(advBody.item.models[0]?.maxTokens).toBe(4096);
    expect(advBody.item.models[0]?.reasoningMode).toBe("thinking");
    expect(advBody.routing.defaultTextModelIds).toEqual([chatModelId]);
    expect(advBody.routing.defaultVisionModelIds).toEqual([]);

    // Record usage and verify GET /api/ai/usage
    srv.context.aiProviderRepo.recordUsage({
      providerId: p1Id,
      providerName: "DeepSeek Renamed",
      model: "deepseek-chat",
      method: "ask",
      runId: "run-route-test",
      scriptId: "acme.route-test",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      durationMs: 120,
      ok: true,
    });
    const usageRes = await fetch(`${baseUrl}/api/ai/usage`);
    expect(usageRes.status).toBe(200);
    const usageBody = (await usageRes.json()) as {
      usage: { allTime: { calls: number; totalTokens: number } };
    };
    expect(usageBody.usage.allTime.calls).toBe(1);
    expect(usageBody.usage.allTime.totalTokens).toBe(150);

    // POST /api/ai/models validates missing baseUrl
    const badModelsRes = await fetch(`${baseUrl}/api/ai/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(badModelsRes.status).toBe(400);

    // Delete provider prunes all its model IDs from routing config
    const delRes = await fetch(`${baseUrl}/api/ai/providers/${p1Id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    const afterDelRes = await fetch(`${baseUrl}/api/ai/providers`);
    expect(afterDelRes.status).toBe(200);
    const afterDelBody = (await afterDelRes.json()) as {
      routing: { defaultTextModelIds: string[]; defaultVisionModelIds: string[] };
      capabilities: { text: boolean; vision: boolean; configuredModels: number };
    };
    expect(afterDelBody.routing.defaultTextModelIds).toEqual([]);
    expect(afterDelBody.routing.defaultVisionModelIds).toEqual([]);
    expect(afterDelBody.capabilities).toMatchObject({
      text: false,
      vision: false,
      configuredModels: 0,
    });

    // Audit logs recorded AI mutations
    const auditRes = await fetch(`${baseUrl}/api/audit?category=ai&limit=20`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { items: Array<{ action: string }> };
    const actions = auditBody.items.map((a) => a.action);
    expect(actions).toContain("ai.provider_save");
    expect(actions).toContain("ai.provider_reveal");
    expect(actions).toContain("ai.routing_save");
    expect(actions).toContain("ai.provider_delete");
  });

  it("includes aiProviders (with full apiKey & models[]) & aiRouting in config backup and audits runtime AI calls", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const chatEntryId = makeAiModelEntryId("prov_backup_1", "deepseek-chat");
    const vlEntryId = makeAiModelEntryId("prov_backup_1", "deepseek-vl");
    const p1 = srv.context.aiProviderRepo.upsert({
      providerId: "prov_backup_1",
      name: "Backup DeepSeek",
      baseUrl: buildRemoteUrl("api.deepseek.test", "v1"),
      apiKey: "sk-full-backup-secret-9999",
      timeoutMs: 25_000,
      enabled: true,
      models: [
        {
          id: chatEntryId,
          model: "deepseek-chat",
          supportsVision: false,
          tier: "fast",
          reasoningMode: "no_thinking",
          maxTokens: 1024,
          priority: 10,
          enabled: true,
        },
        {
          id: vlEntryId,
          model: "deepseek-vl",
          supportsVision: true,
          tier: "balanced",
          priority: 20,
          enabled: true,
        },
      ],
    });
    srv.context.aiProviderRepo.saveRoutingConfig({
      defaultTextModelIds: [chatEntryId],
      defaultVisionModelIds: [vlEntryId],
      enableFallback: true,
      maxCallsPerRun: 42,
      defaultTimeoutMs: 25_000,
    });

    // Export preserves full apiKey, models[], and routing
    const bundle = await exportConfigBackup(srv.context);
    expect(bundle.data.aiProviders).toHaveLength(1);
    expect(bundle.data.aiProviders?.[0]?.apiKey).toBe("sk-full-backup-secret-9999");
    expect(bundle.data.aiProviders?.[0]?.models).toHaveLength(2);
    expect(bundle.data.aiProviders?.[0]?.models[0]?.reasoningMode).toBe("no_thinking");
    expect(bundle.data.aiRouting?.defaultTextModelIds).toEqual([chatEntryId]);
    expect(bundle.data.aiRouting?.defaultVisionModelIds).toEqual([vlEntryId]);
    expect(bundle.data.aiRouting?.maxCallsPerRun).toBe(42);

    // Wipe providers & routing, then restore via importConfigBackup
    srv.context.aiProviderRepo.delete(p1.providerId);
    expect(srv.context.aiProviderRepo.list()).toHaveLength(0);

    const importRes = await importConfigBackup(srv.context, bundle, { strategy: "merge" });
    expect(importRes.counts.aiProviders).toEqual({ created: 1, updated: 0, skipped: 0 });

    const restored = srv.context.aiProviderRepo.getById(p1.providerId);
    expect(restored?.apiKey).toBe("sk-full-backup-secret-9999");
    expect(restored?.models).toHaveLength(2);
    expect(restored?.models[0]?.reasoningMode).toBe("no_thinking");
    expect(restored?.models[0]?.maxTokens).toBe(1024);
    expect(srv.context.aiProviderRepo.getRoutingConfig().defaultTextModelIds).toEqual([
      chatEntryId,
    ]);
    expect(srv.context.aiProviderRepo.getRoutingConfig().defaultVisionModelIds).toEqual([
      vlEntryId,
    ]);
    expect(srv.context.aiProviderRepo.getRoutingConfig().maxCallsPerRun).toBe(42);

    // Trigger a runtime AI call (after deleting providers so it fails fast with AI_NOT_CONFIGURED)
    srv.context.aiProviderRepo.delete(p1.providerId);
    await expect(
      srv.context.aiService.ask({
        prompt: "Audit check prompt",
        scriptId: "acme.audit-demo",
        runId: "run-audit-99",
      }),
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });

    const auditRes = await fetch(`${baseUrl}/api/audit?category=ai&limit=20`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      items: Array<{ action: string; outcome: string; detail?: Record<string, unknown> }>;
    };
    const invokeEntry = auditBody.items.find((item) => item.action === "ai.ask");
    expect(invokeEntry).toBeDefined();
    expect(invokeEntry?.outcome).toBe("failure");
    expect(invokeEntry?.detail).toMatchObject({
      method: "ask",
      scriptId: "acme.audit-demo",
      runId: "run-audit-99",
      errorCode: "AI_NOT_CONFIGURED",
    });

    // Invalid baseUrl in backup bundle is rejected/skipped via assertAiBaseUrl while valid URL trailing slash is trimmed
    const badBundle = structuredClone(bundle);
    badBundle.data.aiProviders = [
      {
        providerId: "prov_bad_ftp",
        name: "Bad FTP",
        baseUrl: buildFtpUrl("evil.example.test", "v1"),
        apiKey: "sk-bad",
        timeoutMs: 10_000,
        enabled: true,
        models: [
          {
            id: makeAiModelEntryId("prov_bad_ftp", "m1"),
            model: "m1",
            supportsVision: false,
            tier: "fast",
            priority: 10,
            enabled: true,
          },
        ],
      },
      {
        providerId: "prov_valid_slash",
        name: "Valid Slash",
        baseUrl: `${buildRemoteUrl("api.valid.test", "v1")}///`,
        apiKey: "sk-good",
        timeoutMs: 10_000,
        enabled: true,
        models: [
          {
            id: makeAiModelEntryId("prov_valid_slash", "m2"),
            model: "m2",
            supportsVision: false,
            tier: "balanced",
            priority: 20,
            enabled: true,
          },
        ],
      },
    ];
    const badImportRes = await importConfigBackup(srv.context, badBundle, { strategy: "merge" });
    expect(badImportRes.counts.aiProviders).toEqual({ created: 1, updated: 0, skipped: 1 });
    expect(badImportRes.warnings.some((w) => w.includes("prov_bad_ftp"))).toBe(true);
    expect(srv.context.aiProviderRepo.getById("prov_bad_ftp")).toBeUndefined();
    expect(srv.context.aiProviderRepo.getById("prov_valid_slash")?.baseUrl).toBe(
      buildRemoteUrl("api.valid.test", "v1"),
    );

    // POST /api/ai/providers/test validates required fields without mutating stored providers
    const badDraftTestRes = await fetch(`${baseUrl}/api/ai/providers/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: buildFtpUrl("invalid.test", "v1"),
        model: "gpt-4o-mini",
      }),
    });
    expect(badDraftTestRes.status).toBe(400);

    const missingModelTestRes = await fetch(`${baseUrl}/api/ai/providers/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: buildRemoteUrl("api.valid.test", "v1") }),
    });
    expect(missingModelTestRes.status).toBe(400);
  });

  it("reveals OCR config secrets and notification channel secrets with audit logs", async () => {
    const { baseUrl } = await bootServer();

    const putCfgRes = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ocr: {
          mode: "api",
          provider: "custom",
          api: {
            url: buildRemoteUrl("ocr.example.test", "v1"),
            apiKey: "ocr-api-secret-1234",
            appCode: "ocr-appcode-5678",
            secretKey: "ocr-secretkey-9012",
          },
        },
      }),
    });
    expect(putCfgRes.status).toBe(200);

    const revealCfgRes = await fetch(`${baseUrl}/api/config/secrets/reveal`);
    expect(revealCfgRes.status).toBe(200);
    const revealCfg = (await revealCfgRes.json()) as {
      ocr: { apiKey: string; appCode: string; secretKey: string };
    };
    expect(revealCfg.ocr).toEqual({
      apiKey: "ocr-api-secret-1234",
      appCode: "ocr-appcode-5678",
      secretKey: "ocr-secretkey-9012",
    });

    const saveChRes = await fetch(`${baseUrl}/api/notifications/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelId: "ch-reveal-test",
        type: "feishu",
        name: "Feishu Reveal",
        enabled: true,
        config: {
          webhookUrl: buildRemoteUrl("open.feishu.cn", "hook"),
          appId: "cli_123",
          appSecret: "feishu-app-secret-8888",
          secret: "feishu-sign-secret-7777",
        },
      }),
    });
    expect(saveChRes.status).toBe(200);

    const revealChRes = await fetch(`${baseUrl}/api/notifications/channels/ch-reveal-test/reveal`);
    expect(revealChRes.status).toBe(200);
    const revealCh = (await revealChRes.json()) as { secrets: Record<string, string> };
    expect(revealCh.secrets).toEqual({
      appSecret: "feishu-app-secret-8888",
      secret: "feishu-sign-secret-7777",
    });

    const auditRes = await fetch(`${baseUrl}/api/audit?limit=20`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { items: Array<{ action: string }> };
    const actions = auditBody.items.map((a) => a.action);
    expect(actions).toContain("config.secrets_reveal");
    expect(actions).toContain("notification.channel_reveal");
  });
});
