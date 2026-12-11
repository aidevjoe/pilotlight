import { defineHeadlessScript } from "@pilot/script-sdk";

interface HeadlessMonitorParams extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
  cooldownSec?: number;
  recoveryScriptId?: string;
  dryRun?: boolean;
}

/**
 * Example 05: Headless (no-device) protocol & patrol script
 *
 * Best for: HTTP API check-ins, webhook/endpoint monitoring, and multi-account credential tasks
 * that run directly in the L2 sandbox without binding any physical Android/iOS device.
 *
 * Uses defineHeadlessScript() so TypeScript omits device/screen/waitForHuman at compile time.
 */
export default defineHeadlessScript<HeadlessMonitorParams>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const endpoint = ctx.params.endpointUrl?.trim() ?? "";
    const cooldownSec = Math.max(60, Math.min(86400, Number(ctx.params.cooldownSec ?? 900) || 900));
    const isDryRun = Boolean(ctx.params.dryRun || ctx.run.dryRun);

    const accounts = await ctx.env.list(envName);
    const nonce = ctx.crypto.randomUUID();
    const signature = ctx.crypto.hmac("sha256", "pilotlight-demo-key", `${envName}:${nonce}`);
    const prevCount = Number((await ctx.store.get<number>("patrolCount")) ?? 0);
    const nextCount = prevCount + 1;
    await ctx.store.set("patrolCount", nextCount, { ttlSec: 86400 });

    ctx.log.decide(
      `Headless patrol #${nextCount} initialized`,
      `Loaded ${accounts.length} active credential(s) from env '${envName}'`,
      {
        targetKind: ctx.run.targetKind,
        targetId: ctx.run.targetId,
        dryRun: isDryRun,
        nonce,
        signaturePrefix: signature.slice(0, 12),
      },
    );

    if (!endpoint || isDryRun) {
      ctx.log.info("Skipping outbound HTTP call (endpointUrl empty or dry-run enabled)", {
        endpoint: endpoint || "(empty)",
        dryRun: isDryRun,
      });
      return {
        status: "waiting",
        nextRunAfterSec: cooldownSec,
        summary: `Headless dry patrol #${nextCount} (${accounts.length} credentials, next in ${cooldownSec}s)`,
        data: { patrolCount: nextCount, accountCount: accounts.length, nonce },
      };
    }

    if (accounts.length === 0) {
      return {
        status: "skipped",
        reason: `No active entries found for env '${envName}'`,
        summary: `Skipped: env '${envName}' has no active credentials`,
      };
    }

    const session = ctx.http.createSession({
      headers: {
        "X-Request-Id": nonce,
        "X-Signature": signature,
      },
    });

    let okCount = 0;
    let expiredCount = 0;

    for (const acc of accounts) {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "Aborted by cancel signal" };
      }

      const res = await session.fetch(endpoint, {
        method: "GET",
        headers: { Authorization: `Bearer ${acc.value}` },
        timeoutMs: 8000,
        retries: 1,
      });

      if (res.status === 401 || res.status === 403) {
        expiredCount += 1;
        await ctx.env.markStatus(acc.id, "expired", `HTTP ${res.status} credential expired`);
        ctx.log.warn("Credential rejected by remote endpoint", {
          envId: acc.id,
          remark: acc.remark,
          status: res.status,
        });
      } else if (res.ok) {
        okCount += 1;
        await ctx.env.markStatus(acc.id, "active");
      }
    }

    if (expiredCount > 0) {
      await ctx.notify.send({
        title: "Headless Credential Alert",
        body: `${expiredCount}/${accounts.length} credential(s) in '${envName}' expired.`,
        level: "warn",
      });

      const recoveryScriptId = ctx.params.recoveryScriptId?.trim();
      if (recoveryScriptId) {
        return {
          status: "blocked",
          reason: `${expiredCount} credential(s) expired; requesting device recovery`,
          summary: `${expiredCount} expired · triggering recovery (${recoveryScriptId})`,
          recovery: {
            scriptId: recoveryScriptId,
            retryAfterRecovery: true,
          },
          data: { patrolCount: nextCount, okCount, expiredCount },
        };
      }
    }

    return {
      status: expiredCount > 0 && okCount === 0 ? "blocked" : "waiting",
      nextRunAfterSec: cooldownSec,
      summary: `Patrol #${nextCount}: ${okCount}/${accounts.length} healthy, ${expiredCount} expired`,
      data: { patrolCount: nextCount, okCount, expiredCount },
    };
  },
});
