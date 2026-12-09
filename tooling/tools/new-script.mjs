import fs from "node:fs";
import path from "node:path";
const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const id = args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "--mode" && args[i - 1] !== "--platforms")?.trim();
const isSuite = args.includes("--suite");
const mode = readArg("--mode") ?? (isSuite ? "hybrid" : "manual");
const platformsRaw = readArg("--platforms") ?? "android,ios";
const platforms = platformsRaw
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s === "android" || s === "ios");

if (!id || !/^[a-z0-9][a-z0-9._-]*$/.test(id) || platforms.length === 0) {
  console.error("用法: npm run new -- <script-id> [--suite] [--mode manual|queue|cooldown|hybrid] [--platforms android,ios]");
  console.error("示例:");
  console.error("  npm run new -- community.my-checkin");
  console.error("  npm run new -- community.shop-suite --suite --platforms android");
  process.exit(1);
}

const folderName = id.replace(/^[a-z0-9-]+\./, "");
const author = id.includes(".") ? id.split(".")[0] : "community";
const targetDir = path.join(repoRoot, "scripts", folderName);
if (fs.existsSync(targetDir)) {
  console.error(`目录已存在: ${targetDir}`);
  process.exit(1);
}

if (isSuite) {
  fs.mkdirSync(path.join(targetDir, "src", "common"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "src", "entries"), { recursive: true });

  fs.writeFileSync(
    path.join(targetDir, "manifest.json"),
    JSON.stringify(
      {
        id,
        name: `${folderName} 套件`,
        version: "1.0.0",
        entry: "src/index.ts",
        author,
        description: "多入口应用套件，可在 src/entries/ 下扩展同一应用的多个子任务。",
        targetApp: {
          id: folderName.replace(/-suite$/, ""),
          name: folderName,
          androidPkg: platforms.includes("android") ? "com.example.app" : undefined,
          iosBundleId: platforms.includes("ios") ? "com.example.app" : undefined,
        },
        tags: ["套件"],
        triggerMode: mode,
        platforms,
        permissions: ["device.read", "device.input", "ocr.read", "kv.rw"],
        entries: [
          {
            id: "daily-checkin",
            name: "每日签到",
            exportName: "dailyCheckin",
            description: "示例子任务入口",
            triggerMode: "queue",
            platforms,
            defaultEnabled: true,
            defaultInQueue: true,
          },
        ],
      },
      null,
      2,
    ) + "\n",
  );

  fs.writeFileSync(
    path.join(targetDir, "src/common/index.ts"),
    `import type { ScriptContext } from "@pilot/script-sdk";

export const TARGET_PACKAGE = "com.example.app";

export async function ensureAppReady(ctx: ScriptContext): Promise<void> {
  const current = await ctx.device.currentApp();
  if (current !== TARGET_PACKAGE) {
    ctx.log.act("启动目标应用", \`当前前台为 \${current || "桌面"}\`, { TARGET_PACKAGE });
    await ctx.device.app.start(TARGET_PACKAGE);
    await ctx.sleep(1500);
  }
}
`,
  );

  fs.writeFileSync(
    path.join(targetDir, "src/entries/daily-checkin.ts"),
    `import { defineScript } from "@pilot/script-sdk";
import { ensureAppReady } from "../common/index.js";

export const dailyCheckin = defineScript({
  async run(ctx) {
    await ensureAppReady(ctx);
    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.decide("完成界面扫描", "读取当前页面控件与 OCR 文本", { nodeCount: snap.nodes.length });
    return {
      status: "done",
      summary: \`签到检查完成（识别 \${snap.nodes.length} 条文本）\`,
    };
  },
});
`,
  );

  fs.writeFileSync(
    path.join(targetDir, "src/index.ts"),
    `export { dailyCheckin } from "./entries/daily-checkin.js";
export { dailyCheckin as default } from "./entries/daily-checkin.js";
`,
  );
} else {
  fs.mkdirSync(targetDir, { recursive: true });

  fs.writeFileSync(
    path.join(targetDir, "manifest.json"),
    JSON.stringify(
      {
        id,
        name: folderName,
        version: "1.0.0",
        entry: "index.ts",
        author,
        description: "单文件脚本模板",
        tags: ["单文件"],
        triggerMode: mode,
        platforms,
        permissions: ["device.read", "ocr.read"],
      },
      null,
      2,
    ) + "\n",
  );

  fs.writeFileSync(
    path.join(targetDir, "index.ts"),
    `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const dev = await ctx.device.info();
    ctx.log.info("脚本启动", { deviceId: dev.deviceId, platform: dev.platform });

    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.decide("页面读取完成", "已获取混合屏幕快照", { nodeCount: snap.nodes.length });

    return {
      status: "done",
      summary: \`识别文本数: \${snap.nodes.length}\`,
    };
  },
});
`,
  );
}

const relDir = path.relative(repoRoot, targetDir);
console.log(`已生成脚本模板 (${isSuite ? "多入口套件" : "单文件脚本"}): ${relDir}`);
console.log("下一步:");
console.log(`  1. 本地模拟试跑: npm run dev:run -- ${relDir}`);
console.log("  2. 校验类型并打包: npm run check");
