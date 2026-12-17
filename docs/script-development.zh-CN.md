# 脚本开发与分发指南

[English](script-development.md) | **简体中文**

Pilotlight 平台本身保持通用、无业务耦合；所有具体业务自动化脚本均基于 `@pilot/script-sdk` 编写，并在 **L2 隔离子进程沙箱**中安全运行。

## 三种开发工作流

| 工作流 | 适用场景 | 关键步骤 |
| --- | --- | --- |
| **1. 浏览器在线代码编辑器** | 轻量真机/无设备脚本与交互式调试 | **脚本中心 → 我的脚本 → 新建脚本**（内置 `ctx.*` 与 JSON Schema 补全、实时 Lint 与一键快速修复、代码折叠、多选光标、分栏片段实时调试）→ 保存并演练试跑 → 随时导出 ZIP |
| **2. 独立脚本仓库（`@pilotlight-dev/script-toolchain`）** | 多入口套件、Git 版本控制、团队协作 | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build`（生成 `dist/index.json` + `.zip`）→ 在脚本市场添加本地目录源 |
| **3. 公开 / 私有脚本市场源** | 跨主机同步或对外分发脚本 | 推送 `v*` 标签自动运行 `pilot-scripts build --flat` 并发布至 GitHub Release → 在脚本市场粘贴 GitHub 仓库 URL，支持 SHA-256 校验与一键升级 |

## 最小脚本示例

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("Current device info", { size, app });

    // 查找包含目标文本的 UI/OCR 节点并点击
    const hit = await ctx.screen.find({ textContains: "Settings" });
    if (hit) {
      await ctx.device.click(hit.center.x, hit.center.y);
      return { status: "done", summary: `Tapped Settings (${app} ${size.width}x${size.height})` };
    }

    return { status: "skipped", summary: "Settings entry not found" };
  },
});
```

## 权限模型（最小权限原则）

每个脚本必须在 `manifest.json` 中声明所需能力。未声明的调用会被 `CapabilityGateway` 拒绝（完整规范与风险分级见 [`tooling/docs/MANIFEST.zh-CN.md`](../tooling/docs/MANIFEST.zh-CN.md)）：

- `device.read`：读取屏幕尺寸、前台应用、截屏与控件树
- `device.input`：点击、滑动、按键、文本输入及启停应用
- `device.shell`：执行受控的设备 Shell 命令（高风险）
- `ocr.read`：执行 OCR 文字与坐标识别
- `kv.rw`：读写脚本隔离的持久化 KV 存储（演练模式下自动隔离在内存中）
- `env.read`：通过 `ctx.env.get` / `ctx.env.list` 读取已启用的环境变量与多账号凭据（高风险；**强制最小权限白名单**：必须在 `manifest.json` 中声明 `accountEnv` 或 `allowedEnv`，访问白名单外的变量会被 `CapabilityGateway` 拒绝；读出值会在日志中自动脱敏）
- `env.status`：通过 `ctx.env.markCurrent` / `ctx.env.markStatus` 向环境变量中心回写凭据状态（`active` / `expired` / `invalid`，同样受 `accountEnv` / `allowedEnv` 白名单限制）
- `env.write`：通过 `ctx.env.set` / `ctx.env.setCurrent` 受控写回刷新后的凭据值（高风险；同样受 `accountEnv` / `allowedEnv` 白名单限制，自动重置状态为 `active`，写入值立即加入脱敏表，dry-run 模式下仅作用于内存不落盘）
- `notify.send`：通过已配置的通知渠道与免打扰规则发送告警/摘要，或通过 `ctx.interact.waitForApproval` / `ctx.interact.requestApproval` 发起交互式审批与表单收集
- `ai.invoke`：通过 `ctx.ai.ask` / `ctx.ai.vision` / `ctx.ai.locate` 调用平台托管的 BYOK OpenAI 兼容模型池（`ctx.ai.capabilities()` 免权限；受单次运行调用配额保护并自动对 `ctx.env` 凭据脱敏）
- `ssh.exec`：通过 `ctx.ssh.exec(target, command, options?)` 在「设置 → SSH 主机」托管的命名远程服务器上执行非交互式命令（敏感高风险；受脚本白名单、主机公钥指纹固定与首次连接自动 TOFU 固定、凭据自动脱敏与完整命令审计日志保护）
- `http.outbound`：发起受控的出站 HTTP 请求，内置 DNS 固定与 SSRF 拦截，默认同时拦截 `198.18.0.0/15` 代理 Fake-IP 网段（高风险；仅在受信任的本地代理 TUN 环境下可在 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**）

## 无设备（Headless）模式

对于仅依赖 HTTP 接口、环境变量凭据（`ctx.env`）、本地加解密（`ctx.crypto`）、KV 存储或通知的协议类/巡检类任务，可在 `manifest.json` 中声明 `"platforms": ["headless"]`，无需连接任何物理手机即可在 L2 沙箱中独立运行与定时调度：

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript<{ envName?: string }>({
  async run(ctx) {
    const accounts = await ctx.env.list(ctx.params.envName || "API_TOKEN");
    const requestId = ctx.crypto.randomUUID();
    ctx.log.info("Headless run started", {
      targetKind: ctx.run.targetKind,
      targetId: ctx.run.targetId,
      accountCount: accounts.length,
      requestId,
    });
    return { status: "done", summary: `Checked ${accounts.length} credential(s)` };
  },
});
```

- 在 Headless 运行中调用 `ctx.device.*` 或 `ctx.screen.*` 会抛出 `UNSUPPORTED_IN_HEADLESS`。
- **声明式自动多账号（`manifest.accountEnv`）**：在 `manifest.json` 中声明 `"accountEnv": "MY_APP_COOKIE"`（自动计入 `allowedEnv` 白名单）后，脚本只需按单账号编写 `await ctx.env.get("MY_APP_COOKIE")`、`await ctx.env.markCurrent("expired", reason)` 与 `ctx.run.account`；无论手动运行、定时调度、Webhook 还是 MCP，平台都会自动为每条启用账号隔离 `ctx.store` 并发执行，在执行历史中按批次折叠展示（支持一键重跑失败账号）并汇总推送通知。
- **HTTP 会话、TLS/HTTP2 指纹模拟与本地加解密**：通过 `ctx.http.createSession()` 自动管理内存 `CookieJar`、默认请求头与指数退避重试（需 `http.outbound`）。面对校验 TLS/HTTP2 指纹（JA3/JA4、Cloudflare、Akamai 等）的接口，可在会话或单次请求上设置 `impersonate: "chrome" | "firefox" | "okhttp" | "ios18"`（单次传 `impersonate: false` 可退回原生 Node 栈；启用时请勿手动覆写冲突的 `User-Agent` / `Sec-CH-UA` 头；注意每一跳重定向仍由网关强制执行前置 SSRF 校验，但底层 Rust 客户端自行解析 DNS，无法做到严格 TCP 级 DNS pinning）。并可零权限调用 `ctx.crypto`（`md5`、`sha1`、`sha256`、`sha512`、`hmac`、`aesEncrypt`/`aesDecrypt`、`rsaEncrypt`、`randomUUID`、`randomBytes`）。
- **从 HAR / cURL 导入生成脚本**：在 **脚本中心 → 我的脚本** 点击 **从 HAR / cURL 导入**（或调用只读 MCP 工具 `pilot_import_http_script`），可将浏览器 DevTools 复制的 cURL（兼容 Bash/POSIX 与 Windows cmd）或导出的 `.har`（上限 10 MB）一键转为 `defineHeadlessScript` 草稿。导入器自动过滤静态资源、`OPTIONS` 预检与埋点噪音、绝不回传或落盘 HAR 响应体、将 Cookie 注入 `createSession({ cookies })` / `session.setCookie(...)`（不写入 `headers.Cookie`）、按 `User-Agent` 推荐 `impersonate` 指纹，支持通过服务端一次性会话将已识别的请求头凭据直接写入环境变量中心（不向前端暴露其明文），并对 URL 查询参数或请求体中疑似敏感字段给出复核告警。
- **跨模态自动恢复**：当无设备脚本检测到 Cookie 过期或触发风控时，可返回 `{ status: "blocked", recovery: { scriptId: "..." } }` 并在定时计划中开启 **跨模态恢复**，由平台携带当前账号上下文自动调度真机恢复脚本（最多重试 3 次）；恢复脚本可通过 `ctx.env.setCurrent(freshValue)`（需 `env.write` 权限）受控写回刷新后的凭据，随后平台自动重试当前无设备步骤。
- **凭据自动同步（CookieCloud 推送/订阅双模式 & OpenAPI）**：在控制台 **环境变量 → CookieCloud 同步** 中，同时支持 **内置接收（Push）**（免额外服务器，开放 `/api/cookiecloud/<key>/update`、禁用 `/get`、支持局域网 CORS/PNA 与 gzip）与 **订阅已有服务器（Pull）**（对接用户现有的 CookieCloud 服务器，支持定时拉取、一键抓取键名及脚本标记变量失效时自动按需拉取）。两种模式均仅在内存解密（兼容 `legacy` 与 `aes-128-cbc-fixed`），按单域/多域规则提取 Cookie 或 `localStorage`（支持白名单全字段校验与无明文键名捕获）写入环境变量并自动恢复 `expired`/`invalid` 状态，还可选配失效恢复后自动触发无设备脚本复跑（建议优先选用 `on_recovery` 模式，或在字段白名单中仅填稳定鉴权键、避开 `expire_in`/时间戳等易变字段，以防 `on_change` 模式下重复触发）。外部程序亦可携带 Bearer Token 调用 `PUT /api/open/env/upsert` 更新环境变量。
- **交互式审批与动态表单（`ctx.interact`）**：声明 `notify.send` 权限的真机与无设备脚本均可发起人工确认或参数采集（单次运行最多 3 条）。使用 `ctx.interact.waitForApproval({ title, body, actions, fields?, timeoutMs })` 挂起当前运行等待用户在 Web Push 通知栏或 `/#/approvals` 页面决策并回传 `values`；或使用 `ctx.interact.requestApproval({ title, body, actions, fields?, payload?, ttlMs })` 立即结束当前脚本，待用户提交后在 `onApproval(ctx, approval)` 回调钩子中继续执行（动作配置 `callback: true` 即回调当前脚本与原目标，并传入 `{ approvalId, action, values, payload, resolvedBy, sourceRunId }`，不污染 `ctx.params`；如需触发其他脚本或指定 `entryId`，仍可使用 `runScript`）。内置 7 种表单字段类型（`text` / `textarea` / `number` / `select` / `multiselect` / `boolean` / `password`，密码字段全链路自动脱敏），审批通知直通已启用渠道，不受免打扰时段与通知规则拦截。
- **结构化产出与运行附件（`ctx.run`）**：通过 `ctx.run.setOutput({ signedIn: true, pointsDelta: 50, balance: 1280 })`（或返回值 `data`/`output`，自动脱敏，上限 64 KB）上报结构化指标，并通过 `await ctx.run.saveArtifact("result.png", bytesOrText, "image/png")`（单文件 ≤ 5 MB、单次最多 10 个，随历史策略自动过期清理）保存关键截图或 JSON/CSV 附件。产出会直接渲染为历史页 KV 卡片、多账号批次动态汇总表（支持纯数值列自动合计），可在通知规则模板中通过 `{{output.balance}}` 引用，也支持在 **Webhook 同步回传**（`standard` / `output` / `template` 模式，详见 [`deployment.zh-CN.md`](deployment.zh-CN.md)）中直接返回给外部调用方。
- **内置模板与 CLI**：可在 **脚本中心 → 开发工具** 一键安装 `headless-protocol-starter` 或 `headless-health-monitor` 模板，也支持脚手架与 CLI 无设备联调：`npm run new -- alice.api-patrol --headless`、`npm run dev:run -- scripts/api-patrol --headless`、`npm run dev:push -- scripts/api-patrol --headless --dry-run`，以及服务端 CLI `npm run cli -- run --headless --script <id>`。

## 联调与版本发布

通过 `npx @pilotlight-dev/script-toolchain init` 创建的脚本仓库完全支持离线 Mock 试跑（`npm run dev:run`，含 `--headless` 模式）与构建校验（`npm run check`）。如需连接运行中的 Pilotlight 服务进行真机采样（`npm run dev:inspect`）、热推演练（`npm run dev:push -- --device <id>` 或 `--headless`）或同步 SDK 类型（`npm run sync:sdk`）：

- 将脚本仓库根目录的 `.env.example` 复制为 `.env.local`（已被 Git 忽略）并配置：
  - `PILOT_URL`：Pilotlight 控制面地址（未设置时默认 `http://127.0.0.1:8765`）
  - `PILOT_TOKEN`：在控制台 **设置 → 安全组件 → API 访问令牌** 创建的 Bearer Token（关闭鉴权时可留空）
- CLI 命令行参数（`--url`、`--token`）与已导出的 Shell 环境变量始终优先于 `.env.local`。
- 发布新版本至 GitHub Release 时，运行 `npm run release -- scripts/<id> patch --push`（或运行 `npm run release -- --check` 校验已变更脚本是否已递增 `manifest.json` 版本号）。
- **宿主版本兼容性**：当脚本使用了新版本 SDK 能力或权限时，请在 `manifest.json` 中声明 `"minPilotVersion": "<x.y.z>"`。旧版 Pilotlight 宿主会在解包校验与 esbuild 打包之前拦截不兼容的 ZIP 并返回 `INCOMPATIBLE_PILOT_VERSION` 错误；市场源可通过可选的 `compat-releases.json` 保留历史兼容版本（`compatReleases`），让旧版宿主自动降级安装最高兼容版本。若需渐进增强兼容旧宿主，可在运行时读取 `ctx.run.pilotVersion` 或做能力探测（`typeof ctx.xxx === "function"`）。

## 关于 `tooling/` 目录

本仓库中的 `tooling/` 目录同步发布至 npm，包名为 [`@pilotlight-dev/script-toolchain`](../tooling/README.zh-CN.md)。它提供项目脚手架（`tooling/template`）、内置 SDK 类型声明（`tooling/sdk-types`）、本地运行器与市场打包器。将其保留在主仓中可让 `npm run check:sync` 在每次变更时强制校验 SDK 类型、文档与模板的严格对齐。

CLI 用法见 [`tooling/README.zh-CN.md`](../tooling/README.zh-CN.md)，完整 SDK 参考见 [`tooling/docs/SDK_GUIDE.zh-CN.md`](../tooling/docs/SDK_GUIDE.zh-CN.md)。
