# Pilotlight 脚本编写模式与避坑清单

## 1. Canvas 自绘页必须用 `source: "full"`
游戏、活动页、WebView/Canvas 自绘页面在 Android/iOS 上常只能拿到骨架控件或 0 个文本节点：
```ts
const snap = await ctx.screen.read({ source: "full" });
```
只有明确是标准原生系统列表时才用 `"tree"` 或 `"auto"`。

## 2. 按页面锚点写状态机，禁止死等与硬坐标
- **错误写法**：`await ctx.sleep(3000); await ctx.device.click(540, 1820);`
- **正确写法**：等待页面锚点词出现，再点击节点中心并做坐标校验：
```ts
const btn = await ctx.screen.waitFor(
  { textContains: "立即签到" },
  { source: "full", timeoutMs: 8000 },
);
if (!btn) {
  ctx.log.decide("跳过签到", "未在 8 秒内检测到签到按钮");
  return { status: "skipped", reason: "未找到签到按钮" };
}
ctx.log.act("点击立即签到", "已定位按钮中心坐标", btn.center);
// 试运行时平台会跳过物理动作
await ctx.device.click(btn.center.x, btn.center.y);
```

**试运行的副作用范围**：物理动作由平台跳过；`ctx.store.set` 的写入只进内存层，试运行结束即丢弃，随后读回仍能看到刚写的值；`ctx.http.fetch` 仍会真实发出，试运行期间按只读方式使用。

## 3. 冷却任务规范解析倒计时与次日预约
- 若页面出现 `"14分30秒后可领"` 或 `"20分钟后再来"`：解析出总秒数直接返回：
  `return { status: "waiting", nextRunAfterSec: parsedSec, reason: "..." };`
- 若显示 `"今日已上限"` / `"明天再来"`：计算次日清晨时间点并返回 `nextRunAt`：
  ```ts
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 5, 0, 0);
  return { status: "claimed", nextRunAt: tomorrow.getTime(), reason: "今日已完成，预约明日 08:05" };
  ```

## 4. 循环双保险与防卡死
- 所有 `while` / `for` 循环体内第一行检查 `if (ctx.signal.aborted) return { status: "skipped", reason: "收到中止信号" };`
- 所有循环都加明确上限（如 `for (let round = 0; round < 12; round++)`），并记录进度对比（连续 2 帧页面无变化则及时退出，防止被超时 `SIGKILL` 强杀）。

## 5. 双平台差异封装进 `src/common/`
通过 `(await ctx.device.info()).platform` 区分 Android 与 iOS：
- Android 包名通常与 iOS Bundle ID 不同，统一在 `manifest.json -> targetApp` 声明。
- `ctx.device.shell()` 仅支持 Android；双端脚本不要依赖 Shell，只用 `click` / `swipe` / `back` / `inputText` / `app.start`。

## 6. L2 沙箱禁区提醒
1. **全局 `fetch` 已禁用**：需要调用 Webhook/接口时必须声明 `"http.outbound"` 并使用 `ctx.http.fetch` / `ctx.http.createSession`。
2. **禁止第三方 npm 运行时依赖**：包体内的相对路径 `.ts` 模块会由 `esbuild` 内联，外部 npm 包不会打入，且无法读取宿主文件系统。
3. **淡入弹窗稳定性**：弹层常出现标题早于按钮几百毫秒，若刚检测到弹窗标题未找到按钮，先 `await ctx.sleep(400)` 重读一帧再点。

## 6a. 远程命令（`ctx.ssh.exec`）注意事项
- **只按主机配置名引用，不内联主机或密钥**：先在宿主控制台 **设置 → SSH 主机** 预置主机（地址/端口/用户名/私钥或口令），再声明高风险权限 `"ssh.exec"`：
  ```ts
  const res = await ctx.ssh.exec("prod-nas", "docker ps --format '{{.Names}}'", {
    cwd: "/srv/app",
    timeoutMs: 30_000,
  });
  if (res.exitCode !== 0) {
    ctx.log.error("远程命令失败", { stderr: res.stderr.slice(0, 500) });
    return { status: "skipped", reason: "remote command failed" };
  }
  ctx.run.setOutput({ containers: res.stdout.trim() });
  ```
- **不要写死目标**：`target` 必须是配置名（如 `"prod-nas"`），主机地址与凭据由宿主侧保管，脚本源码里不出现 IP、域名或私钥。
- **审计与非交互**：命令在宿主侧执行（不进入 L2 沙箱），完整命令/目标/退出码/耗时写入审计日志；只适合非交互单条命令，不要依赖 PTY 或交互式提示。
- **试运行**：`dryRun` 下不真实连接（返回 `dryRun: true` 与空产出），编写脚本时须能容忍该结果。
- **输出有上限**：`stdout` / `stderr` 各自默认最多保留 64 KiB、上限 512 KiB，超出时 `truncated: true`；大输出请在远端先过滤（如 `--format` / `grep`）再回传。

## 7. 无设备（Headless）协议脚本注意事项
1. **优先使用 `defineHeadlessScript` 且不要触碰设备 API**：`platforms: ["headless"]` 脚本推荐通过 `defineHeadlessScript` 定义（编译期即剔除 `ctx.device`、`ctx.screen`、`ctx.waitForHuman`）；在无设备模式下运行若调用设备/读屏 API 会直接抛出 `UNSUPPORTED_IN_HEADLESS`。若同一脚本同时兼容真机与无设备，可使用 `defineScript` 并通过 `ctx.run.targetKind === "headless"` 分支处理。
2. **凭据白名单、多账号遍历与受控写回**：凡申请 `env.read` / `env.status` / `env.write` 的脚本，**必须**在 `manifest.json` 中声明 `envAllowlist` 白名单（否则安装校验直接失败，运行期访问白名单外变量会被拒绝）。多账号任务在脚本内通过 `const entries = await ctx.env.list("MY_TOKEN")` 自行遍历各账号并按 `entry.id` 隔离状态，遇到失效时调用 `await ctx.env.markStatus(entry.id, "expired", reason)`；需要刷新凭据时可在 `status: "blocked"` 中返回 `recovery` 触发实体设备登录刷新脚本，并在恢复脚本中声明 `env.write` 通过 `await ctx.env.set("MY_TOKEN", freshValue, { id })` 将新凭据受控写回并重置为 `active`。
3. **本地模拟提前校验**：运行 `npm run dev:run -- scripts/<dir> --headless --env '{"API_TOKEN":"demo"}'` 会在本地同步拦截 `ctx.device` / `ctx.screen` 误用，并用真实 Node `crypto` 执行 `ctx.crypto.*`。

## 8. 脚本结果三出口分工（含失败通知与重试去重）
- **彻底失败 → 直接 `throw new Error(...)`（推荐）**：平台将运行状态标为失败，自动推送 `run.failed`（`error` 级别），并附带错误信息（截断至 500 字符）、可选 `output` 摘要、连接提示与失败截图。
- **部分成功 / 业务告警 → `ctx.notify.send(...)` + `return { summary }`**：如 3 个账号成功 2 个、1 个风控需人工处理时使用 `script.notify` 主动提醒并正常结束；**调完 `send()` 后不要再 `throw`**，否则会因 `eventType` 与 `dedupKey` 不同导致双发。
- **正常完成 → `return { summary }`**（缺省回退 `reason`）：唯一真源，统一展示在 **消息推送（`run.finished` 正文及 `{{summary}}`）、定时计划冷却状态说明、运行记录摘要、运行复盘顶部「运行结论」**。若无规则匹配 `run.finished`，仅记录而不推送——因此不要只靠 `return { summary: "签到失败" }` 报警。
- **结构化指标 → `ctx.run.setOutput(kv)` / `return { output }`**: 用于运行复盘「运行产出」面板、每日汇总聚合、Webhook 同步回传与通知模板变量 `{{output.key}}`。
- **投递不重发 & 默认去重**：`run.failed`、`run.finished`、`script.notify` 投递失败均**不自动重试**（仅静默缓冲 `quiet_digest` 失败退避 5 分钟、每日摘要失败退避 15 分钟）；`run.failed` 默认按 `activityId + targetId` 10 分钟去重。
