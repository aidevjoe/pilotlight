import { defineScript } from "@pilot/script-sdk";

interface PatrolParams extends Record<string, unknown> {
  targetText?: string;
  cooldownSec?: number;
}

/**
 * Parse a countdown from on-screen text, supporting common formats:
 * - "15 min" / "3 minutes"
 * - "05:30" / "00:12:45"
 */
function parseCooldownSeconds(texts: string[]): number | undefined {
  for (const text of texts) {
    const minMatch = text.match(/(\d+)\s*(?:min(?:ute)?s?|m)\b/i);
    if (minMatch) {
      return Math.max(30, Number(minMatch[1]) * 60);
    }
    const hmsMatch = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
    if (hmsMatch) {
      const a = Number(hmsMatch[1]);
      const b = Number(hmsMatch[2]);
      const c = hmsMatch[3] ? Number(hmsMatch[3]) : undefined;
      const total = c !== undefined ? a * 3600 + b * 60 + c : a * 60 + b;
      if (total > 0) {
        return Math.max(30, total);
      }
    }
  }
  return undefined;
}

/** Compute tomorrow at 08:05 local time to reschedule once daily rewards are exhausted. */
function tomorrowMorningAt805(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 5, 0, 0);
  return d.getTime();
}

/**
 * Example 02: Cooldown patrol and error handling
 *
 * Key patterns:
 * 1. Use `source: "full"` to read custom-rendered Canvas screens;
 * 2. Send a notification and return `status: "blocked"` on captcha/security prompts;
 * 3. Parse on-screen countdowns and return `nextRunAfterSec` / `nextRunAt` for dynamic scheduling;
 * 4. Respect `ctx.signal.aborted` for prompt cancellation and timeouts.
 */
export default defineScript<PatrolParams>({
  async run(ctx) {
    if (ctx.signal.aborted) {
      return { status: "skipped", reason: "Task was cancelled before starting" };
    }

    const targetText = ctx.params.targetText ?? "Claim";
    const fallbackCooldownSec = ctx.params.cooldownSec ?? 900;

    // Custom Canvas screens often have sparse UI trees; full-page OCR is most reliable
    const snap = await ctx.screen.read({ source: "full" });
    const texts = snap.nodes.map((n) => n.text.trim()).filter(Boolean);
    ctx.log.debug("Cooldown patrol screen scan completed", {
      pkg: snap.packageName,
      textCount: texts.length,
    });

    // Branch A: Security verification / captcha detected — alert operator and block
    if (
      texts.some((t) => /captcha|verify|security check|slide to verify/i.test(t))
    ) {
      ctx.log.decide(
        "Pausing patrol",
        "Detected security verification prompt; manual intervention required",
        { texts },
      );
      await ctx.notify.send({
        title: "Security Verification Required",
        body: `App ${snap.packageName} triggered a verification prompt. Open live cast to resolve and resume.`,
        level: "warn",
      });
      return {
        status: "blocked",
        reason: "Security verification detected; alert sent for manual intervention",
      };
    }

    // Branch B: Daily quota exhausted — schedule for tomorrow at 08:05
    if (texts.some((t) => /come back tomorrow|claimed today|daily limit/i.test(t))) {
      const nextRunAt = tomorrowMorningAt805();
      ctx.log.decide("Finished patrol for today", "Daily quota exhausted on screen", {
        nextRunAt: new Date(nextRunAt).toISOString(),
      });
      return {
        status: "claimed",
        nextRunAt,
        reason: "Daily quota exhausted; scheduled next run for tomorrow at 08:05",
      };
    }

    // Branch C: Target reward button found — tap it and enter next cooldown
    const targetNode = snap.nodes.find((n) => n.text.includes(targetText));
    if (targetNode) {
      // Physical input and KV persistence are handled centrally by platform dry-run mode
      ctx.log.act(`Tapping "${targetNode.text}"`, "Reward is ready to claim", targetNode.center);
      await ctx.device.click(targetNode.center.x, targetNode.center.y);
      await ctx.sleep(800);

      const today = new Date().toISOString().slice(0, 10);
      const key = `claims:${today}`;
      const count = Number((await ctx.store.get<number>(key)) ?? 0) + 1;
      await ctx.store.set(key, count);

      return {
        status: "claimed",
        nextRunAfterSec: fallbackCooldownSec,
        summary: `Claimed "${targetNode.text}" (${count} today)`,
        data: { claimedText: targetNode.text, todayCount: count },
      };
    }

    // Branch D: No claimable button found — parse countdown or fall back to default cooldown
    const parsedSec = parseCooldownSeconds(texts);
    const waitSec = parsedSec ?? fallbackCooldownSec;
    ctx.log.decide(
      `Entering cooldown for ${waitSec}s`,
      parsedSec
        ? "Parsed countdown text from screen"
        : "No claimable button found; using fallback cooldown",
      { parsedSec, waitSec },
    );

    return {
      status: "waiting",
      nextRunAfterSec: waitSec,
      reason: parsedSec
        ? `Countdown active; retrying in ${waitSec}s`
        : `No claimable reward yet; rechecking in ${waitSec}s`,
    };
  },
});
