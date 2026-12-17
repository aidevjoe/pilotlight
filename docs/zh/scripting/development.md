# 脚本开发与分发工作流

Pilotlight 平台本身保持通用、无业务耦合；所有自动化脚本均基于 `@pilot/script-sdk` 编写，并在 **L2 隔离子进程沙箱**中安全运行。

::: tip 刚开始写脚本？
推荐先看 [5 分钟运行第一个脚本](/zh/scripting/first-script)，或直接去 [常见场景实战](/zh/scripting/recipes) 复制多账号、交互审批、托管 AI、远程 SSH 等现成代码。
:::

## 四种开发工作流

| 工作流 | 适用场景 | 关键步骤 |
| --- | --- | --- |
| **1. AI 辅助开发（MCP）** | 零基础快速出稿与看图自动排错 | 将 Cursor / Claude / Codex / Antigravity 接入 `/api/mcp` → 直接看手机截图与试跑片段 → 自动保存并看失败快照修 Bug（见 [用 AI 开发脚本](/zh/scripting/ai-workflow)） |
| **2. 浏览器在线代码编辑器** | 轻量真机/无设备脚本与交互式调试 | **脚本中心 → 我的脚本 → 新建脚本**（内置 `ctx.*` 与 JSON Schema 补全、实时 Lint 与一键快速修复、代码折叠、分栏片段实时调试）→ 保存并演练试跑 → 随时导出 ZIP |
| **3. 独立脚本仓库（`@pilotlight-dev/script-toolchain`）** | 多入口套件、Git 版本控制、团队协作 | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build`（生成 `dist/index.json` + `.zip`）→ 在脚本市场添加本地目录源 |
| **4. 公开 / 私有脚本市场源** | 跨主机同步或对外分发脚本 | 推送 `v*` 标签自动运行 `pilot-scripts build --flat` 并发布至 GitHub Release → 在脚本市场粘贴 GitHub 仓库 URL，支持 SHA-256 校验与一键升级 |

## 选择合适的入口函数

`@pilot/script-sdk` 提供三个入口辅助函数，按目标平台选用即可：

| 入口函数 | 适用场景 | 编译期类型保护 |
| --- | --- | --- |
| `defineHeadlessScript` | 纯 HTTP、SSH、协议或巡检任务（`"platforms": ["headless"]`） | 自动剔除 `ctx.device`、`ctx.screen`、`ctx.waitForHuman`，误调用直接报错 |
| `defineDeviceScript` | Android / iOS 真机操控（`"platforms": ["android", "ios"]`） | 完整真机控制、读屏识图与人工接管 API |
| `defineScript` | 双模通用脚本（通过 `ctx.run.targetKind` 分支判断） | 全部 API 可用（无设备模式下调用设备 API 会抛出 `UNSUPPORTED_IN_HEADLESS`） |

## 权限模型（最小权限原则）

脚本必须在 `manifest.json` 的 `permissions` 中声明所需权限，未声明的调用会被 `CapabilityGateway` 直接拦截（完整风险等级见 [Manifest 规范](/zh/scripting/manifest)）：

- **设备与视觉**：`device.read`、`device.input`、`device.shell`（高风险）、`ocr.read`
- **存储与通知**：`kv.rw`、`notify.send`（同时覆盖 `ctx.notify.send` 与 `ctx.interact.*` 交互审批）
- **环境变量凭据（必须配 `accountEnv` 或 `allowedEnv` 白名单）**：`env.read`、`env.status`、`env.write`（高风险；日志自动脱敏、演练模式仅写内存）
- **网络、AI 与远程主机**：`http.outbound`（高风险；DNS 固定 + SSRF 拦截）、`ai.invoke`（BYOK 模型池；`ctx.ai.capabilities()` 免权限）、`ssh.exec`（高风险；命名主机、TOFU 指纹固定与命令审计）

::: warning 本机开启了代理 TUN Fake-IP 模式？
`http.outbound` 默认拦截解析到 `198.18.0.0/15` 的代理 Fake-IP 地址以防 SSRF。若处于受信任的本地代理 TUN 环境，可在 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**。
:::

## 从 HAR / cURL 一键导入生成脚本

写协议类脚本不必从零拼接请求：在 **脚本中心 → 我的脚本** 点击 **从 HAR / cURL 导入**（或调用只读 MCP 工具 `pilot_import_http_script`），即可把浏览器 DevTools 复制的 cURL（兼容 Bash/POSIX 与 Windows cmd）或导出的 `.har`（上限 10 MB）直接转成可运行的 `defineHeadlessScript` 草稿：

- 自动过滤静态资源、`OPTIONS` 预检与埋点噪音，且绝不回传或落盘 HAR 响应体。
- 自动将 Cookie 注入 `ctx.http.createSession({ cookies })` / `session.setCookie(...)`（不硬编码 `headers.Cookie`），并按 `User-Agent` 推荐 `impersonate`（`"chrome" | "firefox" | "okhttp" | "ios18"`）。
- 可选通过服务端一次性会话把识别出的请求头凭据直接写入环境变量中心（不向浏览器暴露明文），并对查询参数或请求体中的疑似敏感字段给出复核告警。

## 本地 CLI 联调与版本发布

使用 `npx @pilotlight-dev/script-toolchain init` 初始化的独立脚本仓库，支持完全离线 Mock 试跑（`npm run dev:run`，含 `--headless`）与打包校验（`npm run check`）：

::: code-group

```bash [脚本工具链 CLI]
npm run new -- alice.api-patrol --headless
npm run dev:run -- scripts/api-patrol --headless
npm run dev:push -- scripts/api-patrol --headless --dry-run
npm run release -- scripts/api-patrol patch --push
```

```bash [服务端 CLI]
npm run cli -- run --headless --script <id>
npm run cli -- run --device <id> --script <id>
```

:::

如需连接运行中的 Pilotlight 服务进行真机采样（`npm run dev:inspect`）、热推演练（`npm run dev:push`）或同步 SDK 类型（`npm run sync:sdk`）：

1. 将脚本仓库根目录的 `.env.example` 复制为 `.env.local`（已被 Git 忽略）：
   - `PILOT_URL`：Pilotlight 控制台地址（未设置时默认 `http://127.0.0.1:8765`）
   - `PILOT_TOKEN`：在 **设置 → 安全组件 → API 访问令牌** 创建的 Bearer Token（关闭鉴权时留空）
2. CLI 参数（`--url`、`--token`）与 Shell 环境变量始终优先于 `.env.local`。
3. 可在 CI 中执行 `npm run release -- --check` 检查修改过的脚本是否已递增 `manifest.json` 版本号。

::: tip 宿主版本兼容性
脚本使用新版本 SDK 能力或权限时，请在 `manifest.json` 中声明 `"minPilotVersion": "<x.y.z>"`。旧版宿主会在打包前拦截不兼容 ZIP 并返回 `INCOMPATIBLE_PILOT_VERSION`；市场源可通过 `compat-releases.json`（`compatReleases`）保留历史兼容版本供旧宿主自动降级安装。渐进增强时也可检查 `ctx.run.pilotVersion` 或探测方法是否存在（`typeof ctx.xxx === "function"`）。
:::

## 关于 `tooling/` 目录

主仓库的 `tooling/` 目录同步发布至 npm，包名为 [`@pilotlight-dev/script-toolchain`](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.zh-CN.md)，包含项目脚手架（`tooling/template`）、内置 SDK 类型（`tooling/sdk-types`）、本地运行器与市场打包器。保留在主仓可让 `npm run check:sync` 持续校验 SDK 类型、文档与模板的严格同步。

- 继续阅读：[用 AI 开发脚本](/zh/scripting/ai-workflow) · [常见场景实战](/zh/scripting/recipes) · [SDK 接口参考](/zh/scripting/sdk-reference) · [Manifest 规范](/zh/scripting/manifest)
- 工具链完整说明：[`tooling/README.zh-CN.md`](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.zh-CN.md)
