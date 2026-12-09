import type { ScriptManifest } from "@pilot/script-sdk";
import { createZipBuffer } from "./zip.js";

export interface ScriptTemplate {
  id: string;
  manifest: ScriptManifest;
  files: Record<string, string>;
}

const HELLO_DEVICE_MANIFEST: ScriptManifest = {
  id: "hello-device",
  name: "设备与屏幕体检示例",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read"],
  platforms: ["android", "ios"],
  triggerMode: "manual",
  author: "Pilotlight",
  description:
    "无需准备特定 App 或 OCR 服务，读取设备分辨率、前台应用并扫描当前页面控件树文本与坐标，适合首次联调与环境体检。",
  timeoutMs: 15_000,
};

const HELLO_DEVICE_ENTRY = `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const [info, currentApp, snapshot] = await Promise.all([
      ctx.device.info(),
      ctx.device.currentApp(),
      ctx.screen.read({ source: "auto" }),
    ]);

    const sampleNodes = snapshot.nodes
      .filter((n) => n.text.trim().length > 0)
      .slice(0, 10)
      .map((n) => ({ text: n.text.trim(), center: n.center, source: n.source }));

    ctx.log.decide(
      \`设备 \${info.name ?? info.deviceId} (\${info.platform}) 体检完成\`,
      \`当前前台：\${currentApp || "未知"}，识别到 \${snapshot.nodes.length} 个节点\`,
      {
        size: { width: info.width, height: info.height },
        currentApp,
        source: snapshot.source,
        sampleNodes,
      },
    );

    if (sampleNodes.length === 0) {
      ctx.log.warn("当前屏幕未识别到可读文字节点（可能处于锁屏、纯图或加载页）");
    }

    return {
      status: "done",
      summary: \`\${info.platform} · \${currentApp || "当前页"} · 识别 \${snapshot.nodes.length} 节点\`,
      data: { info, currentApp, nodeCount: snapshot.nodes.length, sampleNodes },
    };
  },
});
`;

const OCR_FIND_AND_TAP_MANIFEST: ScriptManifest = {
  id: "ocr-find-and-tap",
  name: "清弹窗与 OCR 点击示例",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "device.input"],
  platforms: ["android", "ios"],
  triggerMode: "queue",
  params: {
    type: "object",
    properties: {
      packageName: {
        type: "string",
        title: "目标应用包名（留空则在当前页执行）",
        default: "",
      },
      targetText: {
        type: "string",
        title: "目标按钮文字",
        default: "立即签到",
      },
      dismissPopup: {
        type: "boolean",
        title: "先尝试关闭常见弹窗",
        default: true,
      },
      timeoutMs: {
        type: "integer",
        title: "等待超时(ms)",
        default: 3000,
        minimum: 100,
        maximum: 60000,
      },
      dryRun: {
        type: "boolean",
        title: "演练模式（仅识别不点击）",
        default: false,
      },
    },
    required: ["targetText"],
  },
  author: "Pilotlight",
  description:
    "演示可选启动指定 App、自动关闭常见开屏/提示弹窗、OCR 等待目标按钮并点击；若当前页无匹配目标将安全跳过。",
  timeoutMs: 30_000,
};

const OCR_FIND_AND_TAP_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  packageName?: string;
  targetText: string;
  dismissPopup?: boolean;
  timeoutMs?: number;
  dryRun?: boolean;
}

const POPUP_KEYWORDS = ["跳过", "关闭", "我知道了", "以后再说", "暂不"];

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const pkg = ctx.params.packageName?.trim();

    if (pkg) {
      ctx.log.act(\`启动应用 \${pkg}\`, "已配置目标应用包名");
      try {
        await ctx.device.app.start(pkg);
        const ready = await ctx.device.app.waitFor(pkg, 5000);
        if (!ready) {
          ctx.log.warn("未检测到目标应用进入前台，将在当前页面继续尝试识别", { packageName: pkg });
        }
      } catch (err) {
        ctx.log.warn("启动目标应用失败（可能未安装），跳过本次执行", {
          packageName: pkg,
          error: err instanceof Error ? err.message : String(err),
        });
        return { status: "skipped", reason: \`无法启动应用 \${pkg}\` };
      }
    }

    if (ctx.params.dismissPopup !== false) {
      const snapshot = await ctx.screen.read({ source: "auto" });
      const popupNode = snapshot.nodes.find((n) =>
        POPUP_KEYWORDS.some((kw) => n.text.includes(kw)),
      );
      if (popupNode) {
        ctx.log.act(\`关闭弹窗「\${popupNode.text}」\`, "命中常见弹窗按钮", popupNode.center);
        if (!isDryRun) {
          await ctx.device.click(popupNode.center.x, popupNode.center.y);
          await ctx.sleep(600);
        }
      }
    }

    const node = await ctx.screen.waitFor(
      { textContains: ctx.params.targetText },
      { timeoutMs: ctx.params.timeoutMs ?? 3000, intervalMs: 250, source: "auto" },
    );

    if (!node) {
      ctx.log.warn("当前页面未找到目标文字，已安全跳过", { targetText: ctx.params.targetText });
      return {
        status: "skipped",
        reason: \`当前页面未出现「\${ctx.params.targetText}」\`,
      };
    }

    ctx.log.act(
      isDryRun ? \`[演练] 命中「\${node.text}」\` : \`点击「\${node.text}」\`,
      "命中目标文本节点",
      node.center,
    );
    if (!isDryRun) {
      await ctx.device.click(node.center.x, node.center.y);
    }

    return {
      status: "done",
      summary: isDryRun ? \`演练命中「\${node.text}」\` : \`已点击「\${node.text}」\`,
      data: { text: node.text, center: node.center, dryRun: isDryRun },
    };
  },
});
`;

const FEED_BROWSE_LOOP_MANIFEST: ScriptManifest = {
  id: "feed-browse-loop",
  name: "信息流随机浏览示例",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "device.input"],
  platforms: ["android", "ios"],
  triggerMode: "queue",
  params: {
    type: "object",
    properties: {
      packageName: {
        type: "string",
        title: "目标应用包名（留空则浏览当前页）",
        default: "",
      },
      rounds: {
        type: "integer",
        title: "滑动浏览轮数",
        default: 5,
        minimum: 1,
        maximum: 50,
      },
      minStayMs: {
        type: "integer",
        title: "每轮最短停留(ms)",
        default: 1500,
        minimum: 100,
        maximum: 30000,
      },
      maxStayMs: {
        type: "integer",
        title: "每轮最长停留(ms)",
        default: 3500,
        minimum: 100,
        maximum: 60000,
      },
      dryRun: {
        type: "boolean",
        title: "演练模式（不实际滑动）",
        default: false,
      },
    },
  },
  author: "Pilotlight",
  description:
    "适用于任意可滚动页面：演示带随机滑动幅度、随机拟人停顿、取消信号检查与中途弹窗关闭的循环浏览脚手架。",
  timeoutMs: 120_000,
};

const FEED_BROWSE_LOOP_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  packageName?: string;
  rounds?: number;
  minStayMs?: number;
  maxStayMs?: number;
  dryRun?: boolean;
}

const INTERRUPT_KEYWORDS = ["跳过", "我知道了", "继续观看", "暂不"];

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const rounds = Math.max(1, Math.min(50, ctx.params.rounds ?? 5));
    const minStayMs = Math.max(100, ctx.params.minStayMs ?? 1500);
    const maxStayMs = Math.max(minStayMs, ctx.params.maxStayMs ?? 3500);
    const pkg = ctx.params.packageName?.trim();

    if (pkg) {
      ctx.log.act(\`启动应用 \${pkg}\`, "已配置目标应用包名");
      try {
        await ctx.device.app.start(pkg);
        await ctx.device.app.waitFor(pkg, 5000);
      } catch (err) {
        ctx.log.warn("启动目标应用失败（可能未安装），跳过本次浏览", {
          packageName: pkg,
          error: err instanceof Error ? err.message : String(err),
        });
        return { status: "skipped", reason: \`无法启动应用 \${pkg}\` };
      }
    }

    let completedRounds = 0;
    let dismissedPopups = 0;

    for (let i = 1; i <= rounds; i += 1) {
      if (ctx.signal.aborted) {
        ctx.log.info("收到停止信号，提前结束浏览", { completedRounds });
        break;
      }

      // 每轮先检查是否被弹窗打断
      const snapshot = await ctx.screen.read({ source: "auto" });
      const popup = snapshot.nodes.find((n) =>
        INTERRUPT_KEYWORDS.some((kw) => n.text.includes(kw)),
      );
      if (popup) {
        ctx.log.act(\`关闭中途弹窗「\${popup.text}」\`, \`第 \${i}/\${rounds} 轮\`, popup.center);
        if (!isDryRun) {
          await ctx.device.click(popup.center.x, popup.center.y);
          await ctx.sleep(400);
        }
        dismissedPopups += 1;
      }

      const distance = Number((0.42 + Math.random() * 0.2).toFixed(2));
      ctx.log.act(
        isDryRun ? \`[演练] 第 \${i}/\${rounds} 轮向下滚动\` : \`第 \${i}/\${rounds} 轮向下滚动\`,
        \`随机幅度 \${distance}\`,
      );
      if (!isDryRun) {
        await ctx.device.scroll("down", distance, "drag");
      }

      completedRounds = i;
      if (i < rounds) {
        await ctx.sleepRandom(minStayMs, maxStayMs);
      }
    }

    return {
      status: "done",
      summary: \`完成 \${completedRounds}/\${rounds} 轮浏览（清弹窗 \${dismissedPopups} 次）\`,
      data: { completedRounds, rounds, dismissedPopups, dryRun: isDryRun },
    };
  },
});
`;

const SCHEDULED_NOTIFY_CHECK_MANIFEST: ScriptManifest = {
  id: "scheduled-notify-check",
  name: "定时巡检与去重告警示例",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "kv.rw", "notify.send"],
  platforms: ["android", "ios"],
  triggerMode: "cooldown",
  params: {
    type: "object",
    properties: {
      keyword: {
        type: "string",
        title: "触发关键词",
        default: "奖励",
      },
      cooldownSec: {
        type: "integer",
        title: "下次巡检间隔(秒)",
        default: 900,
        minimum: 60,
        maximum: 86400,
      },
      notifyCooldownSec: {
        type: "integer",
        title: "告警去重间隔(秒)",
        default: 3600,
        minimum: 0,
        maximum: 86400,
      },
    },
    required: ["keyword"],
  },
  author: "Pilotlight",
  description:
    "在当前屏幕扫描关键词，通过隔离 KV 累计巡检次数并按时间窗口去重发送告警，未命中时返回 waiting 并进入冷却。",
  timeoutMs: 15_000,
};

const SCHEDULED_NOTIFY_CHECK_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  keyword: string;
  cooldownSec?: number;
  notifyCooldownSec?: number;
}

export default defineScript<Params>({
  async run(ctx) {
    const prevRuns = (await ctx.store.get<number>("runCount")) ?? 0;
    const nextRuns = prevRuns + 1;
    await ctx.store.set("runCount", nextRuns);

    const matches = await ctx.screen.findAll({ textContains: ctx.params.keyword });
    const now = Date.now();
    const lastNotifiedAt = (await ctx.store.get<number>("lastNotifiedAt")) ?? 0;
    const notifyCooldownMs = Math.max(0, (ctx.params.notifyCooldownSec ?? 3600) * 1000);
    let notified = false;

    if (matches.length > 0) {
      if (now - lastNotifiedAt >= notifyCooldownMs) {
        ctx.log.decide(
          \`巡检命中「\${ctx.params.keyword}」(\${matches.length} 处)\`,
          "超出告警去重窗口，发送通知",
        );
        await ctx.notify.send({
          title: "巡检关键词命中",
          body: \`第 \${nextRuns} 次巡检命中「\${ctx.params.keyword}」(\${matches.length} 处)\`,
          level: "info",
        });
        await ctx.store.set("lastNotifiedAt", now);
        notified = true;
      } else {
        ctx.log.info(\`命中「\${ctx.params.keyword}」，但仍在告警去重窗口内，跳过重复推送\`);
      }
    } else {
      ctx.log.info(\`第 \${nextRuns} 次巡检未命中「\${ctx.params.keyword}」，等待下次冷却\`);
    }

    const nextRunAfterSec = ctx.params.cooldownSec ?? 900;
    return {
      status: matches.length > 0 ? "claimed" : "waiting",
      nextRunAfterSec,
      summary: \`第 \${nextRuns} 次巡检 · 命中 \${matches.length} 处\${notified ? " · 已通知" : ""}\`,
      data: { runCount: nextRuns, matchedCount: matches.length, notified },
    };
  },
});
`;

export const BUILTIN_TEMPLATES: readonly ScriptTemplate[] = [
  {
    id: HELLO_DEVICE_MANIFEST.id,
    manifest: HELLO_DEVICE_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HELLO_DEVICE_MANIFEST, null, 2),
      "index.ts": HELLO_DEVICE_ENTRY,
    },
  },
  {
    id: OCR_FIND_AND_TAP_MANIFEST.id,
    manifest: OCR_FIND_AND_TAP_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(OCR_FIND_AND_TAP_MANIFEST, null, 2),
      "index.ts": OCR_FIND_AND_TAP_ENTRY,
    },
  },
  {
    id: FEED_BROWSE_LOOP_MANIFEST.id,
    manifest: FEED_BROWSE_LOOP_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(FEED_BROWSE_LOOP_MANIFEST, null, 2),
      "index.ts": FEED_BROWSE_LOOP_ENTRY,
    },
  },
  {
    id: SCHEDULED_NOTIFY_CHECK_MANIFEST.id,
    manifest: SCHEDULED_NOTIFY_CHECK_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(SCHEDULED_NOTIFY_CHECK_MANIFEST, null, 2),
      "index.ts": SCHEDULED_NOTIFY_CHECK_ENTRY,
    },
  },
];

export function listTemplates(): ScriptTemplate[] {
  return [...BUILTIN_TEMPLATES];
}

export function getTemplate(id: string): ScriptTemplate | undefined {
  return BUILTIN_TEMPLATES.find((t) => t.id === id);
}

export function packageTemplate(id: string): Buffer {
  const tpl = getTemplate(id);
  if (!tpl) {
    throw new Error(`Unknown script template: ${id}`);
  }
  return createZipBuffer(Object.entries(tpl.files).map(([name, content]) => ({ name, content })));
}
