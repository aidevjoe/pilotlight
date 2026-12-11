# 系统架构与安全设计

[English](architecture.md) | **简体中文**

## 总体架构

```mermaid
flowchart LR
  Web["Web / PWA 控制台 (apps/web)"] <-->|"REST / SSE / WS"| Server["控制面服务 (apps/server)"]
  CLI["CLI 工具 (apps/cli)"] --> Server
  Server --> Core["核心引擎与 Cron/恢复调度 (packages/core)"]
  Server --> Storage["SQLite WAL + 环境变量中心 (packages/storage)"]
  Server --> Market["脚本市场 (packages/script-market)"]
  Core --> Runner["L2 子进程沙箱 (packages/script-runner)"]
  Runner -->|"真机 RPC (CapabilityGateway)"| Gateway["设备网关 (packages/device-gateway)"]
  Runner -->|"无设备与沙箱能力"| SandboxCaps["HTTP (CookieJar/SSRF) · Env (脱敏) · Crypto · KV · Notify"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt gRPC-Web + 原生 OCR)"]
```

## Monorepo 模块划分

| 包 / 应用 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零依赖共享领域类型契约（设备、无设备运行、窗口/间隔/Cron 计划、跨模态恢复、环境变量、日志、通知） |
| `packages/storage` | 基于 Node 24 内置 `node:sqlite` 的统一持久化层（WAL + `IMMEDIATE` 事务），含多账号 `env_vars` 凭据表 |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择器 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发驱动（Android ADB/Scrcpy/u2 + iOS Swipt + OCR 抽象 + 资产 SHA-256 校验） |
| `packages/core` | `AutomationSession`、`ScreenReader`、`HumanLike`、`QueueScheduler`（窗口/间隔/Cron 调度与跨模态恢复）、`NotificationService` |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript`、`ctx.device`、`ctx.screen`、`ctx.http`、`ctx.env`、`ctx.crypto` 与自动生成的 `SDK_DTS`） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver`（真机与无设备双模）与 `CapabilityGateway` |
| `packages/script-market` | 本地目录、远程 HTTPS `index.json` 与 GitHub 源解析，内置 SSRF 防护、SHA-256 校验与风险审计 |
| `apps/server` | 控制面服务（WS 实时投屏、SSE 决策/日志流、REST CRUD、真机/无设备运行与跨模态恢复、Session + Token 双轨鉴权、静态 PWA 托管） |
| `apps/web` | 桌面 + 移动端自适应 PWA 控制台（暗黑/浅色双主题、`⌘K` 命令面板、支持 SDK 补全/Lint/快速修复与分栏片段调试的在线编辑器） |
| `apps/cli` | 运维命令行（`doctor`、`assets:verify`、`auth:reset-password`、`devices:scan`、`run` [真机 / `--headless`]、`logs`、`status`） |

## 执行模式与跨模态恢复

- **真机模式（`android` / `ios`）**：将 `CapabilityGateway` 桥接至 `DeviceGateway`，提供控件树、离线 OCR、模板/语义图标识别与拟人输入能力。
- **无设备模式（`headless`）**：无需绑定物理手机，直接在同一个 L2 `--permission` 子进程中运行（`ctx.run.targetType === "headless"`）。脚本可使用 `ctx.http`、`ctx.env`、`ctx.crypto`、`ctx.store` 与 `ctx.notify`；调用 `ctx.device.*` 或 `ctx.screen.*` 会立即抛出 `UNSUPPORTED_IN_HEADLESS`。
- **跨模态自动恢复**：当无设备定时计划或运行返回 `status: "blocked"`（例如 Cookie 过期或触发登录验证）时，控制面可自动调度已配置的真机恢复脚本（最多重试 3 次），刷新凭据后再重试当前无设备步骤。

## 安全边界

1. **L2 子进程脚本沙箱**：脚本在独立 Node.js 子进程中运行，启用 `--permission` 只读限制、`SIGKILL` 硬超时中止，并由 `CapabilityGateway` 按 `manifest.json` 声明逐次校验能力权限与调用限流。
2. **凭据隔离与日志自动脱敏**：环境变量中心托管的多账号密钥需要显式声明 `env.read`（高风险）与 `env.status` 权限；凡通过 `ctx.env` 读出的凭据值，在写入运行日志与结构化元数据前均会自动脱敏替换为 `***`。
3. **出站网络防护**：`ctx.http`（需声明 `http.outbound` 权限，支持内存 `CookieJar` 会话与自动重试）与远程脚本市场拉取默认强制执行 DNS 固定、私网/回环/链路本地与 `198.18.0.0/15` 代理 Fake-IP CIDR 拦截以及响应体积上限。在受信任的本地代理 TUN 环境中，可通过 `PILOT_BLOCK_PROXY_FAKE_IP=false` 关闭 Fake-IP 拦截以放行对应公网域名。
4. **控制面鉴权与 CSRF 防护**：浏览器会话采用 `HttpOnly; SameSite=Lax` Cookie，写请求校验 `Origin === Host` 同源头；程序化调用使用独立 `Bearer` Token，登录接口按 IP 实施防爆破限流。
