# Architecture & Security Design

**English** | [简体中文](architecture.zh-CN.md)

## High-Level Architecture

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

## Monorepo Modules

| Package / App | Responsibility |
| --- | --- |
| `packages/contracts` | Zero-dependency shared domain types (devices, runs, screens, config, logs, notifications) |
| `packages/storage` | Unified persistence layer built on Node 24's built-in `node:sqlite` (WAL + `IMMEDIATE` transactions) |
| `packages/u2-client` | `u2.jar` JSON-RPC 2.0 client and Android UI selector / XPath engine |
| `packages/device-gateway` | `CompositePlatformAdapter` dual-platform concurrency (Android ADB/Scrcpy/u2 + iOS Swipt + OCR abstraction + asset SHA-256 verification) |
| `packages/core` | `AutomationSession`, `ScreenReader`, `HumanLike`, `QueueScheduler`, `NotificationService` |
| `packages/script-sdk` | User script SDK (`defineScript` and generated `SDK_DTS` type definitions) |
| `packages/script-runner` | Safe archive extraction, `esbuild` bundling, multi-version rollback, `L2SubprocessDriver`, and `CapabilityGateway` |
| `packages/script-market` | Local folder, remote HTTPS `index.json`, and GitHub source resolution with SSRF protection, SHA-256 verification, and risk auditing |
| `apps/server` | Control plane (WS live casting, SSE decision/log streams, REST CRUD, Session + Token dual auth, static PWA hosting) |
| `apps/web` | Responsive desktop + mobile PWA console (dark/light themes, `⌘K` command palette) |
| `apps/cli` | Operations CLI (`doctor`, `assets:verify`, `auth:reset-password`, `devices:scan`, `run`, `status`) |

## Security Boundaries

1. **L2 Subprocess Script Sandbox**: Scripts execute in isolated Node.js child processes with `--permission` read-only restrictions, hard `SIGKILL` timeouts, and per-call capability & rate-limit enforcement via `CapabilityGateway` against `manifest.json`.
2. **Outbound Network Guard**: Both `ctx.http.fetch` (requiring `http.outbound` permission) and remote marketplace fetches enforce DNS pinning, private/loopback/link-local CIDR blocking, and response size caps by default. Public domains resolving to `198.18.0.0/15` (proxy TUN Fake-IP space) are permitted by default and can be strictly blocked via `PILOT_BLOCK_PROXY_FAKE_IP=1`.
3. **Control Plane Auth & CSRF**: Browser sessions use `HttpOnly; SameSite=Lax` cookies with `Origin === Host` same-origin checks on state-changing requests; programmatic access uses dedicated `Bearer` tokens, and login endpoints enforce per-IP brute-force rate limiting.
