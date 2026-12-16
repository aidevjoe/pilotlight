import type {
  NotificationChannelAdapter,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import { NotificationService, TypedEventBus, WebhookNotificationAdapter } from "@pilot/core";
import {
  ApprovalRepository,
  AuditRepository,
  NotificationRepository,
  NotificationRuleRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalManager } from "../src/execution/approval-manager.js";

function createTestHarness() {
  const db = new SqliteDatabase(":memory:");
  const eventBus = new TypedEventBus();
  const approvalRepo = new ApprovalRepository(db);
  const auditRepo = new AuditRepository(db);
  const notificationRepo = new NotificationRepository(db);
  const ruleRepo = new NotificationRuleRepository(db);
  const emittedNotifications: NotificationEvent[] = [];
  eventBus.on("notification:emit", (evt) => {
    emittedNotifications.push(evt);
  });

  const manager = new ApprovalManager({
    approvalRepo,
    eventBus,
    auditRepo,
  });

  return {
    db,
    eventBus,
    approvalRepo,
    auditRepo,
    notificationRepo,
    ruleRepo,
    emittedNotifications,
    manager,
  };
}

describe("ApprovalManager", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("Mode A: resolves blocking wait via one-time token and clears token_hash against replay", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const longBody = "A".repeat(400);
    const waitPromise = h.manager.waitForApproval(
      {
        title: "Confirm batch task execution",
        body: longBody,
        actions: [
          { id: "approve", label: "Approve", style: "primary" },
          { id: "cancel", label: "Cancel" },
        ],
        timeoutMs: 60_000,
      },
      {
        scriptId: "sample-watcher",
        runId: "run-mode-a-1",
        targetKind: "headless",
        targetId: "headless:default",
      },
    );

    expect(h.emittedNotifications).toHaveLength(1);
    const notif = h.emittedNotifications[0];
    expect(notif?.bypassRules).toBe(true);
    expect(notif?.body.length).toBeLessThanOrEqual(240);
    expect(notif?.actions).toEqual([
      { action: "approve", title: "Approve" },
      { action: "cancel", title: "Cancel" },
    ]);
    const approvalId = String(notif?.pushData?.approvalId ?? "");
    const rawToken = String(notif?.pushData?.token ?? "");
    expect(approvalId).toBeTruthy();
    expect(rawToken).toBeTruthy();
    expect(notif?.actionUrl).toBe(`/#/approvals/${encodeURIComponent(approvalId)}`);
    expect(h.manager.countPending()).toBe(1);

    // Reject wrong token without mutating pending state
    const badRes = await h.manager.resolve({
      approvalId,
      action: "approve",
      resolvedBy: `approval_token:${approvalId}`,
      token: "wrong-token",
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.unauthorized).toBe(true);
    expect(h.manager.countPending()).toBe(1);

    // Valid token resolves and wakes up Mode A waiter
    const okRes = await h.manager.resolve({
      approvalId,
      action: "approve",
      resolvedBy: `approval_token:${approvalId}`,
      token: rawToken,
      note: "confirmed from push notification",
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.alreadyResolved).toBe(false);
    expect(okRes.chosenAction).toBe("approve");
    expect(h.manager.countPending()).toBe(0);

    const waitResult = await waitPromise;
    expect(waitResult.status).toBe("resolved");
    expect(waitResult.action).toBe("approve");
    expect(waitResult.note).toBe("confirmed from push notification");

    // Token hash must be cleared in DB after resolution
    const stored = h.approvalRepo.getById(approvalId);
    expect(stored?.tokenHash).toBeUndefined();

    // Replay / second device click is idempotent
    const replayRes = await h.manager.resolve({
      approvalId,
      action: "cancel",
      resolvedBy: "admin",
    });
    expect(replayRes.ok).toBe(true);
    expect(replayRes.alreadyResolved).toBe(true);
    expect(replayRes.chosenAction).toBe("approve");
  });

  it("Mode A: cancels pending approval when run is stopped via cancelByRunId or AbortSignal", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    // 1. cancelByRunId
    const p1 = h.manager.waitForApproval(
      {
        title: "Need approval 1",
        actions: [{ id: "ok", label: "OK" }],
        timeoutMs: 60_000,
      },
      { runId: "run-stop-1" },
    );
    const cancelledCount = h.manager.cancelByRunId("run-stop-1", "Run stopped by user");
    expect(cancelledCount).toBe(1);
    const res1 = await p1;
    expect(res1.status).toBe("cancelled");
    expect(res1.note).toBe("Run stopped by user");

    // 2. AbortSignal
    const ac = new AbortController();
    const p2 = h.manager.waitForApproval(
      {
        title: "Need approval 2",
        actions: [{ id: "ok", label: "OK" }],
        timeoutMs: 60_000,
      },
      { runId: "run-abort-2", signal: ac.signal },
    );
    ac.abort();
    const res2 = await p2;
    expect(res2.status).toBe("cancelled");
    expect(h.manager.countPending()).toBe(0);
  });

  it("Mode B: triggers follow-up script once and stays idempotent on duplicate resolve", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const triggerSpy = vi.fn(async () => ({ runId: "run-triggered-99" }));
    h.manager.setTriggerScriptHandler(triggerSpy);

    const receipt = await h.manager.requestApproval(
      {
        title: "Confirm follow-up workflow",
        body: "Pending items are ready. Run the follow-up task?",
        actions: [
          {
            id: "approve",
            label: "Confirm",
            style: "primary",
            runScript: {
              scriptId: "sample-followup-task",
              params: { batchId: "batch-42" },
            },
          },
          { id: "ignore", label: "Ignore" },
        ],
        ttlMs: 3600_000,
      },
      { scriptId: "sample-checker", runId: "run-checker-1" },
    );

    expect(receipt.approvalId).toBeTruthy();
    expect(receipt.expiresAt).toBeGreaterThan(Date.now());

    const r1 = await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "approve",
      resolvedBy: "admin",
    });
    expect(r1.ok).toBe(true);
    expect(r1.alreadyResolved).toBe(false);
    expect(r1.triggeredRunId).toBe("run-triggered-99");
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith({
      scriptId: "sample-followup-task",
      params: { batchId: "batch-42" },
    });

    // Duplicate click from another device must not re-trigger the script
    const r2 = await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "approve",
      resolvedBy: "admin",
    });
    expect(r2.ok).toBe(true);
    expect(r2.alreadyResolved).toBe(true);
    expect(r2.triggeredRunId).toBe("run-triggered-99");
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });

  it("NotificationService bypassRules delivers approval notifications despite non-matching rules and quiet hours", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    // Create an enabled webhook channel
    h.notificationRepo.upsertChannel({
      channelId: "ch-test-1",
      name: "Test Webhook",
      type: "webhook",
      enabled: true,
      config: { url: "https://example.invalid/hook" },
    });

    // Configure a strict rule that ONLY allows run.failed (NOT approval.requested)
    h.ruleRepo.upsert({
      ruleId: "rule-only-failed",
      name: "Only run.failed",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "error",
      targetIds: [],
      channelIds: ["ch-test-1"],
      cooldownSeconds: 0,
      quietStart: "00:00",
      quietEnd: "23:59",
    });

    const delivered: NotificationEvent[] = [];
    const fakeAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send(_ch, event) {
        delivered.push(event);
      },
    };
    const adapters = new Map<NotificationChannelType, NotificationChannelAdapter>([
      ["webhook", fakeAdapter],
    ]);

    const service = new NotificationService({
      notificationRepo: h.notificationRepo,
      ruleRepo: h.ruleRepo,
      adapters,
      // Quiet hours active all day
      quietHours: [0, 24],
    });

    // Normal non-matching info event should be suppressed
    await service.emit({
      title: "Normal info",
      body: "should be suppressed",
      severity: "info",
      ts: Date.now(),
      metadata: { eventType: "run.finished" },
    });
    expect(delivered).toHaveLength(0);

    // Approval event with bypassRules: true MUST be delivered
    await service.emit({
      title: "Approval needed",
      body: "Confirm pending operation?",
      severity: "info",
      bypassRules: true,
      ts: Date.now(),
      metadata: { eventType: "approval.requested" },
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.title).toBe("Approval needed");
  });

  it("WebhookNotificationAdapter strips pushData and bypassRules so approval tokens never leak", async () => {
    const postedBodies: string[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      postedBodies.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    };

    const adapter = new WebhookNotificationAdapter({
      fetchImpl: mockFetch,
      getPublicBaseUrl: () => "https://pilot.local",
    });

    await adapter.send(
      {
        channelId: "wh-1",
        name: "External Hook",
        type: "webhook",
        enabled: true,
        config: { url: "https://example.invalid/webhook" },
        updatedAt: Date.now(),
      },
      {
        title: "Confirm deployment step",
        body: "Ready to proceed",
        severity: "info",
        actionUrl: "/#/approvals/apr-secret-1",
        bypassRules: true,
        pushData: {
          approvalId: "apr-secret-1",
          token: "super-secret-one-time-token",
        },
        ts: Date.now(),
      },
    );

    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0]).not.toContain("super-secret-one-time-token");
    const parsed = JSON.parse(postedBodies[0] ?? "{}") as Record<string, unknown>;
    expect(parsed.pushData).toBeUndefined();
    expect(parsed.bypassRules).toBeUndefined();
    expect(parsed.actionUrl).toBe("https://pilot.local/#/approvals/apr-secret-1");
  });

  it("enforces max 3 approvals per run and cleans up orphaned wait approvals on restart", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    // Create 3 async approvals under the same runId
    for (let i = 1; i <= 3; i += 1) {
      await h.manager.requestApproval(
        {
          title: `Async step ${i}`,
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-quota-1" },
      );
    }

    // 4th approval for the same runId must be rejected
    await expect(
      h.manager.requestApproval(
        {
          title: "Async step 4",
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-quota-1" },
      ),
    ).rejects.toThrow(/quota exceeded/i);

    // Simulate an orphaned mode='wait' approval persisted before server restart
    const orphanWait = h.approvalRepo.create({
      mode: "wait",
      title: "Orphaned wait approval",
      body: "Left over from prior process",
      actions: [{ id: "ok", label: "OK" }],
      runId: "run-old-process",
      expiresAt: Date.now() + 60_000,
    });

    const cleaned = h.manager.cancelOrphanedWaitApprovals();
    expect(cleaned).toBe(1);
    expect(h.approvalRepo.getById(orphanWait.approvalId)?.status).toBe("cancelled");
    // The 3 async approvals must survive restart untouched
    expect(h.manager.countPending()).toBe(3);
  });

  it("concurrent resolve calls only win CAS once and trigger follow-up script once", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const triggerSpy = vi.fn(async () => ({ runId: "run-cas-triggered" }));
    h.manager.setTriggerScriptHandler(triggerSpy);

    const receipt = await h.manager.requestApproval(
      {
        title: "Concurrent decision test",
        actions: [
          {
            id: "approve",
            label: "Approve",
            runScript: { scriptId: "sample-worker" },
          },
          { id: "deny", label: "Deny" },
        ],
      },
      { runId: "run-cas-origin" },
    );

    const [a, b] = await Promise.all([
      h.manager.resolve({
        approvalId: receipt.approvalId,
        action: "approve",
        resolvedBy: "device-a",
      }),
      h.manager.resolve({
        approvalId: receipt.approvalId,
        action: "approve",
        resolvedBy: "device-b",
      }),
    ]);

    const winners = [a, b].filter((r) => !r.alreadyResolved);
    const duplicates = [a, b].filter((r) => r.alreadyResolved);
    expect(winners).toHaveLength(1);
    expect(duplicates).toHaveLength(1);
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });
});
