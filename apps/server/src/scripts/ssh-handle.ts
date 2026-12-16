import { MAX_SSH_TIMEOUT_MS, MIN_SSH_TIMEOUT_MS } from "@pilot/contracts";
import {
  executeSshCommand,
  PermissionDeniedError,
  type RunMode,
  SshError,
  type SshExecGatewayInput,
  type SshHandle,
} from "@pilot/script-runner";
import type { SshExecResult } from "@pilot/script-sdk";
import type { AuditRepository, SshProfileRepository } from "@pilot/storage";

export interface ServerSshHandleOptions {
  sshProfileRepo: SshProfileRepository;
  auditRepo?: AuditRepository;
  runMode: RunMode;
  runId: string;
  /** 单次命令超时上限（通常受脚本 timeoutMs 约束）。 */
  maxTimeoutMs?: number;
}

export class ServerSshHandle implements SshHandle {
  private readonly sshProfileRepo: SshProfileRepository;
  private readonly auditRepo?: AuditRepository;
  private readonly runMode: RunMode;
  private readonly runId: string;
  private readonly maxTimeoutMs: number;

  constructor(options: ServerSshHandleOptions) {
    this.sshProfileRepo = options.sshProfileRepo;
    this.auditRepo = options.auditRepo;
    this.runMode = options.runMode;
    this.runId = options.runId;
    this.maxTimeoutMs =
      typeof options.maxTimeoutMs === "number" && Number.isFinite(options.maxTimeoutMs)
        ? Math.max(
            MIN_SSH_TIMEOUT_MS,
            Math.min(MAX_SSH_TIMEOUT_MS, Math.floor(options.maxTimeoutMs)),
          )
        : MAX_SSH_TIMEOUT_MS;
  }

  async exec(input: SshExecGatewayInput): Promise<SshExecResult> {
    const profileName = input.target.trim();
    const profile = this.sshProfileRepo.getByName(profileName);
    if (!profile) {
      throw new SshError(
        "SSH_PROFILE_NOT_FOUND",
        `SSH profile '${profileName}' not found. Target must match an existing SSH profile name in Settings → SSH Hosts.`,
      );
    }

    // 提前注册凭据脱敏词，避免任何后续错误消息或审计记录泄露密码/私钥/口令
    input.registerSecret(profile.secret);
    if (profile.passphrase) {
      input.registerSecret(profile.passphrase);
    }

    const redactedCommand = input.redactText(input.command);
    const actorLabel = input.scriptId ? `Script · ${input.scriptId}` : "Snippet Eval";

    if (!profile.enabled) {
      this.appendAudit({
        actorLabel,
        profileId: profile.profileId,
        profileName: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        scriptId: input.scriptId,
        command: redactedCommand,
        cwd: input.options?.cwd,
        outcome: "failure",
        summary: `SSH exec blocked: profile '${profile.name}' is disabled`,
        errorCode: "SSH_PROFILE_DISABLED",
      });
      throw new SshError("SSH_PROFILE_DISABLED", `SSH profile '${profile.name}' is disabled`);
    }

    if (profile.accessMode === "allowlist") {
      if (!input.scriptId || !profile.allowedScripts.includes(input.scriptId)) {
        this.appendAudit({
          actorLabel,
          profileId: profile.profileId,
          profileName: profile.name,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          scriptId: input.scriptId,
          command: redactedCommand,
          cwd: input.options?.cwd,
          outcome: "failure",
          summary: `SSH exec denied: script '${input.scriptId ?? "<anonymous>"}' is not in allowlist of '${profile.name}'`,
          errorCode: "PERMISSION_DENIED",
        });
        throw new PermissionDeniedError(
          "ssh.exec",
          `ssh.exec (script '${input.scriptId ?? "<anonymous>"}' is not allowed to access SSH profile '${profile.name}')`,
        );
      }
    }

    if (this.runMode === "dryRun") {
      this.appendAudit({
        actorLabel,
        profileId: profile.profileId,
        profileName: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        scriptId: input.scriptId,
        command: redactedCommand,
        cwd: input.options?.cwd,
        outcome: "success",
        summary: `SSH dry-run on '${profile.name}' (${profile.username}@${profile.host}:${profile.port})`,
        dryRun: true,
        exitCode: 0,
        durationMs: 0,
      });
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 0,
        truncated: false,
        dryRun: true,
      };
    }

    const requestedTimeoutMs =
      typeof input.options?.timeoutMs === "number" && Number.isFinite(input.options.timeoutMs)
        ? Math.floor(input.options.timeoutMs)
        : profile.defaultTimeoutMs;
    const effectiveTimeoutMs = Math.max(
      MIN_SSH_TIMEOUT_MS,
      Math.min(this.maxTimeoutMs, requestedTimeoutMs),
    );

    const startedAt = Date.now();
    try {
      const res = await executeSshCommand(
        {
          host: profile.host,
          port: profile.port,
          username: profile.username,
          authType: profile.authType,
          secret: profile.secret,
          passphrase: profile.passphrase,
          hostKeyFingerprint: profile.hostKeyFingerprint,
        },
        input.command,
        {
          cwd: input.options?.cwd,
          env: input.options?.env,
          timeoutMs: effectiveTimeoutMs,
          maxOutputBytes: input.options?.maxOutputBytes,
          signal: input.signal,
          onHostKeyVerified: !profile.hostKeyFingerprint
            ? (fingerprint) => {
                const pinned = this.sshProfileRepo.pinHostKeyFingerprintIfEmpty(
                  profile.profileId,
                  fingerprint,
                );
                if (pinned) {
                  this.auditRepo?.append({
                    actorType: "system",
                    actorLabel,
                    category: "ssh",
                    action: "ssh.profile_tofu_pin",
                    resourceType: "ssh_profile",
                    resourceId: profile.profileId,
                    resourceName: profile.name,
                    outcome: "success",
                    summary: `Auto-pinned host key fingerprint (TOFU) for SSH profile "${profile.name}"`,
                    detail: {
                      runId: this.runId,
                      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
                      host: profile.host,
                      port: profile.port,
                      fingerprint,
                    },
                  });
                }
              }
            : undefined,
        },
      );
      this.appendAudit({
        actorLabel,
        profileId: profile.profileId,
        profileName: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        scriptId: input.scriptId,
        command: redactedCommand,
        cwd: input.options?.cwd,
        outcome: res.exitCode === 0 ? "success" : "failure",
        summary: `SSH exec on '${profile.name}' exited with ${res.exitCode} (${res.durationMs}ms)`,
        exitCode: res.exitCode ?? undefined,
        durationMs: res.durationMs,
        truncated: res.truncated,
      });
      return res;
    } catch (err) {
      const errorCode =
        typeof (err as { code?: unknown } | null)?.code === "string"
          ? ((err as { code: string }).code ?? "SSH_EXEC_ERROR")
          : "SSH_EXEC_ERROR";
      const message = input.redactText(err instanceof Error ? err.message : String(err));
      this.appendAudit({
        actorLabel,
        profileId: profile.profileId,
        profileName: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        scriptId: input.scriptId,
        command: redactedCommand,
        cwd: input.options?.cwd,
        outcome: "failure",
        summary: `SSH exec on '${profile.name}' failed (${errorCode}): ${message}`,
        durationMs: Math.max(0, Date.now() - startedAt),
        errorCode,
      });
      throw err;
    }
  }

  private appendAudit(entry: {
    actorLabel: string;
    profileId: string;
    profileName: string;
    host: string;
    port: number;
    username: string;
    scriptId?: string;
    command: string;
    cwd?: string;
    outcome: "success" | "failure";
    summary: string;
    dryRun?: boolean;
    exitCode?: number;
    durationMs?: number;
    truncated?: boolean;
    errorCode?: string;
  }): void {
    this.auditRepo?.append({
      actorType: "system",
      actorLabel: entry.actorLabel,
      category: "ssh",
      action: "ssh.exec",
      resourceType: "ssh_profile",
      resourceId: entry.profileId,
      resourceName: entry.profileName,
      outcome: entry.outcome,
      summary: entry.summary,
      detail: {
        runId: this.runId,
        ...(entry.scriptId ? { scriptId: entry.scriptId } : {}),
        host: entry.host,
        port: entry.port,
        username: entry.username,
        command: entry.command,
        ...(entry.cwd ? { cwd: entry.cwd } : {}),
        ...(entry.dryRun ? { dryRun: true } : {}),
        ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
        ...(entry.truncated !== undefined ? { truncated: entry.truncated } : {}),
        ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
      },
    });
  }
}
