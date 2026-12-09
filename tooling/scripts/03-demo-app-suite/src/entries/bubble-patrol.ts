import { defineScript } from "@pilot/script-sdk";
import { ensureDemoAppForeground } from "../common/navigation.js";

interface BubblePatrolParams extends Record<string, unknown> {
  fallbackCooldownSec?: number;
}

export const bubblePatrol = defineScript<BubblePatrolParams>({
  async run(ctx) {
    const fallbackCooldownSec = ctx.params.fallbackCooldownSec ?? 600;

    const snap = await ensureDemoAppForeground(ctx);
    const bubble = snap.nodes.find((n) => n.text.includes("领气泡") || n.text.includes("领取"));

    if (bubble) {
      // 试运行时平台会跳过物理点击
      ctx.log.act(`点击奖励气泡「${bubble.text}」`, "气泡已就绪", bubble.center);
      await ctx.device.click(bubble.center.x, bubble.center.y);
      await ctx.sleep(500);

      return {
        status: "claimed",
        nextRunAfterSec: fallbackCooldownSec,
        summary: `已收割气泡「${bubble.text}」，${fallbackCooldownSec} 秒后再次巡检`,
        data: { text: bubble.text },
      };
    }

    if (snap.nodes.some((n) => n.text.includes("明日再来"))) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(8, 0, 0, 0);
      return {
        status: "waiting",
        nextRunAt: tomorrow.getTime(),
        reason: "今日气泡奖励已全部收完，预约明日 08:00",
      };
    }

    return {
      status: "waiting",
      nextRunAfterSec: fallbackCooldownSec,
      reason: `未检测到可领气泡，${fallbackCooldownSec} 秒后再查`,
    };
  },
});
