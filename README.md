# Pilotlight

**简体中文** | [English](README.en.md)

**Pilotlight** 是一个基于 TypeScript（Node.js 24+）的自托管多设备（Android + iOS）自动化与脚本编排平台。它内置 **L2 隔离沙箱执行引擎**、**多来源脚本市场**、**定时调度与巡检引擎**、**实时低延迟投屏** 以及适配桌面与移动端的 **PWA Web 指挥台**，帮助你以工程化、安全可控的方式管理与自动化多台真机。

> License: [Apache-2.0](LICENSE) · Runtime: Node.js `>= 24.0.0` (`.nvmrc`) · Language: TypeScript 5.8 · CI: GitHub Actions

## 界面预览

<p align="center">
  <img src="apps/web/docs/screenshots/desktop-dark.png" alt="Pilotlight Desktop Dark" width="48%" />
  <img src="apps/web/docs/screenshots/desktop-light.png" alt="Pilotlight Desktop Light" width="48%" />
</p>

## 核心特性

- **Android + iOS 双平台统一抽象**：Android 基于自研 `u2.jar` JSON-RPC 2.0 与 Scrcpy 5.0 投屏；iOS 基于 [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web 通信与原生 Vision OCR，上层脚本一套 API 跨平台运行。
- **L2 隔离沙箱与能力门禁**：用户脚本通过 `esbuild` 打包并在 Node.js `--permission` 独立子进程中受限运行，内置权限声明、调用限流与 `SIGKILL` 强制中止机制，支持按 SHA-256 多版本回滚。
- **灵活的 OCR 识别架构**：Android 内置纯离线 **ONNX Runtime + PP-OCRv6 tiny** 端侧服务（零 GMS / ML Kit 依赖）；同时支持 macOS Apple Vision OCR 与 PaddleOCR / RapidOCR / Umi-OCR 等任意 HTTP OCR API。
- **脚本市场与独立开发工具链**：支持本地目录、远程 HTTPS `index.json` 与 GitHub Release 源，安装前执行 ZIP 安全校验（防 Zip-Slip / 符号链接 / 体积炸弹）、SSRF 拦截与敏感权限审计。
- **可靠调度与告警通知**：支持时间窗口、重试、优雅退出与设备级绑定隔离，配合告警路由、免打扰时段与冷却规则。
- **零外部数据库依赖**：基于 Node 24 内置 `node:sqlite`（WAL 模式）持久化，开箱支持单管理员 `HttpOnly` Session Cookie + API Bearer Token 双轨鉴权与 CSRF / 防爆破保护。

## 快速开始

### Docker 一键运行（推荐）

```bash
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

> Linux 宿主机如需直连局域网无线 ADB / Swipt iOS 设备，将 `-p 8765:8765` 替换为 `--network host` 即可。若通过局域网其他设备访问后台，Android Scrcpy 实时投屏需在 HTTPS 安全上下文下启用 WebCodecs（直接用 `http://<局域网IP>:8765` 会自动降级为截图轮询），推荐使用 Tailscale Serve 或 Caddy 配置局域网 HTTPS，详见 [部署与安全运维指南](docs/deployment.md)。

### 本地源码运行

```bash
# 1. 获取代码（需要 Node.js >= 24）
gh repo clone aidevjoe/pilotlight
cd pilotlight

# 2. 一键安装依赖、拉取并校验运行时资产（u2.jar / scrcpy-server / android-agent.apk）并构建
npm run setup

# 3. 启动服务（默认监听 localhost:8765）
npm run server
```

打开浏览器访问 `http://localhost:8765`，按提示完成管理员初始化即可使用。更多细节请查阅 [快速开始指南](docs/getting-started.md)。

默认暴露 `8765` 端口并将运行时数据持久化至 `/data/runtime`。完整环境变量、GHCR 镜像与 Nginx / Caddy 反向代理配置请查阅 [部署与安全运维指南](docs/deployment.md)。

## 项目结构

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

## 脚本开发示例

使用 `@pilot/script-sdk` 编写跨平台设备脚本：

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("当前设备信息", { size, app });
    return { size, app };
  },
});
```

在控制台 **「脚本工作台」** 可一键导入示例模板、导出 `pilot-script-sdk.d.ts` 类型声明、在线编辑编译或上传 ZIP 安装包。完整指南见 [脚本开发指南](docs/script-development.md)。

## 文档导航

- [快速开始指南](docs/getting-started.md) — 环境准备、资产拉取、设备连接与 CLI 运维
- [部署与安全运维指南](docs/deployment.md) — Docker Compose、环境变量、反向代理与密码重置
- [OCR 文字识别配置指南](docs/ocr-setup.md) — Android PP-OCRv6 tiny、macOS Vision 与开源 OCR API
- [脚本开发指南](docs/script-development.md) — SDK API、权限声明、`tooling/` 脚手架与发布打包
- [系统架构说明](docs/architecture.md) — 核心模块交互、沙箱隔离与调度生命周期
- [常见问题 (FAQ)](docs/faq.md) — 设备连接、投屏、OCR 与权限排查

## 参与贡献与安全反馈

- 欢迎提交 Issue 与 Pull Request，请先阅读 [贡献指南](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。
- 如发现安全漏洞，请勿公开提交 Issue，请参阅 [安全政策](SECURITY.md) 私下报告。
- 本项目依赖的第三方组件与许可证清单详见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) 与 [NOTICE](NOTICE)。

## 合规与免责声明

Pilotlight 仅作为通用移动设备自动化、测试与个人效率工具提供，平台本身不包含任何针对第三方商业应用的业务脚本。使用者应自行确保所有自动化脚本及运行行为遵守所在地区的法律法规、目标设备及应用的服务条款与隐私政策。因违规使用造成的任何后果由使用者自行承担。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。Copyright 2026 Joe (aidevjoe).
