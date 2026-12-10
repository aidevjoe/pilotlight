# Script Market Security Architecture

**English** | [简体中文](SECURITY.zh-CN.md)

This document defines the threat model, permission audit gate (Tampermonkey-style SHA-256 + explicit capability grant), and sandbox isolation (`L2` / future `L3`) for `@pilot/script-market` and `@pilot/script-runner`.

## 1. Threat Model

Community scripts execute in an environment that holds connected mobile devices, local KV stores, and host credentials. Key threat vectors:

| Threat | Mitigation |
| --- | --- |
| **Package tampering / corruption** | Mandatory `sha256` digest check on download (`verify.ts`) + HTTPS transport for remote sources. |
| **Zip-slip / symlink attack** | Strict Central Directory parser (`zip.ts`): rejects `..`, absolute paths, backslashes, symlinks, encrypted entries, and path escapes via `realpathSync`/`lstatSync`. |
| **Zip bomb / DoS** | Hard limits on entry count (`<= 100`), declared & actual inflated byte count (`<= 10 MiB` via `zlib.inflateRawSync({ maxOutputLength })`), and CRC32 checks. |
| **Host FS / credential theft** | L2 Node `--permission` restricts `--allow-fs-read` solely to `worker.js` and the script's own install directory; host env vars are stripped; fs writes are disabled. |
| **Arbitrary command execution** | `--permission` blocks `node:child_process`, `node:worker_threads`, native addons, and WASI; `ctx.device.shell()` requires explicit `device.shell` permission in `manifest.json`. |
| **Privilege escalation / abuse** | `CapabilityGateway` validates every IPC method against `manifest.permissions`, enforces `AbortSignal`, and applies per-second & total call rate limits. |
| **CPU / Memory exhaustion** | `--max-old-space-size=128` caps V8 heap; hard `SIGKILL` terminates scripts on timeout or `AbortSignal`. |
| **High-risk permissions** | Packages requesting sensitive capabilities (`device.shell`, `http.outbound`) are flagged as `high` risk and blocked unless the user explicitly grants them (`confirmUnsafe: true`). |

## 2. L2 / L3 Sandbox Architecture

- **L2 (`L2SubprocessDriver`, default for all user & market scripts)**:
  Runs bundled ESM scripts in an isolated Node 24 subprocess with `--permission`, read-only scoped FS, stripped environment, 128 MB heap cap, `globalThis.fetch` disabled in favor of gateway-mediated `ctx.http.fetch()`, `SIGKILL` timeout/abort enforcement, and IPC-mediated `CapabilityGateway`.
- **L3 (`L3ContainerDriver`, public multi-tenant isolation target)**:
  Executes untrusted third-party scripts inside rootless OCI containers backed by **gVisor** or **Kata Containers** with `--network=none` (or egress allowlist proxy), read-only rootfs, seccomp profile, and cgroup CPU/memory limits.

## 3. Tampermonkey-Style Integrity & Permission Audit Gate

1. **SHA-256 Digest Check**: `MarketClient.install()` fetches the package bytes and always verifies `sha256` against the index entry (`SHA256_MISMATCH` fails unconditionally).
2. **Capability Classification**: `auditPermissions()` separates standard automation permissions (`device.read`, `device.input`, `ocr.read`, `kv.rw`, `notify.send`) from sensitive permissions (`device.shell`, `http.outbound`).
3. **Explicit User Confirmation**: Low-risk packages install directly after integrity check; packages requesting sensitive permissions require explicit confirmation (`confirmUnsafe: true`) before installation.
