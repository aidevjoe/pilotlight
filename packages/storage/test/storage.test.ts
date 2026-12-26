import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ValidationError } from "@pilot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthTokenRepository,
  ConfigRepository,
  CURRENT_SCHEMA_VERSION,
  DeviceRepository,
  KvRepository,
  LeaseRepository,
  MarketSourceRepository,
  NotificationRepository,
  NotificationRuleRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
  ScriptMetaRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SqliteDatabase,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pilot-storage-test-"));
  tempDirs.push(dir);
  return path.join(dir, "pilotlight.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@pilot/storage", () => {
  it("initializes schema idempotently and enforces WAL on file databases", () => {
    const dbPath = createTempDbPath();
    const db = new SqliteDatabase(dbPath);

    const runColumns = db.raw.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>;
    const names = runColumns.map((col) => col.name);
    expect(names).toContain("script_id");
    expect(names).toContain("entry_id");
    expect(names).not.toContain("batch_id");
    expect(names).not.toContain("account_json");
    expect(names).toContain("output_json");

    const versionRow = db.raw.prepare("PRAGMA user_version").get() as { user_version?: number };
    expect(versionRow.user_version).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(1);

    const tables = (
      db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string;
      }>
    ).map((row) => row.name);
    expect(tables).toContain("admin_users");
    expect(tables).toContain("auth_sessions");
    expect(tables).toContain("audit_logs");
    expect(tables).toContain("run_artifacts");

    const ruleColumns = db.raw.prepare("PRAGMA table_info(notification_rules)").all() as Array<{
      name: string;
    }>;
    const ruleNames = ruleColumns.map((col) => col.name);
    expect(ruleNames).toContain("title_template");
    expect(ruleNames).toContain("body_template");

    const webhookColumns = db.raw.prepare("PRAGMA table_info(webhooks)").all() as Array<{
      name: string;
    }>;
    const webhookNames = webhookColumns.map((col) => col.name);
    expect(webhookNames).toContain("param_mapping_json");
    expect(webhookNames).toContain("default_wait_sec");
    expect(webhookNames).toContain("response_mode");
    expect(webhookNames).toContain("response_template");

    const journalRow = db.raw.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
    expect(journalRow.journal_mode.toLowerCase()).toBe("wal");
    db.close();

    // 重复打开同一数据库文件应幂等无异常
    const reopened = new SqliteDatabase(dbPath);
    reopened.close();
  });

  it("sets owner-only permissions (0700 dir, 0600 db/wal/shm) on file databases", () => {
    if (process.platform === "win32") {
      return;
    }
    const baseDir = mkdtempSync(path.join(os.tmpdir(), "pilot-storage-perm-"));
    tempDirs.push(baseDir);
    const nestedDir = path.join(baseDir, "db-dir");
    const dbPath = path.join(nestedDir, "pilotlight.sqlite");

    const db = new SqliteDatabase(dbPath);
    expect(statSync(nestedDir).mode & 0o777).toBe(0o700);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
      if (existsSync(sidecar)) {
        expect(statSync(sidecar).mode & 0o777).toBe(0o600);
      }
    }
    db.close();

    chmodSync(dbPath, 0o644);
    expect(statSync(dbPath).mode & 0o777).toBe(0o644);

    const reopened = new SqliteDatabase(dbPath);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    reopened.close();
  });

  it("rolls back failed transactions cleanly", () => {
    const db = new SqliteDatabase(":memory:");
    const kv = new KvRepository(db);

    kv.set("ns", "k1", "initial");
    expect(() =>
      db.withTransaction(() => {
        kv.set("ns", "k1", "mutated");
        throw new Error("boom");
      }, "IMMEDIATE"),
    ).toThrow("boom");

    expect(kv.get("ns", "k1")).toBe("initial");
    db.close();
  });

  it("deletes KV entries by namespace without touching sibling namespaces", () => {
    const db = new SqliteDatabase(":memory:");
    const kv = new KvRepository(db);

    kv.set("script:acme.demo", "shared", 1);
    kv.set("script:acme.demo", "cursor", "p2");
    kv.set("script:acme.demo2", "other", "keep");
    kv.set("script:acme.demo_extra", "other", "keep-too");

    const deleted = kv.deleteByNamespace("script:acme.demo");
    expect(deleted).toBe(2);
    expect(kv.get("script:acme.demo", "shared")).toBeUndefined();
    expect(kv.get("script:acme.demo", "cursor")).toBeUndefined();
    expect(kv.get("script:acme.demo2", "other")).toBe("keep");
    expect(kv.get("script:acme.demo_extra", "other")).toBe("keep-too");
    db.close();
  });

  it("resolves stable deviceId across transport port drifts", () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new DeviceRepository(db);

    repo.upsert({
      deviceId: "android-demo-01",
      platform: "android",
      name: "Android Demo 01",
      hardwareSerial: "DEMO01XYZ",
      transportAddr: "192.168.1.100:37421",
    });

    expect(repo.resolveDeviceId("192.168.1.100:37421")).toBe("android-demo-01");
    expect(repo.resolveDeviceId("192.168.1.100:45109")).toBe("android-demo-01");

    const updated = repo.updateTransportAddr("android-demo-01", "192.168.1.100:45109");
    expect(updated?.transportAddr).toBe("192.168.1.100:45109");
    expect(updated?.aliases).toContain("192.168.1.100:37421");

    // iOS 带 token 地址与 mDNS 扫描出的无 token 地址应能准确匹配，且按 platform 隔离不与 Android 冲突
    const iosHost = "192.168.1.100";
    repo.upsert({
      deviceId: "ios:test-iphone",
      platform: "ios",
      name: "Test-iPhone",
      hardwareSerial: "ios:UDID-001",
      transportAddr: `http://secret-tok@${iosHost}:45605`,
    });
    expect(
      repo.resolveDeviceId(`http://${iosHost}:45605`, {
        platform: "ios",
        hardwareSerial: "ios:UDID-001",
      }),
    ).toBe("ios:test-iphone");
    expect(
      repo.resolveDeviceId(`http://${iosHost}:45605`, {
        platform: "ios",
      }),
    ).toBe("ios:test-iphone");
    expect(
      repo.resolveDeviceId("192.168.1.100:45109", {
        platform: "android",
      }),
    ).toBe("android-demo-01");
    db.close();
  });

  it("enforces atomic exclusive device leases with token verification and expiration", async () => {
    const db = new SqliteDatabase(":memory:");
    const leases = new LeaseRepository(db);

    const first = leases.tryAcquire({
      deviceId: "dev-1",
      ownerLabel: "queue",
      ttlMs: 5_000,
    });
    expect(first.acquired).toBe(true);
    const token = first.lease?.leaseToken ?? "";

    const second = leases.tryAcquire({
      deviceId: "dev-1",
      ownerLabel: "patrol",
      ttlMs: 5_000,
    });
    expect(second.acquired).toBe(false);
    expect(second.currentOwner?.ownerLabel).toBe("queue");

    // Re-entrant acquire with same token succeeds.
    const reentrant = leases.tryAcquire({
      deviceId: "dev-1",
      ownerLabel: "queue",
      leaseToken: token,
      ttlMs: 5_000,
    });
    expect(reentrant.acquired).toBe(true);

    // Wrong token cannot heartbeat or release.
    expect(leases.heartbeat("dev-1", "wrong-token")).toBe(false);
    expect(leases.release("dev-1", "wrong-token")).toBe(false);
    expect(leases.heartbeat("dev-1", token)).toBe(true);
    expect(leases.release("dev-1", token)).toBe(true);

    // After release, another owner can acquire immediately.
    const third = await leases.acquire({
      deviceId: "dev-1",
      ownerLabel: "patrol",
      waitTimeoutMs: 500,
    });
    expect(third.acquired).toBe(true);

    // Reap expired leases forcibly.
    expect(leases.reapExpired(Date.now() + 120_000)).toBe(1);
    expect(leases.getOwner("dev-1")).toBeUndefined();
    db.close();
  });

  it("persists config, scripts, schedules, patrols, notifications, and 3-layer run logs", () => {
    const db = new SqliteDatabase(":memory:");

    const configs = new ConfigRepository(db);
    const nextCfg = configs.saveConfig({ scrcpy: { maxFps: 30 } });
    expect(nextCfg.scrcpy.maxFps).toBe(30);
    expect(nextCfg.ocr.jpegQuality).toBe(80);

    const scripts = new ScriptRepository(db);
    scripts.upsert({
      scriptId: "demo.hello",
      name: "Demo",
      version: "1.0.0",
      runtime: "L2-subprocess",
      sourceCode: "export default async () => ({ ok: true });",
      manifest: {
        scriptId: "demo.hello",
        name: "Demo",
        version: "1.0.0",
        entry: "default",
        permissions: ["device.read"],
      },
    });
    expect(scripts.list()).toHaveLength(1);

    const schedules = new ScheduleRepository(db);
    schedules.upsertSchedule({
      id: "morning",
      label: "Morning",
      enabled: true,
      targetKind: "device",
      targetIds: [],
      jitter: {
        enabled: true,
        mode: "window",
        windows: [{ start: "08:00", end: "08:15" }],
        offsetMin: -600,
        offsetMax: 600,
        granularity: "second",
        deviceStagger: true,
        staggerSeconds: 30,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 300,
      taskTimeoutSeconds: 0,
      retryLimit: 0,
      retryDelaySeconds: 30,
      steps: ["script:demo.sample-script:daily"],
    });
    schedules.saveState({
      scheduleId: "morning",
      targetKind: "device",
      targetId: "dev-1",
      nextFireAt: 1000,
      history: [],
    });
    expect(schedules.listDueStates(2000)).toHaveLength(1);

    const patrols = new PatrolRepository(db);
    patrols.saveEntry({
      targetKind: "device",
      targetId: "dev-1",
      activityId: "script:demo.sample-script:patrol",
      state: "waiting",
      reason: "countdown",
      nextRunAt: 5000,
      failStreak: 0,
      dayKey: "2026-12-02",
    });
    expect(patrols.listByTarget("dev-1")).toHaveLength(1);

    const runs = new RunRepository(db);
    runs.createRun({
      runId: "20261202-abcd1234",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "queue",
      label: "Routine queue",
    });
    runs.saveScreenFrame("20261202-abcd1234", {
      frameSeq: 1,
      capturedAt: 99,
      packageName: "com.demo",
      source: "ocr",
      screenSize: "1080x2400",
      nodeCount: 1,
      nodes: [{ text: "Enter", source: "ocr", bounds: [0, 0, 10, 10] }],
    });
    runs.appendEvent({
      ts: 100,
      runId: "20261202-abcd1234",
      targetKind: "device",
      targetId: "dev-1",
      level: "info",
      kind: "decision",
      message: "Enter task",
      reason: "button visible",
      meta: { x: 100, y: 200 },
      frameSeq: 1,
    });
    runs.finishRun("20261202-abcd1234", "success", { completedCount: 1 });

    // Suffix match and screen evidence hydration.
    expect(runs.getRun("abcd1234")?.status).toBe("success");
    const withoutEvidence = runs.queryEvents({ runId: "abcd1234", includeEvidence: false });
    expect(withoutEvidence).toHaveLength(1);
    expect(withoutEvidence[0]?.frameSeq).toBe(1);
    expect(withoutEvidence[0]?.screen).toBeUndefined();
    const withEvidence = runs.queryEvents({ runId: "abcd1234", includeEvidence: true });
    expect(withEvidence[0]?.screen?.packageName).toBe("com.demo");
    expect(withEvidence[0]?.screen?.nodes[0]?.text).toBe("Enter");

    const notifications = new NotificationRepository(db);
    notifications.upsertChannel({
      channelId: "bark-main",
      type: "bark",
      name: "iPhone Bark",
      enabled: true,
      config: { endpoint: "https://api.day.app/key" },
    });
    notifications.appendLog({
      channelId: "bark-main",
      dedupKey: "dev-1:offline",
      severity: "error",
      title: "Device offline",
      status: "sent",
    });
    expect(notifications.findRecentByDedupKey("dev-1:offline", 0)?.status).toBe("sent");
    expect(notifications.listLogs(10)).toHaveLength(1);

    db.close();
  });

  it("manages script versions, script metadata, FK cascades, market sources, notification rules, and auth tokens", () => {
    const db = new SqliteDatabase(":memory:");

    const scripts = new ScriptRepository(db);
    scripts.upsert({
      scriptId: "demo.task",
      name: "Demo Task",
      version: "1.0.0",
      runtime: "L2-subprocess",
      sourceCode: "export default async () => ({ ok: true });",
      manifest: {
        scriptId: "demo.task",
        name: "Demo Task",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
    });

    const versions = new ScriptVersionRepository(db);
    versions.upsertVersion({
      scriptId: "demo.task",
      version: "1.0.0",
      manifest: { id: "demo.task", version: "1.0.0", permissions: ["device.read"] },
      installDir: "/tmp/demo/1.0.0",
      bundlePath: "/tmp/demo/1.0.0/bundle.mjs",
      packageSha256: "a".repeat(64),
      bundleSha256: "b".repeat(64),
      isActive: true,
      installedAt: "2026-12-02T00:00:00Z",
    });
    versions.upsertVersion({
      scriptId: "demo.task",
      version: "1.1.0",
      manifest: { id: "demo.task", version: "1.1.0", permissions: ["device.read", "ocr.read"] },
      installDir: "/tmp/demo/1.1.0",
      bundlePath: "/tmp/demo/1.1.0/bundle.mjs",
      packageSha256: "c".repeat(64),
      bundleSha256: "d".repeat(64),
      isActive: true,
      installedAt: "2026-12-02T01:00:00Z",
    });
    expect(versions.listByScript("demo.task")).toHaveLength(2);
    expect(versions.getActive("demo.task")?.version).toBe("1.1.0");
    expect(versions.setActive("demo.task", "1.0.0")).toBe(true);
    expect(versions.getActive("demo.task")?.version).toBe("1.0.0");

    const scriptMeta = new ScriptMetaRepository(db);
    expect(scriptMeta.setEntryEnabled("demo.task", "daily", false)).toEqual({ daily: false });
    expect(scriptMeta.setSavedParams("demo.task", { retries: 3 })).toEqual({ retries: 3 });
    expect(scriptMeta.setTargetBindings("demo.task", ["dev-1", "dev-2"])).toEqual([
      "dev-1",
      "dev-2",
    ]);
    expect(scriptMeta.removeTargetFromAllScripts("dev-1")).toBe(1);
    expect(scriptMeta.getTargetBindings("demo.task")).toEqual(["dev-2"]);

    // Deleting parent script cascades script_versions, script_entry_settings, and script_target_bindings
    expect(scripts.delete("demo.task")).toBe(true);
    expect(versions.listByScript("demo.task")).toHaveLength(0);
    expect(scriptMeta.getEntryEnabledMap("demo.task")).toEqual({});
    expect(scriptMeta.getSavedParams("demo.task")).toBeUndefined();
    expect(scriptMeta.getTargetBindings("demo.task")).toEqual([]);

    const sources = new MarketSourceRepository(db);
    sources.upsert({
      id: "official",
      name: "Official Market",
      kind: "local",
      location: "/tmp/market",
      enabled: true,
    });
    expect(sources.list({ enabledOnly: true })).toHaveLength(1);
    expect(sources.getById("official")?.name).toBe("Official Market");
    expect(sources.delete("official")).toBe(true);

    const rules = new NotificationRuleRepository(db);
    rules.upsert({
      ruleId: "r-fail",
      name: "Task failures",
      enabled: true,
      events: ["run.failed", "script.notify"],
      minSeverity: "error",
      targetIds: [],
      channelIds: ["bark-main"],
      cooldownSeconds: 120,
      quietStart: "23:00",
      quietEnd: "07:00",
    });
    expect(rules.list({ enabledOnly: true })).toHaveLength(1);
    expect(rules.delete("r-fail")).toBe(true);

    const tokens = new AuthTokenRepository(db);
    expect(tokens.hasAnyEnabled()).toBe(false);
    const created = tokens.createToken({ name: "console-admin" });
    expect(tokens.hasAnyEnabled()).toBe(true);
    expect(tokens.verify(created.token)?.name).toBe("console-admin");
    expect(tokens.verify("invalid-token")).toBeUndefined();
    expect(tokens.delete(created.record.tokenId)).toBe(true);
    expect(tokens.hasAnyEnabled()).toBe(false);

    db.close();
  });
});

describe("@pilot/storage config validation", () => {
  function newRepo(): { db: SqliteDatabase; repo: ConfigRepository } {
    const db = new SqliteDatabase(":memory:");
    return { db, repo: new ConfigRepository(db) };
  }

  it("rejects non-numeric and out-of-range values instead of persisting them", () => {
    const { db, repo } = newRepo();

    expect(() =>
      repo.saveConfig({
        scriptGateway: {
          maxCallsPerSecond: "abc",
          maxCallsTotal: "abc",
          maxLogEntries: "abc",
        } as never,
      }),
    ).toThrow(/scriptGateway\.maxCallsPerSecond/);
    expect(() => repo.saveConfig({ scriptGateway: { httpMaxTimeoutMs: "abc" } as never })).toThrow(
      /scriptGateway\.httpMaxTimeoutMs/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { httpMaxTimeoutMs: 500 } })).toThrow(
      /scriptGateway\.httpMaxTimeoutMs/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { httpMaxTimeoutMs: 300_001 } })).toThrow(
      /scriptGateway\.httpMaxTimeoutMs/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { httpMaxTimeoutMs: 10_000.5 } })).toThrow(
      /scriptGateway\.httpMaxTimeoutMs/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { allowProxyFakeIp: "true" } as never })).toThrow(
      /scriptGateway\.allowProxyFakeIp/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { allowProxyFakeIp: 1 } as never })).toThrow(
      /scriptGateway\.allowProxyFakeIp/,
    );
    expect(() => repo.saveConfig({ scriptGateway: { allowProxyFakeIp: null } as never })).toThrow(
      /scriptGateway\.allowProxyFakeIp/,
    );

    expect(() => repo.saveConfig({ ocr: { jpegQuality: "abc" } as never })).toThrow(
      /ocr\.jpegQuality/,
    );
    expect(() => repo.saveConfig({ ocr: { jpegQuality: 0 } })).toThrow(/ocr\.jpegQuality/);
    expect(() => repo.saveConfig({ ocr: { jpegQuality: 101 } })).toThrow(/ocr\.jpegQuality/);
    expect(() => repo.saveConfig({ ocr: { mode: "bogus" } as never })).toThrow(/ocr\.mode/);

    expect(() => repo.saveConfig({ scrcpy: { maxSize: -1 } })).toThrow(/scrcpy\.maxSize/);
    expect(() => repo.saveConfig({ scrcpy: { maxFps: -5 } })).toThrow(/scrcpy\.maxFps/);
    expect(() => repo.saveConfig({ scrcpy: { videoBitRate: 0 } })).toThrow(/scrcpy\.videoBitRate/);
    expect(() => repo.saveConfig({ scrcpy: { mode: "always" } as never })).toThrow(/scrcpy\.mode/);
    expect(() => repo.saveConfig({ scrcpy: { screenGuard: "yes" } as never })).toThrow(
      /scrcpy\.screenGuard/,
    );

    expect(() => repo.saveConfig({ console: { port: 99_999 } })).toThrow(/console\.port/);
    expect(() => repo.saveConfig({ console: { autoCheckUpdates: "yes" } as never })).toThrow(
      /console\.autoCheckUpdates/,
    );
    expect(() => repo.saveConfig({ console: { ignoredUpdateVersion: 123 } as never })).toThrow(
      /console\.ignoredUpdateVersion/,
    );
    expect(() => repo.saveConfig({ console: { ignoredScriptVersions: "bad" } as never })).toThrow(
      /console\.ignoredScriptVersions/,
    );
    expect(() =>
      repo.saveConfig({ console: { ignoredScriptVersions: { "demo.script": 123 } } as never }),
    ).toThrow(/console\.ignoredScriptVersions/);

    expect(() => repo.saveConfig({ patrol: { enabled: 1 } as never })).toThrow(/patrol\.enabled/);
    expect(() => repo.saveConfig({ iosCast: { mode: "weird" } as never })).toThrow(/iosCast\.mode/);
    expect(() => repo.saveConfig({ queue: { orderMode: "shuffle" } as never })).toThrow(
      /queue\.orderMode/,
    );
    expect(() => repo.saveConfig({ version: 0 })).toThrow(/version/);

    // 全部被拒绝后配置保持默认值
    const cfg = repo.getConfig();
    expect(cfg.scriptGateway).toEqual({
      maxCallsPerSecond: 120,
      maxCallsTotal: 5000,
      maxLogEntries: 5000,
      logLevel: "debug",
      httpMaxTimeoutMs: 60_000,
      httpProxy: "",
      httpNoProxy: "localhost,127.0.0.1,::1",
      allowProxyFakeIp: false,
    });
    expect(cfg.ocr.jpegQuality).toBe(80);
    expect(cfg.scrcpy.maxSize).toBe(1080);

    // 校验 httpProxy 非法格式会被拒绝，合法格式与 allowProxyFakeIp 布尔值可正常保存
    expect(() => repo.saveConfig({ scriptGateway: { httpProxy: "127.0.0.1:7890" } })).toThrow(
      ValidationError,
    );
    expect(() =>
      repo.saveConfig({ scriptGateway: { httpProxy: "ftp://proxy.example.com:21" } }),
    ).toThrow(ValidationError);
    const savedWithProxy = repo.saveConfig({
      scriptGateway: {
        httpProxy: "socks5://127.0.0.1:7891",
        httpNoProxy: "localhost,.internal.local",
        allowProxyFakeIp: true,
      },
    });
    expect(savedWithProxy.scriptGateway.httpProxy).toBe("socks5://127.0.0.1:7891");
    expect(savedWithProxy.scriptGateway.httpNoProxy).toBe("localhost,.internal.local");
    expect(savedWithProxy.scriptGateway.allowProxyFakeIp).toBe(true);
    expect(
      repo.saveConfig({ scriptGateway: { allowProxyFakeIp: false } }).scriptGateway
        .allowProxyFakeIp,
    ).toBe(false);

    db.close();
  });

  it("accepts legitimate boundary values and persists them", () => {
    const { db, repo } = newRepo();

    const saved = repo.saveConfig({
      ocr: { jpegQuality: 100 },
      scrcpy: { maxSize: 0, maxFps: 0, iFrameInterval: 0, policyIntervalSeconds: 0.1 },
      console: {
        port: 1,
        autoCheckUpdates: false,
        ignoredUpdateVersion: "0.3.1",
        ignoredScriptVersions: { "demo.script": "1.2.0" },
      },
      scriptGateway: {
        maxCallsPerSecond: 1,
        maxCallsTotal: 1,
        maxLogEntries: 1,
        httpMaxTimeoutMs: 1_000,
      },
      patrol: { enabled: false },
    });

    expect(saved.ocr.jpegQuality).toBe(100);
    expect(saved.scrcpy.maxSize).toBe(0);
    expect(saved.console.autoCheckUpdates).toBe(false);
    expect(saved.console.ignoredUpdateVersion).toBe("0.3.1");
    expect(saved.console.ignoredScriptVersions).toEqual({ "demo.script": "1.2.0" });
    expect(saved.scriptGateway.maxCallsPerSecond).toBe(1);
    expect(saved.scriptGateway.httpMaxTimeoutMs).toBe(1_000);
    expect(saved.patrol.enabled).toBe(false);

    // 重新读取仍为合法值
    expect(repo.getConfig().scriptGateway.maxCallsPerSecond).toBe(1);
    expect(repo.getConfig().scriptGateway.httpMaxTimeoutMs).toBe(1_000);
    expect(
      repo.saveConfig({ scriptGateway: { httpMaxTimeoutMs: 300_000 } }).scriptGateway
        .httpMaxTimeoutMs,
    ).toBe(300_000);

    db.close();
  });

  it("only validates fields present in the patch, leaving untouched legacy values readable", () => {
    const { db, repo } = newRepo();
    // 直接写入脏数据模拟历史遗留配置
    repo.setRaw("app_config", { ocr: { jpegQuality: "legacy-bad" }, patrol: { enabled: true } }, 3);

    // 读取不受影响
    expect(repo.getConfig().ocr.jpegQuality).toBe("legacy-bad" as never);

    // 只 patch 其它字段时不应被历史脏值阻塞
    const saved = repo.saveConfig({ patrol: { enabled: false } });
    expect(saved.patrol.enabled).toBe(false);

    // 显式修正该字段时会被校验
    expect(() => repo.saveConfig({ ocr: { jpegQuality: "still-bad" } as never })).toThrow(
      /ocr\.jpegQuality/,
    );
    const fixed = repo.saveConfig({ ocr: { jpegQuality: 75 } });
    expect(fixed.ocr.jpegQuality).toBe(75);

    db.close();
  });

  it("merges nested OCR api config and keeps credentials until explicitly cleared", () => {
    const { db, repo } = newRepo();

    const first = repo.saveConfig({
      ocr: {
        mode: "api",
        provider: "custom",
        platform: { android: "api", ios: "device" },
        api: {
          url: "http://127.0.0.1:8766/ocr",
          headers: { Authorization: "Bearer demo" },
          timeoutMs: 6_000,
          apiKey: "key-1",
          appCode: "code-1",
        },
      },
    });
    expect(first.ocr.api.url).toBe("http://127.0.0.1:8766/ocr");
    expect(first.ocr.api.headers).toEqual({ Authorization: "Bearer demo" });
    expect(first.ocr.api.apiKey).toBe("key-1");
    expect(first.ocr.platform).toEqual({ android: "api", ios: "device" });

    // 只改超时：URL / 请求头 / 凭据都应保留
    const second = repo.saveConfig({ ocr: { api: { timeoutMs: 9_000 } } });
    expect(second.ocr.api.timeoutMs).toBe(9_000);
    expect(second.ocr.api.url).toBe("http://127.0.0.1:8766/ocr");
    expect(second.ocr.api.headers).toEqual({ Authorization: "Bearer demo" });
    expect(second.ocr.api.apiKey).toBe("key-1");
    expect(second.ocr.api.appCode).toBe("code-1");

    // 空串表示清空凭据
    const cleared = repo.saveConfig({ ocr: { api: { apiKey: "" } } });
    expect(cleared.ocr.api.apiKey).toBeUndefined();
    expect(cleared.ocr.api.appCode).toBe("code-1");

    db.close();
  });

  it("rejects invalid OCR provider / coordSpace / headers and reserved providers", () => {
    const { db, repo } = newRepo();

    expect(() => repo.saveConfig({ ocr: { provider: "baidu" } as never })).toThrow(/ocr\.provider/);
    expect(() => repo.saveConfig({ ocr: { api: { coordSpace: "percent" } } as never })).toThrow(
      /ocr\.api\.coordSpace/,
    );
    expect(() => repo.saveConfig({ ocr: { api: { headers: { "X-Retry": 3 } } } as never })).toThrow(
      /ocr\.api\.headers/,
    );
    expect(() => repo.saveConfig({ ocr: { platform: { android: "auto" } } as never })).toThrow(
      /ocr\.platform\.android/,
    );

    const cfg = repo.getConfig();
    expect(cfg.ocr.provider).toBe("native");
    expect(cfg.ocr.api.coordSpace).toBe("auto");

    db.close();
  });

  it("refuses to switch any backend to OCR API while the service url is empty", () => {
    const { db, repo } = newRepo();

    // 端侧模式下地址可以留空
    expect(repo.saveConfig({ ocr: { mode: "device" } }).ocr.api.url).toBe("");

    // 全局默认切到 API：没有地址就不许保存
    expect(() => repo.saveConfig({ ocr: { mode: "api" } })).toThrow(/ocr\.api\.url/);
    // 仅平台覆盖到 API 也算
    expect(() => repo.saveConfig({ ocr: { platform: { ios: "api" } } })).toThrow(/ocr\.api\.url/);
    // 写地址和切模式一起提交则通过
    const saved = repo.saveConfig({
      ocr: { mode: "api", api: { url: "http://127.0.0.1:8766/ocr" } },
    });
    expect(saved.ocr.mode).toBe("api");
    // 之后清空地址同样被拒
    expect(() => repo.saveConfig({ ocr: { api: { url: "  " } } })).toThrow(/ocr\.api\.url/);

    db.close();
  });
});

describe("@pilot/storage runs script attribution", () => {
  it("stores script_id/entry_id and filters listRuns by script", () => {
    const db = new SqliteDatabase(":memory:");
    const runs = new RunRepository(db);

    runs.createRun({
      runId: "run-a",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "Script A",
      scriptId: "script-a",
      entryId: "daily",
    });
    runs.createRun({
      runId: "run-b",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "Script B",
      scriptId: "script-b",
    });
    runs.createRun({
      runId: "run-c",
      targetKind: "device",
      targetId: "dev-2",
      runKind: "queue",
      label: "Cross-script queue",
    });

    const all = runs.listRuns({ limit: 50 });
    expect(all).toHaveLength(3);

    const onlyA = runs.listRuns({ scriptId: "script-a" });
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]?.runId).toBe("run-a");
    expect(onlyA[0]?.scriptId).toBe("script-a");
    expect(onlyA[0]?.entryId).toBe("daily");

    const onlyB = runs.listRuns({ scriptId: "script-b" });
    expect(onlyB.map((r) => r.runId)).toEqual(["run-b"]);
    expect(onlyB[0]?.entryId).toBeUndefined();

    // 未归因的跨脚本队列不会出现在任何脚本的运行记录里
    expect(runs.listRuns({ scriptId: "script-a" }).some((r) => r.runId === "run-c")).toBe(false);

    // 组合过滤
    expect(runs.listRuns({ scriptId: "script-a", targetId: "dev-2" })).toHaveLength(0);
    expect(runs.listRuns({ scriptId: "script-a", targetId: "dev-1" })).toHaveLength(1);

    // getRun 也带回脚本维度
    expect(runs.getRun("run-a")?.scriptId).toBe("script-a");

    db.close();
  });

  it("converges orphaned running runs to failed on startup recovery", () => {
    const db = new SqliteDatabase(":memory:");
    const runs = new RunRepository(db);

    runs.createRun({
      runId: "run-stale",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "Orphaned from previous crash",
      summary: { ok: false, step: 3 },
    });
    runs.createRun({
      runId: "run-ok",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "Completed",
    });
    runs.finishRun("run-ok", "success", { ok: true });

    // 只有 running 记录会被收敛，已结束的不受影响
    expect(runs.markStaleRunning()).toBe(1);
    const stale = runs.getRun("run-stale");
    expect(stale?.status).toBe("failed");
    expect(stale?.finishedAt).toBeTypeOf("number");
    expect(String(stale?.summary.reason)).toMatch(/Control plane exited unexpectedly/);
    expect(stale?.summary.interrupted).toBe(true);
    // 原有 summary 不能被覆盖丢失
    expect(stale?.summary.step).toBe(3);
    expect(runs.getRun("run-ok")?.status).toBe("success");

    // 幂等：无 running 记录时不产生改动
    expect(runs.markStaleRunning()).toBe(0);

    db.close();
  });

  it("defaults retention.maxRuns to 300 and shrinks SQLite file after pruning", () => {
    const dbPath = createTempDbPath();
    const db = new SqliteDatabase(dbPath);
    const configs = new ConfigRepository(db);
    const runs = new RunRepository(db);

    expect(configs.getConfig().retention.maxRuns).toBe(300);

    const payload = { blob: "x".repeat(4096) };
    for (let i = 0; i < 6; i += 1) {
      const runId = `run-${i}`;
      runs.createRun({
        runId,
        targetKind: "device",
        targetId: "dev-1",
        runKind: "script",
        label: `run ${i}`,
        startedAt: 1_000 + i * 100,
      });
      for (let j = 0; j < 25; j += 1) {
        runs.appendEvent({
          ts: 1_000 + i * 100 + j,
          runId,
          targetKind: "device",
          targetId: "dev-1",
          level: "debug",
          kind: "log",
          message: `frame ${j}`,
          meta: payload,
        });
      }
      runs.finishRun(runId, "success");
    }
    db.raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    const sizeBefore = statSync(dbPath).size;

    const pruned = runs.pruneHistory({ maxRuns: 1 });
    expect(pruned.deletedRuns).toBe(5);
    expect(pruned.deletedEvents).toBe(125);

    const sizeAfter = statSync(dbPath).size;
    expect(sizeAfter).toBeLessThan(sizeBefore);
    const freelist = db.raw.prepare("PRAGMA freelist_count;").get() as { freelist_count: number };
    expect(freelist.freelist_count).toBe(0);
    db.close();
  });

  it("supports deduplicated run_screen_frames, true tail pagination, export, and multi-field grep", () => {
    const db = new SqliteDatabase(":memory:");
    const runs = new RunRepository(db);
    runs.createRun({
      runId: "run-log-ops",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "log ops",
      startedAt: 100,
    });

    const frame = {
      frameSeq: 1,
      capturedAt: 100,
      packageName: "com.example.shop",
      source: "ocr" as const,
      screenSize: "1080x2400",
      nodeCount: 1,
      nodes: [{ text: "Action", source: "ocr" as const, bounds: [1, 2, 3, 4] as const }],
    };
    runs.saveScreenFrame("run-log-ops", frame);
    runs.saveScreenFrame("run-log-ops", frame);
    const frameCount = db.raw
      .prepare("SELECT COUNT(*) AS c FROM run_screen_frames WHERE run_id = 'run-log-ops'")
      .get() as { c: number };
    expect(Number(frameCount.c)).toBe(1);
    expect(runs.getScreenFrame("run-log-ops", 1)?.packageName).toBe("com.example.shop");

    for (let i = 1; i <= 10; i += 1) {
      runs.appendEvent({
        ts: 100 + i,
        runId: "run-log-ops",
        targetKind: "device",
        targetId: "dev-1",
        level: i % 3 === 0 ? "warn" : "info",
        kind: i === 5 ? "decision" : "log",
        message: `msg-${i}`,
        reason: i === 5 ? "special-reason-hit" : undefined,
        step: i === 7 ? "checkout > confirm" : undefined,
        meta: i === 8 ? { tokenHint: "meta-needle" } : undefined,
        frameSeq: i === 5 ? 1 : undefined,
      });
    }
    runs.finishRun("run-log-ops", "success");

    const tail1 = runs.tailEvents({ runId: "run-log-ops", limit: 4 });
    expect(tail1.items.map((e) => e.message)).toEqual(["msg-7", "msg-8", "msg-9", "msg-10"]);
    expect(tail1.hasMore).toBe(true);
    expect(tail1.firstSeq).toBe(tail1.items[0]?.seq);

    const tail2 = runs.tailEvents({
      runId: "run-log-ops",
      limit: 4,
      beforeSeq: tail1.firstSeq,
    });
    expect(tail2.items.map((e) => e.message)).toEqual(["msg-3", "msg-4", "msg-5", "msg-6"]);
    expect(tail2.hasMore).toBe(true);

    const tail3 = runs.tailEvents({
      runId: "run-log-ops",
      limit: 4,
      beforeSeq: tail2.firstSeq,
    });
    expect(tail3.items.map((e) => e.message)).toEqual(["msg-1", "msg-2"]);
    expect(tail3.hasMore).toBe(false);

    const page1 = runs.queryEventsPage({ runId: "run-log-ops", limit: 3 });
    expect(page1.items.map((e) => e.message)).toEqual(["msg-1", "msg-2", "msg-3"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.lastSeq).toBe(page1.items[2]?.seq);

    expect(runs.queryEvents({ runId: "run-log-ops", grep: "special-reason-hit" })).toHaveLength(1);
    expect(runs.queryEvents({ runId: "run-log-ops", grep: "checkout > confirm" })).toHaveLength(1);
    expect(runs.queryEvents({ runId: "run-log-ops", grep: "meta-needle" })).toHaveLength(1);

    const exported = runs.exportEvents({ runId: "run-log-ops", includeEvidence: true });
    expect(exported).toHaveLength(10);
    expect(exported[4]?.screen?.packageName).toBe("com.example.shop");

    runs.createRun({
      runId: "run-newer",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "newer",
      startedAt: 500,
    });
    runs.finishRun("run-newer", "success");
    runs.pruneHistory({ maxRuns: 1 });
    const remainingFrames = db.raw.prepare("SELECT COUNT(*) AS c FROM run_screen_frames").get() as {
      c: number;
    };
    expect(Number(remainingFrames.c)).toBe(0);
    db.close();
  });

  it("supports paginated listRunsPage with offset, status filter, and multi-field q search", () => {
    const db = new SqliteDatabase(":memory:");
    const devices = new DeviceRepository(db);
    devices.upsert({
      deviceId: "dev-alpha",
      platform: "android",
      name: "Lab Pixel",
      transportAddr: "192.168.1.50:5555",
    });

    const runs = new RunRepository(db);
    for (let i = 1; i <= 5; i += 1) {
      const runId = `run-page-${i}`;
      const isHeadless = i % 2 === 0;
      runs.createRun({
        runId,
        targetKind: isHeadless ? "headless" : "device",
        targetId: isHeadless ? "headless" : "dev-alpha",
        runKind: "script",
        label: isHeadless ? `Cloud Job ${i}` : `Device Job ${i}`,
        startedAt: 1_000 + i * 10,
      });
      runs.finishRun(
        runId,
        i === 4 ? "failed" : "success",
        i === 4 ? { headline: "Token expired" } : { headline: `Completed step ${i}` },
      );
    }

    const page1 = runs.listRunsPage({ limit: 2, offset: 0 });
    expect(page1.total).toBe(5);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect(page1.hasMore).toBe(true);
    expect(page1.items.map((r) => r.runId)).toEqual(["run-page-5", "run-page-4"]);

    const page2 = runs.listRunsPage({ limit: 2, offset: 2 });
    expect(page2.total).toBe(5);
    expect(page2.hasMore).toBe(true);
    expect(page2.items.map((r) => r.runId)).toEqual(["run-page-3", "run-page-2"]);

    const page3 = runs.listRunsPage({ limit: 2, offset: 4 });
    expect(page3.total).toBe(5);
    expect(page3.hasMore).toBe(false);
    expect(page3.items.map((r) => r.runId)).toEqual(["run-page-1"]);

    const failedOnly = runs.listRunsPage({ status: "failed", limit: 10 });
    expect(failedOnly.total).toBe(1);
    expect(failedOnly.hasMore).toBe(false);
    expect(failedOnly.items[0]?.runId).toBe("run-page-4");

    const byDeviceName = runs.listRunsPage({ q: "Lab Pixel", limit: 10 });
    expect(byDeviceName.total).toBe(3);
    expect(byDeviceName.items.map((r) => r.runId)).toEqual([
      "run-page-5",
      "run-page-3",
      "run-page-1",
    ]);

    const byHeadline = runs.listRunsPage({ q: "Token expired", limit: 10 });
    expect(byHeadline.total).toBe(1);
    expect(byHeadline.items[0]?.runId).toBe("run-page-4");

    const byHeadlessKeyword = runs.listRunsPage({ q: "headless", limit: 10 });
    expect(byHeadlessKeyword.total).toBe(2);
    expect(byHeadlessKeyword.items.map((r) => r.runId)).toEqual(["run-page-4", "run-page-2"]);

    db.close();
  });

  it("applies WAL performance pragmas on file-backed SQLite databases", () => {
    const db = new SqliteDatabase(createTempDbPath());
    const journalMode = db.queryGet<{ journal_mode: string }>("PRAGMA journal_mode;");
    const synchronous = db.queryGet<{ synchronous: number }>("PRAGMA synchronous;");
    const tempStore = db.queryGet<{ temp_store: number }>("PRAGMA temp_store;");
    const cacheSize = db.queryGet<{ cache_size: number }>("PRAGMA cache_size;");

    expect(journalMode?.journal_mode.toLowerCase()).toBe("wal");
    expect(synchronous?.synchronous).toBe(1);
    expect(tempStore?.temp_store).toBe(2);
    expect(cacheSize?.cache_size).toBe(-8000);

    db.close();
  });

  it("caches prepared statements, isolates cached ConfigRepository reads, and bumps repo change versions", () => {
    const db = new SqliteDatabase(":memory:");
    const sql = "SELECT value_json FROM app_config WHERE key = ?";
    expect(db.prepare(sql)).toBe(db.prepare(sql));

    const configs = new ConfigRepository(db);
    const first = configs.getConfig();
    first.patrol.enabled = !first.patrol.enabled;
    // Mutating returned object must not pollute internal cache
    expect(configs.getConfig().patrol.enabled).toBe(!first.patrol.enabled);

    configs.saveConfig({ patrol: { enabled: false } });
    expect(configs.getConfig().patrol.enabled).toBe(false);
    configs.setRaw("app_config", { patrol: { enabled: true } }, 1);
    expect(configs.getConfig().patrol.enabled).toBe(true);

    // 事务回滚后 ConfigRepository 缓存不得残留未提交脏值
    expect(() =>
      db.withTransaction(() => {
        configs.saveConfig({ patrol: { enabled: false } });
        expect(configs.getConfig().patrol.enabled).toBe(false);
        throw new Error("simulated rollback");
      }),
    ).toThrow("simulated rollback");
    expect(configs.getConfig().patrol.enabled).toBe(true);

    // stmtCache 采用 LRU 淘汰，超过 256 条后热点语句仍可入缓存
    const coldSql = "SELECT 0 AS cold_probe";
    const coldStmt = db.prepare(coldSql);
    for (let i = 1; i <= 260; i += 1) {
      db.prepare(`SELECT ${i} AS probe`);
    }
    expect(db.prepare(coldSql)).not.toBe(coldStmt);
    const hotSql = "SELECT 999 AS hot_probe";
    expect(db.prepare(hotSql)).toBe(db.prepare(hotSql));

    const devices = new DeviceRepository(db);
    const schedules = new ScheduleRepository(db);
    const patrols = new PatrolRepository(db);
    const devVer0 = devices.getChangeVersion();
    devices.upsert({
      deviceId: "dev-ver-1",
      platform: "android",
      name: "Test",
      transportAddr: "127.0.0.1:5555",
    });
    expect(devices.getChangeVersion()).toBeGreaterThan(devVer0);

    const schVer0 = schedules.getChangeVersion();
    schedules.upsertSchedule({
      id: "sch-ver-1",
      label: "Daily",
      enabled: true,
      targetKind: "device",
      targetIds: ["dev-ver-1"],
      mode: "daily_times",
      dailyTimes: ["09:00"],
      jitterSeconds: 0,
      catchup: false,
      catchupWindowSeconds: 0,
      overlap: "skip",
      scriptIds: [],
    });
    expect(schedules.getChangeVersion()).toBeGreaterThan(schVer0);

    const patVer0 = patrols.getChangeVersion();
    patrols.saveEntry({
      targetKind: "device",
      targetId: "dev-ver-1",
      activityId: "act-1",
      state: "idle",
      failStreak: 0,
      nextRunAt: Date.now() + 60_000,
      updatedAt: Date.now(),
    });
    expect(patrols.getChangeVersion()).toBeGreaterThan(patVer0);

    db.close();
  });
});
