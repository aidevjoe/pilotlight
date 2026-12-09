import { defineScript } from "@pilot/script-sdk";

interface PatrolParams extends Record<string, unknown> {
  targetText?: string;
  cooldownSec?: number;
}

/**
 * 从页面文本中解析倒计时，支持两类常见格式：
 * - "15分后可领" / "3分钟后"
 * - "05:30" / "00:12:45"
 */
function parseCooldownSeconds(texts: string[]): number | undefined {
  for (const text of texts) {
    const minMatch = text.match(/(\d+)\s*分(?:钟)?(?:后)?/);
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

/** 计算明天早上 08:05 的时间戳，用于"今日已完成"场景预约次日重启。 */
function tomorrowMorningAt805(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 5, 0, 0);
  return d.getTime();
}

/**
 * 示例 02：冷却巡检与异常处理
 *
 * 核心模式：
 * 1. `source: "full"` 读取自绘 Canvas 页面；
 * 2. 遇到滑块/验证码立即发通知并返回 `status: "blocked"`；
 * 3. 解析页面倒计时并通过 `nextRunAfterSec` / `nextRunAt` 告知调度器何时再次唤醒；
 * 4. 严格尊重 `ctx.signal.aborted`，响应用户手动停止或超时。
 */
export default defineScript<PatrolParams>({
  async run(ctx) {
    if (ctx.signal.aborted) {
      return { status: "skipped", reason: "任务在启动前已被取消" };
    }

    const targetText = ctx.params.targetText ?? "领取";
    const fallbackCooldownSec = ctx.params.cooldownSec ?? 900;

    // 自绘 Canvas 页面控件树常只有骨架，强制整页 OCR 最稳妥
    const snap = await ctx.screen.read({ source: "full" });
    const texts = snap.nodes.map((n) => n.text.trim()).filter(Boolean);
    ctx.log.debug("冷却巡检扫描屏幕完成", { pkg: snap.packageName, textCount: texts.length });

    // 分支 A：检测到安全验证 / 异常弹窗，通知人工介入并阻塞
    if (texts.some((t) => t.includes("滑块") || t.includes("安全验证") || t.includes("验证码"))) {
      ctx.log.decide("暂停当前巡检", "检测到安全验证弹窗，需人工处理", { texts });
      await ctx.notify.send({
        title: "脚本遇到安全验证",
        body: `应用 ${snap.packageName} 出现安全验证，请打开实时投屏处理后恢复`,
        level: "warn",
      });
      return {
        status: "blocked",
        reason: "遇到安全验证弹窗，已发送告警等待人工介入",
      };
    }

    // 分支 B：今日额度已领完，预约次日 08:05
    if (texts.some((t) => t.includes("明日再来") || t.includes("今日已领完"))) {
      const nextRunAt = tomorrowMorningAt805();
      ctx.log.decide("结束今日巡检", "页面提示今日份额已领完", {
        nextRunAt: new Date(nextRunAt).toISOString(),
      });
      return {
        status: "claimed",
        nextRunAt,
        reason: "今日份额已领完，已预约明日 08:05 再试",
      };
    }

    // 分支 C：找到目标奖励按钮，执行点击并进入下一轮冷却
    const targetNode = snap.nodes.find((n) => n.text.includes(targetText));
    if (targetNode) {
      // 物理动作与 KV 落盘由平台 dry-run 统一处理
      ctx.log.act(`点击「${targetNode.text}」`, "满足可领取条件", targetNode.center);
      await ctx.device.click(targetNode.center.x, targetNode.center.y);
      await ctx.sleep(800);

      const today = new Date().toISOString().slice(0, 10);
      const key = `claims:${today}`;
      const count = Number((await ctx.store.get<number>(key)) ?? 0) + 1;
      await ctx.store.set(key, count);

      return {
        status: "claimed",
        nextRunAfterSec: fallbackCooldownSec,
        summary: `已处理「${targetNode.text}」，今日累计 ${count} 次`,
        data: { claimedText: targetNode.text, todayCount: count },
      };
    }

    // 分支 D：未找到可点按钮，尝试解析倒计时；解析不到则回退默认冷却秒数
    const parsedSec = parseCooldownSeconds(texts);
    const waitSec = parsedSec ?? fallbackCooldownSec;
    ctx.log.decide(`进入冷却等待 ${waitSec} 秒`, parsedSec ? "页面识别到倒计时文本" : "未发现可领按钮，采用默认冷却", {
      parsedSec,
      waitSec,
    });

    return {
      status: "waiting",
      nextRunAfterSec: waitSec,
      reason: parsedSec ? `倒计时中，${waitSec} 秒后重试` : `暂无可领奖励，${waitSec} 秒后重查`,
    };
  },
});
