import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_TIMEOUT_MS,
  MAX_SSH_TIMEOUT_MS,
  MIN_SSH_TIMEOUT_MS,
  SSH_ACCESS_MODES,
  SSH_AUTH_TYPES,
  type SshAccessMode,
  type SshAuthType,
  toSshProfilePublicView,
  ValidationError,
} from "@pilot/contracts";
import { normalizeHostKeyFingerprint, testSshConnection } from "@pilot/script-runner";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  sendJson,
} from "../http-utils.js";
import { Router } from "../router.js";

const VALID_AUTH_TYPES = new Set<string>(SSH_AUTH_TYPES);
const VALID_ACCESS_MODES = new Set<string>(SSH_ACCESS_MODES);
const MAX_SSH_SECRET_CHARS = 32 * 1024;

function parseIntInRange(
  raw: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new ValidationError(`Field ${field} must be an integer between ${min} and ${max}`);
  }
  return num;
}

function parseAuthType(raw: unknown, fallback: SshAuthType = "privateKey"): SshAuthType {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" || !VALID_AUTH_TYPES.has(raw)) {
    throw new ValidationError(`Field authType must be one of ${SSH_AUTH_TYPES.join(" | ")}`);
  }
  return raw as SshAuthType;
}

function parseAccessMode(raw: unknown, fallback: SshAccessMode = "all"): SshAccessMode {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" || !VALID_ACCESS_MODES.has(raw)) {
    throw new ValidationError(`Field accessMode must be one of ${SSH_ACCESS_MODES.join(" | ")}`);
  }
  return raw as SshAccessMode;
}

function assertValidHost(raw: unknown): string {
  const host = assertStringField(raw, "host", 255).trim();
  if (/[\s\0\r\n/\\@]/.test(host)) {
    throw new ValidationError("Field host must be a valid hostname or IP address");
  }
  return host;
}

function assertValidProfileName(raw: unknown): string {
  const name = assertStringField(raw, "name", 64).trim();
  if (/[\0\r\n]/.test(name)) {
    throw new ValidationError("Field name contains invalid control characters");
  }
  return name;
}

function parseHostKeyFingerprint(raw: unknown): string | undefined {
  const val = assertOptionalStringField(raw, "hostKeyFingerprint", 128)?.trim();
  if (!val) return undefined;
  return normalizeHostKeyFingerprint(val);
}

const sshRouter = new Router()
  .get("/api/ssh/profiles", ({ res, ctx }) => {
    const items = ctx.sshProfileRepo.list().map(toSshProfilePublicView);
    sendJson(res, 200, { items });
  })
  .get("/api/ssh/profiles/:id/reveal", ({ req, res, ctx, params }) => {
    const profileId = (params.id ?? "").trim();
    if (!profileId) {
      throw new ValidationError("SSH profile ID cannot be empty");
    }
    const existing = ctx.sshProfileRepo.getById(profileId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `SSH profile '${profileId}' not found` });
      return;
    }
    recordAudit(ctx, req, {
      category: "ssh",
      action: "ssh.profile_reveal",
      resourceType: "ssh_profile",
      resourceId: existing.profileId,
      resourceName: existing.name,
      summary: `Revealed credentials of SSH profile "${existing.name}"`,
    });
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 200, {
      profileId: existing.profileId,
      secret: existing.secret,
      passphrase: existing.passphrase,
    });
  })
  .post("/api/ssh/profiles", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const profileId =
      assertOptionalStringField(body.profileId, "profileId", 128)?.trim() ||
      `ssh-${randomUUID().slice(0, 8)}`;
    const name = assertValidProfileName(body.name);
    const host = assertValidHost(body.host);
    const port = parseIntInRange(body.port, "port", 1, 65535, DEFAULT_SSH_PORT);
    const username = assertStringField(body.username, "username", 128).trim();
    const authType = parseAuthType(body.authType, "privateKey");
    const secret = assertStringField(body.secret, "secret", MAX_SSH_SECRET_CHARS);
    const passphrase =
      assertOptionalStringField(body.passphrase, "passphrase", 1024)?.trim() || undefined;
    const hostKeyFingerprint = parseHostKeyFingerprint(body.hostKeyFingerprint);
    const defaultTimeoutMs = parseIntInRange(
      body.defaultTimeoutMs,
      "defaultTimeoutMs",
      MIN_SSH_TIMEOUT_MS,
      MAX_SSH_TIMEOUT_MS,
      DEFAULT_SSH_TIMEOUT_MS,
    );
    const accessMode = parseAccessMode(body.accessMode, "all");
    const allowedScripts =
      assertOptionalStringArray(body.allowedScripts, "allowedScripts", 200) ?? [];
    const remark = assertOptionalStringField(body.remark, "remark", 500)?.trim() || undefined;
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

    const conflictByName = ctx.sshProfileRepo.getByName(name);
    if (conflictByName && conflictByName.profileId !== profileId) {
      sendJson(res, 409, {
        error: "DUPLICATE_NAME",
        message: `An SSH profile named '${name}' already exists`,
      });
      return;
    }

    const existing = ctx.sshProfileRepo.getById(profileId);
    const saved = ctx.sshProfileRepo.upsert({
      profileId,
      name,
      host,
      port,
      username,
      authType,
      secret,
      passphrase: authType === "privateKey" ? passphrase : undefined,
      hostKeyFingerprint,
      defaultTimeoutMs,
      accessMode,
      allowedScripts,
      remark,
      enabled,
    });

    recordAudit(ctx, req, {
      category: "ssh",
      action: "ssh.profile_save",
      resourceType: "ssh_profile",
      resourceId: saved.profileId,
      resourceName: saved.name,
      summary: `${existing ? "Updated" : "Created"} SSH profile "${saved.name}" (${saved.username}@${saved.host}:${saved.port})`,
      detail: {
        isNew: !existing,
        host: saved.host,
        port: saved.port,
        username: saved.username,
        authType: saved.authType,
        accessMode: saved.accessMode,
        allowedScriptsCount: saved.allowedScripts.length,
        hasHostKeyFingerprint: Boolean(saved.hostKeyFingerprint),
        enabled: saved.enabled,
      },
    });

    sendJson(res, existing ? 200 : 201, {
      item: toSshProfilePublicView(saved),
    });
  })
  .put("/api/ssh/profiles/:id", async ({ req, res, ctx, params }) => {
    const profileId = (params.id ?? "").trim();
    if (!profileId) {
      throw new ValidationError("SSH profile ID cannot be empty");
    }
    const existing = ctx.sshProfileRepo.getById(profileId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `SSH profile '${profileId}' not found` });
      return;
    }

    const body = await readJsonBody<Record<string, unknown>>(req);
    const name = body.name !== undefined ? assertValidProfileName(body.name) : existing.name;
    const conflictByName = ctx.sshProfileRepo.getByName(name);
    if (conflictByName && conflictByName.profileId !== profileId) {
      sendJson(res, 409, {
        error: "DUPLICATE_NAME",
        message: `An SSH profile named '${name}' already exists`,
      });
      return;
    }

    const host = body.host !== undefined ? assertValidHost(body.host) : existing.host;
    const port = parseIntInRange(body.port, "port", 1, 65535, existing.port);
    const username =
      body.username !== undefined
        ? assertStringField(body.username, "username", 128).trim()
        : existing.username;
    const authType = parseAuthType(body.authType, existing.authType);
    const incomingSecret = assertOptionalStringField(body.secret, "secret", MAX_SSH_SECRET_CHARS);
    const secret =
      incomingSecret !== undefined && incomingSecret.length > 0 ? incomingSecret : existing.secret;

    const clearPassphrase =
      assertOptionalBooleanField(body.clearPassphrase, "clearPassphrase") === true;
    const incomingPassphrase = assertOptionalStringField(body.passphrase, "passphrase", 1024);
    const passphrase =
      authType !== "privateKey" || clearPassphrase
        ? ""
        : incomingPassphrase !== undefined && incomingPassphrase.length > 0
          ? incomingPassphrase
          : existing.passphrase;

    const clearHostKeyFingerprint =
      assertOptionalBooleanField(body.clearHostKeyFingerprint, "clearHostKeyFingerprint") === true;
    const hostKeyFingerprint = clearHostKeyFingerprint
      ? ""
      : body.hostKeyFingerprint !== undefined
        ? (parseHostKeyFingerprint(body.hostKeyFingerprint) ?? "")
        : existing.hostKeyFingerprint;

    const defaultTimeoutMs = parseIntInRange(
      body.defaultTimeoutMs,
      "defaultTimeoutMs",
      MIN_SSH_TIMEOUT_MS,
      MAX_SSH_TIMEOUT_MS,
      existing.defaultTimeoutMs,
    );
    const accessMode = parseAccessMode(body.accessMode, existing.accessMode);
    const allowedScripts =
      body.allowedScripts !== undefined
        ? (assertOptionalStringArray(body.allowedScripts, "allowedScripts", 200) ?? [])
        : existing.allowedScripts;
    const remark =
      body.remark !== undefined
        ? (assertOptionalStringField(body.remark, "remark", 500)?.trim() ?? "")
        : existing.remark;
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? existing.enabled;

    const saved = ctx.sshProfileRepo.upsert({
      profileId,
      name,
      host,
      port,
      username,
      authType,
      secret,
      passphrase,
      hostKeyFingerprint,
      defaultTimeoutMs,
      accessMode,
      allowedScripts,
      remark,
      enabled,
    });

    recordAudit(ctx, req, {
      category: "ssh",
      action: "ssh.profile_save",
      resourceType: "ssh_profile",
      resourceId: saved.profileId,
      resourceName: saved.name,
      summary: `Updated SSH profile "${saved.name}" (${saved.username}@${saved.host}:${saved.port})`,
      detail: {
        isNew: false,
        host: saved.host,
        port: saved.port,
        username: saved.username,
        authType: saved.authType,
        accessMode: saved.accessMode,
        allowedScriptsCount: saved.allowedScripts.length,
        hasHostKeyFingerprint: Boolean(saved.hostKeyFingerprint),
        enabled: saved.enabled,
      },
    });

    sendJson(res, 200, {
      item: toSshProfilePublicView(saved),
    });
  })
  .delete("/api/ssh/profiles/:id", ({ req, res, ctx, params }) => {
    const profileId = (params.id ?? "").trim();
    if (!profileId) {
      throw new ValidationError("SSH profile ID cannot be empty");
    }
    const existing = ctx.sshProfileRepo.getById(profileId);
    const deleted = ctx.sshProfileRepo.delete(profileId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "ssh",
        action: "ssh.profile_delete",
        resourceType: "ssh_profile",
        resourceId: profileId,
        resourceName: existing?.name ?? profileId,
        summary: `Deleted SSH profile "${existing?.name ?? profileId}"`,
        detail: existing
          ? { host: existing.host, port: existing.port, username: existing.username }
          : undefined,
      });
    }
    sendJson(res, 200, { deleted, profileId });
  })
  .post("/api/ssh/profiles/test", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const profileId = assertOptionalStringField(body.profileId, "profileId", 128)?.trim();
    const existing = profileId ? ctx.sshProfileRepo.getById(profileId) : undefined;

    const host = assertValidHost(body.host !== undefined ? body.host : existing?.host);
    const port = parseIntInRange(body.port, "port", 1, 65535, existing?.port ?? DEFAULT_SSH_PORT);
    const username = assertStringField(
      body.username !== undefined ? body.username : existing?.username,
      "username",
      128,
    ).trim();
    const authType = parseAuthType(body.authType, existing?.authType ?? "privateKey");

    const incomingSecret = assertOptionalStringField(body.secret, "secret", MAX_SSH_SECRET_CHARS);
    const secret =
      incomingSecret !== undefined && incomingSecret.length > 0
        ? incomingSecret
        : (existing?.secret ?? "");
    if (!secret.trim()) {
      throw new ValidationError("Field secret must be a non-empty string");
    }

    const clearPassphrase =
      assertOptionalBooleanField(body.clearPassphrase, "clearPassphrase") === true;
    const incomingPassphrase = assertOptionalStringField(body.passphrase, "passphrase", 1024);
    const passphrase =
      authType !== "privateKey" || clearPassphrase
        ? ""
        : incomingPassphrase !== undefined && incomingPassphrase.length > 0
          ? incomingPassphrase
          : (existing?.passphrase ?? "");

    const hostKeyFingerprint =
      body.hostKeyFingerprint !== undefined
        ? (parseHostKeyFingerprint(body.hostKeyFingerprint) ?? "")
        : (existing?.hostKeyFingerprint ?? "");
    const defaultTimeoutMs = parseIntInRange(
      body.defaultTimeoutMs,
      "defaultTimeoutMs",
      MIN_SSH_TIMEOUT_MS,
      MAX_SSH_TIMEOUT_MS,
      existing?.defaultTimeoutMs ?? DEFAULT_SSH_TIMEOUT_MS,
    );

    const result = await testSshConnection(
      {
        host,
        port,
        username,
        authType,
        secret,
        passphrase,
        hostKeyFingerprint,
      },
      {
        timeoutMs: Math.min(15_000, defaultTimeoutMs),
        trustFingerprint: false,
      },
    );

    const targetLabel = existing?.name ?? `${username}@${host}:${port}`;
    recordAudit(ctx, req, {
      category: "ssh",
      action: "ssh.profile_test",
      resourceType: "ssh_profile",
      resourceId: existing?.profileId,
      resourceName: targetLabel,
      outcome: result.ok ? "success" : "failure",
      summary: `Tested SSH connection to "${targetLabel}" (${result.ok ? "ok" : "failed"}, ${result.durationMs}ms)`,
      detail: {
        host,
        port,
        username,
        authType,
        ok: result.ok,
        durationMs: result.durationMs,
        ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
    });

    sendJson(res, 200, { result });
  })
  .post("/api/ssh/profiles/:id/test", async ({ req, res, ctx, params }) => {
    const profileId = (params.id ?? "").trim();
    if (!profileId) {
      throw new ValidationError("SSH profile ID cannot be empty");
    }
    const existing = ctx.sshProfileRepo.getById(profileId);
    if (!existing) {
      sendJson(res, 404, { error: "NOT_FOUND", message: `SSH profile '${profileId}' not found` });
      return;
    }

    const body = await readJsonBody<{ trustFingerprint?: boolean }>(req).catch(
      (): { trustFingerprint?: boolean } => ({}),
    );
    const trustFingerprint = body.trustFingerprint === true;

    const result = await testSshConnection(
      {
        host: existing.host,
        port: existing.port,
        username: existing.username,
        authType: existing.authType,
        secret: existing.secret,
        passphrase: existing.passphrase,
        hostKeyFingerprint: existing.hostKeyFingerprint,
      },
      {
        timeoutMs: Math.min(15_000, existing.defaultTimeoutMs),
        trustFingerprint,
      },
    );

    ctx.sshProfileRepo.updateTestStatus(profileId, {
      ok: result.ok,
      error: result.error,
      ...(trustFingerprint && result.ok && result.fingerprint
        ? { hostKeyFingerprint: result.fingerprint }
        : {}),
    });

    const updated = ctx.sshProfileRepo.getById(profileId);
    recordAudit(ctx, req, {
      category: "ssh",
      action: "ssh.profile_test",
      resourceType: "ssh_profile",
      resourceId: profileId,
      resourceName: existing.name,
      outcome: result.ok ? "success" : "failure",
      summary: `Tested SSH profile "${existing.name}" (${result.ok ? "ok" : "failed"}, ${result.durationMs}ms)`,
      detail: {
        ok: result.ok,
        durationMs: result.durationMs,
        trustFingerprint,
        ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
    });

    sendJson(res, 200, {
      result,
      ...(updated ? { item: toSshProfilePublicView(updated) } : {}),
    });
  });

export function routeSshRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return sshRouter.handle(req, res, ctx, method, url);
}
