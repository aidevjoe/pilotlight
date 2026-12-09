import { defineScript } from "@pilot/script-sdk";
import { ensureDemoAppForeground } from "../common/navigation.js";

interface DailyCheckinParams extends Record<string, unknown> {
  maxTasks?: number;
  /** Pilotlight 在按 taskKinds 过滤执行时可能注入此数组 */
  taskKinds?: string[];
}

export const dailyCheckin = defineScript<DailyCheckinParams>({
  async run(ctx) {
    const maxTasks = ctx.params.maxTasks ?? 5;
    const allowedKinds = Array.isArray(ctx.params.taskKinds) ? new Set(ctx.params.taskKinds) : null;

    const snap = await ensureDemoAppForeground(ctx);
    const doneSteps: string[] = [];

    // 1. 每日签到类型
    if (!allowedKinds || allowedKinds.has("sign")) {
      const signBtn = snap.nodes.find((n) => n.text.includes("签到"));
      if (signBtn && doneSteps.length < maxTasks) {
        ctx.log.act(`点击「${signBtn.text}」`, "执行每日签到任务", signBtn.center);
        await ctx.device.click(signBtn.center.x, signBtn.center.y);
        await ctx.sleep(500);
        doneSteps.push("sign");
      }
    }

    // 2. 浏览任务类型
    if (!allowedKinds || allowedKinds.has("browse")) {
      const browseBtn = snap.nodes.find((n) => n.text.includes("去浏览") || n.text.includes("逛一逛"));
      if (browseBtn && doneSteps.length < maxTasks) {
        ctx.log.act(`点击「${browseBtn.text}」并模拟浏览滑动`, "执行浏览任务", browseBtn.center);
        await ctx.device.click(browseBtn.center.x, browseBtn.center.y);
        await ctx.sleep(600);
        await ctx.device.swipe(540, 1700, 540, 700, 0.5);
        await ctx.sleep(600);
        await ctx.device.back();
        doneSteps.push("browse");
      }
    }

    await ctx.store.set("lastDailyCheckin", {
      at: new Date().toISOString(),
      doneSteps,
    });

    return {
      status: "done",
      summary:
        doneSteps.length > 0
          ? `完成 ${doneSteps.length} 项任务 (${doneSteps.join("、")})`
          : "当前页面暂无可执行的签到/浏览任务",
      data: { doneSteps },
    };
  },
});
