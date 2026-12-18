import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type {
  NotificationChannelAdapter,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import {
  FeishuNotificationAdapter,
  NotificationService,
  TelegramNotificationAdapter,
  TypedEventBus,
  WebhookNotificationAdapter,
  WeComNotificationAdapter,
} from "@pilot/core";
import {
  ApprovalRepository,
  AuditRepository,
  NotificationRepository,
  NotificationRuleRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlPlaneContext } from "../src/context.js";
import { ApprovalManager } from "../src/execution/approval-manager.js";
import { routePublicChannelApprovalCallback } from "../src/routes/approvals.js";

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
      { action: "approve", title: "Approve", style: "primary" },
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
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.alreadyResolved).toBe(false);
    expect(okRes.chosenAction).toBe("approve");
    expect(h.manager.countPending()).toBe(0);

    const waitResult = await waitPromise;
    expect(waitResult.status).toBe("resolved");
    expect(waitResult.action).toBe("approve");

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

  it("Mode A with fields: validates input, omits push actions, redacts password in DB, and returns raw values to waiter", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const waitPromise = h.manager.waitForApproval(
      {
        title: "Enter verification code & target",
        body: "Provide OTP and select environment",
        fields: [
          { id: "otp", label: "OTP Code", type: "password", required: true },
          {
            id: "env",
            label: "Environment",
            type: "select",
            required: true,
            options: [
              { value: "staging", label: "Staging" },
              { value: "prod", label: "Production" },
            ],
          },
          { id: "retries", label: "Retries", type: "number", default: 2 },
          { id: "notifyMe", label: "Notify Me", type: "boolean", default: true },
          {
            id: "tags",
            label: "Tags",
            type: "multiselect",
            options: [
              { value: "fast", label: "Fast" },
              { value: "safe", label: "Safe" },
            ],
          },
        ],
        actions: [
          { id: "submit", label: "Submit", style: "primary" },
          { id: "skip", label: "Skip", skipValidation: true },
        ],
        timeoutMs: 60_000,
      },
      { scriptId: "otp-script", runId: "run-form-a" },
    );

    // Notification for form approval must NOT include quick action buttons
    expect(h.emittedNotifications).toHaveLength(1);
    expect(h.emittedNotifications[0]?.actions).toBeUndefined();
    const approvalId = String(h.emittedNotifications[0]?.pushData?.approvalId ?? "");

    // Missing required field fails with ValidationError and keeps approval pending
    await expect(
      h.manager.resolve({
        approvalId,
        action: "submit",
        resolvedBy: "admin",
        values: { env: "staging" },
      }),
    ).rejects.toThrow(/OTP Code/i);
    expect(h.manager.countPending()).toBe(1);

    // Invalid option fails with ValidationError
    await expect(
      h.manager.resolve({
        approvalId,
        action: "submit",
        resolvedBy: "admin",
        values: { otp: "654321", env: "invalid-env" },
      }),
    ).rejects.toThrow(/Invalid option/i);
    expect(h.manager.countPending()).toBe(1);

    // Valid submission resolves: DB & public view get redacted password, waiter gets raw password
    const res = await h.manager.resolve({
      approvalId,
      action: "submit",
      resolvedBy: "admin",
      values: {
        otp: "654321",
        env: "prod",
        retries: "3",
        notifyMe: true,
        tags: ["fast", "fast", "safe"],
      },
    });
    expect(res.ok).toBe(true);
    expect(res.responseValues).toEqual({
      otp: "***",
      env: "prod",
      retries: 3,
      notifyMe: true,
      tags: ["fast", "safe"],
    });

    const stored = h.approvalRepo.getById(approvalId);
    expect(stored?.responseValues).toEqual({
      otp: "***",
      env: "prod",
      retries: 3,
      notifyMe: true,
      tags: ["fast", "safe"],
    });

    const waitResult = await waitPromise;
    expect(waitResult.status).toBe("resolved");
    expect(waitResult.action).toBe("submit");
    expect(waitResult.values).toEqual({
      otp: "654321",
      env: "prod",
      retries: 3,
      notifyMe: true,
      tags: ["fast", "safe"],
    });
  });

  it("Mode A with fields: skipValidation allows resolving without required fields", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const waitPromise = h.manager.waitForApproval(
      {
        title: "Need secret token",
        body: "Enter token or skip",
        fields: [{ id: "token", label: "Token", type: "password", required: true }],
        actions: [
          { id: "submit", label: "Submit", style: "primary" },
          { id: "reject", label: "Reject", skipValidation: true },
        ],
      },
      { runId: "run-skip-val" },
    );

    const approvalId = String(h.emittedNotifications[0]?.pushData?.approvalId ?? "");
    const res = await h.manager.resolve({
      approvalId,
      action: "reject",
      resolvedBy: "admin",
    });
    expect(res.ok).toBe(true);
    expect(res.responseValues).toBeUndefined();

    const waitResult = await waitPromise;
    expect(waitResult.status).toBe("resolved");
    expect(waitResult.action).toBe("reject");
    expect(waitResult.values).toBeUndefined();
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
        body: "Please confirm",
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
        body: "Please confirm",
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

  it("Mode B: merges form values into runScript.params, passes redactSecrets, and stays idempotent", async () => {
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
        fields: [
          { id: "reason", label: "Reason", type: "text", required: true },
          { id: "apiSecret", label: "API Secret", type: "password", required: true },
        ],
        actions: [
          {
            id: "approve",
            label: "Confirm",
            style: "primary",
            runScript: {
              scriptId: "sample-followup-task",
              params: { batchId: "batch-42", reason: "default-reason" },
            },
          },
          { id: "ignore", label: "Ignore", skipValidation: true },
        ],
        ttlMs: 3600_000,
      },
      { scriptId: "sample-checker", runId: "run-checker-1" },
    );

    expect(receipt.approvalId).toBeTruthy();
    expect(receipt.expiresAt).toBeGreaterThan(Date.now());
    expect(h.emittedNotifications[0]?.actions).toBeUndefined();

    const r1 = await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "approve",
      resolvedBy: "admin",
      values: { reason: "urgent-release", apiSecret: "sk-super-secret-999" },
    });
    expect(r1.ok).toBe(true);
    expect(r1.alreadyResolved).toBe(false);
    expect(r1.triggeredRunId).toBe("run-triggered-99");
    expect(r1.responseValues).toEqual({
      reason: "urgent-release",
      apiSecret: "***",
    });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(
      {
        scriptId: "sample-followup-task",
        params: {
          batchId: "batch-42",
          reason: "default-reason",
        },
      },
      {
        redactSecrets: ["sk-super-secret-999"],
        approvalContext: {
          approvalId: receipt.approvalId,
          action: "approve",
          values: {
            reason: "urgent-release",
            apiSecret: "sk-super-secret-999",
          },
          resolvedBy: "admin",
          sourceRunId: "run-checker-1",
        },
      },
    );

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
          body: "Confirm",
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
          body: "Confirm",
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
        body: "Confirm",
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

  it("rejects password default values, reserved/invalid field ids, and invalid tokens before field validation", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    // 1. Password field cannot declare default
    await expect(
      h.manager.requestApproval(
        {
          title: "Bad password default",
          body: "Should reject",
          fields: [{ id: "pin", label: "PIN", type: "password", default: "1234" }],
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-sec-1" },
      ),
    ).rejects.toThrow(/Password field 'pin' cannot specify a default value/i);

    // 2. Reserved & invalid field ids rejected
    for (const badId of ["__proto__", "constructor", "toString", "1startsWithDigit", "a-b"]) {
      await expect(
        h.manager.requestApproval(
          {
            title: "Bad field id",
            body: "Should reject",
            fields: [{ id: badId, label: "Bad", type: "text" }],
            actions: [{ id: "ok", label: "OK" }],
          },
          { runId: "run-sec-2" },
        ),
      ).rejects.toThrow(/Invalid approval field id/i);
    }

    // 3. Invalid token must return unauthorized (401) instead of leaking field validation errors (400)
    const receipt = await h.manager.requestApproval(
      {
        title: "Secret form",
        body: "Requires token",
        fields: [{ id: "code", label: "Secret Code", type: "text", required: true }],
        actions: [{ id: "submit", label: "Submit" }],
      },
      { runId: "run-sec-3" },
    );
    const badTokenRes = await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "submit",
      resolvedBy: "token:attacker",
      token: "invalid-token",
      values: {},
    });
    expect(badTokenRes.ok).toBe(false);
    expect(badTokenRes.unauthorized).toBe(true);
  });

  it("Mode B callback & payload: supports callback shorthand, persists payload, keeps params clean, and validates payload", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const triggerSpy = vi.fn(async () => ({ runId: "run-self-callback-1" }));
    h.manager.setTriggerScriptHandler(triggerSpy);

    // 1. callback: true inherits originating scriptId, targetKind, and targetId and passes payload + values via approvalContext
    const receipt = await h.manager.requestApproval(
      {
        title: "Self-callback maintenance",
        body: "Fill window to continue in the same script",
        payload: { taskName: "nightly-sync", attempt: 2 },
        fields: [
          { id: "window", label: "Window", type: "text", required: true },
          { id: "passcode", label: "Passcode", type: "password" },
        ],
        actions: [
          {
            id: "confirm",
            label: "Confirm",
            style: "primary",
            callback: true,
          },
          { id: "dismiss", label: "Dismiss", skipValidation: true },
        ],
      },
      {
        scriptId: "example.interactive-approval-demo",
        runId: "run-origin-self",
        targetKind: "device",
        targetId: "dev-pixel-9",
      },
    );

    const stored = h.approvalRepo.getById(receipt.approvalId);
    expect(stored?.payload).toEqual({ taskName: "nightly-sync", attempt: 2 });

    const res = await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "confirm",
      resolvedBy: "admin",
      values: { window: "off-peak", passcode: "secret-pin-42" },
    });
    expect(res.ok).toBe(true);
    expect(res.triggeredRunId).toBe("run-self-callback-1");
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(
      {
        scriptId: "example.interactive-approval-demo",
        targetKind: "device",
        targetId: "dev-pixel-9",
      },
      {
        redactSecrets: ["secret-pin-42"],
        approvalContext: {
          approvalId: receipt.approvalId,
          action: "confirm",
          values: { window: "off-peak", passcode: "secret-pin-42" },
          payload: { taskName: "nightly-sync", attempt: 2 },
          resolvedBy: "admin",
          sourceRunId: "run-origin-self",
          selfCallback: true,
        },
      },
    );

    // 2. callback: true or runScript without scriptId fails when originating scriptId is unavailable
    await expect(
      h.manager.requestApproval(
        {
          title: "Missing scriptId",
          body: "Should reject",
          actions: [{ id: "confirm", label: "Confirm", callback: true }],
        },
        { runId: "run-no-script-id" },
      ),
    ).rejects.toThrow(/requires originating scriptId to be available/i);

    await expect(
      h.manager.requestApproval(
        {
          title: "Missing scriptId on runScript",
          body: "Should reject",
          actions: [
            {
              id: "confirm",
              label: "Confirm",
              runScript: { params: { step: "next" } },
            },
          ],
        },
        { runId: "run-no-script-id-2" },
      ),
    ).rejects.toThrow(/requires scriptId when originating scriptId is unavailable/i);

    // 3. Invalid payload shapes are rejected
    await expect(
      h.manager.requestApproval(
        {
          title: "Non-object payload",
          body: "Should reject",
          payload: ["bad"] as unknown as Record<string, unknown>,
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-bad-payload-1" },
      ),
    ).rejects.toThrow(/payload must be a plain object/i);

    const reservedPayload = JSON.parse('{"__proto__": {}}') as Record<string, unknown>;
    await expect(
      h.manager.requestApproval(
        {
          title: "Reserved key payload",
          body: "Should reject",
          payload: reservedPayload,
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-bad-payload-2" },
      ),
    ).rejects.toThrow(/Invalid approval payload key/i);

    await expect(
      h.manager.requestApproval(
        {
          title: "Oversized payload",
          body: "Should reject",
          payload: { blob: "x".repeat(17_000) },
          actions: [{ id: "ok", label: "OK" }],
        },
        { runId: "run-bad-payload-3" },
      ),
    ).rejects.toThrow(/exceeds maximum size/i);
  });

  it("lists approvals bidirectionally by runId (originating run and triggered follow-up run)", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    h.manager.setTriggerScriptHandler(async () => ({ runId: "run-followup-42" }));

    const receipt = await h.manager.requestApproval(
      {
        title: "Trigger follow-up",
        body: "Approve to launch follow-up run",
        actions: [{ id: "go", label: "Go", callback: true }],
      },
      { scriptId: "demo-script", runId: "run-origin-42" },
    );
    await h.manager.requestApproval(
      {
        title: "Unrelated approval",
        body: "Other run",
        actions: [{ id: "ok", label: "OK" }],
      },
      { scriptId: "other-script", runId: "run-other-99" },
    );

    await h.manager.resolve({
      approvalId: receipt.approvalId,
      action: "go",
      resolvedBy: "admin",
    });

    const byOrigin = h.manager.list({ runId: "run-origin-42" });
    expect(byOrigin.map((a) => a.approvalId)).toEqual([receipt.approvalId]);

    const byTriggered = h.manager.list({ runId: "run-followup-42" });
    expect(byTriggered.map((a) => a.approvalId)).toEqual([receipt.approvalId]);

    expect(h.manager.list({ runId: "run-missing" })).toEqual([]);
  });

  it("3P channel adapters emit Telegram inline keyboard, Feishu interactive card, and WeCom approval link without leaking tokens", async () => {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      posted.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ ok: true, errcode: 0, code: 0 }), { status: 200 });
    };

    const event: NotificationEvent = {
      title: "Approve release",
      body: "Ready to ship v2.0",
      severity: "info",
      actionUrl: "/#/approvals/apr-3p-1",
      actions: [
        { action: "approve", title: "Approve", style: "primary" },
        { action: "reject", title: "Reject", style: "danger" },
      ],
      pushData: { approvalId: "apr-3p-1", token: "secret-should-not-leak" },
      ts: Date.now(),
    };

    const tgAdapter = new TelegramNotificationAdapter({
      fetchImpl: mockFetch,
      getPublicBaseUrl: () => "https://pilot.local",
    });
    await tgAdapter.send(
      {
        channelId: "ch-tg",
        name: "TG",
        type: "telegram",
        enabled: true,
        config: {
          botToken: "123:abc",
          chatId: "-1001",
          apiBase: "https://example.invalid/tg",
          webhookSecret: "tg-secret",
        },
        updatedAt: Date.now(),
      },
      event,
    );

    const feishuAdapter = new FeishuNotificationAdapter({
      fetchImpl: mockFetch,
      getPublicBaseUrl: () => "https://pilot.local",
    });
    await feishuAdapter.send(
      {
        channelId: "ch-fs",
        name: "Feishu",
        type: "feishu",
        enabled: true,
        config: {
          webhookUrl: "https://example.invalid/feishu",
          verificationToken: "fs-token",
        },
        updatedAt: Date.now(),
      },
      event,
    );

    const wecomAdapter = new WeComNotificationAdapter({
      fetchImpl: mockFetch,
      getPublicBaseUrl: () => "https://pilot.local",
    });
    await wecomAdapter.send(
      {
        channelId: "ch-wc",
        name: "WeCom",
        type: "wecom",
        enabled: true,
        config: { webhookUrl: "https://example.invalid/wecom" },
        updatedAt: Date.now(),
      },
      event,
    );

    expect(posted).toHaveLength(3);
    for (const p of posted) {
      expect(JSON.stringify(p.body)).not.toContain("secret-should-not-leak");
    }
    const tgMarkup = posted[0]?.body.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
    expect(tgMarkup.inline_keyboard[0]?.[0]?.callback_data).toBe("pl:apr:apr-3p-1:approve");
    expect(tgMarkup.inline_keyboard[0]?.[1]?.callback_data).toBe("pl:apr:apr-3p-1:reject");
    expect(tgMarkup.inline_keyboard[1]?.[0]?.url).toBe("https://pilot.local/#/approvals/apr-3p-1");

    expect(posted[1]?.body.msg_type).toBe("interactive");
    const fsCard = posted[1]?.body.card as { elements: Array<{ tag: string }> };
    expect(fsCard.elements.some((el) => el.tag === "action")).toBe(true);

    const wcMd = posted[2]?.body.markdown as { content: string };
    expect(wcMd.content).toContain("https://pilot.local/#/approvals/apr-3p-1");

    // Telegram without webhookSecret must NOT emit broken callback_data buttons (only URL button)
    await tgAdapter.send(
      {
        channelId: "ch-tg-lan",
        name: "TG LAN",
        type: "telegram",
        enabled: true,
        config: {
          botToken: "123:abc",
          chatId: "-1001",
          apiBase: "https://example.invalid/tg",
        },
        updatedAt: Date.now(),
      },
      event,
    );
    const tgLanMarkup = posted[3]?.body.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
    expect(tgLanMarkup.inline_keyboard).toHaveLength(1);
    expect(tgLanMarkup.inline_keyboard[0]?.[0]?.callback_data).toBeUndefined();
    expect(tgLanMarkup.inline_keyboard[0]?.[0]?.url).toBe(
      "https://pilot.local/#/approvals/apr-3p-1",
    );
  });

  it("routePublicChannelApprovalCallback handles Telegram & Feishu interactive callbacks", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    h.notificationRepo.upsertChannel({
      channelId: "tg-1",
      name: "TG",
      type: "telegram",
      enabled: true,
      config: {
        botToken: "999:tok",
        chatId: "555001",
        apiBase: "https://example.invalid/tg",
        webhookSecret: "my-tg-secret",
      },
    });
    h.notificationRepo.upsertChannel({
      channelId: "fs-1",
      name: "Feishu",
      type: "feishu",
      enabled: true,
      config: {
        webhookUrl: "https://example.invalid/feishu",
        verificationToken: "my-fs-token",
      },
    });

    const mockCtx = {
      approvalManager: h.manager,
      notificationRepo: h.notificationRepo,
    } as unknown as ControlPlaneContext;

    function invokeCallback(
      pathname: string,
      bodyObj: Record<string, unknown>,
      headers: Record<string, string> = {},
      fetchImpl?: typeof fetch,
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      return new Promise((resolve, reject) => {
        const raw = Buffer.from(JSON.stringify(bodyObj), "utf8");
        const req = Readable.from([raw]) as unknown as IncomingMessage;
        req.headers = {
          "content-type": "application/json",
          "content-length": String(raw.length),
          ...headers,
        };
        req.socket = { remoteAddress: "127.0.0.1" } as IncomingMessage["socket"];
        const resHeaders = new Map<string, string>();
        let chunks = "";
        let statusCode = 200;
        const res = {
          get statusCode() {
            return statusCode;
          },
          set statusCode(code: number) {
            statusCode = code;
          },
          hasHeader(name: string) {
            return resHeaders.has(name.toLowerCase());
          },
          setHeader(name: string, val: string) {
            resHeaders.set(name.toLowerCase(), String(val));
            return this;
          },
          writeHead(code: number) {
            statusCode = code;
            return this;
          },
          end(payload?: string | Buffer) {
            if (payload) chunks += payload.toString();
            resolve({
              status: statusCode,
              json: chunks ? (JSON.parse(chunks) as Record<string, unknown>) : {},
            });
          },
        } as unknown as ServerResponse;
        routePublicChannelApprovalCallback(
          req,
          res,
          mockCtx,
          "POST",
          new URL(`http://127.0.0.1${pathname}`),
          fetchImpl,
        ).catch(reject);
      });
    }

    const tgBad = await invokeCallback(
      "/api/approvals/callbacks/telegram/tg-1",
      { callback_query: { id: "q1" } },
      { "x-telegram-bot-api-secret-token": "wrong" },
    );
    expect(tgBad.status).toBe(401);

    const receiptTg = await h.manager.requestApproval(
      {
        title: "TG approval",
        body: "Confirm via TG",
        actions: [{ id: "confirm", label: "Confirm", style: "primary" }],
      },
      { runId: "run-tg-cb" },
    );
    const tgCalls: string[] = [];
    const tgFetch: typeof fetch = async (input) => {
      tgCalls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const tgOk = await invokeCallback(
      "/api/approvals/callbacks/telegram/tg-1",
      {
        callback_query: {
          id: "cbq-1",
          data: `pl:apr:${receiptTg.approvalId}:confirm`,
          from: { id: 42, username: "alice" },
          message: { message_id: 77, chat: { id: 555001 } },
        },
      },
      { "x-telegram-bot-api-secret-token": "my-tg-secret" },
      tgFetch,
    );
    expect(tgOk.status).toBe(200);
    expect(tgOk.json.ok).toBe(true);
    expect(tgOk.json.chosenAction).toBe("confirm");
    expect(h.approvalRepo.getById(receiptTg.approvalId)?.status).toBe("resolved");
    expect(h.approvalRepo.getById(receiptTg.approvalId)?.resolvedBy).toBe("telegram:alice");
    expect(tgCalls.some((u) => u.endsWith("/answerCallbackQuery"))).toBe(true);
    expect(tgCalls.some((u) => u.endsWith("/editMessageReplyMarkup"))).toBe(true);

    const fsChallenge = await invokeCallback("/api/approvals/callbacks/feishu/fs-1", {
      type: "url_verification",
      token: "my-fs-token",
      challenge: "chal-123",
    });
    expect(fsChallenge.status).toBe(200);
    expect(fsChallenge.json.challenge).toBe("chal-123");

    const receiptFs = await h.manager.requestApproval(
      {
        title: "Feishu approval",
        body: "Confirm via Feishu",
        actions: [{ id: "approve", label: "Approve", style: "primary" }],
      },
      { runId: "run-fs-cb" },
    );
    const fsOk = await invokeCallback("/api/approvals/callbacks/feishu/fs-1", {
      schema: "2.0",
      header: { token: "my-fs-token" },
      event: {
        operator: { open_id: "ou_tester" },
        action: {
          value: {
            pilot: "approval",
            approvalId: receiptFs.approvalId,
            action: "approve",
          },
        },
      },
    });
    expect(fsOk.status).toBe(200);
    expect((fsOk.json.toast as { type: string }).type).toBe("success");
    expect((fsOk.json.card as { type: string }).type).toBe("raw");
    expect(h.approvalRepo.getById(receiptFs.approvalId)?.status).toBe("resolved");
    expect(h.approvalRepo.getById(receiptFs.approvalId)?.resolvedBy).toBe("feishu:ou_tester");
  });

  it("clearHistory clears finished approvals while preserving pending ones", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.manager.dispose();
      h.db.close();
    });

    const pendingReceipt = await h.manager.requestApproval(
      {
        title: "Still pending",
        body: "Keep me",
        actions: [{ id: "ok", label: "OK" }],
      },
      { runId: "run-clear-1" },
    );
    const resolvedReceipt = await h.manager.requestApproval(
      {
        title: "Resolved item",
        body: "Clear me",
        actions: [{ id: "ok", label: "OK" }],
      },
      { runId: "run-clear-2" },
    );
    const cancelledReceipt = await h.manager.requestApproval(
      {
        title: "Cancelled item",
        body: "Clear me too",
        actions: [{ id: "ok", label: "OK" }],
      },
      { runId: "run-clear-3" },
    );

    await h.manager.resolve({
      approvalId: resolvedReceipt.approvalId,
      action: "ok",
      resolvedBy: "admin",
    });
    h.manager.cancel(cancelledReceipt.approvalId, "admin");

    expect(h.manager.countPending()).toBe(1);
    expect(h.manager.countFinished()).toBe(2);

    // Clear only cancelled records first
    expect(await h.manager.clearHistory({ status: "cancelled", actor: "admin" })).toBe(1);
    expect(h.manager.countFinished()).toBe(1);
    expect(h.approvalRepo.getById(cancelledReceipt.approvalId)).toBeUndefined();
    expect(h.approvalRepo.getById(resolvedReceipt.approvalId)).toBeDefined();
    expect(h.approvalRepo.getById(pendingReceipt.approvalId)).toBeDefined();

    // Clear remaining finished records
    expect(await h.manager.clearHistory({ actor: "admin" })).toBe(1);
    expect(h.manager.countFinished()).toBe(0);
    expect(h.manager.countPending()).toBe(1);
    expect(h.approvalRepo.getById(pendingReceipt.approvalId)?.status).toBe("pending");
  });
});
