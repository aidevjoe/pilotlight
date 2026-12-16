import { defineHeadlessScript } from "@pilot/script-sdk";

type DemoMode = "both" | "wait" | "async";

interface InteractiveApprovalDemoParams extends Record<string, unknown> {
  mode?: DemoMode;
  releaseVersion?: string;
  waitTimeoutSec?: number;
  asyncTtlMin?: number;
  followUpScriptId?: string;
}

/**
 * Example 06: Interactive Approvals & Web Push
 *
 * Demonstrates both approval patterns supported by Pilotlight:
 *
 * 1. Mode A — `ctx.notify.waitForApproval(...)` (Synchronous / Blocking):
 *    - Suspends the current script run until the user clicks an action button
 *      from a Web Push notification or the Console Approvals page (`/#/approvals`).
 *    - Best for short human-in-the-loop checkpoints (seconds to a few minutes)
 *      where subsequent steps in the same script depend on the decision.
 *
 * 2. Mode B — `ctx.notify.requestApproval(...)` (Asynchronous / Non-blocking):
 *    - Persists an approval card, sends a Web Push notification, and returns
 *      immediately without holding a run slot or keeping the worker alive.
 *    - Best for long-lived decisions (minutes to days), optionally chaining into
 *      a follow-up script via `runScript` when the user approves.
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
    const releaseVersion = (ctx.params.releaseVersion || "v2.1.0").trim() || "v2.1.0";
    const waitTimeoutSec = Math.max(
      10,
      Math.min(300, Number(ctx.params.waitTimeoutSec ?? 120) || 120),
    );
    const asyncTtlMin = Math.max(5, Math.min(10080, Number(ctx.params.asyncTtlMin ?? 60) || 60));
    const followUpScriptId = ctx.params.followUpScriptId?.trim() ?? "";

    ctx.log.info("Starting interactive approval demo", {
      mode,
      releaseVersion,
      waitTimeoutSec,
      asyncTtlMin,
      followUpScriptId: followUpScriptId || "(none)",
      dryRun: ctx.run.dryRun,
    });

    const summaryParts: string[] = [];
    const output: Record<string, unknown> = {
      mode,
      releaseVersion,
      dryRun: ctx.run.dryRun,
    };

    // -------------------------------------------------------------------------
    // Mode A: Synchronous approval — suspend and wait for user decision
    // -------------------------------------------------------------------------
    if (mode === "both" || mode === "wait") {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "Aborted before Mode A approval" };
      }

      const waitResult = await ctx.log.step("Mode A: waitForApproval", async () => {
        // Approval notifications bypass quiet hours and regular notification rules
        // so time-sensitive prompts reach subscribed devices immediately.
        return ctx.notify.waitForApproval({
          title: `New version detected (${releaseVersion})`,
          body: [
            `A new release ${releaseVersion} is ready for rollout.`,
            "Choose an action directly from the notification or open the Approvals page to add an optional note.",
          ].join("\n"),
          level: "info",
          timeoutMs: waitTimeoutSec * 1000,
          // Keep the first 2 actions as the primary quick-reply choices so they
          // render cleanly across both desktop Chrome and mobile Web Push.
          actions: [
            { id: "approve", label: "Proceed", style: "primary" },
            { id: "skip", label: "Skip for now", style: "default" },
          ],
        });
      });

      output.modeA = {
        approvalId: waitResult.approvalId,
        status: waitResult.status,
        action: waitResult.action ?? null,
        note: waitResult.note ?? null,
        resolvedBy: waitResult.resolvedBy ?? null,
        waitedMs: waitResult.waitedMs,
      };

      if (waitResult.status === "resolved") {
        ctx.log.decide(
          `Mode A resolved with '${waitResult.action}'`,
          waitResult.note ? `User note: ${waitResult.note}` : "Decision received from user",
          {
            approvalId: waitResult.approvalId,
            resolvedBy: waitResult.resolvedBy,
            waitedMs: waitResult.waitedMs,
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
        // When `followUpScriptId` is configured, clicking "Run Maintenance"
        // automatically launches that enabled script and injects approval context
        // into its run params. Otherwise, the decision is simply recorded.
        const confirmAction = followUpScriptId
          ? {
              id: "confirm",
              label: "Run Maintenance",
              style: "primary" as const,
              runScript: {
                scriptId: followUpScriptId,
                params: {
                  triggeredByDemo: true,
                  releaseVersion,
                },
              },
            }
          : {
              id: "confirm",
              label: "Confirm",
              style: "primary" as const,
            };

        return ctx.notify.requestApproval({
          title: `Scheduled maintenance confirmation (${releaseVersion})`,
          body: followUpScriptId
            ? `Approve to trigger follow-up script '${followUpScriptId}', or dismiss to close this request.`
            : "This asynchronous approval does not hold a run slot. Respond anytime before expiration.",
          level: "warn",
          ttlMs: asyncTtlMin * 60_000,
          actions: [confirmAction, { id: "dismiss", label: "Dismiss", style: "danger" }],
        });
      });

      output.modeB = {
        approvalId: receipt.approvalId,
        expiresAt: receipt.expiresAt,
        followUpScriptId: followUpScriptId || null,
      };

      ctx.log.info("Mode B asynchronous approval created", {
        approvalId: receipt.approvalId,
        expiresAt: new Date(receipt.expiresAt).toISOString(),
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
});
