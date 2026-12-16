import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import net from "node:net";
import {
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_TIMEOUT_MS,
  MAX_SSH_TIMEOUT_MS,
  MIN_SSH_TIMEOUT_MS,
  type SshAuthType,
  type SshProfileTestResult,
} from "@pilot/contracts";
import type { SshExecOptions, SshExecResult } from "@pilot/script-sdk";
import { Client, type ConnectConfig } from "ssh2";
import { BlockedAddressError, isLinkLocalOrMetadataIp } from "./net-guard.js";

export const DEFAULT_SSH_MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_SSH_OUTPUT_BYTES = 512 * 1024;
const DEFAULT_SSH_READY_TIMEOUT_MS = 15_000;
const DEFAULT_SSH_KEEPALIVE_INTERVAL_MS = 15_000;
const DEFAULT_SSH_KEEPALIVE_COUNT_MAX = 4;

const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class SshError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SshError";
    this.code = code;
  }
}

export interface SshConnectionConfig {
  host: string;
  port?: number;
  username: string;
  authType: SshAuthType;
  secret: string;
  passphrase?: string;
  hostKeyFingerprint?: string;
}

export interface SshExecRuntimeOptions extends SshExecOptions {
  signal?: AbortSignal;
  /** 握手并认证成功后回调远端主机 SHA-256 指纹（用于 TOFU 首次信任自动固定）。 */
  onHostKeyVerified?: (fingerprint: string) => void;
}

/**
 * POSIX 单引号安全转义：`'` -> `'\''`。
 */
export function escapePosixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * 计算 OpenSSH 标准格式的 SHA-256 主机密钥指纹（`SHA256:<unpadded-base64>`）。
 */
export function computeHostKeySha256(key: Buffer): string {
  const digest = createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

export function normalizeHostKeyFingerprint(fingerprint: string): string {
  const trimmed = fingerprint.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("SHA256:")) {
    return `SHA256:${trimmed.slice("SHA256:".length).trim().replace(/=+$/, "")}`;
  }
  return trimmed.replace(/=+$/, "");
}

/**
 * 组合可选工作目录与环境变量前缀，生成在远端非交互 Shell 中执行的命令字符串。
 */
export function buildRemoteCommand(
  command: string,
  options?: Pick<SshExecOptions, "cwd" | "env">,
): string {
  const cleanCommand = String(command ?? "").trim();
  if (!cleanCommand) {
    throw new SshError("INVALID_SSH_COMMAND", "SSH command must be a non-empty string");
  }
  if (cleanCommand.includes("\0")) {
    throw new SshError("INVALID_SSH_COMMAND", "SSH command must not contain null bytes");
  }

  const prefixes: string[] = [];

  if (options?.env) {
    for (const [key, rawVal] of Object.entries(options.env)) {
      if (!VALID_ENV_KEY_RE.test(key)) {
        throw new SshError(
          "INVALID_SSH_ENV",
          `Invalid SSH env variable name '${key}': must match ^[A-Za-z_][A-Za-z0-9_]*$`,
        );
      }
      const val = String(rawVal ?? "");
      if (val.includes("\0")) {
        throw new SshError(
          "INVALID_SSH_ENV",
          `SSH env variable '${key}' value must not contain null bytes`,
        );
      }
      prefixes.push(`export ${key}=${escapePosixSingleQuote(val)}`);
    }
  }

  if (options?.cwd !== undefined) {
    const cwd = String(options.cwd);
    if (!cwd.trim()) {
      throw new SshError("INVALID_SSH_CWD", "SSH cwd must not be empty when provided");
    }
    if (/[\0\r\n]/.test(cwd)) {
      throw new SshError(
        "INVALID_SSH_CWD",
        "SSH cwd must not contain null bytes or newline characters",
      );
    }
    prefixes.push(`cd ${escapePosixSingleQuote(cwd)}`);
  }

  if (prefixes.length === 0) {
    return cleanCommand;
  }
  return `${prefixes.join(" && ")} && ${cleanCommand}`;
}

/**
 * 校验 SSH 目标主机地址：允许公网 VPS 与局域网/NAS 宿主机，但始终阻止链路本地与云元数据地址。
 */
export async function resolveAndAssertSshHost(rawHost: string): Promise<string> {
  const host = String(rawHost ?? "")
    .trim()
    .replace(/^\[|\]$/g, "");
  if (!host || /[\s\0\r\n]/.test(host)) {
    throw new SshError("INVALID_SSH_HOST", "SSH host is invalid");
  }

  if (net.isIP(host) !== 0) {
    if (isLinkLocalOrMetadataIp(host)) {
      throw new BlockedAddressError(`Blocked link-local or metadata address for SSH: ${host}`);
    }
    return host;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new SshError(
      "SSH_CONNECT_FAILED",
      `Failed to resolve SSH host '${host}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (records.length === 0) {
    throw new SshError("SSH_CONNECT_FAILED", `Failed to resolve SSH host '${host}'`);
  }

  for (const record of records) {
    if (isLinkLocalOrMetadataIp(record.address)) {
      throw new BlockedAddressError(
        `Blocked link-local or metadata address for SSH: ${host} -> ${record.address}`,
      );
    }
  }

  return records[0]?.address ?? host;
}

function clampTimeoutMs(raw: unknown, fallback = DEFAULT_SSH_TIMEOUT_MS): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_SSH_TIMEOUT_MS, Math.min(MAX_SSH_TIMEOUT_MS, Math.floor(n)));
}

function clampMaxOutputBytes(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SSH_MAX_OUTPUT_BYTES;
  return Math.max(1024, Math.min(MAX_SSH_OUTPUT_BYTES, Math.floor(n)));
}

function classifySshClientError(err: Error & { level?: string; code?: string }): SshError {
  if (err instanceof SshError) return err;
  if (err.level === "client-authentication" || /authentication/i.test(err.message)) {
    return new SshError("SSH_AUTH_FAILED", err.message);
  }
  if (err.code === "ETIMEDOUT" || /timed out/i.test(err.message)) {
    return new SshError("TIMEOUT", err.message);
  }
  return new SshError("SSH_CONNECT_FAILED", err.message);
}

class BoundedBufferCollector {
  private readonly chunks: Buffer[] = [];
  private totalBytes = 0;
  truncated = false;

  constructor(private readonly maxBytes: number) {}

  append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    if (this.totalBytes >= this.maxBytes) {
      this.truncated = true;
      return;
    }
    const remaining = this.maxBytes - this.totalBytes;
    if (chunk.length > remaining) {
      this.chunks.push(chunk.subarray(0, remaining));
      this.totalBytes += remaining;
      this.truncated = true;
    } else {
      this.chunks.push(chunk);
      this.totalBytes += chunk.length;
    }
  }

  toUtf8(): string {
    if (this.chunks.length === 0) return "";
    return Buffer.concat(this.chunks, this.totalBytes).toString("utf8");
  }
}

function buildConnectConfig(
  config: SshConnectionConfig,
  resolvedIp: string,
  timeoutMs: number,
  onHostKey: (fingerprint: string) => boolean,
): ConnectConfig {
  const port =
    typeof config.port === "number" && Number.isFinite(config.port)
      ? Math.max(1, Math.min(65_535, Math.floor(config.port)))
      : DEFAULT_SSH_PORT;

  const base: ConnectConfig = {
    host: resolvedIp,
    port,
    username: config.username,
    readyTimeout: Math.min(DEFAULT_SSH_READY_TIMEOUT_MS, timeoutMs),
    keepaliveInterval: DEFAULT_SSH_KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: DEFAULT_SSH_KEEPALIVE_COUNT_MAX,
    hostVerifier: (key: Buffer) => {
      const fingerprint = computeHostKeySha256(key);
      return onHostKey(fingerprint);
    },
  };

  if (config.authType === "password") {
    base.password = config.secret;
  } else {
    base.privateKey = config.secret;
    if (config.passphrase) {
      base.passphrase = config.passphrase;
    }
  }

  return base;
}

/**
 * 在远端主机上执行单条非交互式 SSH 命令。
 */
export async function executeSshCommand(
  config: SshConnectionConfig,
  command: string,
  options: SshExecRuntimeOptions = {},
): Promise<SshExecResult> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    throw new SshError("ABORTED", "SSH command aborted before start");
  }

  const remoteCommand = buildRemoteCommand(command, options);
  const timeoutMs = clampTimeoutMs(options.timeoutMs);
  const maxOutputBytes = clampMaxOutputBytes(options.maxOutputBytes);
  const resolvedIp = await resolveAndAssertSshHost(config.host);
  const expectedFingerprint = normalizeHostKeyFingerprint(config.hostKeyFingerprint ?? "");

  return await new Promise<SshExecResult>((resolve, reject) => {
    const client = new Client();
    const stdoutCollector = new BoundedBufferCollector(maxOutputBytes);
    const stderrCollector = new BoundedBufferCollector(maxOutputBytes);
    let settled = false;
    let observedFingerprint: string | undefined;
    let hostKeyMismatchError: SshError | undefined;
    let timer: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      try {
        client.end();
      } catch {
        // ignore close errors
      }
      try {
        client.destroy();
      } catch {
        // ignore destroy errors
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(hostKeyMismatchError ?? classifySshClientError(err));
    };

    const succeed = (exitCode: number | null, signalName?: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        ...(signalName ? { signal: signalName } : {}),
        stdout: stdoutCollector.toUtf8(),
        stderr: stderrCollector.toUtf8(),
        truncated: stdoutCollector.truncated || stderrCollector.truncated,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    };

    const onAbort = () => {
      fail(new SshError("ABORTED", "SSH command execution aborted"));
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      fail(new SshError("TIMEOUT", `SSH command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    client.on("error", (err) => {
      fail(err);
    });

    client.on("close", () => {
      if (!settled) {
        fail(new SshError("SSH_CONNECT_FAILED", "SSH connection closed unexpectedly"));
      }
    });

    client.on("ready", () => {
      if (observedFingerprint && options.onHostKeyVerified) {
        try {
          options.onHostKeyVerified(observedFingerprint);
        } catch {
          // ignore TOFU callback errors so command execution is not disrupted
        }
      }
      client.exec(remoteCommand, (execErr, stream) => {
        if (execErr) {
          fail(execErr);
          return;
        }
        stream.on("data", (chunk: Buffer) => {
          stdoutCollector.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.stderr.on("data", (chunk: Buffer) => {
          stderrCollector.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on("error", (streamErr: Error) => {
          fail(streamErr);
        });
        stream.on("close", (code: number | null | undefined, signalName?: string) => {
          succeed(typeof code === "number" ? code : null, signalName || undefined);
        });
      });
    });

    const connectConfig = buildConnectConfig(config, resolvedIp, timeoutMs, (observed) => {
      observedFingerprint = observed;
      if (!expectedFingerprint) {
        return true;
      }
      if (normalizeHostKeyFingerprint(observed) === expectedFingerprint) {
        return true;
      }
      hostKeyMismatchError = new SshError(
        "SSH_HOST_KEY_MISMATCH",
        `SSH host key fingerprint mismatch (expected ${expectedFingerprint}, got ${observed})`,
      );
      return false;
    });

    try {
      client.connect(connectConfig);
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * 测试 SSH 主机连通性并提取服务器 SHA-256 主机密钥指纹。
 */
export async function testSshConnection(
  config: SshConnectionConfig,
  options: { timeoutMs?: number; trustFingerprint?: boolean; signal?: AbortSignal } = {},
): Promise<SshProfileTestResult> {
  const startedAt = Date.now();
  const timeoutMs = clampTimeoutMs(options.timeoutMs, DEFAULT_SSH_READY_TIMEOUT_MS);
  const expectedFingerprint = options.trustFingerprint
    ? ""
    : normalizeHostKeyFingerprint(config.hostKeyFingerprint ?? "");

  let resolvedIp: string;
  try {
    resolvedIp = await resolveAndAssertSshHost(config.host);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? "SSH_CONNECT_FAILED";
    return {
      ok: false,
      durationMs: Math.max(0, Date.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
      errorCode: code,
    };
  }

  return await new Promise<SshProfileTestResult>((resolve) => {
    const client = new Client();
    let settled = false;
    let observedFingerprint: string | undefined;
    let mismatchErr: SshError | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: SshProfileTestResult) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      try {
        client.end();
      } catch {
        // ignore
      }
      try {
        client.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const onAbort = () => {
      finish({
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}),
        error: "SSH connectivity test aborted",
        errorCode: "ABORTED",
      });
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      finish({
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}),
        error: `SSH connection timed out after ${timeoutMs}ms`,
        errorCode: "TIMEOUT",
      });
    }, timeoutMs);

    client.on("error", (err) => {
      const classified = mismatchErr ?? classifySshClientError(err);
      finish({
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}),
        error: classified.message,
        errorCode: classified.code,
      });
    });

    client.on("ready", () => {
      finish({
        ok: true,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}),
        ...(options.trustFingerprint && observedFingerprint ? { fingerprintTrusted: true } : {}),
      });
    });

    const connectConfig = buildConnectConfig(config, resolvedIp, timeoutMs, (observed) => {
      observedFingerprint = observed;
      if (!expectedFingerprint) {
        return true;
      }
      if (normalizeHostKeyFingerprint(observed) === expectedFingerprint) {
        return true;
      }
      mismatchErr = new SshError(
        "SSH_HOST_KEY_MISMATCH",
        `SSH host key fingerprint mismatch (expected ${expectedFingerprint}, got ${observed})`,
      );
      return false;
    });

    try {
      client.connect(connectConfig);
    } catch (err) {
      const classified = classifySshClientError(
        err instanceof Error ? err : new Error(String(err)),
      );
      finish({
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}),
        error: classified.message,
        errorCode: classified.code,
      });
    }
  });
}
