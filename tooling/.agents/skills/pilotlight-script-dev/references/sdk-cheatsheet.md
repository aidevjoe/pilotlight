# `@pilot/script-sdk` API 速查表

所有脚本入口通过 `defineScript`、`defineHeadlessScript`（纯无头，编译期剔除 `device`/`screen`/`waitForHuman`）或 `defineDeviceScript` 定义：

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript<{ dryRun?: boolean }>({
  async run(ctx) {
    return { status: "done", summary: "执行完成" };
  },
});
```

---

## 1. `ScriptContext` 能力总览

| 属性 | 说明 | 所需权限 |
| --- | --- | --- |
| `ctx.device` | 点击/长按/双击、滑动/方向滚屏、返回/桌面/按键、文本输入/清空、剪贴板、App 启动/停止/URL/等待、分辨率、截图、Shell | `device.read` / `device.input` / `device.shell` |
| `ctx.screen` | `read`、`find`、`findAll`、`click`、`waitFor`、`waitAndClick`、`waitGone`、`waitAny`、`scrollUntil`、`hierarchy` | `device.read`（`source` 为 `"ocr"`/`"full"` 时需 `ocr.read`） |
| `ctx.sleep(ms)` | 可响应取消信号的中断友好休眠 | 无 |
| `ctx.sleepRandom(minMs, maxMs)` | 在 `[minMs, maxMs]` 之间随机休眠，同样响应取消信号 | 无 |
| `ctx.waitForHuman(msg, opts?)` | 暂停脚本并通知人工接管处理验证码/弹窗，点击继续后原地恢复 | 无 |
| `ctx.signal` | `AbortSignal`，循环中应随时检测 `ctx.signal.aborted` | 无 |
| `ctx.run` | 运行元信息与产出上报：`{ runId, entryId?, dryRun, targetKind, targetId, startedAt, pilotVersion, setOutput, saveArtifact }` | 无 |
| `ctx.log` | `debug` / `info` / `warn` / `error` / `act` / `decide` / `step` / `child` / `redact` 结构化日志 | 无 |
| `ctx.store` | 脚本隔离持久化 KV（`get` / `set(k, v, { ttlSec? })` / `delete` / `list(prefix?)`） | `kv.rw` |
| `ctx.env` | 最小权限环境变量凭据（`get` / `list` / `markStatus` / `set`，需 `manifest.envAllowlist` 白名单，日志自动脱敏） | `env.read` / `env.status` / `env.write` |
| `ctx.notify` | 通过控制面渠道发送告警通知（`send`） | `notify.send` |
| `ctx.interact` | 必达可交互审批与动态表单输入（`waitForApproval` / `requestApproval`） | `notify.send` |
| `ctx.ai` | BYOK 多模型 AI 推理与视觉兜底（`capabilities` / `ask` / `vision` / `locate`） | `ai.invoke`（`capabilities` 免权限） |
| `ctx.ssh` | 受控远程 SSH 非交互式命令执行（`exec`，仅限「设置 → SSH 主机」托管的命名配置） | `ssh.exec` |
| `ctx.http` | 受控外网代理 `fetch` / `getJson` / `postJson` / `postForm` / `postMultipart` / `createSession`（CookieJar + 重试 + 二进制 + 可选 `impersonate` TLS/HTTP2 指纹模拟） | `http.outbound` |
| `ctx.crypto` | 零权限本地加解密：`md5` / `sha1` / `sha256` / `sha512` / `hmac` / `aesEncrypt` / `aesDecrypt` / `rsaEncrypt` / `randomUUID` / `randomBytes` | 无 |
| `ctx.params` | 运行时传入的参数对象（由 `manifest.json` 的 `params` 渲染表单或命令行指定） | 无 |

---

## 2. 核心高频 API 用法

### 设备控制 `ctx.device`
- `const info = await ctx.device.info()` / `size()` → `{ deviceId, platform: "android" | "ios", name, width, height }` / `{ width, height }`
- `const app = await ctx.device.currentApp()` → 当前前台包名 / Bundle ID
- `await ctx.device.app.start(pkg, url?)` / `stop(pkg)` / `openUrl(url, pkg?)` / `waitFor(pkgOrRegex, timeoutMs?)`
- `await ctx.device.click(x, y)` / `longClick(x, y, durationMs?)` / `doubleClick(x, y, intervalMs?)`
- `await ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?)` / `swipePoints(points, durationSec?, mode?)` — `mode?: "drag" | "fling"` 默认 `"fling"`；iOS 仅在需要避免滚动惯性时用 drag，Android 忽略 mode
- `await ctx.device.scroll("up" | "down" | "left" | "right", distance?, mode?)` — 方向语义滚屏（`down` 表示手势上滑看下方内容，`distance` 为 0~1 屏幕比例，默认 `0.5`）
- `await ctx.device.back()` / `home()` / `clearText()` / `inputText(text, { clear?: boolean })`
- `await ctx.device.clipboard.get()` / `await ctx.device.clipboard.set(text)`
- `await ctx.device.pressKey("return" | "enter" | "back" | "home" | "tab" | "delete" | "space")` — 跨平台统一键名，return/enter 为软键盘回车换行，平台映射到各端底层键码
- `await ctx.device.shell(cmd)`（需高危权限 `device.shell`，仅 Android）

### 读屏与匹配 `ctx.screen`
- `await ctx.screen.read({ source: "auto" | "tree" | "ocr" | "full", minScore?, region? })` → `ScreenSnapshot` (`width`, `height`, `packageName`, `source`, `capturedAt`, `nodes[]`, `unpositionedText?`)
- `region?: [x1, y1, x2, y2]` 为 0~1 归一化屏幕区域（如底部弹窗 `[0, 0.5, 1, 1]`），可在 `read` / `find` / `waitFor` / `NodeMatcher` 中直接过滤
- `minScore` 指定本次读屏的最低 OCR 置信度，对 `nodes[]` 与 `unpositionedText[]` 同时生效；不传时按识别后端取阈值（native 0.25，其余 0.4）
- `await ctx.screen.find(matcher, opts?)` / `findAll(matcher, opts?)` / `click(matcher, opts?)`
- `await ctx.screen.waitFor(matcher, opts?)` / `waitAndClick(matcher, opts?)` / `waitGone(matcher, opts?)`
- `await ctx.screen.waitAny({ ok: { text: "确定" }, close: { text: "关闭" } }, opts?)` → `{ key, node } | null`
- `await ctx.screen.scrollUntil(matcher, { direction?: "down", maxSwipes?: 5, distance?: 0.5, settleMs?: 400, source?, region? })` → `ScreenNode | null`
- `await ctx.screen.findImage("assets/close.png", { mode?: "auto" | "pixel" | "mask" | "edge", threshold?, region?, templateBaseWidth?, scales? })` / `findAllImages` / `waitImage` — 金字塔模板匹配（透明 PNG 自动走 `mask` 掩码，动态背景免抠图用 `edge` 梯度方向模式）
- `NodeMatcher` 支持：`text`（`string | RegExp`）、`textContains`、`resourceId`、`className`、`contentDesc`（`string | RegExp`）、`clickable`、`source: "ui" | "ocr" | "mixed"`、`region: [x1, y1, x2, y2]`

### 人机协作接管 `ctx.waitForHuman`
- `const res = await ctx.waitForHuman("请完成滑块验证", { title?: "需要人工协助", timeoutMs?: 300000, notify?: true })` → `{ resumed, action: "continue" | "abort" | "timeout", waitedMs, note? }`

### 存储、环境变量与运行信息 `ctx.store` / `ctx.env` / `ctx.run`
- `await ctx.store.set("daily_lock", true, { ttlSec: 3600 })` — 自动过期 TTL（dry-run 内存层同样生效）
- `await ctx.store.list("task:")` — 按前缀列出所有未过期键值对象
- `await ctx.env.get("API_KEY")` / `await ctx.env.list("MY_COOKIE")` — 读取 `manifest.envAllowlist` 白名单内的已启用凭据（自动对后续日志脱敏）
- `await ctx.env.markStatus(entry.id, "expired", "401 Unauthorized")` — 按 `entry.id` 回写凭据失效状态并在控制台标红
- `await ctx.env.set("MY_COOKIE", freshValue, { id?, remark?, tags?, enabled? })` — 需高危权限 `env.write`，受控写回白名单内凭据的新值并自动重置为 `active`（返回 `ScriptEnvEntry`，立即脱敏，dry-run 仅写内存）
- `ctx.run` → `{ runId, entryId?, dryRun, targetKind, targetId, startedAt, pilotVersion }`（可用 `pilotVersion` 或能力探测实现旧宿主渐进兼容）
- `ctx.run.setOutput({ signedIn: true, pointsDelta: 50, balance: 1280 })` — 增量写入**机器向结构化产出**（上限 64 KB，自动脱敏），用于运行复盘产出面板、每日汇总、Webhook 回传与通知模板 `{{output.balance}}`
- `await ctx.run.saveArtifact("done.png", await ctx.device.screenshot(), "image/png")` — 保存截图或 JSON/CSV 附件（单文件 ≤ 16 MiB，单次最多 10 个 / 总计 64 MiB），随历史过期自动清理

### 通知与可交互审批表单 `ctx.notify` / `ctx.interact`
- `await ctx.notify.send(msg)` — 发送**实时业务告警**（`script.notify`，如降价、余量不足、凭据失效；dry-run 不推送）。投递失败不自动重发；与 `run.failed` 同样受通知规则、静默期、冷却与去重约束。常规完成请 `return { summary }`，彻底失败请直接 `throw`（不要 `send()` 后再 `throw` 导致双发）
- `const res = await ctx.interact.waitForApproval({ title, body?, fields?, attachments?, actions, timeoutMs?, level? })` — 模式 A：发送必达审批通知（绕过规则与静默期），支持自定义最多 12 个动态表单字段（`text` / `password` / `textarea` / `number` / `boolean` / `select` / `multiselect`，`password` 自动脱敏）以及最多 4 个附件（`{ artifactId }` / `{ data, mimeType?, kind?, name? }` / `{ qrText }` / `{ url, kind?, name? }`，可选 `caption` 与 `redactOnResolve?: boolean` 默认 `false`；内联 `data` 单个 ≤ 16 MiB / 总计 ≤ 32 MiB，外链不落盘不代理，通知仅直传 ≤ 2 MiB 本地图片），阻塞等待用户提交并返回 `{ approvalId, status, action?, values?, resolvedBy?, waitedMs }`（动作支持 `confirm?`、`skipValidation?`）
- `const { approvalId, expiresAt } = await ctx.interact.requestApproval({ title, body?, fields?, attachments?, payload?, actions, ttlMs?, level? })` — 模式 B：发送必达审批后立即返回；同样支持 `fields` 与 `attachments`；动作设置 `callback: true` 时自动回调当前脚本与原目标的 `onApproval(ctx, approval)` 钩子（`approval` 含 `{ approvalId, action, values, payload, resolvedBy, sourceRunId }`，不污染 `ctx.params`；若未定义 `onApproval` 则回退调用 `run(ctx)`）；也可使用 `runScript: { scriptId?, entryId?, targetKind?, targetId?, params? }` 触发其他脚本或指定子入口（`password` 值自动注入沙箱脱敏）

### 结构化日志 `ctx.log`
- `ctx.log.decide(decision, reason?, meta?)` → 记录状态判定及可选依据（`kind: "decision"`）
- `ctx.log.act(action, reason?, meta?)` → 记录执行动作及可选依据（`kind: "action"`）
- `ctx.log.step(title, fn, meta?)` → 包裹可嵌套业务步骤，自动记录开始、耗时与异常并附带 `step` 路径
- `ctx.log.child(bindings)` → 创建附带公共 `meta` 绑定的子日志器
- `ctx.log.redact(secret)` → 运行期动态注册敏感值（如换取的 token），后续日志自动脱敏为 `***`
- `ctx.log.debug / info / warn / error(msg, meta?)`（`console.{debug,log,info,warn,error}` 同样自动桥接）

### 受控外网 `ctx.http` 与内置加解密 `ctx.crypto`
```ts
// 1. CookieJar 会话 + Form/Multipart + 指数退避重试 + 二进制下载 + 可选 TLS/HTTP2 指纹模拟
const session = ctx.http.createSession({
  baseUrl: "https://api.example.com",
  impersonate: "chrome", // 可选："chrome" | "firefox" | "okhttp" | "ios18" | false
});
await session.postForm("/login", { user: "alice" }, { retries: 2 });
const data = await session.postJson<{ ok: boolean }>("/hook", { runId: ctx.run.runId });
const img = await session.fetch("/captcha.png", { responseType: "bytes", impersonate: false });

// 2. 零权限本地加解密（无 RPC 配额消耗）
const sign = ctx.crypto.hmac("sha256", "secret", `${Date.now()}:${ctx.crypto.randomUUID()}`);
const enc = ctx.crypto.aesEncrypt("hi", ctx.crypto.sha256("k").slice(0, 32), {
  algorithm: "aes-256-gcm",
});
```
单次超时默认 `30_000ms`（上限默认 `60_000ms`，可配至 `300_000ms`），响应体上限 2 MiB（超限抛 `RESPONSE_TOO_LARGE`），仅支持 `http/https`，私网/回环地址会被拒绝；启用 `impersonate` 时避免手动覆写冲突的 `User-Agent`/`Sec-CH-UA` 请求头。

### BYOK AI 推理与视觉兜底 `ctx.ai`
- `const caps = await ctx.ai.capabilities()` → `{ text, vision, remainingCalls, maxCallsPerRun, tiers }`（免权限，用于优雅降级与配额感知）
- `await ctx.ai.ask(prompt, { json?: boolean, jsonSchema?, tier?: "fast" | "balanced" | "strong", reasoning?: "off" | "low" | "medium" | "high", system?, temperature?, maxTokens?, timeoutMs? })` → 文本问答/结构化提取（入参自动脱敏 `ctx.env` 凭据，思考过程提取至 `result.reasoning`）
- `await ctx.ai.vision(prompt, { image?: Uint8Array, mimeType?, json?, jsonSchema?, tier?, reasoning?, system? })` → 识图判断（设备模式下省略 `image` 自动截屏，需 `device.read`）
- `await ctx.ai.locate(target, { hint?, image?, mimeType?, minConfidence?: 0.5, tier?, reasoning? })` → 视觉定位元素并返回 `{ found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, reasoning? }`；无视觉模型时抛 `AI_VISION_NOT_CONFIGURED` / `AI_VISION_UNSUPPORTED`

### 受控远程 SSH 执行 `ctx.ssh`
- `await ctx.ssh.exec(target, command, { cwd?, env?, timeoutMs?, maxOutputBytes? })` → `{ exitCode, signal?, stdout, stderr, durationMs, truncated, dryRun? }`（需高危权限 `ssh.exec`；`target` 必须严格匹配「设置 → SSH 主机」中的配置名称，禁止传裸 IP/ID；自动凭据脱敏、TOFU 首次连接自动固定指纹、全量审计与 dry-run 模拟）

---

## 3. 返回值协议 `ScriptRunOutcome`（含失败通知与去重）

- **`return { summary }`**（缺省回退 `reason`）：给人看的一句话结论，统一驱动 **推送通知（`run.finished` / `{{summary}}`）、定时计划冷却说明、运行记录摘要、运行复盘顶部「运行结论」** 4 处展示。若无规则匹配 `run.finished`，仅记录不推送——不要只靠它报失败。
- **`ctx.run.setOutput(...)` / `return { output }`**: 给机器/统计用的结构化指标（复盘产出面板、日报、Webhook、`{{output.key}}`）。
- **`ctx.notify.send(...)` + `return { summary }`**: 用于部分成功或需关注的业务告警（`script.notify`），调完不要再 `throw`。
- **`throw new Error(...)`**: 彻底失败推荐直接抛错，平台标为失败并自动发出 `run.failed`（附错误文本、连接提示与失败截图，默认 10 分钟去重）。

```ts
return {
  status: "waiting",       // "done" | "waiting" | "claimed" | "blocked" | "skipped"
  nextRunAfterSec: 900,    // 相对冷却秒数（与 nextRunAt 二选一）
  // nextRunAt: Date.now() + 900_000,
  summary: "本次未就绪，已预约 15 分钟后复查",
  reason: "冷却未到期",
  data: { checked: true },
  // 无设备脚本返回 blocked 时可声明跨模态实体设备恢复提示：
  // recovery: { scriptId: "acme.login-refresh", entryId: "refresh", deviceId: "dev-1", retryAfterRecovery: true },
};
```
