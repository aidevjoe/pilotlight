import { defineHeadlessScript } from "@pilot/script-sdk";

type DemoMode = "both" | "wait" | "async";

interface InteractiveApprovalDemoParams extends Record<string, unknown> {
  mode?: DemoMode;
  taskName?: string;
  waitTimeoutSec?: number;
  asyncTtlMin?: number;
  followUpScriptId?: string;
}

/**
 * Example 06: Interactive Approvals & Form Inputs (`ctx.interact` + `onApproval`)
 *
 * Demonstrates both approval patterns supported by Pilotlight:
 *
 * 1. Mode A — `ctx.interact.waitForApproval(...)` (Synchronous / Blocking):
 *    - Suspends the current script run until the user fills out optional form
 *      fields and clicks an action button in the Console Approvals page
 *      (`/#/approvals`), or clicks a quick action button from a Web Push
 *      notification (when no `fields` are declared).
 *    - Returns `{ action, values }`; `password` field values are automatically
 *      registered with the sandbox log redactor.
 *
 * 2. Mode B — `ctx.interact.requestApproval(...)` (Asynchronous / Non-blocking):
 *    - Persists an approval card with optional form fields and a clean `payload`
 *      context snapshot, sends a Web Push notification, and returns immediately
 *      without holding a run slot.
 *    - Actions marked `callback: true` automatically invoke this script's
 *      `onApproval(ctx, approval)` lifecycle hook, passing `{ approvalId, action,
 *      values, payload, resolvedBy, sourceRunId }` without polluting `ctx.params`.
 *    - Set `followUpScriptId` to trigger another script instead via `runScript`.
 *
 * Quick local test tips:
 * - Local mock run (no server required):
 *     npm run dev:run -- scripts/06-interactive-approval-demo --headless
 * - Live Web Push test in Chrome on localhost:
 *     1) Set `publicBaseUrl` in Settings -> General (e.g. http://localhost:8080)
 *     2) Subscribe to Web Push in Notifications -> Browser Push
 *     3) Push or install this script and run it in the Console
 */
export default defineHeadlessScript<InteractiveApprovalDemoParams>({
  async run(ctx) {
    const mode: DemoMode =
      ctx.params.mode === "wait" || ctx.params.mode === "async" ? ctx.params.mode : "both";
    const taskName = (ctx.params.taskName || "Daily Cleanup").trim() || "Daily Cleanup";
    const waitTimeoutSec = Math.max(
      10,
      Math.min(300, Number(ctx.params.waitTimeoutSec ?? 120) || 120),
    );
    const asyncTtlMin = Math.max(5, Math.min(10080, Number(ctx.params.asyncTtlMin ?? 60) || 60));
    const followUpScriptId = ctx.params.followUpScriptId?.trim() ?? "";

    ctx.log.info("Starting interactive approval demo", {
      mode,
      taskName,
      waitTimeoutSec,
      asyncTtlMin,
      followUpScriptId: followUpScriptId || "(onApproval callback)",
      dryRun: ctx.run.dryRun,
    });

    const summaryParts: string[] = [];
    const output: Record<string, unknown> = {
      mode,
      taskName,
      dryRun: ctx.run.dryRun,
    };

    // -------------------------------------------------------------------------
    // Mode A: Synchronous approval with interactive form inputs
    // -------------------------------------------------------------------------
    if (mode === "both" || mode === "wait") {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "Aborted before Mode A approval" };
      }

      const waitResult = await ctx.log.step("Mode A: waitForApproval", async () => {
        // Approval notifications bypass quiet hours and regular notification rules
        // so time-sensitive prompts reach subscribed devices immediately.
        return ctx.interact.waitForApproval({
          title: `Confirm task execution (${taskName})`,
          body: [
            `Task "${taskName}" is ready to run.`,
            "Choose the execution scope and optionally enter a verification code before continuing.",
          ].join("\n"),
          level: "info",
          timeoutMs: waitTimeoutSec * 1000,
          attachments: [
            {
              qrText: `pilotlight://demo-approval?task=${encodeURIComponent(taskName)}`,
              caption: "Sample QR attachment (auto-redacted after resolution)",
              redactOnResolve: true,
            },
          ],
          fields: [
            {
              id: "scope",
              label: "Execution Scope",
              type: "select",
              required: true,
              default: "standard",
              options: [
                { value: "standard", label: "Standard" },
                { value: "full", label: "Full" },
              ],
            },
            {
              id: "confirmCode",
              label: "Verification Code",
              type: "password",
              placeholder: "Auto-redacted in logs & history",
              description: "Optional demo secret showing automatic password redaction.",
            },
            {
              id: "sendSummary",
              label: "Send completion summary",
              type: "boolean",
              default: true,
            },
          ],
          actions: [
            { id: "proceed", label: "Proceed", style: "primary" },
            { id: "skip", label: "Skip for now", style: "default", skipValidation: true },
          ],
        });
      });

      output.modeA = {
        approvalId: waitResult.approvalId,
        status: waitResult.status,
        action: waitResult.action ?? null,
        values: waitResult.values ?? null,
        resolvedBy: waitResult.resolvedBy ?? null,
        waitedMs: waitResult.waitedMs,
      };

      if (waitResult.status === "resolved") {
        const receivedValues = waitResult.values ?? {};
        const scope =
          typeof receivedValues.scope === "string" ? receivedValues.scope : "(unset)";
        const sendSummary =
          typeof receivedValues.sendSummary === "boolean"
            ? receivedValues.sendSummary
            : "(unset)";
        const confirmCode =
          typeof receivedValues.confirmCode === "string" ? receivedValues.confirmCode : "";

        ctx.log.decide(
          `Mode A resolved with '${waitResult.action}'`,
          "Decision and form inputs received from user",
          {
            approvalId: waitResult.approvalId,
            action: waitResult.action,
            resolvedBy: waitResult.resolvedBy,
            waitedMs: waitResult.waitedMs,
            values: receivedValues,
          },
        );
        ctx.log.info(
          `Received interactive input — action=${waitResult.action}, scope=${scope}, sendSummary=${String(sendSummary)}, confirmCode=${confirmCode ? `${confirmCode} (length=${confirmCode.length}, auto-redacted)` : "(empty)"}`,
          {
            approvalId: waitResult.approvalId,
            action: waitResult.action,
            resolvedBy: waitResult.resolvedBy,
            waitedMs: waitResult.waitedMs,
            scope,
            sendSummary,
            confirmCodeProvided: confirmCode.length > 0,
            confirmCodeLength: confirmCode.length,
            confirmCode: confirmCode || "(empty)",
          },
        );
        summaryParts.push(`Mode A: ${waitResult.action}`);
      } else if (waitResult.status === "timeout") {
        ctx.log.warn("Mode A approval timed out without a response", {
          approvalId: waitResult.approvalId,
          waitedMs: waitResult.waitedMs,
        });
        summaryParts.push("Mode A: timeout");
      } else {
        ctx.log.warn("Mode A approval was cancelled", {
          approvalId: waitResult.approvalId,
          note: waitResult.note,
        });
        summaryParts.push("Mode A: cancelled");
      }
    }

    // -------------------------------------------------------------------------
    // Mode B: Asynchronous approval — create card and return immediately
    // -------------------------------------------------------------------------
    if (mode === "both" || mode === "async") {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "Aborted before Mode B approval" };
      }

      const receipt = await ctx.log.step("Mode B: requestApproval", async () => {
        return ctx.interact.requestApproval({
          title: `Follow-up action confirmation (${taskName})`,
          body: followUpScriptId
            ? `Fill out the options and approve to trigger '${followUpScriptId}', or dismiss to close.`
            : "This asynchronous approval does not hold a run slot. Fill out the options and click Run Follow-up to invoke onApproval(ctx, approval).",
          level: "warn",
          ttlMs: asyncTtlMin * 60_000,
          payload: {
            taskName,
            triggeredByDemo: true,
          },
          fields: [
            {
              id: "priority",
              label: "Priority",
              type: "select",
              required: true,
              default: "normal",
              options: [
                { value: "normal", label: "Normal" },
                { value: "high", label: "High" },
              ],
            },
            {
              id: "note",
              label: "Note",
              type: "text",
              placeholder: "Optional note passed to approval.values.note",
            },
            {
              id: "passcode",
              label: "Passcode",
              type: "password",
              placeholder: "Optional secret (auto-redacted in callback logs)",
            },
          ],
          actions: [
            followUpScriptId
              ? {
                  id: "confirm",
                  label: "Run Follow-up",
                  style: "primary",
                  runScript: {
                    scriptId: followUpScriptId,
                  },
                }
              : {
                  id: "confirm",
                  label: "Run Follow-up",
                  style: "primary",
                  callback: true,
                },
            {
              id: "dismiss",
              label: "Dismiss",
              style: "danger",
              confirm: true,
              skipValidation: true,
            },
          ],
        });
      });

      output.modeB = {
        approvalId: receipt.approvalId,
        expiresAt: receipt.expiresAt,
        followUpScriptId: followUpScriptId || "(onApproval callback)",
      };

      ctx.log.info("Mode B asynchronous approval created", {
        approvalId: receipt.approvalId,
        expiresAt: new Date(receipt.expiresAt).toISOString(),
        followUpTarget: followUpScriptId || "(onApproval callback)",
      });
      summaryParts.push(`Mode B: ${receipt.approvalId}`);
    }

    // Persist structured summary output so it is visible in Run History
    ctx.run.setOutput(output);

    return {
      status: "done",
      summary: summaryParts.join(" · "),
      output,
    };
  },

  // ---------------------------------------------------------------------------
  // Mode B lifecycle callback: invoked automatically when the user selects an
  // action marked `callback: true` (or `runScript` targeting this script).
  // `ctx.params` remains untouched; approval metadata arrives cleanly via the
  // second argument `approval` (and is also available at `ctx.approval`).
  // ---------------------------------------------------------------------------
  async onApproval(ctx, approval) {
    const taskName =
      typeof approval.payload?.taskName === "string" && approval.payload.taskName.trim()
        ? approval.payload.taskName.trim()
        : (ctx.params.taskName || "Daily Cleanup").trim() || "Daily Cleanup";
    const priority =
      typeof approval.values?.priority === "string" && approval.values.priority.trim()
        ? approval.values.priority.trim()
        : "(unset)";
    const note =
      typeof approval.values?.note === "string" && approval.values.note.trim()
        ? approval.values.note.trim()
        : "(empty)";
    const passcode = typeof approval.values?.passcode === "string" ? approval.values.passcode : "";
    const sourceRunId = approval.sourceRunId ?? "(unknown)";

    ctx.log.decide(
      `Mode B onApproval invoked with '${approval.action}'`,
      "Continuing task workflow via dedicated onApproval hook",
      {
        approvalId: approval.approvalId,
        action: approval.action,
        resolvedBy: approval.resolvedBy,
        sourceRunId,
        taskName,
        priority,
        note,
        passcodeProvided: passcode.length > 0,
      },
    );
    ctx.log.info(
      `Received Mode B approval — action=${approval.action}, taskName=${taskName}, priority=${priority}, note=${note}, passcode=${passcode ? `${passcode} (length=${passcode.length}, auto-redacted)` : "(empty)"}`,
      {
        approvalId: approval.approvalId,
        action: approval.action,
        sourceRunId,
        taskName,
        priority,
        note,
        passcodeProvided: passcode.length > 0,
        passcodeLength: passcode.length,
        passcode: passcode || "(empty)",
      },
    );

    const callbackOutput = {
      approvalId: approval.approvalId,
      action: approval.action,
      taskName,
      sourceRunId,
      priority,
      note,
      passcodeProvided: passcode.length > 0,
      completedAt: new Date().toISOString(),
      dryRun: ctx.run.dryRun,
    };
    ctx.run.setOutput(callbackOutput);

    return {
      status: "done",
      summary: `Mode B follow-up completed (${taskName} · ${priority})`,
      output: callbackOutput,
    };
  },
});
