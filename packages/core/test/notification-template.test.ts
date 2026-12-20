import type { NotificationChannelAdapter, NotificationEvent } from "@pilot/contracts";
import { NotificationRepository, NotificationRuleRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { NotificationService, renderNotificationTemplate } from "../src/index.js";

describe("notification templates & run.finished routing", () => {
  it("renders nested output, run, and target placeholders safely without eval", () => {
    const event: NotificationEvent = {
      title: "Script finished: Daily Sync",
      body: "signedIn: true · balance: 1280",
      severity: "info",
      targetKind: "headless",
      targetId: "headless:default",
      runId: "run-42",
      metadata: {
        eventType: "run.finished",
        error: "timeout",
        summary: "Signed in (+50 pts)",
        target: {
          id: "android:test-1",
          kind: "device",
          name: "Test-Tablet",
          transportAddr: "192.168.1.100:38491",
        },
        step: { index: 3, total: 7, label: "Walk Task" },
        output: { signedIn: true, pointsDelta: 50, balance: 1280, nested: { tier: "gold" } },
        run: {
          id: "run-42",
          label: "Daily Sync",
          status: "success",
          durationMs: 320,
          duration: "320ms",
          summary: "Signed in (+50 pts)",
        },
      },
      ts: Date.now(),
    };

    expect(
      renderNotificationTemplate(
        "[{{target.name}} {{target.transportAddr}}] ({{step.index}}/{{step.total}}) {{run.label}}: {{summary}} | {{run.summary}} | +{{output.pointsDelta}} (balance={{output.balance}}, tier={{output.nested.tier}})",
        event,
      ),
    ).toBe(
      "[Test-Tablet 192.168.1.100:38491] (3/7) Daily Sync: Signed in (+50 pts) | Signed in (+50 pts) | +50 (balance=1280, tier=gold)",
    );

    expect(renderNotificationTemplate("{{eventType}}|{{duration}}|{{error}}", event)).toBe(
      "run.finished|320ms|timeout",
    );

    // Missing keys and prototype traversal degrade safely to empty string
    expect(
      renderNotificationTemplate(
        "{{output.missing}}|{{output.__proto__}}|{{output.constructor}}",
        event,
      ),
    ).toBe("||");
  });

  it("suppresses run.finished when no notification rules exist, and applies rule templates when subscribed", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    const ruleRepo = new NotificationRuleRepository(db);
    const sent: NotificationEvent[] = [];

    const mockAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send(_channel, event) {
        sent.push(event);
      },
    };

    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Test Hook",
      enabled: true,
      config: { url: "https://example.invalid/hook" },
    });

    const service = new NotificationService({
      notificationRepo: notifRepo,
      ruleRepo,
      adapters: new Map([["webhook", mockAdapter]]),
      dedupWindowMs: 0,
    });

    const finishedEvent: NotificationEvent = {
      title: "Script finished: Sync",
      body: "balance: 1280",
      severity: "info",
      targetKind: "headless",
      targetId: "headless:default",
      runId: "run-100",
      metadata: {
        eventType: "run.finished",
        target: { id: "headless:default", kind: "headless", name: "Headless" },
        output: { pointsDelta: 50, balance: 1280 },
        run: { label: "Sync", status: "success" },
      },
      ts: Date.now(),
    };

    // With 0 rules, run.finished must not spam users
    await service.emit(finishedEvent);
    expect(sent).toHaveLength(0);

    // Add explicit rule with templates for run.finished
    ruleRepo.upsert({
      ruleId: "rule-finished",
      name: "Sync Summary",
      enabled: true,
      events: ["run.finished"],
      minSeverity: "info",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
      titleTemplate: "{{run.label}} ({{target.name}})",
      bodyTemplate: "Delta: +{{output.pointsDelta}}, Balance: {{output.balance}}",
    });

    await service.emit(finishedEvent);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("Sync (Headless)");
    expect(sent[0]?.body).toBe("Delta: +50, Balance: 1280");
    db.close();
  });
});
