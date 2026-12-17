<div align="center">
  <img src="apps/web/public/logo.svg" alt="Pilotlight Logo" width="124" height="124" />
  <h1>Pilotlight</h1>
  <p>
    <a href="README.md">English</a> | <strong>简体中文</strong>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/node-%3E%3D24.0.0-brightgreen.svg" alt="Node.js" /></a>
    <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-5.8-3178C6.svg" alt="TypeScript" /></a>
    <a href="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml"><img src="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  </p>
</div>

**Pilotlight** 是一个自托管的 **多设备（Android + iOS）与无设备（Headless）** 自动化控制台与脚本编排平台。打开浏览器即可统一管理多台真机、实时投屏控机、免手机运行 HTTP 协议与巡检脚本、集中管理多账号环境变量凭据，并在内置沙箱中安全编排 TypeScript/JavaScript 自动化任务。

无论是多台手机的日常自动化、App 流程回归测试，还是在 NAS / 服务器上零设备定时运行接口巡检与协议脚本，Pilotlight 都能让你用一个轻量 Web 指挥台搞定。


## 界面预览

<p align="center">
  <img src="apps/web/docs/screenshots/desktop-dark.png" alt="Pilotlight Overview Dark" width="48%" />
  <img src="apps/web/docs/screenshots/desktop-light.png" alt="Pilotlight Overview Light" width="48%" />
</p>
<p align="center">
  <img src="apps/web/docs/screenshots/workbench-dark.png" alt="Pilotlight Device Workbench Dark" width="48%" />
  <img src="apps/web/docs/screenshots/workbench-light.png" alt="Pilotlight Device Workbench Light" width="48%" />
</p>

## 主要功能

### 多真机管理与实时投屏控机
- **Android + iOS 统一接入**：支持 USB 与局域网无线连接，自动扫描发现（ADB + iOS Swipt mDNS）并检测健康状态。
- **浏览器直接控机**：内置低延迟实时投屏，可在桌面或手机浏览器（PWA）中直接点击、滑动、输入文字、按返回/主页键。
- **实时画面检查**：随时抓屏查看当前前台应用、控件树与 OCR 识别出的文字节点坐标，方便编写和排查脚本。
- **无人值守真机防护**：内置画面卡死监测（`watchdog` 告警/自动中止）、Android Scrcpy 息屏控机 / 自动解锁 / 断连锁屏（`screenGuard`、`autoUnlock`、`turnScreenOffOnConnect`、`powerOffOnClose`）、iOS 自动解锁与跑完锁屏，以及拟人化随机手势与等待（`HumanLike`、`ctx.sleepRandom`）。

### 脚本编排、无设备模式与多目标并发
- **真机 + 无设备（Headless）双模运行**：既可驱动物理 Android/iOS 真机，也可声明 `"platforms": ["headless"]` 在 L2 沙箱中免手机独立运行 HTTP 协议、Webhook 与巡检脚本。
- **单步运行、批量队列与并发排队**：支持单步执行或拖拽编排有序/随机批量队列，跨多目标并发下发、忙碌自动排队、一键中止以及基于 JSON Schema 的可视化参数表单。
- **零样板多账号自动扇出（`accountEnv`）**：集中托管多账号 Cookie、Token 与密钥，支持启停、拖拽排序、健康状态追踪（`active` / `expired` / `invalid`）与日志自动脱敏。脚本只需在 `manifest.json` 声明 `accountEnv`，平台即自动按全部启用凭据扇出执行，自带错峰并发、单账号上下文隔离（`ctx.run.account`、`ctx.env.markCurrent`、`ctx.env.setCurrent`）、多账号对比汇总表及失败账号一键批量重试。
- **平台级 Dry-Run 试运行沙箱（`ctx.run.dryRun`）**：试运行时对 `ctx.store` 和 `ctx.env.set` 启用内存态覆写层（同一次运行内读写一致，但绝不落盘污染生产数据），并跳过 SSH 等外部副作用，安全验证脚本分支逻辑。
- **内置 CookieCloud 凭据自动同步（推送 + 订阅双模式）**：既可让 Pilotlight 直接兼任单向 [CookieCloud](https://github.com/easychen/CookieCloud) 接收端（免自建中转站、支持局域网与 HTTPS、禁用 `/get` 拉取），也可直接订阅已有 CookieCloud 服务器（定时拉取 + 失效按需秒拉）；两种模式均只在内存解密且原始包绝不落盘，支持多域名规则、无明文键名捕获、失效变量自动恢复与可选联动复跑。

### AI 原生开发与人机协同
- **内置 39 工具 MCP Server 与官方 Agent Skill**：暴露 39 个 `pilot_*` MCP 工具（支持 HTTP 端点与 `apps/cli` stdio 桥接），配合内置 `pilotlight-script-dev` Agent Skill，让 Claude Code、Cursor 或 Codex 直接看真机屏幕、编写/片段调试/保存/回滚脚本、管理定时任务与环境变量，并拉取失败快照自动排障。
- **真机人工接管（`ctx.waitForHuman`）**：脚本遇到验证码、滑块、登录或风控弹窗时自动暂停，在实时投屏页弹出接管横幅、解锁触控并推送提醒，人工处理后点击继续即可原地续跑（同样支持通过 MCP 远程放行）。
- **交互式审批、动态表单与原生 PWA Web Push**：支持同步挂起审批（`ctx.interact.waitForApproval`，最多 5 个操作按钮与动态表单输入，挂起期间不消耗脚本超时）与异步长效审批（`ctx.interact.requestApproval`，最长 7 天 TTL、不占 Worker 槽位，动作配置 `callback: true` 即可在决策后通过 `onApproval(ctx, approval)` 钩子回传 `action` / `values` / 持久化 `payload` 且不污染 `ctx.params`，也可通过 `runScript` 触发其他脚本），内置 7 种表单控件（含 `password` 全链路自动脱敏），配备独立 **审批页** 与原生浏览器/PWA Web Push（VAPID）推送。

### 多模式定时计划、冷却巡检与跨模态恢复
- **时间窗口、固定间隔与 Cron 调度**：支持真机与无设备任务的每日/按周/按月随机抖动窗口、固定间隔（`1..10080` 分钟，可选生效时段）以及 5/6 位 Cron 表达式（支持 `@hourly`/`@daily`/`@weekly`/`@monthly` 宏）。
- **跨模态自动恢复（Headless → 真机联动）**：无设备脚本返回 `status: "blocked"`（如 Cookie 过期）时，可自动调度真机恢复脚本刷新凭据并重试当前无设备步骤。
- **后台冷却巡检**：支持按设备或无设备脚本开启冷却巡检，任务冷却到期后自动触发执行。

### 在线脚本工作台与脚本市场
- **多来源脚本市场**：支持订阅本地目录、远程 HTTPS `index.json` 与 GitHub Release 脚本源，一键安装与更新，也支持直接上传 ZIP 安装包。
- **增强型浏览器代码编辑器**：支持多文件 TS/JS 编辑、`@pilot/script-sdk`（`ctx.*`）与 `manifest.json` JSON Schema 智能补全、实时语法/沙箱/缺失权限 Lint 与一键快速修复、代码折叠、多选光标、分栏实时片段调试（支持真机与无设备模式）、6 套官方起步模板以及 ZIP 工程导出。
- **HAR / cURL 一键导入生成 Headless 脚本**：粘贴浏览器 DevTools 复制的 cURL（Bash / Windows cmd）或上传 `.har` 抓包（上限 10 MB），自动过滤噪音、将已识别请求头凭据剥离为 `ctx.env` 引用（支持通过服务端一次性会话直接写入环境变量）、按 `User-Agent` 推荐 `impersonate` 指纹并一键打开编辑器（同步开放只读 MCP 工具 `pilot_import_http_script`）。
- **单包多入口（`entries[]`）与版本兼容守卫**：单个脚本包可暴露多个可独立启停、独立定时、独立参数与凭据白名单的子任务入口，配合 `minPilotVersion` 拦截不兼容的宿主版本。
- **版本管理与回滚**：自动保留最近安装的历史版本与安装时间，支持一键回滚到任意旧版本或清理历史版本。

### 屏幕理解、HTTP/加密 SDK 与运行监控
- **控件树 + 离线 OCR + 模板找图**：脚本可直接按文本、控件属性或模板图定位元素，无需写死分辨率坐标，换机型也能稳定运行。
- **托管 AI 模型池（BYOK）与 `ctx.ai`**：统一接入任意 OpenAI 兼容接口（OpenAI、DeepSeek、通义千问、OpenRouter、本地 Ollama 等），支持单提供商多模型管理、文本/视觉路由拖拽排序、自动故障切换、Token 用量统计与单次运行调用配额；脚本通过 `ctx.ai.ask`、`ctx.ai.vision`、`ctx.ai.locate` 安全调用，密钥零暴露且出站自动脱敏。
- **内置 HTTP 会话、TLS 指纹模拟与本地密码学工具**：沙箱原生提供 `ctx.http`（`getJson`、`postJson`、`postForm`、`postMultipart`、带内存 `CookieJar` 与重试的 `createSession`，以及按需启用的浏览器/客户端 TLS 与 HTTP/2 指纹模拟 `impersonate`）及免权限 `ctx.crypto`（MD5/SHA/HMAC/AES/RSA/UUID）。
- **受控远程命令执行（`ctx.ssh`）**：通过高危权限 `ssh.exec`，用 `ctx.ssh.exec(target, command, options)` 在服务器或 NAS 主机上执行非交互式单条命令。主机在 **设置 → SSH 主机** 中预置，支持逐主机脚本白名单与可选 SHA-256 主机密钥指纹锁定；脚本只按名称引用主机配置（不在脚本内写主机地址或密钥），每条命令、目标、退出码与耗时均写入审计日志。命令在宿主侧执行（不进入 L2 沙箱），拦截链路本地/云元数据地址，并支持 dry-run。
- **全链路运行记录、结构化产出、定时汇总与失败截图直达**：实时查看执行日志、决策依据与画面证据，支持通过 `ctx.run.setOutput` / `ctx.run.saveArtifact` 沉淀结构化产出与截图/文件附件（含多账号对比汇总表），并支持 `{{output.xxx}}` 自定义通知模板、免打扰缓冲汇总、每日定时产出日报，以及失败现场截图直达（Telegram / 企微 / 飞书 / 钉钉 / Bark / Webhook）。
- **双向 Webhook 触发、入参映射与同步回传**：提供高熵密钥外部 Webhook 端点，支持将 JSON/表单/Query/Header 字段按 `explicit` / `passthrough` / `rules` 模式映射为脚本参数，并可选同步等待脚本或多账号批次完成后以标准信封、纯产出 JSON 或自定义模板格式直接返回结果（详见 [部署与安全运维指南](docs/deployment.zh-CN.md#7-webhook-外部触发参数映射与同步回传)）。
- **全工作区一键 ZIP 备份与迁移**：一键打包导出全部配置、设备、定时任务、市场源、通知渠道/规则、环境变量、Webhook、CookieCloud、AI 路由、SSH 主机配置及全部已安装脚本包；导入时支持 `dryRun` 差异预览、`merge` / `skip-existing` 策略与单 SQLite 事务原子恢复。

## 快速开始

### Docker 一键运行（推荐）

```bash
# 完整版镜像（Android / iOS 真机 + 无设备 Headless 脚本）
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=Asia/Shanghai \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest

# 无头轻量镜像（剥离 adb、sharp 与 Android 资产，默认内置 PILOT_MODE=headless）
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=Asia/Shanghai \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:headless
```

> 请按需将 `-e TZ=Asia/Shanghai` 设为你的本地时区，以确保定时计划与静默时段按本地时间触发。**仅运行无设备（Headless）脚本时无需任何物理手机、USB 透传或 `--network host`**，推荐直接使用 `:headless` 轻量镜像（或在完整镜像中设置 `-e PILOT_MODE=headless`），控制台会自动隐藏设备/投屏/识图入口并跳过设备资产告警。Linux 宿主机如需直连局域网无线 ADB / Swipt iOS 设备，将 `-p 8765:8765` 替换为 `--network host` 即可。若通过局域网其他设备访问后台，Android Scrcpy 实时投屏需在 HTTPS 安全上下文下启用 WebCodecs（直接用 `http://<局域网IP>:8765` 会自动降级为截图轮询），推荐使用 Tailscale Serve 或 Caddy 配置局域网 HTTPS，详见 [部署与安全运维指南](docs/deployment.zh-CN.md)。

> **在 Docker 中连接 Android 手机：** 请先完成手机配对（Android 11+ 无线调试），再通过 `IP:端口` 手动添加设备——桥接网络下**扫描**发现不了局域网设备。运行长时间任务前，请先按 [快速开始 → Android 设备](docs/getting-started.zh-CN.md#android-设备) 完成各品牌手机的电池与后台设置。

### 本地源码运行

```bash
# 1. 获取代码（需要 Node.js >= 24）
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. 一键安装依赖并构建（默认不拉取设备资产，Headless 与 iOS 开箱即用）
npm run setup
# 如需接入 Android 真机，请使用以下命令一并拉取并校验运行时资产（u2.jar / scrcpy-server / android-agent.apk）：
# npm run setup:android

# 3. 启动服务（默认监听 localhost:8765；纯无头部署可加 PILOT_MODE=headless）
npm run server
```

打开浏览器访问 `http://localhost:8765`，按提示完成管理员初始化即可使用。默认将运行时数据持久化至 `/data/runtime`（本地为 `.runtime/`），更多配置请查阅 [快速开始指南](docs/getting-started.zh-CN.md) 与 [部署与安全运维指南](docs/deployment.zh-CN.md)。

## 脚本开发示例

使用 `@pilot/script-sdk` 编写跨 Android / iOS 真机脚本，或免设备运行 `headless` 协议脚本：

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const btn = await ctx.screen.find({ textContains: "立即签到" });
    if (!btn) {
      ctx.log.info("未找到签到按钮，跳过本次执行");
      return { status: "skipped", summary: "未发现签到入口" };
    }

    await ctx.device.click(btn.center.x, btn.center.y);
    ctx.log.info("已点击签到按钮", { bounds: btn.bounds });
    return { status: "done", summary: "签到点击完成" };
  },
});
```

在控制台 **「脚本中心」→「我的脚本 / 开发工具」** 中可一键导入真机或无设备起步模板、下载 `pilot-script-sdk.d.ts` 类型声明、在线编辑调试或上传 ZIP 安装包。无设备模式（`ctx.env`、`ctx.http.createSession`、`ctx.crypto` 与跨模态恢复）及完整 API 见 [脚本开发指南](docs/script-development.zh-CN.md)。

## 技术亮点与架构

- **统一设备驱动与无设备运行时**：Android 基于自研 `u2.jar` JSON-RPC 2.0 与 Scrcpy 5.0；iOS 基于 [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web 与原生 Vision OCR；无设备（Headless）脚本可免手机直接在 L2 沙箱中执行。
- **L2 隔离沙箱与能力门禁**：脚本通过 `esbuild` 打包并在 Node.js `--permission` 独立子进程中受限运行，内置权限白名单（`device.*`、`ocr.read`、`kv.rw`、`env.read`、`env.status`、`env.write`、`http.outbound`、`notify.send`、`ai.invoke`、`ssh.exec`）、凭据自动脱敏、调用限流、SSRF 出站管控与 `SIGKILL` 强制中止。
- **可插拔 OCR 后端**：Android 内置纯离线 **ONNX Runtime + PP-OCRv6 tiny** 端侧助手（零 GMS / ML Kit 依赖），同时支持 macOS Apple Vision OCR 及 PaddleOCR / RapidOCR / Umi-OCR 等 HTTP OCR 服务。
- **零外部数据库依赖**：基于 Node 24 内置 `node:sqlite`（WAL 模式）持久化，开箱支持单管理员 `HttpOnly` Session Cookie + API Bearer Token 双轨鉴权、CSRF / 防爆破保护以及支持 JSON / CSV 导出的只追加安全审计日志。

<details>
<summary>展开查看仓库目录结构</summary>

| 目录 / 包 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零运行时依赖的共享领域契约（设备、任务、屏幕、配置、日志、通知） |
| `packages/storage` | Node 24 内置 `node:sqlite`（WAL + `IMMEDIATE` 事务）存储层 |
| `packages/u2-client` | 自研 `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发驱动、Scrcpy 5.0 投屏、端侧 OCR、资产校验及设备运行时（`AutomationSession`、`ScreenReader`、`HumanLike`） |
| `packages/core` | 目标无关的 Cron/窗口/间隔调度计算、队列调度与通知路由 |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript`、`defineHeadlessScript`、`defineDeviceScript` 与 `SDK_DTS` 完整类型定义） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver` 沙箱与权限门禁 |
| `packages/script-market` | 本地目录 / HTTPS `index.json` / GitHub 源解析、SHA-256 校验与 SSRF / 权限审计 |
| `apps/server` | 统一控制面（REST API、SSE 决策/日志流、WebSocket 投屏、鉴权拦截与 PWA 托管） |
| `apps/web` | 桌面 + 移动端 PWA Web 指挥台（暗黑/日间双主题、`⌘K` 快速跳转） |
| `apps/cli` | 运维命令行（`doctor` / `assets:verify` / `auth:reset-password` / `devices:scan` / `run` [`--device`（别名 `--target`）/ `--headless`] / `logs` / `status`） |
| `services/android-agent` | Android 端侧常驻助手源码（`io.pilotlight.agent`，含 PP-OCRv6 tiny 离线 OCR 与无线 ADB 自动开启） |
| `services/vision-ocr` | macOS 本机 Apple Vision OCR 服务（单文件 Swift 实现） |
| `tooling/` | 独立业务脚本仓库的脚手架与构建工具链，随主仓同仓维护并通过 `npm run check:sync` 与 SDK 契约强同步 |

</details>

## 文档导航

- [快速开始指南](docs/getting-started.zh-CN.md) — 环境准备、资产拉取、设备连接与 CLI 运维
- [部署与安全运维指南](docs/deployment.zh-CN.md) — Docker Compose、环境变量、反向代理与密码重置
- [OCR 文字识别配置指南](docs/ocr-setup.zh-CN.md) — Android PP-OCRv6 tiny、macOS Vision 与开源 OCR API
- [脚本开发指南](docs/script-development.zh-CN.md) — SDK API、权限声明、`tooling/` 脚手架与发布打包
- [系统架构说明](docs/architecture.zh-CN.md) — 核心模块交互、沙箱隔离与调度生命周期
- [常见问题 (FAQ)](docs/faq.zh-CN.md) — 设备连接、投屏、OCR 与权限排查

## 参与贡献与安全反馈

- 欢迎提交 Issue 与 Pull Request，请先阅读 [贡献指南](CONTRIBUTING.zh-CN.md) 与 [行为准则](CODE_OF_CONDUCT.zh-CN.md)。
- 如发现安全漏洞，请勿公开提交 Issue，请参阅 [安全政策](SECURITY.zh-CN.md) 私下报告。
- 本项目依赖的第三方组件与许可证清单详见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) 与 [NOTICE](NOTICE)。

## 合规与免责声明

Pilotlight 仅作为通用移动设备自动化、测试与个人效率工具提供，平台本身不包含任何针对第三方商业应用的业务脚本。使用者应自行确保所有自动化脚本及运行行为遵守所在地区的法律法规、目标设备及应用的服务条款与隐私政策。因违规使用造成的任何后果由使用者自行承担。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。Copyright 2026 Joe (aidevjoe).
