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
   ▼  L2SubprocessDriver (child_process.fork + Node 24 --permission)
[worker.ts] ──IPC──► [CapabilityGateway] ──► [DeviceHandle / Store / Notify]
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

3. **Capability Gateway (`CapabilityGateway`)**:
   - Enforces `manifest.permissions` on every RPC call (`device.shell` requires `device.shell`; `http.outbound` mediates `ctx.http.fetch()` and blocks unmediated `globalThis.fetch`).
   - Enforces rate limits and `AbortSignal` checks.
   - Bridges to `DeviceHandle` (`FakeDeviceHandle` included for tests; real device bridge wired in server integration).

4. **L3 Placeholder (`L3ContainerDriver`)**:
   - Defines `IsolationDriver` + `L3ContainerConfig` for future gVisor / Kata / rootless OCI container isolation for untrusted public market scripts.

## Built-in Templates

- `hello-device`: Reads screen size and active package name.
- `ocr-find-and-tap`: Waits for OCR text and clicks its center.
- `scheduled-notify-check`: Periodically scans screen text, persists run count in KV, and dispatches notifications.
