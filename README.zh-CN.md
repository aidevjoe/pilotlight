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

**Pilotlight** 是一个自托管的多设备（**Android + iOS**）自动化控制台与脚本编排平台。打开浏览器即可统一管理多台真机、实时投屏控机、编排自动化任务队列与定时计划，并通过内置沙箱安全运行跨平台 TypeScript/JavaScript 脚本。

无论是多台手机的日常自动化、App 流程回归测试，还是远程真机看护与批量巡检，Pilotlight 都能让你用一个轻量 Web 指挥台搞定。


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
- **Android + iOS 统一接入**：支持 USB 与局域网无线连接，自动扫描发现已连设备并检测健康状态。
- **浏览器直接控机**：内置低延迟实时投屏，可在桌面或手机浏览器（PWA）中直接点击、滑动、输入文字、按返回/主页键。
- **实时画面检查**：随时抓屏查看当前前台应用、控件树与 OCR 识别出的文字节点坐标，方便编写和排查脚本。

### 脚本编排与多设备并发执行
- **单步运行与批量队列**：可一键执行单个脚本，也可勾选多个脚本或子任务拖拽排序，按固定顺序或随机顺序批量执行。
- **多机并发与自动排队**：同时勾选多台设备并发下发任务；设备忙碌时新任务自动进入待执行队列，随时可一键中止或移出队列。
- **参数化运行**：支持脚本声明参数 Schema，运行前通过表单可视化调整参数并自动记忆上次配置。

### 定时计划与后台冷却巡检
- **时间窗口定时调度**：按自定义时间窗口和周期自动触发脚本或批量任务队列，支持失败重试与优雅退出。
- **设备级冷却自动巡检**：支持按设备单独勾选开启后台冷却巡检，任务冷却到期后自动执行，互不干扰。

### 在线脚本工作台与脚本市场
- **多来源脚本市场**：支持订阅本地目录、远程 HTTPS `index.json` 与 GitHub Release 脚本源，一键安装与更新，也支持直接上传 ZIP 安装包。
- **内置代码编辑器**：直接在浏览器里编写多文件 TS/JS 脚本、导入官方示例模板、一键试跑演练、导出 ZIP 工程或下载 SDK 类型声明。
- **版本管理与回滚**：自动保留最近安装的历史版本与安装时间，支持一键回滚到任意旧版本或清理历史版本。

### 屏幕理解、运行监控与通知告警
- **控件树 + 离线 OCR + 视觉找图**：脚本可直接按文本、控件属性或图标模板定位元素，无需写死分辨率坐标，换机型也能稳定运行。
- **全链路运行记录与实时监控**：实时查看每一步的执行日志、决策依据与现场画面证据，完整留存历史执行记录与耗时统计。
- **灵活的消息通知**：任务完成或异常时支持通过 Webhook 等渠道推送告警，支持免打扰时段与通知冷却规则。

## 快速开始

### Docker 一键运行（推荐）

```bash
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=Asia/Shanghai \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

> 请按需将 `-e TZ=Asia/Shanghai` 设为你的本地时区，以确保每日定时计划与静默时段按本地时间触发。Linux 宿主机如需直连局域网无线 ADB / Swipt iOS 设备，将 `-p 8765:8765` 替换为 `--network host` 即可。若通过局域网其他设备访问后台，Android Scrcpy 实时投屏需在 HTTPS 安全上下文下启用 WebCodecs（直接用 `http://<局域网IP>:8765` 会自动降级为截图轮询），推荐使用 Tailscale Serve 或 Caddy 配置局域网 HTTPS，详见 [部署与安全运维指南](docs/deployment.zh-CN.md)。

### 本地源码运行

```bash
# 1. 获取代码（需要 Node.js >= 24）
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. 一键安装依赖、拉取并校验运行时资产（u2.jar / scrcpy-server / android-agent.apk）并构建
npm run setup

# 3. 启动服务（默认监听 localhost:8765）
npm run server
```

打开浏览器访问 `http://localhost:8765`，按提示完成管理员初始化即可使用。默认将运行时数据持久化至 `/data/runtime`（本地为 `.runtime/`），更多配置请查阅 [快速开始指南](docs/getting-started.zh-CN.md) 与 [部署与安全运维指南](docs/deployment.zh-CN.md)。

## 脚本开发示例

使用 `@pilot/script-sdk` 编写一套跨 Android / iOS 的自动化脚本：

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

在控制台 **「脚本中心」→「我的脚本 / 开发工具」** 中可一键导入示例模板、下载 `pilot-script-sdk.d.ts` 类型声明、在线编辑编译或上传 ZIP 安装包。完整 API 与工程脚手架见 [脚本开发指南](docs/script-development.zh-CN.md)。

## 技术亮点与架构

- **统一设备驱动层**：Android 基于自研 `u2.jar` JSON-RPC 2.0 与 Scrcpy 5.0；iOS 基于 [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web 与原生 Vision OCR。
- **L2 隔离沙箱与能力门禁**：脚本通过 `esbuild` 打包并在 Node.js `--permission` 独立子进程中受限运行，内置权限白名单、调用限流、网络出口管控与 `SIGKILL` 强制中止；ZIP 安装前执行防 Zip-Slip / 符号链接 / 体积炸弹与 SSRF 审计。
- **可插拔 OCR 后端**：Android 内置纯离线 **ONNX Runtime + PP-OCRv6 tiny** 端侧助手（零 GMS / ML Kit 依赖），同时支持 macOS Apple Vision OCR 及 PaddleOCR / RapidOCR / Umi-OCR 等 HTTP OCR 服务。
- **零外部数据库依赖**：基于 Node 24 内置 `node:sqlite`（WAL 模式）持久化，开箱支持单管理员 `HttpOnly` Session Cookie + API Bearer Token 双轨鉴权与 CSRF / 防爆破保护。

<details>
<summary>展开查看仓库目录结构</summary>

| 目录 / 包 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零运行时依赖的共享领域契约（设备、任务、屏幕、配置、日志、通知） |
| `packages/storage` | Node 24 内置 `node:sqlite`（WAL + `IMMEDIATE` 事务）存储层与数据库迁移 |
| `packages/u2-client` | 自研 `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发驱动、Scrcpy 5.0 投屏、端侧 OCR 与资产校验 |
| `packages/core` | `AutomationSession` 会话引擎、`ScreenReader`、`HumanLike`、队列调度与通知路由 |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript`、`SDK_DTS` 完整类型定义） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver` 沙箱与权限门禁 |
| `packages/script-market` | 本地目录 / HTTPS `index.json` / GitHub 源解析、SHA-256 校验与 SSRF / 权限审计 |
| `apps/server` | 统一控制面（REST API、SSE 决策/日志流、WebSocket 投屏、鉴权拦截与 PWA 托管） |
| `apps/web` | 桌面 + 移动端 PWA Web 指挥台（暗黑/日间双主题、`⌘K` 快速跳转） |
| `apps/cli` | 运维命令行（`doctor` / `assets:verify` / `auth:reset-password` / `devices:scan` / `status`） |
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
