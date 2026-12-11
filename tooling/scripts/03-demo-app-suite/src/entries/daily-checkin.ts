import { defineScript } from "@pilot/script-sdk";
import { ensureDemoAppForeground } from "../common/navigation.js";

interface DailyCheckinParams extends Record<string, unknown> {
  maxTasks?: number;
  /** Injected by Pilotlight when filtering execution by taskKinds */
  taskKinds?: string[];
}

export const dailyCheckin = defineScript<DailyCheckinParams>({
  async run(ctx) {
    const maxTasks = ctx.params.maxTasks ?? 5;
    const allowedKinds = Array.isArray(ctx.params.taskKinds) ? new Set(ctx.params.taskKinds) : null;

    const snap = await ensureDemoAppForeground(ctx);
    const doneSteps: string[] = [];

    // 1. Daily check-in task kind
    if (!allowedKinds || allowedKinds.has("sign")) {
      const signBtn = snap.nodes.find((n) => /check in|sign in/i.test(n.text));
      if (signBtn && doneSteps.length < maxTasks) {
        ctx.log.act(`Tapping "${signBtn.text}"`, "Executing daily check-in task", signBtn.center);
        await ctx.device.click(signBtn.center.x, signBtn.center.y);
        await ctx.sleep(500);
        doneSteps.push("sign");
      }
    }

    // 2. Browse task kind
    if (!allowedKinds || allowedKinds.has("browse")) {
      const browseBtn = snap.nodes.find((n) => /browse|explore/i.test(n.text));
      if (browseBtn && doneSteps.length < maxTasks) {
        ctx.log.act(
          `Tapping "${browseBtn.text}" and simulating browse scroll`,
          "Executing browse task",
          browseBtn.center,
        );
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
          ? `Completed ${doneSteps.length} task(s) (${doneSteps.join(", ")})`
          : "No runnable check-in or browse tasks found on current screen",
      data: { doneSteps },
    };
  },
});
