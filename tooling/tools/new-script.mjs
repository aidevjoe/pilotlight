import fs from "node:fs";
import path from "node:path";
const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const VALID_PLATFORMS = new Set(["android", "ios", "headless"]);

const id = args
  .find((a, i) => !a.startsWith("-") && args[i - 1] !== "--mode" && args[i - 1] !== "--platforms")
  ?.trim();
const isSuite = args.includes("--suite");
const headlessFlag = args.includes("--headless");
const mode = readArg("--mode") ?? (isSuite ? "hybrid" : "manual");
const platformsRaw = readArg("--platforms") ?? (headlessFlag ? "headless" : "android,ios");
const platforms = [
  ...new Set(
    platformsRaw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => VALID_PLATFORMS.has(s)),
  ),
];
const isHeadlessOnly = platforms.length === 1 && platforms[0] === "headless";

if (!id || !/^[a-z0-9][a-z0-9._-]*$/.test(id) || platforms.length === 0) {
  console.error(
    "用法: npm run new -- <script-id> [--suite] [--headless] [--mode manual|queue|cooldown|hybrid] [--platforms android,ios,headless]",
  );
  console.error("示例:");
  console.error("  npm run new -- community.my-checkin");
  console.error("  npm run new -- community.shop-suite --suite --platforms android");
  console.error("  npm run new -- community.api-monitor --headless --mode cooldown");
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

  if (isHeadlessOnly) {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      JSON.stringify(
        {
          id,
          name: `${folderName} 无设备套件`,
          version: "1.0.0",
          entry: "src/index.ts",
          author,
          description: "多入口无设备（Headless）套件，可在 src/entries/ 下扩展同一协议服务的多个子任务。",
          tags: ["套件", "无设备"],
          triggerMode: mode,
          platforms,
          permissions: ["env.read", "env.status", "http.outbound", "kv.rw"],
          allowedEnv: ["API_TOKEN"],
          entries: [
            {
              id: "daily-checkin",
              name: "协议签到",
              exportName: "dailyCheckin",
              description: "示例无设备子任务入口",
              triggerMode: "queue",
              platforms,
              defaultEnabled: true,
              defaultInQueue: true,
              params: {
                type: "object",
                properties: {
                  envName: {
                    type: "string",
                    title: "凭据环境变量名",
                    placeholder: "例如 API_TOKEN",
                    default: "API_TOKEN",
                  },
                  endpointUrl: {
                    type: "string",
                    title: "目标接口地址（留空则仅执行本地演练）",
                    placeholder: "https://api.example.com/v1/checkin",
                    default: "",
                  },
                },
              },
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );

    fs.writeFileSync(
      path.join(targetDir, "src/common/index.ts"),
      `import type { HeadlessScriptContext, ScriptEnvEntry } from "@pilot/script-sdk";

export async function loadActiveCredentials(
  ctx: HeadlessScriptContext,
  envName: string,
): Promise<ScriptEnvEntry[]> {
  const entries = await ctx.env.list(envName);
  ctx.log.info("已读取环境变量凭据", { envName, count: entries.length });
  return entries;
}
`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/entries/daily-checkin.ts"),
      `import { defineHeadlessScript } from "@pilot/script-sdk";
import { loadActiveCredentials } from "../common/index.js";

interface CheckinParams extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
}

export const dailyCheckin = defineHeadlessScript<CheckinParams>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const endpoint = ctx.params.endpointUrl?.trim() ?? "";
    const credentials = await loadActiveCredentials(ctx, envName);

    if (!endpoint) {
      ctx.log.decide("跳过外网请求", "未配置 endpointUrl，仅执行本地演练", {
        targetKind: ctx.run.targetKind,
        targetId: ctx.run.targetId,
        credentialCount: credentials.length,
      });
      return {
        status: "done",
        summary: \`本地演练完成（读取 \${credentials.length} 条 \${envName} 凭据）\`,
      };
    }

    if (credentials.length === 0) {
      return {
        status: "skipped",
        reason: \`环境变量 \${envName} 暂无可用凭据\`,
      };
    }

    const session = ctx.http.createSession();
    let okCount = 0;
    let expiredCount = 0;

    for (const cred of credentials) {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "收到中止信号" };
      }
      const res = await session.fetch(endpoint, {
        method: "POST",
        headers: { Authorization: \`Bearer \${cred.value}\` },
        retries: 1,
      });
      if (res.status === 401 || res.status === 403) {
        expiredCount += 1;
        await ctx.env.markStatus(cred.id, "expired", \`HTTP \${res.status} 凭据已失效\`);
      } else if (res.ok) {
        okCount += 1;
        await ctx.env.markStatus(cred.id, "active");
      }
    }

    return {
      status: expiredCount > 0 && okCount === 0 ? "blocked" : "done",
      summary: \`共处理 \${credentials.length} 个账号：成功 \${okCount}，失效 \${expiredCount}\`,
      data: { total: credentials.length, okCount, expiredCount },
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
  }
} else {
  fs.mkdirSync(targetDir, { recursive: true });

  if (isHeadlessOnly) {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      JSON.stringify(
        {
          id,
          name: folderName,
          version: "1.0.0",
          entry: "index.ts",
          author,
          description: "无设备（Headless）单文件脚本模板",
          tags: ["单文件", "无设备"],
          triggerMode: mode,
          platforms,
          permissions: ["env.read", "env.status", "http.outbound", "kv.rw"],
          allowedEnv: ["API_TOKEN"],
          params: {
            type: "object",
            properties: {
              envName: {
                type: "string",
                title: "凭据环境变量名",
                placeholder: "例如 API_TOKEN",
                default: "API_TOKEN",
              },
              endpointUrl: {
                type: "string",
                title: "目标接口地址（留空则仅执行本地演练）",
                placeholder: "https://api.example.com/v1/status",
                default: "",
              },
              dryRun: {
                type: "boolean",
                title: "演练模式（不发起实际写操作）",
                default: false,
              },
            },
          },
        },
        null,
        2,
      ) + "\n",
    );

    fs.writeFileSync(
      path.join(targetDir, "index.ts"),
      `import { defineHeadlessScript } from "@pilot/script-sdk";

interface ScriptParams extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
  dryRun?: boolean;
}

export default defineHeadlessScript<ScriptParams>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const endpoint = ctx.params.endpointUrl?.trim() ?? "";
    const credentials = await ctx.env.list(envName);
    const requestId = ctx.crypto.randomUUID();

    ctx.log.info("无设备脚本启动", {
      targetKind: ctx.run.targetKind,
      targetId: ctx.run.targetId,
      dryRun: ctx.run.dryRun,
      envName,
      credentialCount: credentials.length,
      requestId,
    });

    if (!endpoint || ctx.params.dryRun || ctx.run.dryRun) {
      ctx.log.decide("跳过外部请求", "未配置 endpointUrl 或处于演练模式");
      return {
        status: "done",
        summary: \`本地演练完成（读取 \${credentials.length} 条 \${envName} 凭据）\`,
        data: { envName, credentialCount: credentials.length, requestId },
      };
    }

    const session = ctx.http.createSession({
      headers: { "X-Request-Id": requestId },
    });
    const res = await session.fetch(endpoint, { method: "GET", retries: 1 });
    await ctx.store.set("lastStatus", res.status, { ttlSec: 86400 });

    return {
      status: res.ok ? "done" : "blocked",
      summary: \`HTTP \${res.status} · \${endpoint}\`,
      data: { status: res.status, ok: res.ok },
    };
  },
});
`,
    );
  } else {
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
}

const relDir = path.relative(repoRoot, targetDir);
const kindLabel = `${isHeadlessOnly ? "无设备 " : ""}${isSuite ? "多入口套件" : "单文件脚本"}`;
console.log(`已生成脚本模板 (${kindLabel}): ${relDir}`);
console.log("下一步:");
if (isHeadlessOnly) {
  console.log(`  1. 本地无设备模拟试跑: npm run dev:run -- ${relDir} --headless`);
  console.log(`  2. 远程无设备热推演练: npm run dev:push -- ${relDir} --headless --dry-run`);
  console.log("  3. 校验类型并打包: npm run check");
} else {
  console.log(`  1. 本地模拟试跑: npm run dev:run -- ${relDir}`);
  console.log("  2. 校验类型并打包: npm run check");
}
