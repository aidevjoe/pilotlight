# `@pilot/script-sdk` API 参考

Pilotlight 脚本运行在隔离的 Node.js `--permission` 子进程沙箱中。所有设备操控、读屏识图、HTTP 请求、环境变量凭据、加解密、KV 存储、托管 AI 与远程 SSH 能力，都通过入口函数注入的类型化上下文 `ctx` 调用。

完整的 TypeScript 类型声明随 `@pilotlight-dev/script-toolchain` 发布在 `sdk-types/index.d.ts`（并作为 MCP 资源 `pilotlight://sdk/types` 暴露）。

::: tip 推荐阅读顺序
初次上手建议先看 [5 分钟运行第一个脚本](/zh/scripting/first-script) 或 [常见场景实战](/zh/scripting/recipes)，写代码时把本页当作随手查的 API 手册（配合右侧「本页目录」快速定位）。
:::

## 能力速查表

| 模块 | 所需权限 | 真机模式 | 无设备模式 | 章节 |
| --- | --- | :---: | :---: | --- |
| `ctx.screen` | `device.read`、`ocr.read`（点击需 `device.input`） | 支持 | — | [屏幕读取与定位](#ctx-screen) |
| `ctx.device` | `device.read`、`device.input`、`device.shell` | 支持 | — | [设备操控原语](#ctx-device) |
| `ctx.log` | 无 | 支持 | 支持 | [结构化日志](#ctx-log) |
| `ctx.run` / `ctx.sleep` / `ctx.signal` | 无 | 支持 | 支持 | [运行元数据与生命周期](#lifecycle) |
| `ctx.store` | `kv.rw` | 支持 | 支持 | [持久化 KV 存储](#ctx-store) |
| `ctx.notify` / `ctx.interact` | `notify.send` | 支持 | 支持 | [通知与交互审批](#ctx-notify) |
| `ctx.http` | `http.outbound` | 支持 | 支持 | [出站 HTTP 与指纹模拟](#ctx-http) |
| `ctx.env` | `env.read`、`env.status`、`env.write` | 支持 | 支持 | [环境变量与多账号](#ctx-env) |
| `ctx.crypto` | 无 | 支持 | 支持 | [本地加解密](#ctx-crypto) |
| `ctx.ai` | `ai.invoke`（`capabilities()` 免权限） | 支持 | 支持 | [托管 AI（BYOK）](#ctx-ai) |
| `ctx.ssh` | `ssh.exec` | 支持 | 支持 | [远程 SSH 执行](#ctx-ssh) |
| `ctx.waitForHuman` | 无 | 支持 | — | [无设备模式与人工接管](#headless) |

## 1. 脚本入口与上下文（`ctx`） {#basic-structure}

`@pilot/script-sdk` 提供三个入口定义函数，分别用于不同平台约束：

```ts
function defineScript<TParams = Record<string, unknown>>(def: ScriptDefinition<TParams>): ScriptDefinition<TParams>;
function defineDeviceScript<TParams = Record<string, unknown>>(def: DeviceScriptDefinition<TParams>): DeviceScriptDefinition<TParams>;
function defineHeadlessScript<TParams = Record<string, unknown>>(def: HeadlessScriptDefinition<TParams>): HeadlessScriptDefinition<TParams>;
```

- `defineHeadlessScript`：编译期自动移除 `ctx.device`、`ctx.screen`、`ctx.waitForHuman`，适合纯 HTTP / SSH / 巡检任务。
- `defineDeviceScript`：面向 Android / iOS 真机任务，保留完整设备与人工接管 API。
- `defineScript`：双模通用，可通过 `ctx.run.targetKind === "headless"` 分支判断。

### 上下文顶层属性

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `ctx.params` | `Readonly<TParams>` | 由 `manifest.json` `params` 默认值与调用方传参合并注入 |
| `ctx.approval` | `ApprovalCallbackContext \| undefined` | 仅在通过 `requestApproval` 回调触发时存在，与 `onApproval(ctx, approval)` 第二个参数一致 |
| `ctx.signal` | `AbortSignal` | 手动取消或超时触发中止信号 |
| `ctx.run` | `ScriptRunInfo` | 当前运行元信息、结构化产出与附件接口 |
| `ctx.sleep` / `ctx.sleepRandom` | `Function` | 可响应 `ctx.signal` 中止的休眠函数 |

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript<{ maxRetries?: number }>({
  async run(ctx) {
    const retries = ctx.params.maxRetries ?? 3;
    ctx.log.info("开始执行", { retries, runId: ctx.run.runId });
    return { status: "done", summary: "执行完成" };
  },
  // 可选：异步审批动作设置 `callback: true` 时由平台优先调用
  async onApproval(ctx, approval) {
    ctx.log.info("收到审批结果", { action: approval.action, values: approval.values });
    return { status: "done", summary: `已处理 ${approval.action}` };
  },
});
```

## 2. 屏幕读取与元素定位（`ctx.screen`） {#ctx-screen}

**平台**：仅真机（无设备模式调用抛出 `UNSUPPORTED_IN_HEADLESS`） · **权限**：`device.read` / `ocr.read`（含点击或滚动的方法额外需要 `device.input`）

### `ctx.screen.read(options?)`

```ts
ctx.screen.read(options?: ScreenReadOptions): Promise<ScreenSnapshot>
```

读取当前屏幕文本与控件节点。每次读屏会将 `nodes[]` 与 `unpositionedText[]` 去重写入独立帧表（不存截图），日志条目通过 `frameSeq` 关联，可通过 `pilot-dev.mjs logs <runId> --evidence` 或控制台展开查看。

**参数 `ScreenReadOptions`**：

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `source` | `"auto" \| "tree" \| "ocr" \| "full"` | `"auto"` | `"auto"` 优先控件树不足时回退 OCR；`"tree"` 仅控件树（最快）；`"ocr"` 直接截屏 OCR（每帧省 1–3s）；`"full"` 控件树 + OCR 合并去重（**Canvas / WebView / 游戏必用**） |
| `minScore` | `number` | 后端默认（native `0.25`，其余 `0.4`） | 接受的最低 OCR 置信度（`0..1`） |
| `region` | `[x1, y1, x2, y2]` | 全屏 | `0..1` 归一化过滤区域，仅保留中心点落在该区域内的节点 |

**返回值 `ScreenSnapshot`**：

```ts
interface ScreenSnapshot {
  width: number;
  height: number;
  packageName: string;
  nodes: ScreenNode[];          // 每项含 { text, bounds, center: { x, y }, source, score, resourceId?, className?, contentDesc?, clickable? }
  source: "ui" | "ocr" | "mixed";
  capturedAt: number;
  unpositionedText?: string[];  // 仅当 OCR 后端未返回坐标框时的降级纯文本，不可用于点击
}
```

### `find` / `findAll` / `click` / `waitFor` / `waitAndClick` / `waitGone` / `waitAny`

```ts
ctx.screen.find(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>
ctx.screen.findAll(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode[]>
ctx.screen.click(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>
ctx.screen.waitFor(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>
ctx.screen.waitAndClick(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>
ctx.screen.waitGone(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<boolean>
ctx.screen.waitAny<K extends string>(
  matchers: Record<K, NodeMatcher>,
  options?: ScreenWaitOptions,
): Promise<{ key: K; node: ScreenNode } | null>
```

**匹配器 `NodeMatcher` 字段**（多字段同时传入为「且」关系）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `text` | `string \| RegExp` | 精确匹配或正则匹配文本 |
| `textContains` | `string` | 子串包含匹配 |
| `resourceId` | `string` | Android 控件 `resource-id` |
| `className` | `string` | 控件类名 |
| `contentDesc` | `string \| RegExp` | 无障碍描述（`content-desc` / `accessibilityLabel`） |
| `source` | `"ui" \| "ocr" \| "mixed"` | 限定节点来源 |
| `clickable` | `boolean` | 是否可点击 |
| `region` | `[x1, y1, x2, y2]` | 限定节点中心点落在该 `0..1` 归一化区域内 |

`ScreenWaitOptions` 在 `ScreenReadOptions` 基础上增加 `timeoutMs?: number` 与 `intervalMs?: number`。未找到或超时时 `find` / `waitFor` / `waitAndClick` / `waitAny` 返回 `null`，`waitGone` 返回 `false`。

```ts
const hit = await ctx.screen.waitAny(
  {
    claim: { textContains: "领取", region: [0, 0.5, 1, 1] },
    done: { textContains: "已领取" },
  },
  { source: "full", minScore: 0.25, timeoutMs: 10_000 },
);
if (hit?.key === "claim") {
  await ctx.device.click(hit.node.center.x, hit.node.center.y);
}
```

### `ctx.screen.scrollUntil(matcher, options?)`

```ts
ctx.screen.scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions): Promise<ScreenNode | null>
```

边滚动边查找目标节点；找到即返回该 `ScreenNode`，达到 `maxSwipes` 仍未找到返回 `null`。

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `direction` | `"up" \| "down" \| "left" \| "right"` | `"down"` | 内容滚动方向（`"down"` 表示向下浏览更多内容） |
| `maxSwipes` | `number` | `6` | 最大滑动次数 |
| `distance` | `number` | `0.5` | 单次滑动占屏幕比例（`0..1`） |
| `settleMs` | `number` | `450` | 每次滑动后等待界面稳定的毫秒数 |
| `mode` | `"drag" \| "fling"` | `"drag"` | 滑动手势模式（默认 `"drag"` 防止惯性滑过头） |

### 视觉图标匹配：`findImage` / `findAllImages` / `waitImage`

```ts
ctx.screen.findImage(template: string | Uint8Array, options?: ImageMatchOptions): Promise<ImageMatchResult | null>
ctx.screen.findAllImages(template: string | Uint8Array, options?: ImageMatchOptions): Promise<ImageMatchResult[]>
ctx.screen.waitImage(template: string | Uint8Array, options?: ImageMatchWaitOptions): Promise<ImageMatchResult | null>
```

用于无文字图标、半透明关闭按钮等场景。`template` 支持脚本包内相对路径（如 `"assets/close.png"`）或原始 `Uint8Array`。返回 `ImageMatchResult`：`{ bounds, center: { x, y }, score, scale, mode }`。

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `mode` | `"auto" \| "pixel" \| "mask" \| "edge"` | `"auto"` | `"auto"` 含透明像素自动走 `mask`；`"edge"` 为 Sobel 边缘梯度匹配，适合免抠图匹配半透明/动态背景图标 |
| `threshold` | `number` | `0.85`（`edge` 为 `0.72`） | 相似度阈值（`0..1`） |
| `region` | `[x1, y1, x2, y2]` | 全屏 | 强烈建议限定 `0..1` 搜索区域以提速并减少误匹配 |
| `templateBaseWidth` | `number` | — | 采集模板时的基准屏幕宽度，跨分辨率自动换算缩放比 |
| `scales` | `number[]` | `[1.0]` | 多尺度搜索因子（如 `[0.95, 1.0, 1.05]`） |
| `grayscale` | `boolean` | `true` | 需区分红点/灰态等颜色差异时设为 `false` |
| `maxResults` | `number` | `10` | 仅 `findAllImages` 生效，最多返回匹配数 |

### `ctx.screen.hierarchy()`

```ts
ctx.screen.hierarchy(): Promise<string>
```

返回底层原始无障碍层级字符串（Android 为 XML，iOS 为 JSON），适合自定义解析。

## 3. 设备操控原语（`ctx.device`） {#ctx-device}

**平台**：仅真机（无设备模式调用抛出 `UNSUPPORTED_IN_HEADLESS`）

### 设备状态与截图（需 `device.read`）

```ts
ctx.device.info(): Promise<{ deviceId: string; platform: ScriptPlatform; name?: string; width: number; height: number }>
ctx.device.size(): Promise<{ width: number; height: number }>
ctx.device.currentApp(): Promise<string>
ctx.device.screenshot(): Promise<Uint8Array>
```

### 点击、滑动与按键（需 `device.input`）

```ts
ctx.device.click(x: number, y: number): Promise<void>
ctx.device.longClick(x: number, y: number, durationMs?: number): Promise<void>         // 默认 600ms
ctx.device.doubleClick(x: number, y: number, intervalMs?: number): Promise<void>       // 默认间隔 80ms
ctx.device.swipe(x1: number, y1: number, x2: number, y2: number, durationSec?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.swipePoints(points: ReadonlyArray<readonly [number, number]>, durationSec?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.scroll(direction: "up" | "down" | "left" | "right", distance?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.back(): Promise<void>
ctx.device.home(): Promise<void>
ctx.device.pressKey(key: "return" | "enter" | "back" | "home" | "tab" | "delete" | "space"): Promise<void>
```

- `mode`：`"fling"`（默认）为惯性滑动；`"drag"` 在 iOS 上末端零速以抑制滚动惯性（Android 忽略该参数）。
- `scroll`：`distance` 为 `0..1` 屏幕比例，默认 `0.5`。

### 文本输入与剪贴板

```ts
ctx.device.inputText(text: string, options?: { clear?: boolean }): Promise<void>  // 需 device.input
ctx.device.clearText(): Promise<void>                                             // 需 device.input
ctx.device.clipboard.get(): Promise<string>                                       // 需 device.read
ctx.device.clipboard.set(text: string): Promise<void>                             // 需 device.input
```

调用 `inputText` 前请先点击目标输入框聚焦；iOS 优先定位聚焦的无障碍文本框，失败后自动回退剪贴板粘贴。

### 应用管理（`ctx.device.app`）

```ts
ctx.device.app.start(packageName: string, url?: string): Promise<void>            // 需 device.input
ctx.device.app.stop(packageName: string): Promise<void>                           // 需 device.input
ctx.device.app.openUrl(url: string, packageName?: string): Promise<void>          // 需 device.input
ctx.device.app.waitFor(packageName: string | RegExp, timeoutMs?: number): Promise<boolean> // 需 device.read
```

```ts
const dev = await ctx.device.info();
await ctx.device.app.start(dev.platform === "ios" ? "com.example.ios" : "com.example.android");
await ctx.device.app.waitFor(/com\.example\./, 8000);
```

### 受控 Shell 命令（需 `device.shell`，高风险）

```ts
ctx.device.shell(command: string): Promise<{ exitCode: number; stdout: string; stderr: string }>
```

在已连接的 Android 设备上执行受控 ADB Shell 命令并返回退出码与输出。

## 4. 结构化决策日志（`ctx.log`） {#ctx-log}

**权限**：无（全平台可用）

日志由正交的 `level`（`debug` / `info` / `warn` / `error`）与 `kind`（`log` / `action` / `decision` / `step` / `console` / `lifecycle`）构成，控制台会据此渲染清晰的步骤时间线（标准 `console.*` 也会自动桥接）。

```ts
ctx.log.debug(message: string, meta?: Record<string, unknown>): void
ctx.log.info(message: string, meta?: Record<string, unknown>): void
ctx.log.warn(message: string, meta?: Record<string, unknown>): void
ctx.log.error(message: string, meta?: Record<string, unknown>): void
ctx.log.act(action: string, reason?: string, meta?: Record<string, unknown>): void
ctx.log.decide(decision: string, reason?: string, meta?: Record<string, unknown>): void
ctx.log.step<T>(title: string, fn: () => Promise<T> | T, meta?: Record<string, unknown>): Promise<T>
ctx.log.child(bindings: Record<string, unknown>): ScriptLogApi
ctx.log.redact(secret: string): void
```

- `ctx.log.step(title, fn)`：自动记录开始/结束耗时与异常，并将内部日志打上嵌套 `step` 路径（如 `签到流程 / 点击按钮`）。
- `ctx.log.redact(secret)`：运行期动态注册敏感值（如临时 Token），后续所有日志、结构化产出与文本附件自动脱敏为 `***`。

## 5. 返回值与冷却调度（`ScriptRunOutcome`） {#outcome}

脚本 `run(ctx)` 返回 `ScriptRunOutcome` 对象（可省略，默认为 `status: "done"`）：

```ts
interface ScriptRunOutcome {
  status?: "done" | "waiting" | "claimed" | "blocked" | "skipped";
  nextRunAfterSec?: number;              // 相对冷却秒数（推荐，冷却巡检模式自动安排下次唤醒）
  nextRunAt?: number;                    // 或绝对 Unix 毫秒时间戳
  summary?: string;                      // 给人看的一句话结论（全平台 4 处展示的唯一真源）
  reason?: string;                       // 未填写 summary 时的简短兜底说明（如等待/受阻原因）
  data?: Record<string, unknown>;        // 可选结构化数据
  output?: Record<string, unknown>;      // 给机器/模板用的结构化指标，与 ctx.run.setOutput 自动合并（上限 64 KB）
  recovery?: {                           // 仅 status === "blocked" 时生效：跨模态真机恢复提示
    scriptId?: string;
    entryId?: string;
    deviceId?: string;
    retryAfterRecovery?: boolean;        // 默认 true
    params?: Record<string, unknown>;
  };
}
```

| `status` | 语义 |
| --- | --- |
| `"done"` | 手动或队列任务正常完成 |
| `"claimed"` | 目标/奖励已完成；若带 `nextRunAfterSec` 或 `nextRunAt`，冷却巡检会自动安排下次执行 |
| `"waiting"` | 前置条件未就绪，等待下个冷却窗口或异步审批结果 |
| `"blocked"` | 需人工介入（验证码、凭据失效等），可配合 `recovery` 或 `ctx.notify.send` |
| `"skipped"` | 不满足执行条件或被用户取消 |

### 结果三出口约定（成功、部分异常与失败怎么选）

为保证消息推送、定时计划、运行记录与运行复盘 4 处展示一致且不重复，Pilotlight 将脚本结果明确划分为四个通道（三个主动出口 + 抛错自动告警）：

| 写法 | 平台事件与级别 | 运行状态 | 展示去向与适用场景 |
| --- | --- | --- | --- |
| `return { summary }`（缺省回退 `reason`） | `run.finished`（`info`） | 正常结束 | **1.** 推送通知（`run.finished` 正文及 `{{summary}}`） · **2.** 定时计划冷却状态说明 · **3.** 运行记录摘要 · **4.** 运行复盘顶部「运行结论」。若当前无通知规则匹配 `run.finished`，仅记录结果而不发推送。 |
| `ctx.run.setOutput(data)` / `return { output }` | 不单独发通知 | — | 运行复盘「运行产出」面板、每日汇总聚合、Webhook 同步回传、通知模板 `{{output.key}}`（仅当未返回 `summary` 时作为历史行兜底） |
| `ctx.notify.send(...)` + `return { summary }` | `script.notify`（`info` / `warn` / `error`） | 正常结束 | **部分成功或业务告警**（如 3 个账号成功 2 个、1 个风控/余额不足/需人工关注）。调完 `send()` 后正常返回，不要再 `throw`。 |
| `throw new Error(...)` | `run.failed`（`error`，平台自动发出） | **失败** | **任务彻底失败**（如签到按钮未找到、接口报错、超时）。自动附带错误正文（截断至 500 字符）、可选 `output` 摘要、ADB/传输连接提示及失败截图（开启 `attachFailureScreenshots` 时）。 |

::: tip 签到脚本常见避坑
- **不要只靠 `return { summary: "签到失败" }` 报警**：平台仍会将其视为正常结束并推送 `info` 级别的 `run.finished`；如果用户只订阅了 `run.failed` 告警，这次失败会被静默忽略。
- **不要在 `catch` 里调 `ctx.notify.send()` 后又重新 `throw`**：两者 `eventType` 和 `dedupKey` 不同，会导致用户同时收到一条 `script.notify` 和一条 `run.failed`。
:::

## 6. 运行元数据、生命周期与演练（`ctx.run` / `ctx.sleep` / `ctx.signal`） {#lifecycle}

**权限**：无（全平台可用）

### 休眠与中止信号

```ts
ctx.sleep(ms: number): Promise<void>
ctx.sleepRandom(minMs: number, maxMs: number): Promise<void>
ctx.signal: AbortSignal
```

长循环中应定期检查 `if (ctx.signal.aborted) return { status: "skipped", reason: "已取消" };`，并始终使用 `ctx.sleep` / `ctx.sleepRandom` 代替原生 `setTimeout` 以便即时响应取消。

### 运行元信息、结构化产出与附件（`ctx.run`）

```ts
interface ScriptRunInfo {
  readonly runId: string;
  readonly entryId?: string;
  readonly dryRun: boolean;
  readonly startedAt: number;
  readonly targetKind: "device" | "headless";
  readonly targetId: string;
  readonly pilotVersion: string;
  setOutput(data: Record<string, unknown>): void;
  saveArtifact(name: string, content: Uint8Array | string, mimeType?: string): Promise<ScriptArtifactInfo>;
}
```

- `ctx.run.setOutput(data)`：增量合并结构化指标（单次上限 64 KB，自动脱敏），在历史页渲染为 KV 卡片，可在通知模板通过 `{{output.xxx}}` 引用，也可由 Webhook 同步回传。
- `ctx.run.saveArtifact(name, content, mimeType?)`：保存截图、JSON、CSV 等附件（单文件 ≤ 16 MiB，单次最多 10 个 / 总计 64 MiB，随历史策略自动清理），返回 `{ artifactId, name, mimeType, sizeBytes }`。

### 演练模式（Dry-Run）副作用约定

| API | Dry-Run 行为 |
| --- | --- |
| `ctx.device.*` / `ctx.screen.*` 物理写操作 | 跳过执行，不触碰真机 |
| `ctx.screen.read` / `find` / `waitFor`、`ctx.store.get` / `list` | 基于真实状态正常执行 |
| `ctx.store.set` / `delete` | 写入本次运行内存覆盖层，结束后丢弃（**不落盘**）；同次运行后续读取可见（含 TTL） |
| `ctx.env.set` | 写入本次运行内存覆盖层，结束后丢弃（**不落盘**）；同次运行后续 `get` / `list` 可见 |
| `ctx.notify.send` | 抑制实际发送，仅输出演练日志 |
| `ctx.interact.waitForApproval` / `requestApproval` | 抑制发送；`waitForApproval` 立即以首个动作和字段默认值返回（`resolvedBy: "dry-run"`），`requestApproval` 返回模拟回执 |
| `ctx.http.*` | **真实发起请求**——演练时请保持请求只读 |
| `ctx.ssh.exec` | 不建立连接，直接返回 `dryRun: true` 的模拟 `SshExecResult` |

若 `manifest.json` 定义了布尔型 `params.dryRun` 且调用方未显式传值，平台演练模式会自动将其默认为 `true`。

## 7. 持久化 KV 存储（`ctx.store`） {#ctx-store}

**权限**：`kv.rw` · **平台**：全平台（按 `scriptId` 隔离）

```ts
ctx.store.get<T = unknown>(key: string): Promise<T | undefined>
ctx.store.set<T = unknown>(key: string, value: T, options?: { ttlSec?: number }): Promise<void>
ctx.store.delete(key: string): Promise<boolean>
ctx.store.list(prefix?: string): Promise<Record<string, unknown>>
```

- `ttlSec`：可选过期秒数，过期后 `get` 返回 `undefined` 且 `list` 不再返回。
- **可视化排查**：可在控制台 **脚本 → 脚本详情 → KV 存储**（或 `GET/PUT/DELETE /api/scripts/:id/kv`）查看、编辑、复制或清空当前脚本的持久化键值。

## 8. 通知与交互审批（`ctx.notify` / `ctx.interact`） {#ctx-notify}

**权限**：`notify.send` · **平台**：全平台

### `ctx.notify.send(message)`

```ts
ctx.notify.send(
  message: string | { title?: string; body: string; level?: "info" | "warn" | "error"; actionUrl?: string },
): Promise<void>
```

发送实时业务告警（事件类型 `script.notify`），适用于降价提醒、凭据失效、余额告警等业务事件；常规完成汇报请直接 `return { summary }`，彻底失败请直接 `throw` 交由平台发 `run.failed`。平台首次初始化预置的「默认通知」规则已包含 `script.notify`，可按需在控制台消息推送页自由调整或拆分渠道。`actionUrl` 可选指定站内路径（`/#/...`、`#/...`）或外部 `http(s)://...`（长度 ≤ 2048，省略时默认跳转本次运行详情页）。

**投递、重试与去重规则**：
- **常规实时通知不自动重试**：`run.failed`、`run.finished`、`script.notify` 对每个匹配渠道只投递一次；投递失败时记录 `status: "failed"` 与 `errorMessage`，不会重新入队重发。
- **延迟汇总会重试**：若被静默时段拦截且开启 `bufferQuietHours`（非 `critical`），会先入队并在静默结束后合并为 `quiet_digest`（单渠道失败退避 **5 分钟**重试）；每日摘要 `digest.daily` 在全部渠道失败时退避 **15 分钟**重试。
- **去重与冷却**：`run.failed` 使用 `run.failed:${activityId}:${target.id}` 作为 `dedupKey`（默认 **10 分钟**去重窗口）；`run.finished` 使用 `run.finished:${runId}`；规则 `cooldownSeconds` 按 `ruleId + targetId + (dedupKey || title)` 独立冷却。
- **规则绕过**：`script.notify` 与 `run.failed` 都受通知规则、静默时段、冷却和去重约束，只有审批类强交互通知（`ctx.interact.*`）默认绕过。

### `ctx.interact.waitForApproval(request)` 与 `requestApproval(request)`

单次运行最多发起 3 条审批；审批通知默认绕过免打扰时段与自定义通知规则。

```ts
ctx.interact.waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult>
ctx.interact.requestApproval(request: ApprovalAsyncRequest): Promise<{ approvalId: string; expiresAt: number }>
```

**请求参数**：

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `title` / `body` | `string` | 必填 | 审批标题与正文说明 |
| `level` | `"info" \| "warn" \| "error"` | `"info"` | 告警级别 |
| `actions` | `ApprovalActionOption[]` | 必填（1–5 个） | 动作按钮：`{ id, label, style?: "primary" \| "danger" \| "default", confirm?, skipValidation?, callback?, runScript? }` |
| `fields` | `ApprovalFieldSpec[]` | —（最多 12 个） | 动态表单字段：`{ id, label, type, description?, placeholder?, required?, default?, options? }`，支持 `text` / `password`（全链路脱敏）/ `textarea` / `number` / `boolean` / `select` / `multiselect` |
| `attachments` | `ApprovalAttachmentInput[]` | —（最多 4 个） | 图片、文件、二维码或外链附件：支持 `{ artifactId }`、`{ data: Uint8Array \| string, mimeType?, kind?, name? }`、`{ qrText }`（服务端直出 PNG）或 `{ url, kind?, name? }`（HTTP/HTTPS 直链，不落盘不代理）；可选 `caption` 与 `redactOnResolve?: boolean`（默认 `false`，审批终态自动删除本地文件/临时文件或移除外链）。内联 `data` 单个 ≤ 16 MiB、总计 ≤ 32 MiB；图片仅允许 PNG/JPEG/WebP/GIF（拒绝 SVG）。通知仅直传 ≤ 2 MiB 本地图片，文件/大图/外链自动降级为正文摘要。 |
| `timeoutMs` | `number` | `300_000` | 仅 `waitForApproval`：等待超时毫秒数（上限 `3_600_000` 即 1 小时） |
| `payload` | `Record<string, unknown>` | — | 仅 `requestApproval`：透传给 `onApproval(ctx, approval)` 的业务上下文快照（上限 16 KB，不污染 `ctx.params`） |
| `ttlMs` | `number` | `86_400_000` | 仅 `requestApproval`：审批有效时长（上限 7 天） |

**返回值 `ApprovalWaitResult`**：`{ approvalId, status: "resolved" | "timeout" | "cancelled", action?, values?, note?, resolvedBy?, waitedMs }`。异步回调请见 [常见场景实战 — 交互审批](/zh/scripting/recipes#interactive-approvals)。

## 9. 出站 HTTP 与指纹模拟（`ctx.http`） {#ctx-http}

**权限**：`http.outbound`（高风险；L2 沙箱禁用全局 `fetch`） · **平台**：全平台

### 核心方法

```ts
ctx.http.fetch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>
ctx.http.getJson<T = unknown>(url: string, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<T>
ctx.http.postJson<T = unknown>(url: string, body: unknown, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<T>
ctx.http.postForm(url: string, fields: Record<string, string | number | boolean>, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<HttpResponse>
ctx.http.postMultipart(url: string, parts: readonly HttpMultipartPart[], options?: Omit<HttpRequestOptions, "method" | "body">): Promise<HttpResponse>
ctx.http.createSession(options?: HttpSessionOptions): HttpSessionApi
```

- `getJson` / `postJson` 在非 2xx 或非法 JSON 时抛出异常；其余方法返回 `HttpResponse`：`{ status, ok, headers, text, setCookies?, bytes?, finalUrl? }`。
- `HttpSessionApi` 除上述请求方法外，还提供 `getCookies(url?)`、`getCookieHeader(url?)`、`setCookie(url, cookie)`、`clearCookies()` 管理内存 `CookieJar`。

### 常用选项 `HttpRequestOptions` / `HttpSessionOptions`

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `method` / `headers` / `body` | 见签名 | `"GET"` | 标准请求参数（`body` 支持 `string \| Uint8Array`） |
| `timeoutMs` | `number` | `30_000` | 单次超时，默认上限 `60_000`（可在设置中调至 `300_000`，超限自动钳制并输出 `warn`） |
| `retries` / `retryDelayMs` | `number` | `0` / `500` | 失败重试次数（`0..5`，仅针对网络错误、429 与 5xx 指数退避） |
| `responseType` | `"text" \| "bytes"` | `"text"` | 设为 `"bytes"` 时在 `res.bytes` 返回原始 `Uint8Array` |
| `followRedirects` | `boolean` | `true` | 是否自动跟随 3xx 重定向（每一跳均强制重新做 SSRF 校验） |
| `proxy` | `string \| false` | 继承全局 | 传 `http://`/`https://`/`socks5://`/`socks5h://` 覆盖代理，或传 `false` 强制直连 |
| `impersonate` | `"chrome" \| "firefox" \| "okhttp" \| "ios18" \| false` | 关闭 | 模拟真实浏览器/客户端 TLS（JA3/JA4）与 HTTP/2 指纹；启用时请勿覆写冲突的 `User-Agent` / `Sec-CH-UA*` 头；单次传 `false` 可退回原生 Node 栈 |
| `baseUrl` / `cookies` | `string \| Record<string, string>` | — | 仅 `createSession`：设置默认基础 URL 与初始 Cookie |

::: warning 安全护栏
仅允许 `http` / `https`；默认拦截回环、私网、链路本地、云元数据及 `198.18.0.0/15` 代理 Fake-IP（可在设置中按需放行）；响应体超过 2 MiB 抛出 `RESPONSE_TOO_LARGE`。启用 `impersonate` 时每跳重定向仍经宿主前置 SSRF 校验，但底层 Rust 客户端自行解析 DNS，不提供严格 TCP 级 DNS Pinning。
:::

## 10. 环境变量与多账号（`ctx.env`） {#ctx-env}

**权限**：`env.read` / `env.status` / `env.write`（须在 `manifest.json` 声明 `envAllowlist` 白名单，越权访问会被 `CapabilityGateway` 拦截；所有读出与写入值均自动脱敏）

```ts
ctx.env.get(name: string): Promise<string | undefined>                                            // 需 env.read
ctx.env.list(name: string): Promise<ScriptEnvEntry[]>                                             // 需 env.read
ctx.env.markStatus(id: string, status: "active" | "expired" | "invalid", message?: string): Promise<void> // 需 env.status
ctx.env.set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry> // 需 env.write
```

- `ScriptEnvEntry`：`{ id, name, value, remark?, status }`。
- `ScriptEnvWriteOptions`：`{ id?, remark?, tags?, enabled? }`；写入后自动将状态重置为 `"active"`。
- **脚本级环境变量绑定（槽位映射）**：用户可在控制台脚本详情抽屉中，将脚本声明的 `envAllowlist` 槽位绑定到环境变量库中已有的其他变量名或指定条目（例如把 `GITHUB_TOKEN` 绑定到 `MY_GH_PAT`），无需修改脚本源码或重复录入凭据；宿主在运行期透明重定向 `get` / `list` / `set` / `markStatus`，同时 `CapabilityGateway` 仍严格按脚本声明的逻辑槽位白名单校验权限。

## 11. 本地加解密（`ctx.crypto`） {#ctx-crypto}

**权限**：无（沙箱内同步纯计算，全平台可用）

```ts
ctx.crypto.md5(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha1(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha256(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha512(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.hmac(algorithm: "md5" | "sha1" | "sha256" | "sha512", key: string | Uint8Array, data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.aesEncrypt(plaintext: string | Uint8Array, key: string | Uint8Array, options?: AesEncryptOptions): { ciphertext: string; iv?: string; authTag?: string }
ctx.crypto.aesDecrypt(ciphertext: string, key: string | Uint8Array, options?: AesDecryptOptions): string
ctx.crypto.rsaEncrypt(plaintext: string | Uint8Array, publicKeyPem: string, options?: { padding?: "pkcs1" | "oaep"; oaepHash?: "sha1" | "sha256"; outputEncoding?: "hex" | "base64" }): string
ctx.crypto.randomUUID(): string
ctx.crypto.randomBytes(size: number, encoding?: "hex" | "base64"): string
```

`AesAlgorithm` 支持 `"aes-128-cbc"`、`"aes-256-cbc"`、`"aes-128-ecb"`、`"aes-256-ecb"`、`"aes-128-gcm"`、`"aes-256-gcm"`（默认按密钥字节长度自动选择 `128-cbc` / `256-cbc`）。

## 12. 无设备模式与人工接管 {#headless}

### `ctx.waitForHuman(message, options?)`

**平台**：仅真机 · **权限**：无

```ts
ctx.waitForHuman(
  message: string,
  options?: { title?: string; timeoutMs?: number; notify?: boolean },
): Promise<{ resumed: boolean; action: "continue" | "abort" | "timeout"; note?: string; waitedMs: number }>
```

暂停脚本并在投屏工作台顶部弹出协作横幅、自动解锁触控同时推送通知（默认超时 `300_000` ms 即 5 分钟、`notify: true`）。用户处理完滑块/登录后点击「继续执行」即返回 `resumed: true`。

### 无设备（Headless）双层防护与跨模态自愈

- 声明 `"platforms": ["headless"]` 并使用 `defineHeadlessScript`：编译期移除 `device` / `screen` / `waitForHuman`，运行期误调抛出 `UNSUPPORTED_IN_HEADLESS`（本地 `npm run dev:run -- scripts/<dir> --headless` 同样生效）。
- 无设备脚本因凭据失效返回 `{ status: "blocked", recovery: { scriptId, entryId?, deviceId?, retryAfterRecovery: true, params? } }` 后，平台可自动唤起真机恢复脚本（可通过 `recovery.params` 透传 `envId` 等参数），由恢复脚本通过 `ctx.env.set(name, freshValue, { id })` 写回新凭据后自动重试。

## 13. 托管 AI（BYOK）（`ctx.ai`） {#ctx-ai}

**权限**：`ai.invoke`（`capabilities()` 免权限；`vision` / `locate` 省略 `image` 自动截屏时额外需要 `device.read`） · **平台**：全平台

API Key 仅保存在宿主机 **设置 → AI 模型** 中，出站 Prompt 自动对 `ctx.env` 凭据脱敏。受单次运行调用配额（默认 15 次，可在设置中调整 1–200）、单次 Prompt 上限 32 KB、单图上限 5 MB 保护，支持模型池自动故障切换。

```ts
ctx.ai.capabilities(): Promise<{ text: boolean; vision: boolean; remainingCalls: number; maxCallsPerRun: number; tiers: readonly ("fast" | "balanced" | "strong")[] }>
ctx.ai.ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions): Promise<ScriptAiResult<T>>
ctx.ai.vision<T = unknown>(prompt: string, options?: ScriptAiVisionOptions): Promise<ScriptAiResult<T>>
ctx.ai.locate(target: string, options?: ScriptAiLocateOptions): Promise<ScriptAiLocateResult>
```

**常用选项**：

| 参数 | 类型 | 默认值 | 适用方法 | 说明 |
| --- | --- | --- | --- | --- |
| `system` | `string` | — | `ask` / `vision` | 补充领域背景的系统提示词 |
| `json` / `jsonSchema` | `boolean` / `object` | `false` | `ask` / `vision` | 开启结构化 JSON 输出并自动解析到 `result.json` |
| `tier` | `"fast" \| "balanced" \| "strong"` | 自动路由 | 全部 | 语义档位偏好 |
| `reasoning` | `"off" \| "low" \| "medium" \| "high"` | 默认 | 全部 | 推理/思考模型强度偏好 |
| `temperature` / `maxTokens` | `number` | `0.2` / 默认 | `ask` / `vision` | 采样温度与最大输出 Token |
| `timeoutMs` | `number` | 默认 | 全部 | 单次超时（`3000..120000`） |
| `image` / `mimeType` | `Uint8Array` / `string` | 自动截屏 | `vision` / `locate` | 自定义图片字节；真机模式省略时自动截屏 |
| `hint` / `minConfidence` | `string` / `number` | — / `0.5` | `locate` | 位置线索与最低置信度阈值（低于阈值返回 `found: false`） |

**返回值**：
- `ScriptAiResult<T>`：`{ text, json?, reasoning?, model, providerName, durationMs, usage?, failoverFrom? }`
- `ScriptAiLocateResult`：`{ found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, model, providerName, durationMs }`

```ts
const caps = await ctx.ai.capabilities();
if (caps.vision) {
  const loc = await ctx.ai.locate("右上角关闭按钮", { minConfidence: 0.7, tier: "fast" });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
  }
}
```

## 14. 远程 SSH 命令执行（`ctx.ssh`） {#ctx-ssh}

**权限**：`ssh.exec`（高风险） · **平台**：全平台

```ts
ctx.ssh.exec(target: string, command: string, options?: SshExecOptions): Promise<SshExecResult>
```

在 **设置 → SSH 主机** 托管的命名服务器上执行单条非交互式命令。`target` 必须严格匹配主机 `name`（禁止传裸 IP、主机名或 Profile ID）；私钥与密码不离开宿主机且全链路脱敏；未填 `hostKeyFingerprint` 时首次成功连接自动固定（TOFU）。

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `cwd` | `string` | — | 远端工作目录（宿主机按 POSIX 单引号安全转义） |
| `env` | `Record<string, string>` | — | 远端环境变量覆盖（仅允许合法标识符键名） |
| `timeoutMs` | `number` | 主机配置 | 单次命令超时（受主机配置与脚本总超时双重约束） |
| `maxOutputBytes` | `number` | `65536` | `stdout` 与 `stderr` 各自最大保留字节数（上限 `524288`） |

**返回值 `SshExecResult`**：`{ exitCode: number | null, signal?, stdout, stderr, truncated, durationMs, dryRun? }`。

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
