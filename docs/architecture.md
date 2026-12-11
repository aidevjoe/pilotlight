# Architecture & Security Design

**English** | [简体中文](architecture.zh-CN.md)

## High-Level Architecture

```mermaid
flowchart LR
  Web["Web / PWA Console (apps/web)"] <-->|"REST / SSE / WS"| Server["Control Plane (apps/server)"]
  CLI["CLI (apps/cli)"] --> Server
  Server --> Core["Core Engine & Cron/Recovery Scheduler (packages/core)"]
  Server --> Storage["SQLite WAL + Env Center (packages/storage)"]
  Server --> Market["Script Market (packages/script-market)"]
  Core --> Runner["L2 Subprocess Sandbox (packages/script-runner)"]
  Runner -->|"Device RPC (CapabilityGateway)"| Gateway["Device Gateway (packages/device-gateway)"]
  Runner -->|"Headless & Sandbox Capabilities"| SandboxCaps["HTTP (CookieJar/SSRF) · Env (Redacted) · Crypto · KV · Notify"]
  Gateway --> Android["Android (ADB + Scrcpy + u2.jar + PP-OCRv6 tiny)"]
  Gateway --> iOS["iOS (Swipt gRPC-Web + Native OCR)"]
```

## Monorepo Modules

| Package / App | Responsibility |
| --- | --- |
| `packages/contracts` | Zero-dependency shared domain types (devices, headless runs, window/interval/cron schedules, recovery, env vars, logs, notifications) |
| `packages/storage` | Unified persistence layer built on Node 24's built-in `node:sqlite` (WAL + `IMMEDIATE` transactions), including multi-account `env_vars` credentials |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 client and Android UI selector / XPath engine |
| `packages/device-gateway` | `CompositePlatformAdapter` dual-platform concurrency (Android ADB/Scrcpy/u2 + iOS Swipt + OCR abstraction + asset SHA-256 verification) |
| `packages/core` | `AutomationSession`, `ScreenReader`, `HumanLike`, `QueueScheduler` (window/interval/cron + cross-modal recovery), `NotificationService` |
| `packages/script-sdk` | User script SDK (`defineScript`, `ctx.device`, `ctx.screen`, `ctx.http`, `ctx.env`, `ctx.crypto`, and generated `SDK_DTS` type definitions) |
| `packages/script-runner` | Safe archive extraction, `esbuild` bundling, multi-version rollback, `L2SubprocessDriver` (device & headless modes), and `CapabilityGateway` |
| `packages/script-market` | Local folder, remote HTTPS `index.json`, and GitHub source resolution with SSRF protection, SHA-256 verification, and risk auditing |
| `apps/server` | Control plane (WS live casting, SSE decision/log streams, REST CRUD, headless/device runs & cross-modal recovery, Session + Token dual auth, static PWA hosting) |
| `apps/web` | Responsive desktop + mobile PWA console (dark/light themes, `⌘K` command palette, upgraded CodeMirror editor with SDK autocomplete/lint/Quick Fix & live snippet eval) |
| `apps/cli` | Operations CLI (`doctor`, `assets:verify`, `auth:reset-password`, `devices:scan`, `run` [device / `--headless`], `logs`, `status`) |

## Execution Modes & Cross-Modal Recovery

- **Device Mode (`android` / `ios`)**: Bridges `CapabilityGateway` to `DeviceGateway` for UI hierarchy, offline OCR, template/icon vision matching, and human-like input.
- **Headless Mode (`headless`)**: Runs inside the same L2 `--permission` subprocess without attaching a physical device (`ctx.run.targetType === "headless"`). Scripts use `ctx.http`, `ctx.env`, `ctx.crypto`, `ctx.store`, and `ctx.notify`; calling `ctx.device.*` or `ctx.screen.*` fails immediately with `UNSUPPORTED_IN_HEADLESS`.
- **Cross-Modal Recovery**: When a headless schedule or run returns `status: "blocked"` (e.g., an expired cookie or login challenge), the control plane can automatically dispatch a configured physical-device recovery script (up to 3 attempts) and retry the headless step once credentials are refreshed.

## Security Boundaries

1. **L2 Subprocess Script Sandbox**: Scripts execute in isolated Node.js child processes with `--permission` read-only restrictions, hard `SIGKILL` timeouts, and per-call capability & rate-limit enforcement via `CapabilityGateway` against `manifest.json`.
2. **Credential Isolation & Log Redaction**: Multi-account secrets managed in the Env Center require explicit `env.read` (high risk) and `env.status` permissions. Any credential value read through `ctx.env` is automatically redacted (`***`) from script logs and metadata.
3. **Outbound Network Guard**: Both `ctx.http` (requiring `http.outbound` permission, with optional `CookieJar` sessions and retries) and remote marketplace fetches enforce DNS pinning, private/loopback/link-local/Fake-IP (`198.18.0.0/15`) CIDR blocking, and response size caps by default. In trusted local proxy TUN environments, public domains resolving to `198.18.0.0/15` can be allowed by setting `PILOT_BLOCK_PROXY_FAKE_IP=false`.
4. **Control Plane Auth & CSRF**: Browser sessions use `HttpOnly; SameSite=Lax` cookies with `Origin === Host` same-origin checks on state-changing requests; programmatic access uses dedicated `Bearer` tokens, and login endpoints enforce per-IP brute-force rate limiting.
