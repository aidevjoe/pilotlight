# 系统架构与安全设计

[English](architecture.md) | **简体中文**

## 总体架构

```mermaid
flowchart LR
  Web["Web / PWA 控制台 (apps/web)"] <-->|"REST / SSE / WS"| Server["控制面服务 (apps/server)"]
  CLI["CLI 工具 (apps/cli)"] --> Server
  Server --> Core["核心引擎 (packages/core)"]
  Server --> Storage["SQLite WAL (packages/storage)"]
  Server --> Market["脚本市场 (packages/script-market)"]
  Core --> Runner["L2 子进程沙箱 (packages/script-runner)"]
  Runner -->|"CapabilityGateway (RPC + 限流)"| Gateway["设备网关 (packages/device-gateway)"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt gRPC-Web + 原生 OCR)"]
```

## Monorepo 模块划分

| 包 / 应用 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零依赖共享领域类型契约（设备、任务、屏幕、配置、日志、通知） |
| `packages/storage` | 基于 Node 24 内置 `node:sqlite` 的统一持久化层（WAL + `IMMEDIATE` 事务） |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择器 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发驱动（Android ADB/Scrcpy/u2 + iOS Swipt + OCR 抽象 + 资产 SHA-256 校验） |
| `packages/core` | `AutomationSession`、`ScreenReader`、`HumanLike`、`QueueScheduler`、`NotificationService` |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript` 与自动生成的 `SDK_DTS` 类型声明） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver` 与 `CapabilityGateway` |
| `packages/script-market` | 本地目录、远程 HTTPS `index.json` 与 GitHub 源解析，内置 SSRF 防护、SHA-256 校验与风险审计 |
| `apps/server` | 控制面服务（WS 实时投屏、SSE 决策/日志流、REST CRUD、Session + Token 双轨鉴权、静态 PWA 托管） |
| `apps/web` | 桌面 + 移动端自适应 PWA 控制台（暗黑/浅色双主题、`⌘K` 命令面板） |
| `apps/cli` | 运维命令行（`doctor`、`assets:verify`、`auth:reset-password`、`devices:scan`、`run`、`status`） |

## 安全边界

1. **L2 子进程脚本沙箱**：脚本在独立 Node.js 子进程中运行，启用 `--permission` 只读限制、`SIGKILL` 硬超时中止，并由 `CapabilityGateway` 按 `manifest.json` 声明逐次校验能力权限与调用限流。
2. **出站网络防护**：`ctx.http.fetch`（需声明 `http.outbound` 权限）与远程脚本市场拉取默认强制执行 DNS 固定、私网/回环/链路本地 CIDR 拦截与响应体积上限。解析到 `198.18.0.0/15`（代理 TUN Fake-IP 段）的公网域名默认放行，可通过 `PILOT_BLOCK_PROXY_FAKE_IP=1` 严格拦截。
3. **控制面鉴权与 CSRF 防护**：浏览器会话采用 `HttpOnly; SameSite=Lax` Cookie，写请求校验 `Origin === Host` 同源头；程序化调用使用独立 `Bearer` Token，登录接口按 IP 实施防爆破限流。
