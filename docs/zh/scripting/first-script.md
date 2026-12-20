# 5 分钟运行第一个脚本

第一次用 Pilotlight 写脚本？这篇指南带你在浏览器控制台里从零跑通第一个自动化任务，无需配置本地 IDE。

## 先选对脚本模式

Pilotlight 脚本分为两种类型：

- **真机脚本（`defineDeviceScript` / `defineScript`）**：操控真实 Android 或 iOS 手机——读控件树或 OCR 识字、点击、滑动、启停 App。
- **无设备脚本（`defineHeadlessScript`）**：在 L2 沙箱内独立运行，**无需连接任何手机**——适合 HTTP 接口签到、服务巡检、AI 摘要或远程 SSH 运维。

::: tip 最快体验方式：一键安装内置模板
进入控制台 **脚本中心 → 开发工具**，可直接一键安装 10 套官方起步模板（真机推荐 `hello-device`，无设备推荐 `headless-protocol-starter` 或 `headless-health-monitor`）。
:::

## 实战 A：运行第一个无设备脚本（无需手机） {#first-headless}

我们先写一个请求公网接口、记录耗时并展示结构化结果的无设备脚本。

### 第 1 步：新建脚本

1. 进入 **脚本中心 → 我的脚本**，点击 **新建脚本**。
2. 选择 **无设备（Headless）** 模式，ID 填 `demo.ip-check`，名称填 `出口 IP 与延迟检测`。
3. 在权限配置（或 `manifest.json`）中勾选 `http.outbound`。

### 第 2 步：粘贴代码

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const started = Date.now();

    const data = await ctx.log.step("查询当前出口 IP", async () => {
      return await ctx.http.getJson<{ origin: string }>("https://httpbin.org/ip", {
        timeoutMs: 10_000,
      });
    });

    const latencyMs = Date.now() - started;

    // 结构化产出会在「执行历史」中渲染为清晰的数据卡片
    ctx.run.setOutput({
      ip: data.origin,
      latencyMs,
    });

    return {
      status: "done",
      summary: `当前出口 IP：${data.origin}（${latencyMs} ms）`,
    };
  },
});
```

### 第 3 步：试跑并查看日志

1. 点击 **保存**，然后点击 **演练试跑**（或直接点 **运行**）。
2. 在底部实时 **监控面板** 中可以看到 `ctx.log.step(...)` 自动折叠的步骤时间线与耗时。
3. 打开 **执行历史**，就能看到本次运行的 `ip` 和 `latencyMs` 指标卡片。

## 实战 B：运行第一个真机脚本（Android / iOS） {#first-device}

请先确认 **设备管理** 中至少有一台手机处于 **在线** 状态。

### 第 1 步：新建脚本

1. 进入 **脚本中心 → 我的脚本**，点击 **新建脚本**。
2. 选择 **真机** 模式，ID 填 `demo.hello-device`，勾选权限：`device.read`、`device.input`、`ocr.read`。

### 第 2 步：粘贴代码

```ts
import { defineDeviceScript } from "@pilot/script-sdk";

export default defineDeviceScript({
  async run(ctx) {
    const dev = await ctx.device.info();
    ctx.log.info("已连接设备", {
      platform: dev.platform,
      size: `${dev.width}x${dev.height}`,
    });

    // 读取当前屏幕（优先原生控件树，文本过少时自动回退 OCR）
    const hit = await ctx.screen.find({ textContains: "设置" });
    if (!hit) {
      ctx.log.decide("跳过点击", "当前屏幕未找到“设置”文案");
      return { status: "skipped", summary: "未发现目标入口" };
    }

    ctx.log.act("点击设置", "已定位到目标按钮", { bounds: hit.bounds });
    await ctx.device.click(hit.center.x, hit.center.y);

    return { status: "done", summary: "已点击设置" };
  },
});
```

### 第 3 步：先用「演练试跑」验证定位

正式运行前，推荐先点 **演练试跑（Dry-Run）**：
- `ctx.device.info()` 和 `ctx.screen.find(...)` 会真实读取手机当前画面，帮你验证文字/控件是否能命中；
- `ctx.device.click(...)` 等物理写操作会被**自动跳过**，不会误点手机，确认无误后再点 **运行**。

## 进阶一步：配置凭据与定时自动执行

1. **安全管理凭据**：把 Cookie 或 Token 填进 **环境变量**，在 `manifest.json` 声明 `"envAllowlist": ["MY_TOKEN"]` 和 `"env.read"` 权限，代码中用 `await ctx.env.get("MY_TOKEN")` 读取——日志会自动将敏感值脱敏为 `***`。
2. **设置定时计划**：进入 **定时计划 → 新建计划**，绑定刚才的脚本，按需选择 **随机时间窗口**、**固定间隔**、**Cron 表达式** 或 **冷却巡检**。

## 接下来看什么

- 想用本地 Git 仓库开发、导入浏览器 HAR/cURL 或发布脚本市场？ → [脚本开发与分发](/zh/scripting/development)
- 想实现多账号脚本、交互式审批表单、AI 识图或远程 SSH？ → [进阶实战指南](/zh/scripting/recipes)
- 需要查阅每个 API 的完整参数、返回值和示例？ → [SDK 接口参考](/zh/scripting/sdk-reference)
