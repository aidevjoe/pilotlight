---
name: pilotlight-script-dev
description: >-
  Guide AI agents through the full lifecycle of developing, inspecting on real devices,
  mocking, packaging, hot-pushing, and debugging Pilotlight automation scripts (device and headless)
  using @pilot/script-sdk.
---

# Pilotlight 脚本开发工作流 Skill

用于基于 **Pilotlight L2 沙箱平台** 与 `@pilot/script-sdk` 快速开发、调试、打包并上线移动端自动化及无设备（Headless）协议脚本。

> 运行任何联调命令前，优先使用内置工具 [`scripts/pilot-dev.mjs`](./scripts/pilot-dev.mjs)（支持 `PILOT_URL` / `PILOT_TOKEN` 环境变量，默认连接 `http://127.0.0.1:8765`）。

---

## 6 阶段开发闭环

### 第 1 步：需求收敛与形态选型
1. 明确目标平台（`android` / `ios` / `headless`）与触发协议（`standard` 常规任务 / `cooldown` 冷却巡检；需默认加入一键批量队列时声明 `defaultInQueue: true`）：
   - **真机脚本**（`android` / `ios`）：需要操控 App UI、控件树或 OCR 识别。
   - **无设备脚本**（`headless`）：仅使用 `ctx.http`、`ctx.env`、`ctx.crypto`、`ctx.store`、`ctx.notify`、`ctx.interact`，无需绑定物理设备。
2. 判断脚本形态：
   - **独立单任务**：使用单文件骨架（`npm run new -- <author>.<name>` 或加 `--headless`）。
   - **多任务共用公共代码**：使用多入口套件（`npm run new -- <author>.<app>-suite --suite`，无设备套件加 `--headless`），在 `entries[]` 暴露独立子任务。
3. **副作用分层**：
   - 平台级 dry-run（控制台「试运行」/ `pilot-dev.mjs push --dry-run`）由运行时统一处理**物理动作**与 **KV 落盘**，`ctx.notify` 记录日志不下发。
   - `manifest.json -> params` 里的 `"dryRun": { "type": "boolean", ... }` 是**业务语义开关**（例如"演练时只规划不下单"），用于高风险脚本（下单、签到消耗、转账、修改账号状态）表达演练意图。平台 dry-run 时若调用方未显式传值，会将其置为 `true`。

### 第 2 步：真机页面采证（仅真机脚本；无设备脚本跳过此步）
1. 列出在线设备并确认目标设备**当前未被占用**（`lease` 必须为空闲）：
   ```bash
   node .agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs devices
   ```
   > **严禁抢占**：如果设备正处于租约占用中，立即停止真机操作或请用户确认，避免与正在运行的任务互相插队。
2. 抓取与脚本运行期同源的页面快照与合并节点：
   ```bash
   node .agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs inspect <deviceId> --source auto
   ```
   - 命令会输出当前前台 `packageName`、逻辑分辨率、合并节点列表，并把真机截图保存到临时 PNG/JPG 路径。
   - 使用 `read_file` 查看该截图，对照 `nodes` 判断：
     - 目标按钮/文案是否直接出现在 `source: "ui"` 节点中，还是仅由 `source: "ocr"` 识别；
     - 若界面属于 **Canvas / 游戏 / WebView 自绘页**，后续脚本必须显式调用 `ctx.screen.read({ source: "full" })`。

### 第 3 步：生成骨架与配置最小权限 `manifest.json`
1. 若还没有脚本仓库，先用 `pilot-scripts init <仓库名>` 建仓（一步完成建目录、复制模板、安装依赖并安装本 Skill）；已进入仓库后跳过此步。工具链升级后用 `pilot-scripts skill:install` 刷新本 Skill。
2. 运行脚手架：
   ```bash
   # 真机脚本
   npm run new -- <author>.<name> [--suite] [--mode standard|cooldown] [--platforms android,ios]
   # 无设备（Headless）脚本
   npm run new -- <author>.<name> --headless [--suite] [--mode standard|cooldown]
   ```
3. 按需精简 `permissions`（只声明实际调用的最小权限集），详情见 [`references/manifest-guide.md`](./references/manifest-guide.md)。
4. 若脚本依赖新版 Pilotlight 才引入的 SDK API 或字段，在 `manifest.json` 中声明 `minPilotVersion`；对外发布且提高最低宿主版本时，可用 `npm run release -- scripts/<folder> minor --min-pilot <x.y.z>` 并在同目录维护 `compat-releases.json`，让旧宿主自动降级安装兼容历史版。
5. 将可变配置（如 `maxTasks`、`keyword`、`envName`、`dryRun`）写入 `manifest.json`（或单条 `entry`）的 `params` JSON Schema（可配 `placeholder` 提示），控制台会自动渲染表单并记住用户输入。

### 第 4 步：遵循平台规范编写代码
编码细节与常见坑位见 [`references/sdk-cheatsheet.md`](./references/sdk-cheatsheet.md) 与 [`references/patterns-and-pitfalls.md`](./references/patterns-and-pitfalls.md)，核心铁律：
- **真机脚本以页面状态机驱动，不用固定延迟与绝对坐标**：优先使用 `ctx.screen.waitFor` / `find` 拿到 `node.center`，跨分辨率自适应点击。
- **无设备脚本优先用 `defineHeadlessScript`（真机脚本可用 `defineDeviceScript`），严禁在无头模式调用 `ctx.device.*` / `ctx.screen.*`**：`defineHeadlessScript` 会在编译期移除设备/读屏 API；Headless 运行时调用会直接抛出 `UNSUPPORTED_IN_HEADLESS`；跨模式脚本可用 `defineScript` 并检查 `ctx.run.targetKind === "headless"`。敏感凭据通过 `ctx.env.get/list` 读取（日志自动脱敏），失效时调用 `ctx.env.markStatus` 回写，并可在 `status: "blocked"` 返回 `recovery` 触发实体设备恢复。
- **所有循环必须设双保险**：每次迭代检查 `if (ctx.signal.aborted) return { status: "skipped", reason: "已取消" };` 并设置最大轮次/次数上限。
- **有依据的动作必须留痕**：关键判定用 `ctx.log.decide(结论, 原因?, 元数据?)`，关键动作/请求用 `ctx.log.act(动作, 原因?, 元数据?)`；多阶段流程可用 `ctx.log.step(标题, fn)` 自动记录步骤路径与耗时，`ctx.log.child(bindings)` 附加公共元数据，运行期获取的临时敏感值调用 `ctx.log.redact(secret)` 动态脱敏（`console.*` 也会自动桥接）。
- **冷却任务规范返回 `ScriptRunOutcome`**：返回 `nextRunAfterSec` 或 `nextRunAt` + `status` (`"waiting" | "claimed" | "blocked"`)。
- **严格遵守 L2 沙箱边界**：不要引入第三方 npm 运行时依赖或访问宿主本地文件；外网请求必须声明 `"http.outbound"` 并调用 `ctx.http.*`（沙箱内全局 `fetch` 已禁用）。
- **远程命令用 `ctx.ssh.exec` 且只按主机配置名引用**：需在宿主 **设置 → SSH 主机** 预置主机并声明高风险权限 `"ssh.exec"`；`target` 传主机配置名称，绝不在源码里写主机地址、用户名或密钥。命令为宿主侧非交互式单条执行、全程审计，链路本地/云元数据地址会被拦截，试运行时跳过真实连接。详见 [`references/patterns-and-pitfalls.md`](./references/patterns-and-pitfalls.md)。

### 第 5 步：零真机 Mock 与静态门禁
1. 本地模拟遍历核心分支（如需测试基于 `ctx.run.pilotVersion` 的版本分支，可设置 `PILOT_VERSION=<x.y.z>`）：
   ```bash
   # 真机脚本 Mock 试跑（支持 --screen-mock <file.json> 多帧序列回放）
   npm run dev:run -- scripts/<folder> --texts "立即签到,跳过" --params '{"dryRun":true}'
   # 无设备脚本 Mock 试跑（支持 --http-record / --http-mock / --strict-http-mock 与 CI 断言）
   npm run dev:run -- scripts/<folder> --headless --env '{"API_TOKEN":"demo"}' --dry-run
   npm run dev:run -- scripts/<folder> --headless --http-mock fixtures/http.json --strict-http-mock --expect-status success --expect-output '{"ok":true}' --expect-http-calls ">=1"
   # 多入口套件通过 --entry 指定子任务 id 或 exportName
   npm run dev:run -- scripts/<folder> --entry <entryExport> --texts "15分后可领"
   ```
2. 执行全量静态门禁（manifest 校验 + `esbuild` 导出名核验 + TypeScript 类型检查 + ZIP 打包）：
   ```bash
   npm run check
   ```

### 第 6 步：一键热推送与日志闭环调试
1. 单包编译 ZIP、覆盖安装、触发运行并自动拉取带现场证据的决策日志：
   ```bash
   # 真机推送演练
   npm run dev:push -- scripts/<folder> --device <deviceId> --dry-run
   # 无设备（Headless）推送演练（纯 headless 脚本可省略 --headless）
   npm run dev:push -- scripts/<folder> --headless --dry-run
   ```
2. 若异常或跑偏：
   - 可立即调用 `stop <runId>` 终止；
   - 查看 `logs <runId> --evidence`（可按需附加 `--debug` / `--level` / `--kind` / `--grep`）中每一帧的 `[DECISION] ... — ...` / `[ACTION] ... — ...` 与屏幕证据快照修正逻辑，确认无误后再去掉 `--dry-run` 做实机/生产验收。

---

## 参考资料索引

- [`scripts/pilot-dev.mjs`](./scripts/pilot-dev.mjs)：设备枚举、同源 `inspect` 抓帧、真机/Headless 热推送与日志追踪 CLI
- [`references/sdk-cheatsheet.md`](./references/sdk-cheatsheet.md)：`@pilot/script-sdk` API 与 `ScriptRunOutcome` 速查
- [`references/manifest-guide.md`](./references/manifest-guide.md)：`manifest.json` 规范、9 项权限分级与 `params` / `entries[]` 指南
- [`references/patterns-and-pitfalls.md`](./references/patterns-and-pitfalls.md)：Canvas 强 OCR、弹窗清理、冷却解析、Headless 协议脚本与避坑清单
