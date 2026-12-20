import type {
  NotificationChannelAdapter,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import { NotificationRepository, NotificationRuleRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { NotificationService } from "../src/index.js";

describe("@pilot/core NotificationService rules & cleanup regressions", () => {
  it("does not allow events missing metadata.eventType to bypass rule event filters", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    const ruleRepo = new NotificationRuleRepository(db);

    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: "https://example.com/hook" },
    });

    ruleRepo.upsert({
      ruleId: "rule-failed-only",
      name: "Only run.failed",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "info",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
    });

    const sent: NotificationEvent[] = [];
    const fakeAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send(_ch: NotificationChannelConfig, evt: NotificationEvent) {
        sent.push(evt);
      },
    };
    const adapters = new Map<NotificationChannelType, NotificationChannelAdapter>([
      ["webhook", fakeAdapter],
    ]);

    const service = new NotificationService({
      notificationRepo: notifRepo,
      ruleRepo,
      adapters,
      dedupWindowMs: 0,
    });

    // Missing metadata.eventType must NOT match a rule scoped to ["run.failed"]
    await service.emit({
      title: "Untyped info",
      body: "no eventType",
      severity: "error",
      ts: Date.now(),
    });
    expect(sent).toHaveLength(0);

    // Matching eventType MUST be delivered
    await service.emit({
      title: "Run failed",
      body: "boom",
      severity: "error",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("Run failed");

    db.close();
  });

  it("removes deleted channel references from all notification rules", () => {
    const db = new SqliteDatabase(":memory:");
    const ruleRepo = new NotificationRuleRepository(db);

    ruleRepo.upsert({
      ruleId: "r-1",
      name: "Rule 1",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "warn",
      targetIds: [],
      channelIds: ["ch-a", "ch-b"],
      cooldownSeconds: 0,
    });
    ruleRepo.upsert({
      ruleId: "r-2",
      name: "Rule 2",
      enabled: true,
      events: ["watchdog.stale"],
      minSeverity: "error",
      targetIds: [],
      channelIds: ["ch-b"],
      cooldownSeconds: 0,
    });

    const updated = ruleRepo.removeChannelFromAllRules("ch-a");
    expect(updated).toBe(1);
    const rules = ruleRepo.list();
    expect(rules.find((r) => r.ruleId === "r-1")?.channelIds).toEqual(["ch-b"]);
    expect(rules.find((r) => r.ruleId === "r-2")?.channelIds).toEqual(["ch-b"]);

    db.close();
  });

  it("delivers strictly according to enabled rules without implicit fallbacks and avoids log spam for unmatched run.finished", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    const ruleRepo = new NotificationRuleRepository(db);

    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: "https://example.com/hook1" },
    });
    notifRepo.upsertChannel({
      channelId: "ch-2",
      type: "webhook",
      name: "Webhook 2",
      enabled: true,
      config: { url: "https://example.com/hook2" },
    });

    const delivered: Array<{ channelId: string; title: string }> = [];
    const fakeAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send(ch: NotificationChannelConfig, evt: NotificationEvent) {
        delivered.push({ channelId: ch.channelId, title: evt.title });
      },
    };
    const service = new NotificationService({
      notificationRepo: notifRepo,
      ruleRepo,
      adapters: new Map<NotificationChannelType, NotificationChannelAdapter>([
        ["webhook", fakeAdapter],
      ]),
      dedupWindowMs: 0,
    });

    // With 0 enabled rules, nothing is delivered; run.finished does not pollute logs
    await service.emit({
      title: "Routine finish",
      body: "ok",
      severity: "info",
      metadata: { eventType: "run.finished" },
      ts: Date.now(),
    });
    expect(delivered).toHaveLength(0);
    expect(notifRepo.listLogs(10)).toHaveLength(0);

    await service.emit({
      title: "Price drop",
      body: "50% off",
      severity: "info",
      metadata: { eventType: "script.notify" },
      ts: Date.now(),
    });
    expect(delivered).toHaveLength(0);
    expect(notifRepo.listLogs(10)[0]?.status).toBe("suppressed");

    // Rule covering run.failed only: script.notify is NOT delivered implicitly
    ruleRepo.upsert({
      ruleId: "rule-failed-only",
      name: "Only run.failed",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "error",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
    });

    await service.emit({
      title: "Price drop",
      body: "50% off",
      severity: "info",
      metadata: { eventType: "script.notify" },
      ts: Date.now(),
    });
    expect(delivered).toHaveLength(0);

    // Explicit rule covering script.notify routes strictly to its target channels & severity
    ruleRepo.upsert({
      ruleId: "rule-script-warn",
      name: "Script alerts warn+",
      enabled: true,
      events: ["script.notify"],
      minSeverity: "warn",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
    });

    await service.emit({
      title: "Minor info",
      body: "ignored",
      severity: "info",
      metadata: { eventType: "script.notify" },
      ts: Date.now(),
    });
    expect(delivered).toHaveLength(0);

    await service.emit({
      title: "Quota low",
      body: "only 10 left",
      severity: "warn",
      metadata: { eventType: "script.notify" },
      ts: Date.now(),
    });
    expect(delivered).toEqual([{ channelId: "ch-1", title: "Quota low" }]);

    db.close();
  });

  it("persists body and runId on delivery logs and filters by runId", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    const ruleRepo = new NotificationRuleRepository(db);

    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: "https://example.com/hook" },
    });
    ruleRepo.upsert({
      ruleId: "rule-all",
      name: "All",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "info",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
    });

    const fakeAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send() {},
    };
    const service = new NotificationService({
      notificationRepo: notifRepo,
      ruleRepo,
      adapters: new Map<NotificationChannelType, NotificationChannelAdapter>([
        ["webhook", fakeAdapter],
      ]),
      dedupWindowMs: 0,
    });

    await service.emit({
      title: "Failed A",
      body: "Error: timeout on A",
      severity: "error",
      runId: "run-aaa",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });
    await service.emit({
      title: "Failed B",
      body: "Error: timeout on B",
      severity: "error",
      runId: "run-bbb",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });

    const onlyA = notifRepo.listLogs(20, { runId: "run-aaa" });
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]?.runId).toBe("run-aaa");
    expect(onlyA[0]?.body).toBe("Error: timeout on A");

    const all = notifRepo.listLogs(20);
    expect(all).toHaveLength(2);

    db.close();
  });
});
