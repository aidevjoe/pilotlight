# `@pilot/script-sdk` 开发指南

Pilotlight 脚本运行在隔离沙箱子进程（Node `--permission` 只读隔离子进程）中，所有设备交互、读屏、存储、日志和告警都通过 `defineScript` 注入的 `ctx: ScriptContext` 完成。

完整 TypeScript 定义见随工具链包发布的 [`sdk-types/index.d.ts`](../sdk-types/index.d.ts)；`npm install` 后 IDE 自动获得补全，无需手动同步类型文件。

---

## 1. 脚本基本结构

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    // 编写自动化流程...
    return { status: "done", summary: "执行成功" };
  },
});
```

---

## 2. 屏幕读取与查找（`ctx.screen`）

- **`ctx.screen.read({ source, minScore, region })`**：`source` 决定这一帧从哪取数据，四选一互斥。
  - `"auto"`（默认）：先读系统控件树；若文本节点过少自动补做端侧 OCR。
  - `"tree"`：只读系统控件树、绝不截图（最快，适合原生布局明确的页面）。
  - `"ocr"`：只截图做端侧 OCR、不 dump 控件树（每帧比 `"full"` 少 1~3 秒）。**需要每秒读好几帧
    盯短生命周期提示时用它**：控件树超时的页面也不会卡住整帧。
  - `"full"`：控件树 + 整页端侧 OCR 去重合并。**自绘 Canvas / WebView / 游戏界面务必使用 `"full"`**。
  - 返回的 `nodes[]` 一定带 `bounds` / `center`，可直接点击。若当前 OCR 服务不返回坐标，
    文本会放在 `snapshot.unpositionedText`（`string[]`）：**只能做文案断言，没有坐标不能点击**。
    生产脚本建议同时兼容两种情况，例如先按 `nodes` 找可点击目标，再用
    `unpositionedText?.some((t) => t.includes("签到成功"))` 兜底校验。
- **运行日志中的页面证据**：每次读屏会把最近一帧的文本写入日志的 `machine.screen`，作为 `act` / `decide` 等判定的上下文。证据包含完整的有坐标 `nodes[]` 与无坐标 `unpositionedText[]`，两者只过滤空白字符，不做数量截断，也不保存截图；`nodeCount` 是保留的有坐标节点数。用 `pilot-dev.mjs logs <runId> --evidence` 查看。
- **`minScore` 与 `region`**：`ctx.screen.read({ source: "full", minScore: 0.25, region: [0, 0.5, 1, 1] })` 可指定最低 OCR 置信度以及 0~1 归一化区域（只保留中心点落在区域内的节点），避免误点顶部/底部同名按钮；`minScore` 不传时按识别后端取阈值（native 0.25，其余 0.4）。
- **高频组合查找与交互**：
  - `ctx.screen.find(matcher, opts?)` / `findAll(matcher, opts?)` / `click(matcher, opts?)`：支持按 `text`（精确字符串或正则）、`textContains`、`resourceId`、`className`、`contentDesc`、`clickable`、`region` 匹配；`click` 命中后直接点击并返回该节点。
  - `ctx.screen.waitFor(matcher, opts?)` / `waitAndClick(matcher, opts?)` / `waitGone(matcher, opts?)`：等待元素出现、出现后立即点击、或等待加载层/弹窗消失。
  - `ctx.screen.waitAny({ a: matcherA, b: matcherB }, opts?)`：多分支竞争等待，命中首个条件即返回 `{ key, node }`。
  - `ctx.screen.scrollUntil(matcher, { direction?: "down", maxSwipes?: 5, distance?: 0.5, settleMs?: 400, source?, region? })`：边滚屏边查找目标元素。
- **视觉图标定位（无文字图标与半透明按钮）**：
  - `ctx.screen.findImage(template, opts?)` / `findAllImages` / `waitImage`：本地金字塔模板匹配，支持包内相对路径（如 `"assets/close.png"`）或 `Uint8Array`。透明 PNG 自动走 `mask` 掩码模式（只算前景笔画，忽略动态背景），免抠图可用 `mode: "edge"` 梯度方向模式；可配合 Web 投屏「切图」工具一键抠白导出透明 Mask PNG 与代码。
  - `ctx.screen.findIcon(query, opts?)` / `findAllIcons` / `waitIcon`：基于宿主机本地 ONNX（OmniParser 图标定位 + MobileCLIP 语义编码），免截模板直接按语义（`"close"` / `"back"` / `"play"` 等）或参考图识别跨 App 图标。需在「系统设置 → 端侧视觉图标模型」中一键下载模型。

---

## 3. 设备控制与双端适配（`ctx.device`）

```ts
const dev = await ctx.device.info();
if (dev.platform === "ios") {
  await ctx.device.app.start("com.example.ios");
} else {
  await ctx.device.app.start("com.example.android");
}
```

常用动作原语：
- `ctx.device.click(x, y)` / `longClick(x, y, durationMs?)` / `doubleClick(x, y, intervalMs?)`：点击、长按（默认 800ms）与双击（默认间隔 100ms）。
- `ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?)` / `swipePoints(points, durationSec?, mode?)`：滑动翻页或滑动轨迹。`mode` 可选 `"fling"`（默认，保留原滑动语义）或 `"drag"`（iOS 末速归零，适合需要避免滚动惯性的页面）；Android 忽略该参数，行为不变。
- `ctx.device.scroll("up" | "down" | "left" | "right", distance?, mode?)`：按阅读方向滚屏（如 `"down"` 会向上滑动以查看更多下方内容，`distance` 为 0~1 屏幕比例，默认 `0.5`）。
- `ctx.device.back()` / `ctx.device.home()`：返回上一页 / 回到系统桌面。
- `ctx.device.pressKey(key)`：按下跨平台统一键名，`key` 取 `"return" | "enter" | "back" | "home" | "tab" | "delete" | "space"`。`return` 与 `enter` 等价，表示软键盘回车换行（例如提交搜索框）；`back` / `home` 等价于对应手势 API；其余为同名按键。平台负责映射到各端底层键码或手势，脚本无需判断平台。
- `ctx.device.inputText(text, { clear?: boolean })` / `clearText()`：向当前焦点输入框键入文本；传 `{ clear: true }` 会先清空原有内容再输入。iOS 端先递归枚举 `accessibility.snapshot` 找焦点输入框（含 WebView 内嵌 textField）并直接 `setText`，找不到才退回剪贴板粘贴；调用前脚本应先点击输入框确认焦点。
- `ctx.device.clipboard.get()` / `set(text)`：读写设备剪贴板（适合读取口令/分享链接或批量粘贴）。
- `ctx.device.app.start(pkg, url?)` / `stop(pkg)` / `openUrl(url, pkg?)` / `waitFor(pkgOrRegex, timeoutMs?)`：拉起/强停应用、直接打开 DeepLink/URL，或轮询等待目标应用切至前台。

---

## 4. 结构化决策日志（`ctx.log`）

为了让 Web 控制台实时展现清晰的步骤树，推荐**所有有依据的点击、跳转和判定**使用 `decide` 与 `act`：

- `ctx.log.decide(decision, reason, meta?)`：记录判定结论与依据（例如：`ctx.log.decide("跳过本次签到", "页面显示已领取")`）。
- `ctx.log.act(action, reason, meta?)`：记录动作及原因（例如：`ctx.log.act("点击签到按钮", "定位到可点按钮", btn.center)`）。
- `ctx.log.info / warn / error / debug`：普通进度与排查细节（`debug` 属于调试级细节，可在控制台按级别过滤）。

---

## 5. 返回值与冷却调度协议（`ScriptRunOutcome`）

`run(ctx)` 返回对象控制任务终态与后续排期：

```ts
return {
  status: "waiting",       // "done" | "waiting" | "claimed" | "blocked" | "skipped"
  nextRunAfterSec: 900,    // 相对冷却：900 秒（15 分钟）后再次唤醒（推荐）
  // nextRunAt: timestamp, // 或指定绝对毫秒时间戳（例如预约明日 08:05）
  reason: "界面显示 15 分钟后可继续领取",
  summary: "本次未就绪，已预约下轮巡检",
  data: { /* 任意结构化统计字段 */ },
};
```

各状态语义：
- `done`：队列或单次任务正常结束。
- `claimed`：本次成功领奖/达成目标；如同时返回 `nextRunAfterSec` 或 `nextRunAt`，巡检调度器会在对应时间后自动再次执行。
- `waiting`：条件暂未满足，等待下轮冷却。
- `blocked`：遇到验证码/未登录等需要人工干预的状态（推荐先 `ctx.notify.send(...)` 发出告警）。
- `skipped`：前置条件不符或被取消跳过。

---

## 6. 取消信号、KV 存储、运行信息与告警

- **可中断休眠与取消信号**：使用 `await ctx.sleep(ms)` 或 `await ctx.sleepRandom(minMs, maxMs)` 模拟自然节奏，并在耗时循环中检查 `if (ctx.signal.aborted) return { status: "skipped", reason: "已取消" };`。
- **运行上下文元数据**：`ctx.run` 提供只读 `{ runId, entryId?, dryRun, startedAt }`，便于日志关联、幂等键构造或识别试运行模式。
- **隔离 KV 存储（支持 TTL 与前缀列表）**：`await ctx.store.get(k)` / `set(k, v, { ttlSec? })` / `delete(k)` / `list(prefix?)`，各 `scriptId` 空间完全隔离，适合记录当日完成次数、冷却锁与历史游标。
- **发送通知**：`await ctx.notify.send({ title, body, level: "warn" })`，会自动经过 Pilotlight 的通知渠道与免打扰规则路由。

### 试运行（dry-run）下的副作用契约

试运行时，运行时在各 API 边界统一处理副作用：

| API | dry-run 行为 |
| --- | --- |
| `ctx.device.*` / `ctx.screen.*` 的物理动作 | 跳过，不触碰设备 |
| `ctx.screen.read` / `find` / `waitFor`、`ctx.store.get` / `list` | 正常执行，读真实数据 |
| `ctx.store.set` / `delete` | 写本次运行的内存层，结束即丢弃、**不落盘**；随后 `get` / `list` 能读回刚写的值（含 TTL） |
| `ctx.notify.send` | 不下发，在日志留下 `[dry-run] 未推送通知：…` |
| `ctx.http.fetch` / `getJson` / `postJson` | 仍会真实发出，试运行期间按只读方式使用 |

`ctx.store` 的读写分支与正式执行一致，写入只在本次试运行内可见。

`manifest.json` 里的 `params.dryRun` 是**业务语义开关**（例如"演练时只规划不下单"），与平台的 dry-run 是两个概念。

平台 dry-run 会同步业务演练参数：脚本在 `params` 里声明了 boolean 类型的 `dryRun`、且调用方没有显式传值时，将它置为 `true`；调用方显式传值优先。

---

## 7. 受控外网请求（`ctx.http`）

在 Pilotlight L2 沙箱内，全局变量 `fetch` 已被禁用；若脚本需要调用 Webhook 或外部 REST API，需在 `manifest.json` 的 `permissions` 中声明 `"http.outbound"`，并通过宿主审计网关调用：

```ts
// 快捷 JSON 方法：自动设置 JSON Header、校验 2xx 状态码并反序列化
const data = await ctx.http.postJson<{ ok: boolean }>(
  "https://api.example.com/status",
  { deviceId: (await ctx.device.info()).deviceId, runId: ctx.run.runId },
  { timeoutMs: 8000 },
);
ctx.log.info("接口返回", data);

// 底层 fetch：需要自定义状态码处理或非 JSON 响应时使用
const res = await ctx.http.fetch("https://api.example.com/raw", {
  timeoutMs: 8000, // 单次上限 30_000 ms，响应体上限 2 MiB，仅允许 http/https
});
```

调用约束：

- `getJson` / `postJson` 基于 `ctx.http.fetch` 封装，非 2xx 或无效 JSON 会直接抛错；`fetch` 的 `HttpResponse` 提供 `status` / `ok` / `headers` / `text`。
- 只允许 `http` / `https`；回环、私网、链路本地与云元数据地址会被拒绝，重定向逐跳重新校验。
- `timeoutMs` 默认 10 秒、上限 30 秒；响应体超过 2 MiB 直接抛 `RESPONSE_TOO_LARGE`。
