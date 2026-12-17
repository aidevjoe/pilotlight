# Architecture & Security Design

## High-Level Architecture

```mermaid
flowchart LR
  Web["Web / PWA Console (apps/web)"] <-->|"REST / SSE / WS"| Server["Control Plane (apps/server)"]
  CLI["CLI (apps/cli)"] --> Server
  Server --> Core["Target-Agnostic Core (packages/core)"]
  Server --> Storage["SQLite WAL + Env Center (packages/storage)"]
  Server --> Market["Script Market (packages/script-market)"]
  Server --> RuntimeReg["TargetRuntimeRegistry (headless + optional device)"]
  RuntimeReg --> HeadlessRT["HeadlessTargetRuntime"]
  RuntimeReg -.->|"Optional DeviceModule (PILOT_MODE=full)"| DeviceRT["DeviceTargetRuntime"]
  HeadlessRT --> Runner["L2 Subprocess Sandbox (packages/script-runner)"]
  DeviceRT --> Runner
  DeviceRT --> Gateway["Device Gateway & Runtime (packages/device-gateway)"]
  Runner -->|"Sandbox Capabilities"| SandboxCaps["HTTP (CookieJar/SSRF) · Env (Redacted) · Crypto · KV · Notify"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt mDNS Discovery + gRPC-Web + Native OCR)"]
```

## Monorepo Modules

| Package / App | Responsibility |
| --- | --- |
| `packages/contracts` | Zero-dependency shared domain types (`ExecutionTargetRef`, `TargetKind`, `ScheduleDefinition`, `RunRecord`, `LogEvent`, recovery, env vars, notifications, optional device contracts), unified `en-US`-first i18n kernel (`createMessageCatalog`), and structured `API_ERROR_CODES` |
| `packages/storage` | Unified target-first persistence layer built on Node 24's built-in `node:sqlite` (WAL + `IMMEDIATE` transactions), with unified `target_kind` / `target_id` tables (`schedules`, `schedule_states`, `patrol_states`, `runs` with structured `output_json`, `run_events`, `run_screen_frames`, `run_artifacts`, `webhooks`, `script_target_bindings`), multi-account `env_vars`, and append-only `audit_logs` |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 client and Android UI selector / XPath engine |
| `packages/device-gateway` | `CompositePlatformAdapter` dual-platform concurrency (Android ADB/Scrcpy/u2 + iOS Swipt mDNS discovery/gRPC-Web + OCR abstraction + asset SHA-256 verification) and device runtime engine (`AutomationSession`, `ScreenReader`, `HumanLike`, `TemplateMatcher`) |
| `packages/core` | Pure target-agnostic orchestration primitives (schedule & Cron evaluation, `QueueScheduler`, `NotificationService`) with zero device-layer dependencies |
| `packages/script-sdk` | User script SDK (`defineScript`, `defineHeadlessScript`, `defineDeviceScript`, `ctx.device`, `ctx.screen`, `ctx.http`, `ctx.env`, `ctx.ssh`, `ctx.crypto`, and generated `SDK_DTS` type definitions) |
| `packages/script-runner` | Safe archive extraction, `esbuild` bundling, multi-version rollback, `L2SubprocessDriver` (device & headless modes), `CapabilityGateway`, and host-side SSH command execution (`ssh2`, DNS pinning, host-key verification, bounded output) |
| `packages/script-market` | Local folder, remote HTTPS `index.json`, and GitHub source resolution with SSRF protection, SHA-256 verification, and risk auditing |
| `apps/server` | Target-agnostic control plane (`TargetRuntimeRegistry`, `RunManager`, `QueueManager`, `RecoveryOrchestrator`, pluggable `DeviceModule` instantiated and mounted only when `PILOT_MODE !== "headless"`, REST/SSE/WS, Session + Token auth, PWA hosting) |
| `apps/web` | Responsive desktop + mobile PWA console (dark/light themes, bilingual `en-US` / `zh-CN` UI with on-demand locale splitting, `⌘K` command palette, upgraded CodeMirror editor with SDK autocomplete/lint/Quick Fix & live snippet eval, capability-driven headless/full UI) |
| `apps/cli` | Operations CLI (`doctor`, `assets:verify`, `auth:reset-password`, `devices:scan`, `run` [`--device` (alias `--target`) / `--headless`], `logs`, `status`) |

## Target-Agnostic Execution & Cross-Modal Recovery

- **Unified Target Model (`ExecutionTargetRef`)**: Runs, queues, schedules, cooldown patrols, webhooks, and logs all address targets uniformly via `{ targetKind: "headless" | "device", targetId: string }` (with `"headless:default"` as the default headless pool).
- **Pluggable `DeviceModule` & `TargetRuntime`**: The control plane always registers `HeadlessTargetRuntime`. In `PILOT_MODE=full` (default), it instantiates and mounts `DeviceModule` and registers `DeviceTargetRuntime` (bridging `CapabilityGateway` to `packages/device-gateway`). In `PILOT_MODE=headless`, `DeviceModule` is never instantiated or started—device routes return `501`, and zero ADB/Scrcpy/OCR assets are required.
- **Headless Mode (`headless`)**: Runs inside the same L2 `--permission` subprocess without attaching a physical device (`ctx.run.targetKind === "headless"`, `ctx.run.targetId === "headless:default"`). Authoring with `defineHeadlessScript` removes `ctx.device`, `ctx.screen`, and `ctx.waitForHuman` at compile time, while runtime calls fail immediately with `UNSUPPORTED_IN_HEADLESS`.
- **Cross-Modal Recovery (`RecoveryOrchestrator`)**: When a headless schedule or run returns `status: "blocked"` (e.g., an expired cookie or login challenge), `RecoveryOrchestrator` can automatically dispatch a configured physical-device recovery script (up to 3 attempts when the device runtime is active) and retry the headless step once credentials are refreshed.

## Security Boundaries

1. **L2 Subprocess Script Sandbox**: Scripts execute in isolated Node.js child processes with `--permission` read-only restrictions, hard `SIGKILL` timeouts, and per-call capability & rate-limit enforcement via `CapabilityGateway` against `manifest.json`.
2. **Credential Isolation & Log Redaction**: Multi-account secrets managed in the Env Center require explicit `env.read` (high risk), `env.status`, and `env.write` (high risk, for controlled credential write-back via `ctx.env.set` / `ctx.env.setCurrent`) permissions, all strictly gated by `manifest.accountEnv` / `manifest.allowedEnv` allowlists. Any credential value read or written through `ctx.env` is automatically redacted (`***`) from script logs and metadata, and dry-run writes stay isolated in memory.
3. **Outbound Network Guard**: Both `ctx.http` (requiring `http.outbound` permission, with optional `CookieJar` sessions and retries) and remote marketplace fetches enforce DNS pinning, private/loopback/link-local/Fake-IP (`198.18.0.0/15`) CIDR blocking, and response size caps by default. In trusted local proxy TUN environments, public domains resolving to `198.18.0.0/15` can be allowed at runtime via **Settings → Runtime & Data → Script Gateway → Allow Proxy Fake-IP (198.18.0.0/15)** (off by default; literal `198.18.x.x` IPs and private/loopback/metadata addresses remain blocked).
4. **SSH Remote Command Guard**: `ctx.ssh.exec` requires the high-risk `ssh.exec` permission and targets a preconfigured SSH profile by name (never an inline host or key). Execution happens on the server side via `ssh2` (not inside the L2 sandbox): the host is resolved and pinned to a validated IP, link-local and cloud-metadata addresses (e.g. `169.254.0.0/16`, AWS `fd00:ec2::254`) are blocked, optional SHA-256 host-key pinning detects MITM, stdout/stderr are independently capped, and commands are aborted on timeout. Profiles support per-script allowlists; every command, target, exit code, and duration is written to the append-only audit log with secrets redacted. `dryRun` skips the real connection.
5. **Control Plane Auth & CSRF**: Browser sessions use `HttpOnly; SameSite=Lax` cookies with `Origin === Host` same-origin checks on state-changing requests; programmatic access uses dedicated `Bearer` tokens, and login endpoints enforce per-IP brute-force rate limiting.
6. **Append-Only Audit Trail & Safe Artifact Serving**: Security-relevant mutations and sensitive reads (console, API tokens, MCP, webhooks) write to an append-only `audit_logs` table with automatic secret scrubbing, no delete/update endpoints, and CSV formula-injection neutralization. Run artifacts are isolated per run directory with an inline MIME allowlist and `Content-Security-Policy: sandbox` (unsafe types like HTML/SVG are forced to `application/octet-stream` downloads).
