<div align="center">
  <img src="apps/web/public/logo.svg" alt="Pilotlight Logo" width="124" height="124" />
  <h1>Pilotlight</h1>
  <p>
    <a href="README.md">English</a> | <strong>简体中文</strong> | <a href="https://aidevjoe.github.io/pilotlight/zh/">在线文档</a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/node-%3E%3D24.0.0-brightgreen.svg" alt="Node.js" /></a>
    <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-5.8-3178C6.svg" alt="TypeScript" /></a>
    <a href="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml"><img src="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  </p>
</div>

**Pilotlight** 是一个自托管的 **多设备（Android + iOS）与无设备（Headless）** 自动化控制台与脚本编排平台。打开浏览器即可统一管理多台真机、实时投屏控机、免手机运行 HTTP 协议与巡检脚本、集中管理多账号环境变量凭据，并在 L2 隔离沙箱中安全编排 TypeScript/JavaScript 自动化任务。

完整使用手册与开发文档请访问 **[文档](https://aidevjoe.github.io/pilotlight/zh/)**。

## 界面预览

<p align="center">
  <img src="docs/public/screenshots/desktop-dark.png" alt="Pilotlight Overview Dark" width="48%" />
  <img src="docs/public/screenshots/desktop-light.png" alt="Pilotlight Overview Light" width="48%" />
</p>
<p align="center">
  <img src="docs/public/screenshots/workbench-dark.png" alt="Pilotlight Device Workbench Dark" width="48%" />
  <img src="docs/public/screenshots/workbench-light.png" alt="Pilotlight Device Workbench Light" width="48%" />
</p>

## 核心特性

- **真机 + 纯无头双模运行**：浏览器直连 Android（自研 `u2.jar` + Scrcpy 5.0）与 iOS（[Swipt](https://github.com/swipt-automation/swipt)）实时投屏控机，也可使用 `PILOT_MODE=headless` 或 `:headless` 轻量镜像免手机运行 HTTP / 协议巡检脚本。
- **托管 BYOK AI（`ctx.ai`）与 39 工具 MCP**：宿主机统一托管 OpenAI 兼容文本/视觉模型池（`ask` / `vision` / `locate`），自动脱敏与故障切换；内置 39 工具 MCP Server 与官方 Agent Skill，可由 Claude / Cursor / Codex 直接驱动。
- **交互式脚本、动态表单与真机人工接管**：通过 `ctx.interact` 推送审批与 7 种动态表单字段（Web Push / `/#/approvals`），支持同步挂起或异步回调；遇验证码或登录墙时通过 `ctx.waitForHuman` 唤起真机实时接管。
- **受控远程 SSH 运维（`ctx.ssh`）**：在「设置 → SSH 主机」集中托管服务器与 NAS，脚本仅按配置名调用非交互命令，内置 TOFU SHA-256 主机指纹固定、凭据脱敏与完整命令审计日志。
- **HAR / cURL 一键导入与 TLS / HTTP2 指纹模拟**：将浏览器抓包的 cURL 或 `.har` 直接生成可运行无设备脚本，`ctx.http` 内置 `chrome` / `firefox` / `okhttp` / `ios18` 级 JA3/JA4 与 HTTP/2 指纹模拟。
- **零样板多账号扇出与 CookieCloud 同步**：声明 `accountEnv` 自动按账号隔离 KV（支持在脚本详情抽屉按账号可视化查看与编辑）并发执行、批次汇总对比与失败一键重试；支持推拉双模式 CookieCloud 同步与无设备到真机跨模态自愈。
- **L2 隔离沙箱与能力门禁**：`esbuild` 打包 + Node 24 `--permission` 独立子进程受限运行，内置最小权限白名单、SSRF 防护、密钥脱敏与只追加审计日志。
- **灵活调度、双向 Webhook 与零外部数据库**：随机时间窗口、固定间隔、Cron、冷却巡检、同步回传 Webhook、多渠道通知、Android 端侧离线 PP-OCRv6 tiny 识图、内置 `node:sqlite`（WAL 模式）以及存储占用与异常定时计划自检、一键清理空间。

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

### 本地源码运行

```bash
# 1. 获取代码（需要 Node.js >= 24）
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. 一键安装依赖并构建（默认跳过 Android 资产；可直接用于纯无头或默认 full 模式下的 iOS）
npm run setup
# 如需接入 Android 真机，请使用以下命令一并拉取并校验运行时资产：
# npm run setup:android

# 3. 启动服务（默认监听 localhost:8765）
npm run server
```

打开浏览器访问 `http://localhost:8765`，按提示完成管理员初始化即可使用。

## 脚本开发示例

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

## 在线文档

完整的安装部署、环境变量、OCR 配置、脚本开发与架构说明均托管于 **[文档](https://aidevjoe.github.io/pilotlight/zh/)**：

- [快速开始](https://aidevjoe.github.io/pilotlight/zh/guide/getting-started)
- [部署与环境变量](https://aidevjoe.github.io/pilotlight/zh/guide/deployment)
- [安全与反向代理](https://aidevjoe.github.io/pilotlight/zh/guide/security)
- [AI 与 MCP 接入](https://aidevjoe.github.io/pilotlight/zh/guide/mcp)
- [Webhook 外部触发](https://aidevjoe.github.io/pilotlight/zh/guide/webhooks)
- [OpenAPI 外部接口](https://aidevjoe.github.io/pilotlight/zh/guide/openapi)
- [OCR 文字识别配置](https://aidevjoe.github.io/pilotlight/zh/guide/ocr-setup)
- [运行第一个脚本](https://aidevjoe.github.io/pilotlight/zh/scripting/first-script) · [用 AI 开发脚本](https://aidevjoe.github.io/pilotlight/zh/scripting/ai-workflow) · [脚本开发与分发](https://aidevjoe.github.io/pilotlight/zh/scripting/development) · [常见场景实战](https://aidevjoe.github.io/pilotlight/zh/scripting/recipes) · [SDK 接口参考](https://aidevjoe.github.io/pilotlight/zh/scripting/sdk-reference) · [Manifest 规范](https://aidevjoe.github.io/pilotlight/zh/scripting/manifest)
- [系统架构与安全设计](https://aidevjoe.github.io/pilotlight/zh/architecture/overview)
- [常见问题（FAQ）](https://aidevjoe.github.io/pilotlight/zh/guide/faq)

## 参与贡献与安全反馈

- 欢迎提交 Issue 与 Pull Request，请先阅读 [贡献指南](CONTRIBUTING.zh-CN.md) 与 [行为准则](CODE_OF_CONDUCT.zh-CN.md)。
- 如发现安全漏洞，请勿公开提交 Issue，请参阅 [安全政策](SECURITY.zh-CN.md) 私下报告。
- 本项目依赖的第三方组件与许可证清单详见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) 与 [NOTICE](NOTICE)。

## 合规与免责声明

Pilotlight 仅作为通用移动设备自动化、测试与个人效率工具提供，平台本身不包含任何针对第三方商业应用的业务脚本。使用者应自行确保所有自动化脚本及运行行为遵守所在地区的法律法规、目标设备及应用的服务条款与隐私政策。因违规使用造成的任何后果由使用者自行承担。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。Copyright 2026 Joe (aidevjoe).
