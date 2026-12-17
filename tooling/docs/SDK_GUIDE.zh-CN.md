# `@pilot/script-sdk` 开发指南

[English](SDK_GUIDE.md) | **简体中文**

Pilotlight 脚本运行在隔离的 Node.js `--permission` 子进程沙箱中。所有设备操控、屏幕读取、HTTP 请求、环境变量凭据、加解密、KV 存储、结构化日志与消息通知均通过 `defineScript`（双模通用）、`defineDeviceScript`（真机专用）或 `defineHeadlessScript`（纯无头专用，编译期自动剔除 `device`、`screen` 与 `waitForHuman`）注入的类型化 `ctx` 完成。

完整的 TypeScript 类型声明随本工具链包发布在 [`sdk-types/index.d.ts`](../sdk-types/index.d.ts)，并通过 `tsconfig.base.json` 自动映射。

## 1. 基础脚本结构

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    // 自动化业务逻辑...
    return { status: "done", summary: "执行完成" };
  },
});
```

## 2. 屏幕读取与元素定位（`ctx.screen`）

- **`ctx.screen.read({ source, minScore, region })`**：支持四种互斥的 `source` 模式：
  - `"auto"`（默认）：优先读取原生控件树，文本节点过少时自动回退至 OCR。
  - `"tree"`：仅读取控件树，不截屏（适合标准原生页面，速度最快）。
  - `"ocr"`：直接截屏并运行 OCR，跳过控件树拉取（每帧可省 1–3 秒；适合轮询短时横幅或控件树易卡死的页面）。
  - `"full"`：合并控件树与全屏 OCR 并去重。**Canvas、WebView 或游戏类界面请始终使用 `"full"`。**
  - 返回的 `nodes[]` 均包含 `bounds` 与 `center` 供点击。若 OCR 后端未返回坐标框，识别到的纯文本会进入 `snapshot.unpositionedText`（`string[]`），仅用于文本断言。
- **日志中的屏幕证据**：每次读屏都会将最新一帧去重保存在独立帧表（含 `nodes[]` 与 `unpositionedText[]`，不存截图），日志条目仅通过 `frameSeq` 按需关联。可通过 `pilot-dev.mjs logs <runId> --evidence` 或前端按需展开查看。
- **`minScore` 与 `region`**：`ctx.screen.read({ source: "full", minScore: 0.25, region: [0, 0.5, 1, 1] })` 可按最小 OCR 置信度与 `0..1` 归一化区域过滤，忽略顶栏/底栏中的同名干扰文案。
- **高级匹配与等待方法**：
  - `ctx.screen.find(matcher, opts?)` / `findAll(matcher, opts?)` / `click(matcher, opts?)`：支持按 `text`（字符串或正则）、`textContains`、`resourceId`、`className`、`contentDesc`、`clickable` 或 `region` 匹配。
  - `ctx.screen.waitFor(matcher, opts?)` / `waitAndClick(matcher, opts?)` / `waitGone(matcher, opts?)`：等待元素出现、匹配后立即点击或等待遮罩/加载动画消失。
  - `ctx.screen.waitAny({ a: matcherA, b: matcherB }, opts?)`：并发等待多个匹配器，返回最先命中的 `{ key, node }`。
  - `ctx.screen.scrollUntil(matcher, { direction?: "down", maxSwipes?: 5, distance?: 0.5, settleMs?: 400, source?, region? })`：逐步滚动直到目标元素出现。
- **视觉图标匹配（无文字图标与半透明按钮）**：
  - `ctx.screen.findImage(template, opts?)` / `findAllImages` / `waitImage`：多尺度模板匹配，支持包内相对路径（如 `"assets/close.png"`）或 `Uint8Array`。透明 PNG 自动启用 `mask` 模式；无抠图时可使用 `mode: "edge"` 做边缘梯度匹配。

## 3. 设备操控与跨平台原语（`ctx.device`）

```ts
const dev = await ctx.device.info();
if (dev.platform === "ios") {
  await ctx.device.app.start("com.example.ios");
} else {
  await ctx.device.app.start("com.example.android");
}
```

常用原语：
- `ctx.device.click(x, y)` / `longClick(x, y, durationMs?)` / `doubleClick(x, y, intervalMs?)`
- `ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?)` / `swipePoints(points, durationSec?, mode?)`：`mode` 支持 `"fling"`（默认）或 `"drag"`（在 iOS 上末端零速度以抑制惯性滚动；Android 忽略该参数）。
- `ctx.device.scroll("up" | "down" | "left" | "right", distance?, mode?)`：按阅读方向滚动（`distance` 为 `0..1` 屏幕比例，默认 `0.5`）。
- `ctx.device.back()` / `ctx.device.home()`
- `ctx.device.pressKey(key)`：跨平台按键名：`"return" | "enter" | "back" | "home" | "tab" | "delete" | "space"`。
- `ctx.device.inputText(text, { clear?: boolean })` / `clearText()`：先点击目标输入框获取焦点；iOS 上会先定位已聚焦的无障碍文本框，失败后回退剪贴板粘贴。
- `ctx.device.clipboard.get()` / `set(text)`
- `ctx.device.app.start(pkg, url?)` / `stop(pkg)` / `openUrl(url, pkg?)` / `waitFor(pkgOrRegex, timeoutMs?)`

## 4. 结构化决策日志（`ctx.log`）

日志模型由正交的 `level`（`debug`/`info`/`warn`/`error`）与 `kind`（`log`/`action`/`decision`/`step`/`console`/`lifecycle`）构成，Web 控制台会据此渲染清晰的步骤时间线：

- `ctx.log.decide(decision, reason?, meta?)`：记录决策结论与可选依据。
- `ctx.log.act(action, reason?, meta?)`：记录设备动作、可选依据与目标上下文。
- `ctx.log.step(title, fn, meta?)`：包裹可嵌套执行步骤，自动记录开始/完成耗时与错误，并为内部日志附带 `step` 路径。
- `ctx.log.child(bindings)`：创建自动合并默认 `meta` 的子日志器。
- `ctx.log.redact(secret)`：动态注册运行期敏感值，后续日志中自动脱敏为 `***`。
- `ctx.log.info / warn / error / debug`：常规进度与诊断日志（`console.{debug,log,info,warn,error}` 也会自动桥接）。

## 5. 返回值与冷却调度（`ScriptRunOutcome`）

```ts
return {
  status: "waiting",       // "done" | "waiting" | "claimed" | "blocked" | "skipped"
  nextRunAfterSec: 900,    // 相对冷却时间：15 分钟后再次唤醒（推荐）
  // nextRunAt: timestamp, // 或绝对 Unix 毫秒时间戳
  reason: "界面显示 15 分钟后可再次领取",
  summary: "尚未就绪，已安排下次巡检",
  data: { /* 可选结构化指标 */ },
};
```

状态语义：
- `done`：手动或队列任务正常完成。
- `claimed`：奖励/目标已完成；若附带 `nextRunAfterSec` 或 `nextRunAt`，冷却巡检调度器会自动安排下次执行。
- `waiting`：前置条件尚未就绪，等待下一个冷却窗口。
- `blocked`：需要人工介入（验证码、登录失效等），建议配合调用 `ctx.notify.send(...)`。
- `skipped`：不满足执行条件或任务被取消。

## 6. 取消信号、KV 存储、运行元数据与通知

- **可取消休眠与中止信号**：使用 `await ctx.sleep(ms)` 或 `await ctx.sleepRandom(minMs, maxMs)`，并在长循环中检查 `if (ctx.signal.aborted) return { status: "skipped", reason: "已取消" };`。
- **运行元数据、结构化产出与附件**：`ctx.run` 暴露 `{ runId, entryId?, dryRun, targetKind, targetId, startedAt, pilotVersion, account? }`，并提供 `ctx.run.setOutput(data)`（上限 64 KB、自动脱敏，用于历史卡片、多账号汇总表与通知模板 `{{output.xxx}}`）及 `await ctx.run.saveArtifact(name, bytesOrText, mimeType?)`（单文件 ≤ 5 MB、单次最多 10 个，随历史策略自动过期清理）。可通过 `ctx.run.targetKind === "headless"` 区分无设备运行与真机运行，并结合 `manifest.minPilotVersion` 与 `ctx.run.pilotVersion`（或运行时能力探测）兼顾新老宿主兼容性。
- **脚本隔离 KV 存储（支持 TTL 与前缀列举）**：`await ctx.store.get(k)` / `set(k, v, { ttlSec? })` / `delete(k)` / `list(prefix?)`，按 `scriptId` 隔离。
- **消息通知与交互式审批表单**：`await ctx.notify.send({ title, body, level: "warn", actionUrl? })` 按已配置的通知渠道与免打扰规则路由；`actionUrl` 可选指定点击通知时跳转的站内路径（`/#/...`、`#/...`）或外部 `http(s)://...` 链接（长度 ≤ 2048），未传时默认跳转至本次运行详情页。需要人工决策或收集动态输入时（真机与无设备模式均可用，需声明 `"notify.send"`），可调用 `await ctx.interact.waitForApproval({ title, body, fields?, actions, timeoutMs? })`（阻塞等待并返回 `{ action, values }`）或 `await ctx.interact.requestApproval({ title, body, fields?, payload?, actions, ttlMs? })`（异步审批；动作设置 `callback: true` 即可在确认后自动回调当前脚本的 `onApproval(ctx, approval)` 钩子并传入 `{ approvalId, action, values, payload, resolvedBy, sourceRunId }`，不污染 `ctx.params`；如需触发其他脚本或指定 `entryId`，仍可使用 `runScript`）。`fields` 支持 `text` / `password` / `textarea` / `number` / `boolean` / `select` / `multiselect`，其中 `password` 字段自动掩码并注入沙箱与存储脱敏；动作支持 `confirm?` 与 `skipValidation?`。审批通知默认绕过规则过滤与免打扰时段。

### 演练模式（Dry-Run）副作用约定

| API | 演练模式行为 |
| --- | --- |
| `ctx.device.*` / `ctx.screen.*` 上的物理写操作 | 跳过执行，不触发真机操作 |
| `ctx.screen.read` / `find` / `waitFor`、`ctx.store.get` / `list` | 基于真实状态正常执行 |
| `ctx.store.set` / `delete` | 写入内存覆盖层，运行结束后丢弃（**不落盘**）；同一次运行内后续读取可见已写入值（含 TTL） |
| `ctx.env.set` / `setCurrent` | 写入内存覆盖层，运行结束后丢弃（**不落盘**）；同一次运行内后续 `ctx.env.get` / `list` 可见新值 |
| `ctx.notify.send` | 抑制实际发送，仅记录演练提示日志 |
| `ctx.interact.waitForApproval` / `requestApproval` | 抑制实际发送并记录演练日志；`waitForApproval` 立即以第一个动作与字段默认值返回（`resolvedBy: "dry-run"`），`requestApproval` 返回模拟回执且不落库 |
| `ctx.http.fetch` / `getJson` / `postJson` | 实际发起请求；演练时请保持请求为只读 |

若 `manifest.json` 定义了布尔型 `params.dryRun` 且调用方未显式传值，平台演练模式会自动将其默认为 `true`。

## 7. 受控出站 HTTP、环境变量与本地加解密（`ctx.http` / `ctx.env` / `ctx.crypto`）

L2 沙箱内禁用全局 `fetch`。请在 `manifest.json` 的 `permissions` 中声明 `"http.outbound"` 并调用经宿主机审计的网关接口：

```ts
// CookieJar 会话 + 自动重试 + JSON 辅助方法（可选传入 proxy 覆盖全局代理）
const session = ctx.http.createSession({ baseUrl: "https://api.example.com" });
const data = await session.postJson<{ ok: boolean }>(
  "/status",
  { runId: ctx.run.runId, targetKind: ctx.run.targetKind, targetId: ctx.run.targetId },
  { timeoutMs: 8000, retries: 1 },
);
ctx.log.info("API response", data);

// 底层 fetch，适合自定义状态码或非 JSON 响应体
const res = await ctx.http.fetch("https://api.example.com/raw", {
  timeoutMs: 8000, // 默认 30_000 ms，默认上限 60_000 ms（可配置至 300_000 ms），响应上限 2 MiB，仅支持 http/https
});
```

安全护栏：
- `getJson` / `postJson` 在非 2xx 或非法 JSON 时抛出异常；`fetch` 返回 `{ status, ok, headers, text }`。
- 仅允许 `http` 与 `https`；默认拦截回环、私网、链路本地及云元数据地址（并在每一跳重定向时重新校验）。
- **TLS / HTTP2 指纹模拟（`impersonate`）**：可在 `createSession()` 或单次请求选项中传入 `impersonate: "chrome" | "firefox" | "okhttp" | "ios18"` 模拟真实浏览器/客户端的 TLS（JA3/JA4）与 HTTP/2 指纹（默认关闭；在会话内单次传 `impersonate: false` 可退回原生 Node 栈）。启用时建议勿手动覆写冲突的 `User-Agent` / `Sec-CH-UA*` 请求头。每一跳重定向前仍由宿主网关强制做 SSRF 校验，但底层 Rust 传输层自行解析 DNS，不提供严格 TCP 级 DNS pinning。
- 默认超时 30 秒；单次请求超时上限默认 60 秒，可在 **设置 → 运行数据 → 脚本能力网关限制** 中调整至最高 300 秒（超出范围时自动钳制并输出 `warn` 日志）；响应体超过 2 MiB 会抛出 `RESPONSE_TOO_LARGE`。

- **环境变量、最小权限白名单、受控写回与自动多账号（`ctx.env`）**：申请 `"env.read"`、`"env.status"` 或 `"env.write"` 时必须在 `manifest.json` 中声明 `"accountEnv"` 或 `"allowedEnv"` 白名单，访问白名单外的变量会被网关拒绝（读出与写入值均自动在日志脱敏）。声明 `"accountEnv": "MY_COOKIE"` 后，脚本只需按单账号编写 `await ctx.env.get("MY_COOKIE")`、`await ctx.env.markCurrent("expired", "...")` 与 `ctx.run.account`，平台会在手动运行、定时调度、Webhook、MCP 全入口自动按账号隔离 `ctx.store` 并并发执行。具备 `"env.write"` 权限的脚本还可调用 `await ctx.env.set(name, freshValue, options?)` 或 `await ctx.env.setCurrent(freshValue)` 受控写回新凭据并自动重置为 `"active"`。
- **零权限本地加解密（`ctx.crypto`）**：内置 `md5` / `sha1` / `sha256` / `sha512` / `hmac` / `aesEncrypt` / `aesDecrypt` / `rsaEncrypt` / `randomUUID` / `randomBytes`，在沙箱内同步执行，无需申请额外权限。

## 8. 无设备（Headless）模式

当脚本仅依赖 HTTP 协议、环境变量凭据、加解密、KV 存储或消息通知时，可在 `manifest.json` 中声明 `"platforms": ["headless"]` 并使用 `defineHeadlessScript` 定义入口，无需绑定物理 Android/iOS 设备即可独立运行、定时调度或冷却巡检：

- **编译期与运行期双层防护**：`defineHeadlessScript` 在 TypeScript 类型层即移除 `ctx.device`、`ctx.screen` 与 `ctx.waitForHuman`；在 Headless 运行中调用设备/屏幕 API 也会立即抛出 `UNSUPPORTED_IN_HEADLESS` 错误；本地运行 `npm run dev:run -- scripts/<dir> --headless` 同样会复现该拦截以便提前排查。
- **跨模态实体设备恢复**：当无设备脚本因凭据失效返回 `status: "blocked"` 时，可在返回值中附加 `recovery: { scriptId, entryId?, deviceId?, retryAfterRecovery: true }`，平台会携带当前账号上下文自动调用真机登录刷新脚本；恢复脚本通过 `await ctx.env.setCurrent(freshValue)`（需 `"env.write"` 权限）受控写回新凭据并重置为 `"active"`，随后无设备任务自动重试。

## 9. 托管 AI 能力（`ctx.ai`）

在 `manifest.json` 的 `permissions` 中声明 `"ai.invoke"` 即可调用用户在 **设置 → AI 模型** 中配置的 BYOK OpenAI 兼容文本与视觉模型池（API Key 仅保留在宿主机侧，脚本无法读取；出站 Prompt 自动对 `ctx.env` 凭据脱敏）：

```ts
const caps = await ctx.ai.capabilities(); // 免权限探测
if (caps.text) {
  const res = await ctx.ai.ask<{ action: string }>(
    "判断当前状态并返回 JSON",
    { json: true, tier: "fast", reasoning: "off" },
  );
  ctx.log.info("AI decision", { model: res.model, json: res.json });
}

if (caps.vision) {
  // 省略 image 时自动截取当前设备画面（需 device.read）
  const loc = await ctx.ai.locate("右上角关闭按钮", { minConfidence: 0.7 });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
  }
}
```

- `ctx.ai.capabilities()`：免权限返回 `{ text, vision, remainingCalls, maxCallsPerRun, tiers }`，便于在未配置模型或无视觉能力时优雅降级。
- `ctx.ai.ask(prompt, opts?)`：文本生成与结构化提取，支持 `system`、`json`、`jsonSchema`、`tier`（`"fast" | "balanced" | "strong"`）、`reasoning`（`"off" | "low" | "medium" | "high"`）、`temperature`、`maxTokens` 与 `timeoutMs`。
- `ctx.ai.vision(prompt, opts?)`：多模态识图分析；支持传入 `image`（`Uint8Array`）或省略自动截屏（需 `device.read`）。
- `ctx.ai.locate(target, opts?)`：视觉控件定位，返回逻辑像素坐标 `(x, y)`、`0..1000` 归一化坐标 `(normalizedX, normalizedY)` 与置信度 `confidence`。
- 安全护栏：受单次运行调用配额保护（默认 15 次，可在 **设置 → AI 模型** 调整 1–200）、单次 Prompt 上限 32 KB、单图上限 5 MB，并支持模型池自动故障切换。

## 10. 受控远程 SSH 命令执行（`ctx.ssh`）

在 `manifest.json` 的 `permissions` 中声明 `"ssh.exec"`，即可在 **设置 → SSH 主机** 托管的命名服务器上执行单次非交互式命令（推荐通过 `ctx.params` 传入主机名称，保持脚本可复用）：

```ts
const res = await ctx.ssh.exec(
  ctx.params.sshTarget ?? "prod-server",
  "uname -a && df -h /",
  { cwd: "/srv/demo-app", timeoutMs: 30_000 },
);
if (res.exitCode !== 0) {
  throw new Error(`命令执行失败 (exit ${res.exitCode}): ${res.stderr}`);
}
```

- `target` 必须严格匹配已托管的 SSH 主机 `name`（禁止传裸 IP、主机名或 Profile ID）；私钥与密码仅保留在宿主机侧，并在运行日志与审计日志中自动脱敏。未手动填写主机指纹时，首次成功连接会自动固定（TOFU）并写入审计日志。
- 支持可选 `cwd`（POSIX 单引号安全转义）、`env`、`timeoutMs`（受主机配置与脚本总超时约束）与 `maxOutputBytes`（默认 64 KiB，上限 512 KiB）。
- 演练模式（`dryRun`）下不会建立网络连接，直接返回带 `dryRun: true` 的模拟 `SshExecResult`。
