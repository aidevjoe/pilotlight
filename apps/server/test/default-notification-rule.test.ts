import {
  DEFAULT_ALERT_EVENTS,
  DEFAULT_HEADLESS_ALERT_EVENTS,
  DEFAULT_NOTIFICATION_RULE_ID,
} from "@pilot/contracts";
import { TraceLogger } from "@pilot/core";
import { NotificationRuleRepository, SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { createControlPlaneContext } from "../src/context.js";

describe("default notification rule seeding", () => {
  const openDbs: SqliteDatabase[] = [];

  function openMemoryDb(): SqliteDatabase {
    const db = new SqliteDatabase(":memory:");
    openDbs.push(db);
    return db;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it("seeds default-alerts once on fresh full-mode startup and never resurrects it after deletion", () => {
    const db = openMemoryDb();
    const ctx1 = createControlPlaneContext({
      db,
      mode: "full",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });

    const rules = ctx1.notificationRuleRepo.list();
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      ruleId: DEFAULT_NOTIFICATION_RULE_ID,
      enabled: true,
      events: [...DEFAULT_ALERT_EVENTS],
      minSeverity: "info",
      targetIds: [],
      channelIds: [],
      cooldownSeconds: 60,
    });
    expect(rules[0]?.events).toContain("run.finished");
    expect(rules[0]?.events).toContain("run.failed");
    expect(rules[0]?.events).toContain("script.notify");
    expect(rules[0]?.quietStart).toBeUndefined();
    expect(rules[0]?.quietEnd).toBeUndefined();

    // User deletes default-alerts
    expect(ctx1.notificationRuleRepo.delete(DEFAULT_NOTIFICATION_RULE_ID)).toBe(true);
    expect(ctx1.notificationRuleRepo.list()).toHaveLength(0);

    // Restarting on the same DB must NOT recreate the deleted default rule
    const ctx2 = createControlPlaneContext({
      db,
      mode: "full",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });
    expect(ctx2.notificationRuleRepo.list()).toHaveLength(0);
  });

  it("seeds headless-scoped alert events including run.finished in headless mode", () => {
    const db = openMemoryDb();
    const ctx = createControlPlaneContext({
      db,
      mode: "headless",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });

    const rules = ctx.notificationRuleRepo.list();
    expect(rules).toHaveLength(1);
    expect(rules[0]?.events).toEqual([...DEFAULT_HEADLESS_ALERT_EVENTS]);
    expect(rules[0]?.events).toContain("run.finished");
    expect(rules[0]?.events).not.toContain("watchdog.stale");
  });

  it("emits human.intervention notifications with bypassRules enabled", async () => {
    const db = openMemoryDb();
    const ctx = createControlPlaneContext({
      db,
      mode: "full",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });

    const emitted: Array<{ bypassRules?: boolean; eventType?: unknown }> = [];
    ctx.eventBus.on("notification:emit", (ev) => {
      emitted.push({ bypassRules: ev.bypassRules, eventType: ev.metadata?.eventType });
    });

    const interventions = ctx.deviceModule?.interventions;
    expect(interventions).toBeDefined();
    if (!interventions) {
      throw new Error("Expected deviceModule.interventions");
    }

    const controller = new AbortController();
    const pending = interventions.request({
      runId: "run-human-1",
      deviceId: "dev-1",
      message: "Complete captcha",
      options: { timeoutMs: 30_000 },
      signal: controller.signal,
      trace: new TraceLogger({
        runId: "run-human-1",
        targetKind: "device",
        targetId: "dev-1",
      }),
    });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      bypassRules: true,
      eventType: "human.intervention",
    });

    interventions.resolve("run-human-1", "continue");
    const result = await pending;
    expect(result.resumed).toBe(true);
  });

  it("does not add default-alerts when custom rules already exist", () => {
    const db = openMemoryDb();
    const ruleRepo = new NotificationRuleRepository(db);
    ruleRepo.upsert({
      ruleId: "custom-only",
      name: "Custom Alert",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "error",
      targetIds: [],
      channelIds: [],
      cooldownSeconds: 30,
    });

    const ctx = createControlPlaneContext({
      db,
      mode: "full",
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });

    const rules = ctx.notificationRuleRepo.list();
    expect(rules).toHaveLength(1);
    expect(rules[0]?.ruleId).toBe("custom-only");
  });
});
