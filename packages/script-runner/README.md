# `@pilot/script-runner`

**English** | [简体中文](README.zh-CN.md)

Secure packaging, installation, capability gateway, and L2/L3 sandbox execution runtime for Pilotlight user scripts.

## Architecture

```
[Script ZIP]
   │
   ▼  zip.ts (node:zlib zero-dep parser: anti zip-slip, no symlinks, <=100 files, <=10MB)
[ScriptInstaller] ──► esbuild single ESM bundle + sha256 + version/rollback tracking
   │
   ▼  L2SubprocessDriver (child_process.fork + Node 24 --permission; device or headless mode)
[worker.ts (ctx.crypto)] ──IPC──► [CapabilityGateway] ──► [DeviceHandle / Env (redacted) / Http (CookieJar+SSRF) / Store / Notify]
```

## Design Decisions

1. **Zero-dependency ZIP parser (`node:zlib`)**:
   Instead of adding third-party zip libraries, `src/zip.ts` parses Central Directory and Local File Headers directly using Node's built-in `node:zlib` (`inflateRawSync` with `maxOutputLength`). This eliminates supply-chain dependencies and enforces strict security invariants:
   - Rejects `..`, backslashes, absolute paths, drive letters, and duplicate entries.
   - Rejects Unix symlink file attributes (`0o120000`) and host symlink traversal via `lstatSync`.
   - Enforces file count (`<= 100`) and uncompressed size (`<= 10 MiB`) caps against zip bombs.
   - Verifies CRC32 and inflated size.

2. **Node 24 `--permission` L2 Sandbox (`L2SubprocessDriver`)**:
   - Forks `dist/worker.js` with `--permission`, `--allow-fs-read=<worker>`, `--allow-fs-read=<scriptDir>`, and `--max-old-space-size=128`.
   - Denies filesystem writes, `child_process`, `worker_threads`, native addons, WASI, and inspector.
   - Resolves real paths (`fs.realpathSync`) before setting `--allow-fs-read` so symlinked system temp directories (e.g. macOS `/var` -> `/private/var`) work cleanly without widening permissions.
   - Strips host environment variables and terminates hung/aborted workers with hard `SIGKILL`.

3. **Capability Gateway (`CapabilityGateway`) & Headless Execution**:
   - Enforces `manifest.permissions` on every RPC call (`device.*`, `ocr.read`, `kv.rw`, `env.read`, `env.status`, `notify.send`, `http.outbound`); blocks unmediated `globalThis.fetch` and runs `ctx.crypto` locally in the worker without extra permissions.
   - Supports **Headless (no-device)** runs (`targetKind: "headless"`): omits `DeviceHandle` and throws `UNSUPPORTED_IN_HEADLESS` if a script invokes `ctx.device.*` or `ctx.screen.*`, while serving `ctx.http` (including `CookieJar` sessions, retries, DNS pinning & SSRF guard), `ctx.env` (with automatic log/meta secret redaction), `ctx.store`, and `ctx.notify`.
   - Enforces rate limits and `AbortSignal` checks.
   - Bridges device runs to `DeviceHandle` (`FakeDeviceHandle` included for tests; real device bridge wired in server integration).

4. **L3 Placeholder (`L3ContainerDriver`)**:
   - Defines `IsolationDriver` + `L3ContainerConfig` for future gVisor / Kata / rootless OCI container isolation for untrusted public market scripts.

## Built-in Templates

- `hello-device`: Reads device info, foreground app, and UI/OCR screen nodes.
- `ocr-find-and-tap`: Optionally launches an app, dismisses common popups, waits for OCR text, and taps its center.
- `feed-browse-loop`: Demonstrates randomized scroll distances, human-like dwells, abort-signal checks, and mid-loop popup dismissal.
- `device-vision-patrol`: Tries UI tree / OCR search first, falls back to `ctx.ai.locate` when a vision provider is configured, and saves a screenshot artifact.
- `device-form-human-handoff`: Locates an input field, enters text and submits with `pressKey`, branches with `ctx.screen.waitAny`, and pauses for live user takeover via `ctx.waitForHuman` on verification prompts.
- `headless-protocol-starter`: Protocol starter demonstrating `ctx.env.list` / `markStatus`, `ctx.crypto` signing, `ctx.http.createSession`, and optional recovery hints on credential expiry.
- `headless-health-monitor`: Background patrol probing HTTP availability, response keywords, and digest changes with KV alert deduplication.
- `headless-ai-feed-digest`: Fetches an RSS/Atom/JSON feed (or sample items), deduplicates via KV, summarizes with structured `ctx.ai.ask` JSON output (with graceful fallback), saves a Markdown artifact, and sends a brief.
- `headless-ssh-ops-approval`: Inspects a managed SSH host (or simulated metrics), requests async approval with dynamic form fields on threshold breach, and handles remediation in `onApproval`.
- `headless-multi-entry-suite`: Multi-file script suite exposing two independently scheduled entries (`dailySync` and `statusPatrol`) sharing `utils.ts`, structured step logging, and a common KV namespace.
