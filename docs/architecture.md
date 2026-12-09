# 系统架构与安全设计

## 总体架构

```mermaid
flowchart LR
  Web["Web / PWA Console (apps/web)"] <-->|"REST / SSE / WS"| Server["Control Plane (apps/server)"]
  CLI["CLI (apps/cli)"] --> Server
  Server --> Core["Core Engine (packages/core)"]
  Server --> Storage["SQLite WAL (packages/storage)"]
  Server --> Market["Script Market (packages/script-market)"]
  Core --> Runner["L2 Subprocess Sandbox (packages/script-runner)"]
  Runner -->|"CapabilityGateway (RPC + Rate Limit)"| Gateway["Device Gateway (packages/device-gateway)"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt gRPC-Web + Native OCR)"]
```

## Monorepo 模块说明

| 包 / 应用 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零运行时依赖的共享领域契约（设备、任务、屏幕、配置、日志、通知） |
| `packages/storage` | 基于 Node 24 内置 `node:sqlite`（WAL + `IMMEDIATE` 事务）的统一持久化层 |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发（Android ADB/Scrcpy/u2 + iOS Swipt + OCR 抽象 + 资产 SHA-256 校验） |
| `packages/core` | `AutomationSession`、`ScreenReader`、`HumanLike`、`QueueScheduler`、`NotificationService` |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript`、`SDK_DTS` 类型声明） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver` 与 `CapabilityGateway` |
| `packages/script-market` | 本地目录、远程 HTTPS `index.json` 与 GitHub 源检索、SSRF 防护、SHA-256 校验与风险审计 |
| `apps/server` | 统一控制面（WS 实时投屏、SSE 决策流、REST CRUD、Session + Token 双轨鉴权、静态 PWA 托管） |
| `apps/web` | 桌面 + 移动端自适应 PWA 控制台（暗黑/日间双主题、`⌘K` 快速跳转） |
| `apps/cli` | 运维命令行（`doctor` / `assets:verify` / `auth:reset-password` / `devices:scan` / `run` / `status`） |

## 安全边界设计

1. **L2 进程级脚本沙箱**：脚本运行于独立 Node.js 子进程，启用 `--permission` 只读限制、超时 `SIGKILL` 强杀，并通过 `CapabilityGateway` 按 `manifest.json` 校验权限与调用频率。
2. **出站网络防护**：脚本 `ctx.http.fetch` 与远程脚本市场拉取均默认启用 DNS 固定 + 私网/回环/链路本地网段拦截 + 响应体大小上限预检。
3. **控制面鉴权与 CSRF**：Web 端使用 `HttpOnly; SameSite=Lax` Session Cookie，并对写请求执行 `Origin === Host` 同源校验；自动化调用支持独立 `Bearer Token`，登录接口具备单 IP 防爆破限流。
