# 系统架构与安全设计

## 总体架构

```mermaid
flowchart LR
  Web["Web / PWA 控制台 (apps/web)"] <-->|"REST / SSE / WS"| Server["控制面服务 (apps/server)"]
  CLI["CLI 工具 (apps/cli)"] --> Server
  Server --> Core["目标无关核心层 (packages/core)"]
  Server --> Storage["SQLite WAL + 环境变量中心 (packages/storage)"]
  Server --> Market["脚本市场 (packages/script-market)"]
  Server --> RuntimeReg["TargetRuntimeRegistry (headless + 可选 device)"]
  RuntimeReg --> HeadlessRT["HeadlessTargetRuntime"]
  RuntimeReg -.->|"可选 DeviceModule (PILOT_MODE=full)"| DeviceRT["DeviceTargetRuntime"]
  HeadlessRT --> Runner["L2 子进程沙箱 (packages/script-runner)"]
  DeviceRT --> Runner
  DeviceRT --> Gateway["设备网关与运行时 (packages/device-gateway)"]
  Runner -->|"沙箱基础能力"| SandboxCaps["HTTP (CookieJar/SSRF) · Env (脱敏) · Crypto · KV · Notify"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt mDNS 发现 + gRPC-Web + 原生 OCR)"]
```

## Monorepo 模块划分

| 包 / 应用 | 职责说明 |
| --- | --- |
| `packages/contracts` | 零依赖共享领域类型契约（`ExecutionTargetRef`、`TargetKind`、`ScheduleDefinition`、`RunRecord`、`LogEvent`、跨模态恢复、环境变量、通知及可选设备契约）、以英文为基准的强类型 i18n 内核（`createMessageCatalog`）与结构化 `API_ERROR_CODES` |
| `packages/storage` | 基于 Node 24 内置 `node:sqlite`（WAL + `IMMEDIATE` 事务）的目标无关持久化层，以统一的 `target_kind` / `target_id` 建模 `schedules`、`schedule_states`、`patrol_states`、`runs`（含结构化 `output_json`）、`run_events`、`run_screen_frames`、`run_artifacts`、`webhooks`、`script_target_bindings`、多账号 `env_vars` 与只追加 `audit_logs` |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 客户端与 Android 控件选择器 / XPath 引擎 |
| `packages/device-gateway` | `CompositePlatformAdapter` 双平台并发驱动（Android ADB/Scrcpy/u2 + iOS Swipt mDNS 发现与 gRPC-Web + OCR 抽象 + 资产 SHA-256 校验）以及设备运行时引擎（`AutomationSession`、`ScreenReader`、`HumanLike`、`TemplateMatcher`） |
| `packages/core` | 纯目标无关编排核心（时间窗口/间隔/Cron 调度计算、`QueueScheduler`、`NotificationService`），与设备层零耦合 |
| `packages/script-sdk` | 用户脚本开发 SDK（`defineScript`、`defineHeadlessScript`、`defineDeviceScript`、`ctx.device`、`ctx.screen`、`ctx.http`、`ctx.env`、`ctx.ssh`、`ctx.crypto` 与自动生成的 `SDK_DTS`） |
| `packages/script-runner` | 安全解压、`esbuild` 打包、多版本回滚、`L2SubprocessDriver`（真机与无设备双模）、`CapabilityGateway` 与宿主侧 SSH 命令执行（`ssh2`、DNS 固定、主机密钥校验） |
| `packages/script-market` | 本地目录、远程 HTTPS `index.json` 与 GitHub 源解析，内置 SSRF 防护、SHA-256 校验与风险审计 |
| `apps/server` | 目标无关控制面服务（`TargetRuntimeRegistry`、`RunManager`、`QueueManager`、`RecoveryOrchestrator`，仅在 `PILOT_MODE !== "headless"` 时实例化并挂载可选 `DeviceModule`，提供 REST/SSE/WS、Session + Token 双轨鉴权与静态 PWA 托管） |
| `apps/web` | 桌面 + 移动端自适应 PWA 控制台（暗黑/浅色双主题、中英双语按需拆包、`⌘K` 命令面板、支持 SDK 补全/Lint/快速修复与分栏片段调试的在线编辑器、基于后端能力自适应展示的无头/完整界面） |
| `apps/cli` | 运维命令行（`doctor`、`assets:verify`、`auth:reset-password`、`devices:scan`、`run` [`--device`（别名 `--target`）/ `--headless`]、`logs`、`status`） |

## 目标无关执行架构与跨模态恢复

- **统一执行目标模型（`ExecutionTargetRef`）**：单次运行、排队队列、定时计划、冷却巡检、Webhook 与运行日志均统一使用 `{ targetKind: "headless" | "device", targetId: string }`（默认无头目标池为 `"headless:default"`）寻址。
- **可插拔 `DeviceModule` 与 `TargetRuntime`**：控制面始终注册 `HeadlessTargetRuntime`。在 `PILOT_MODE=full`（默认）下，实例化并挂载 `DeviceModule` 并注册 `DeviceTargetRuntime`（将 `CapabilityGateway` 桥接至 `packages/device-gateway`）；在 `PILOT_MODE=headless` 下，`DeviceModule` 不会被实例化或启动，设备专属接口返回 `501`，无需任何 ADB / Scrcpy / OCR 运行时资产。
- **无设备模式（`headless`）**：无需绑定物理手机，直接在同一个 L2 `--permission` 子进程中运行（`ctx.run.targetKind === "headless"`、`ctx.run.targetId === "headless:default"`）。使用 `defineHeadlessScript` 定义脚本时会在编译期移除 `ctx.device`、`ctx.screen` 与 `ctx.waitForHuman`；运行期误调也会立即抛出 `UNSUPPORTED_IN_HEADLESS`。
- **跨模态自动恢复（`RecoveryOrchestrator`）**：当无设备定时计划或运行返回 `status: "blocked"`（例如 Cookie 过期或触发登录验证）时，在设备运行时可用的前提下，`RecoveryOrchestrator` 可自动调度已配置的真机恢复脚本（最多重试 3 次），刷新凭据后再重试当前无设备步骤。

## 安全边界

1. **L2 子进程脚本沙箱**：脚本在独立 Node.js 子进程中运行，启用 `--permission` 只读限制、`SIGKILL` 硬超时中止，并由 `CapabilityGateway` 按 `manifest.json` 声明逐次校验能力权限与调用限流。
2. **凭据隔离与日志自动脱敏**：环境变量中心托管的多账号密钥需要显式声明 `env.read`（高风险）、`env.status` 与 `env.write`（高风险，用于通过 `ctx.env.set` / `ctx.env.setCurrent` 受控写回刷新后的凭据）权限，并受 `manifest.accountEnv` / `manifest.allowedEnv` 白名单严格约束；凡通过 `ctx.env` 读出或写入的凭据值均会自动脱敏替换为 `***`，且 dry-run 写入仅作用于内存不落盘。
3. **出站网络防护**：`ctx.http`（需声明 `http.outbound` 权限，支持内存 `CookieJar` 会话与自动重试）与远程脚本市场拉取默认强制执行 DNS 固定、私网/回环/链路本地与 `198.18.0.0/15` 代理 Fake-IP CIDR 拦截以及响应体积上限。在受信任的本地代理 TUN 环境中，可在 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**（默认关闭，运行时即时生效；字面量 `198.18.x.x` 及私网/回环/云元数据地址仍始终拦截）。
4. **SSH 远程命令防护**：`ctx.ssh.exec` 需要声明高风险权限 `ssh.exec`，且目标必须是按名称引用的预置 SSH 主机（不在源码内写地址或密钥）。命令在宿主侧通过 `ssh2` 执行（不进入 L2 沙箱）：主机解析后固定到已校验 IP，拦截链路本地与云元数据地址（如 `169.254.0.0/16`、AWS `fd00:ec2::254`），可选 SHA-256 主机密钥指纹锁定用于发现中间人攻击，stdout/stderr 分别限制体积，超时即中止。主机配置支持逐脚本白名单；每条命令、目标、退出码与耗时均脱敏后写入仅追加审计日志。`dryRun` 跳过真实连接。
5. **控制面鉴权与 CSRF 防护**：浏览器会话采用 `HttpOnly; SameSite=Lax` Cookie，写请求校验 `Origin === Host` 同源头；程序化调用使用独立 `Bearer` Token，登录接口按 IP 实施防爆破限流。
6. **只追加审计日志与产物安全分发**：控制台、API 令牌、MCP 与 Webhook 的高敏变更及读取操作写入仅追加的 `audit_logs` 表，存储层自动脱敏敏感字段、不提供删除/篡改端点，且 CSV 导出自动防御公式注入；运行产物按 `runId` 隔离落盘，仅白名单安全 MIME 允许内联预览并强制附加 `Content-Security-Policy: sandbox`（HTML/SVG 等高风险类型强制转为 `application/octet-stream` 附件下载）。
