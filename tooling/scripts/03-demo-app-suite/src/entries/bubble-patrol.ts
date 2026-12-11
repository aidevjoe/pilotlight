import { defineScript } from "@pilot/script-sdk";
import { ensureDemoAppForeground } from "../common/navigation.js";

interface BubblePatrolParams extends Record<string, unknown> {
  fallbackCooldownSec?: number;
}

export const bubblePatrol = defineScript<BubblePatrolParams>({
  async run(ctx) {
    const fallbackCooldownSec = ctx.params.fallbackCooldownSec ?? 600;

    const snap = await ensureDemoAppForeground(ctx);
    const bubble = snap.nodes.find((n) => /collect|claim/i.test(n.text));

    if (bubble) {
      // Physical taps are automatically skipped during platform dry runs
      ctx.log.act(`Tapping reward bubble "${bubble.text}"`, "Bubble is ready", bubble.center);
      await ctx.device.click(bubble.center.x, bubble.center.y);
      await ctx.sleep(500);

      return {
        status: "claimed",
        nextRunAfterSec: fallbackCooldownSec,
        summary: `Collected bubble "${bubble.text}"; next patrol in ${fallbackCooldownSec}s`,
        data: { text: bubble.text },
      };
    }

    if (snap.nodes.some((n) => /come back tomorrow/i.test(n.text))) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(8, 0, 0, 0);
      return {
        status: "waiting",
        nextRunAt: tomorrow.getTime(),
        reason: "All bubbles collected for today; scheduled for tomorrow at 08:00",
      };
    }

    return {
      status: "waiting",
      nextRunAfterSec: fallbackCooldownSec,
      reason: `No claimable bubble detected; rechecking in ${fallbackCooldownSec}s`,
    };
  },
});
