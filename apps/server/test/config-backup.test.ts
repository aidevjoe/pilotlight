import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import {
  CONFIG_BACKUP_FORMAT,
  CONFIG_BACKUP_SCHEMA_VERSION,
  exportConfigBackup,
  exportConfigBackupZip,
  importConfigBackup,
  parseConfigBackupZip,
} from "../src/config-backup.js";
import { createControlPlaneContext } from "../src/context.js";

describe("config-backup", () => {
  const openDbs: SqliteDatabase[] = [];

  function makeCtx() {
    const db = new SqliteDatabase(":memory:");
    openDbs.push(db);
    return createControlPlaneContext({
      db,
      mode: "headless",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it("exports complete lossless workspace config including keys, tokens, and env vars", async () => {
    const ctx = makeCtx();
    ctx.configRepo.saveConfig({
      ocr: {
        api: {
          provider: "openai-vision",
          apiKey: "sk-test-ocr-key",
          secretKey: "secret-key-xyz",
        },
      },
      headless: { maxConcurrency: 8 },
    });
    ctx.deviceRepo.upsert({
      deviceId: "ios:test-phone",
      platform: "ios",
      name: "Test-iPhone",
      transportAddr: "http://swipt-token-123@192.168.1.100:8080",
      enabled: true,
    });
    ctx.notificationRepo.upsertChannel({
      channelId: "ch-bark",
      type: "bark",
      name: "Bark",
      enabled: true,
      config: {
        serverUrl: "https://api.day.app",
        deviceKey: "bark-key-123",
      },
    });
    ctx.notificationRuleRepo.upsert({
      ruleId: "rule-1",
      name: "Failure Alerts",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "warn",
      targetIds: ["ios:test-phone"],
      channelIds: ["ch-bark"],
      cooldownSeconds: 60,
    });
    ctx.marketSourceRepo.upsert({
      id: "src-official",
      name: "Official",
      kind: "http",
      location: "https://example.com/index.json",
      enabled: true,
    });
    ctx.envRepo.create({
      id: "env-1",
      name: "API_TOKEN",
      value: "secret-env-value",
      remark: "Demo token",
      tags: ["prod"],
    });
    ctx.scheduleRepo.upsertSchedule({
      id: "sched-1",
      label: "Morning Run",
      enabled: true,
      targetKind: "device",
      targetIds: ["ios:test-phone"],
      time: "09:00",
      steps: ["script:example.hello"],
      taskKinds: [],
      jitter: {
        enabled: false,
        mode: "off",
        windowStart: "09:00",
        windowEnd: "09:30",
        offsetMin: 0,
        offsetMax: 0,
        granularity: "minute",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlapPolicy: "skip",
    });

    const bundle = await exportConfigBackup(ctx);
    expect(bundle.format).toBe(CONFIG_BACKUP_FORMAT);
    expect(bundle.schemaVersion).toBe(CONFIG_BACKUP_SCHEMA_VERSION);
    expect(bundle.includesScripts).toBe(false);
    expect(bundle.data.scripts).toBeUndefined();
    expect(bundle.data.appConfig.ocr.api.apiKey).toBe("sk-test-ocr-key");
    expect(bundle.data.devices[0]?.transportAddr).toBe("http://swipt-token-123@192.168.1.100:8080");
    expect(bundle.data.notificationChannels[0]?.config.deviceKey).toBe("bark-key-123");
    expect(bundle.data.envVars).toHaveLength(1);
    expect(bundle.data.envVars[0]?.value).toBe("secret-env-value");
  });

  it("supports dryRun review, full lossless overwrite, and skip-existing strategy", async () => {
    const sourceCtx = makeCtx();
    sourceCtx.configRepo.saveConfig({
      ocr: { api: { apiKey: "source-ocr-key" } },
      headless: { maxConcurrency: 12 },
    });
    sourceCtx.deviceRepo.upsert({
      deviceId: "ios:test-phone",
      platform: "ios",
      name: "Renamed-iPhone",
      transportAddr: "http://source-swipt-token@192.168.1.100:8080",
      enabled: true,
    });
    sourceCtx.notificationRepo.upsertChannel({
      channelId: "ch-bark",
      type: "bark",
      name: "Bark Updated",
      enabled: true,
      config: { serverUrl: "https://api.day.app", deviceKey: "source-bark-key" },
    });
    sourceCtx.envRepo.create({
      id: "env-1",
      name: "API_TOKEN",
      value: "source-env-val",
    });
    const createdWebhook = sourceCtx.webhookRepo.create({
      name: "Trigger Demo",
      actionKind: "script",
      targetKind: "headless",
      scriptId: "custom.demo",
      defaultWaitSec: 30,
      responseMode: "template",
      responseTemplate: '{"ok": {{ok}}, "points": {{output.points}}}',
      paramMapping: {
        mode: "rules",
        rules: [{ target: "user", source: "body.user.name", type: "string", required: true }],
      },
    });
    const bundle = await exportConfigBackup(sourceCtx);
    expect(bundle.data.webhooks).toHaveLength(1);
    expect(bundle.data.webhooks?.[0]?.secret).toBe(createdWebhook.secret);
    expect(bundle.data.webhooks?.[0]?.defaultWaitSec).toBe(30);
    expect(bundle.data.webhooks?.[0]?.responseMode).toBe("template");
    expect(bundle.data.webhooks?.[0]?.paramMapping?.rules).toHaveLength(1);

    const targetCtx = makeCtx();
    targetCtx.deviceRepo.upsert({
      deviceId: "ios:test-phone",
      platform: "ios",
      name: "Original-iPhone",
      transportAddr: "http://local-swipt-token@192.168.1.100:8080",
      enabled: true,
    });

    // Dry-run does not mutate targetCtx
    const preview = await importConfigBackup(targetCtx, bundle, {
      dryRun: true,
      strategy: "merge",
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.counts.devices).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(preview.counts.envVars).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(targetCtx.deviceRepo.getById("ios:test-phone")?.name).toBe("Original-iPhone");

    // Skip-existing leaves existing device untouched while creating new envVar/channel
    const skipped = await importConfigBackup(targetCtx, bundle, {
      dryRun: false,
      strategy: "skip-existing",
    });
    expect(skipped.counts.devices).toEqual({ created: 0, updated: 0, skipped: 1 });
    expect(skipped.counts.envVars).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(targetCtx.deviceRepo.getById("ios:test-phone")?.name).toBe("Original-iPhone");
    expect(targetCtx.envRepo.getById("env-1")?.value).toBe("source-env-val");

    // Merge overwrites existing device & config losslessly
    const merged = await importConfigBackup(targetCtx, bundle, {
      dryRun: false,
      strategy: "merge",
    });
    expect(merged.counts.devices).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(targetCtx.configRepo.getConfig().headless?.maxConcurrency).toBe(12);
    expect(targetCtx.configRepo.getConfig().ocr.api.apiKey).toBe("source-ocr-key");
    expect(targetCtx.deviceRepo.getById("ios:test-phone")?.name).toBe("Renamed-iPhone");
    expect(targetCtx.deviceRepo.getById("ios:test-phone")?.transportAddr).toBe(
      "http://source-swipt-token@192.168.1.100:8080",
    );
    expect(targetCtx.notificationRepo.listChannels()[0]?.config.deviceKey).toBe("source-bark-key");
    const restoredWh = targetCtx.webhookRepo.getById(createdWebhook.webhookId);
    expect(restoredWh?.secret).toBe(createdWebhook.secret);
    expect(restoredWh?.defaultWaitSec).toBe(30);
    expect(restoredWh?.responseMode).toBe("template");
    expect(restoredWh?.responseTemplate).toBe('{"ok": {{ok}}, "points": {{output.points}}}');
    expect(restoredWh?.paramMapping).toEqual({
      mode: "rules",
      rules: [{ target: "user", source: "body.user.name", type: "string", required: true }],
    });
  });

  it("exports and restores installed scripts via standard ZIP archive (backup.json + scripts/*.zip)", async () => {
    const sourceCtx = makeCtx();
    const { createZipBuffer } = await import("@pilot/script-runner");
    const { syncInstalledVersionToRepos } = await import("../src/scripts/script-service.js");
    const manifest = {
      id: "custom.backup_demo",
      name: "Backup Demo",
      version: "1.0.0",
      entry: "index.ts",
      permissions: [],
      platforms: ["headless"],
    };
    const entryCode = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({ async run() { return { status: "done" }; } });
`;
    const zip = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
      { name: "index.ts", content: entryCode },
    ]);
    const installed = await sourceCtx.scriptInstaller.installZip(zip, { activate: true });
    syncInstalledVersionToRepos(sourceCtx, installed, entryCode, false);
    sourceCtx.scriptMetaRepo.setSavedParams(installed.id, { retry: 3 });

    const archiveBuf = await exportConfigBackupZip(sourceCtx);
    const { bundle, scriptZips } = await parseConfigBackupZip(archiveBuf);
    const parsedBundle = bundle as {
      includesScripts?: boolean;
      data: { scripts?: Array<{ scriptId: string; zipFile: string }> };
    };
    expect(parsedBundle.includesScripts).toBe(true);
    expect(parsedBundle.data.scripts).toHaveLength(1);
    expect(parsedBundle.data.scripts?.[0]?.zipFile).toBe("scripts/custom.backup_demo.zip");
    expect(scriptZips.has("scripts/custom.backup_demo.zip")).toBe(true);

    const targetCtx = makeCtx();
    const report = await importConfigBackup(targetCtx, bundle, {
      dryRun: false,
      strategy: "merge",
      scriptZips,
    });
    expect(report.counts.scripts).toEqual({ created: 1, updated: 0, skipped: 0 });
    const restored = targetCtx.scriptRepo.getById("custom.backup_demo");
    expect(restored?.name).toBe("Backup Demo");
    expect(restored?.enabled).toBe(false);
    expect(targetCtx.scriptMetaRepo.getSavedParams("custom.backup_demo")).toEqual({ retry: 3 });
  });

  it("clears stale webhook responseTemplate on merge overwrite and downgrades template mode without template", async () => {
    const targetCtx = makeCtx();
    const existing = targetCtx.webhookRepo.create({
      name: "Existing Template Hook",
      actionKind: "script",
      targetKind: "headless",
      scriptId: "custom.demo",
      defaultWaitSec: 15,
      responseMode: "template",
      responseTemplate: '{"old": true}',
    });

    const sourceCtx = makeCtx();
    const bundle = await exportConfigBackup(sourceCtx);
    bundle.data.webhooks = [
      {
        webhookId: existing.webhookId,
        name: "Updated Standard Hook",
        secret: existing.secret,
        actionKind: "script",
        targetKind: "headless",
        scriptId: "custom.demo",
        defaultWaitSec: 20,
        responseMode: "template",
        enabled: true,
      },
    ];

    const result = await importConfigBackup(targetCtx, bundle, {
      dryRun: false,
      strategy: "merge",
    });
    expect(result.counts.webhooks).toEqual({ created: 0, updated: 1, skipped: 0 });
    const updated = targetCtx.webhookRepo.getById(existing.webhookId);
    expect(updated?.name).toBe("Updated Standard Hook");
    expect(updated?.responseMode).toBe("standard");
    expect(updated?.responseTemplate).toBeUndefined();
  });

  it("skips invalid schedules with warnings, rejects mismatched script archive manifest.id, and rolls back atomically on transaction failure", async () => {
    const { createZipBuffer } = await import("@pilot/script-runner");
    const targetCtx = makeCtx();

    // 1. Invalid schedules (bad time / empty steps) are skipped with warnings instead of polluting DB
    const baseBundle = await exportConfigBackup(targetCtx);
    const badSchedBundle = {
      ...baseBundle,
      data: {
        ...baseBundle.data,
        schedules: [
          {
            id: "sched-bad-time",
            label: "Bad Time",
            enabled: true,
            scheduleType: "window",
            targetKind: "headless",
            targetIds: [],
            time: "29:99",
            steps: ["script:custom.demo"],
            taskKinds: [],
            jitter: {
              enabled: false,
              mode: "off",
              windowStart: "08:00",
              windowEnd: "09:00",
              offsetMin: 0,
              offsetMax: 0,
              granularity: "minute",
              deviceStagger: false,
              staggerSeconds: 0,
            },
            overlap: "skip",
          },
          {
            id: "sched-good",
            label: "Good Schedule",
            enabled: true,
            scheduleType: "interval",
            intervalMinutes: 30,
            targetKind: "headless",
            targetIds: [],
            time: "00:00",
            steps: ["script:custom.demo"],
            taskKinds: [],
            jitter: {
              enabled: false,
              mode: "off",
              windowStart: "08:00",
              windowEnd: "09:00",
              offsetMin: 0,
              offsetMax: 0,
              granularity: "minute",
              deviceStagger: false,
              staggerSeconds: 0,
            },
            overlap: "skip",
          },
        ],
      },
    };
    const schedReport = await importConfigBackup(targetCtx, badSchedBundle, {
      dryRun: false,
      strategy: "merge",
    });
    expect(schedReport.counts.schedules).toEqual({ created: 1, updated: 0, skipped: 1 });
    expect(schedReport.warnings.some((w) => w.includes("sched-bad-time"))).toBe(true);
    expect(targetCtx.scheduleRepo.getSchedule("sched-bad-time")).toBeUndefined();
    expect(targetCtx.scheduleRepo.getSchedule("sched-good")?.intervalMinutes).toBe(30);

    // 2. Script archive whose manifest.id differs from backup scriptId is rejected before any DB mutation
    const mismatchedZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.actual_id",
          name: "Actual Script",
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
          platforms: ["headless"],
        }),
      },
      { name: "index.ts", content: `export default { async run() { return { ok: true }; } };` },
    ]);
    const mismatchBundle = {
      ...baseBundle,
      includesScripts: true,
      data: {
        ...baseBundle.data,
        devices: [
          {
            deviceId: "dev-should-not-write",
            platform: "android",
            name: "Should Not Write",
            transportAddr: "192.168.1.100:5555",
            aliases: [],
            enabled: true,
          },
        ],
        scripts: [
          {
            scriptId: "custom.claimed_id",
            enabled: true,
            zipFile: "scripts/custom.claimed_id.zip",
          },
        ],
      },
    };
    await expect(
      importConfigBackup(targetCtx, mismatchBundle, {
        dryRun: false,
        strategy: "merge",
        scriptZips: new Map([["scripts/custom.claimed_id.zip", mismatchedZip]]),
      }),
    ).rejects.toThrow(/manifest\.id 'custom\.actual_id' does not match backup scriptId/);
    expect(targetCtx.deviceRepo.getById("dev-should-not-write")).toBeUndefined();

    // 3. Transaction rollback: invalid appConfig inside transaction rolls back devices, envVars, AND cleans up staged script dir
    const validZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.rollback_demo",
          name: "Rollback Demo",
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
          platforms: ["headless"],
        }),
      },
      { name: "index.ts", content: `export default { async run() { return { ok: true }; } };` },
    ]);
    const rollbackBundle = {
      ...baseBundle,
      includesScripts: true,
      data: {
        ...baseBundle.data,
        appConfig: {
          ...baseBundle.data.appConfig,
          ocr: {
            ...baseBundle.data.appConfig.ocr,
            jpegQuality: 9999,
          },
        },
        devices: [
          {
            deviceId: "dev-rolled-back",
            platform: "android",
            name: "Rolled Back",
            transportAddr: "192.168.1.100:5555",
            aliases: [],
            enabled: true,
          },
        ],
        envVars: [
          {
            id: "env-rolled-back",
            name: "SHOULD_ROLLBACK",
            value: "val",
            remark: "",
            tags: [],
            enabled: true,
            sortOrder: 0,
            status: "active",
            statusMessage: "",
          },
        ],
        scripts: [
          {
            scriptId: "custom.rollback_demo",
            enabled: true,
            zipFile: "scripts/custom.rollback_demo.zip",
          },
        ],
      },
    };
    await expect(
      importConfigBackup(targetCtx, rollbackBundle, {
        dryRun: false,
        strategy: "merge",
        scriptZips: new Map([["scripts/custom.rollback_demo.zip", validZip]]),
      }),
    ).rejects.toThrow(/ocr\.jpegQuality/);

    expect(targetCtx.deviceRepo.getById("dev-rolled-back")).toBeUndefined();
    expect(targetCtx.envRepo.getById("env-rolled-back")).toBeUndefined();
    expect(targetCtx.scriptRepo.getById("custom.rollback_demo")).toBeUndefined();
    expect(await targetCtx.scriptInstaller.getVersion("custom.rollback_demo", "1.0.0")).toBeNull();
  });
});
