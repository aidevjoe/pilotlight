import { randomUUID } from "node:crypto";
import {
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_TIMEOUT_MS,
  MAX_SSH_TIMEOUT_MS,
  MIN_SSH_TIMEOUT_MS,
  SSH_ACCESS_MODES,
  SSH_AUTH_TYPES,
  type SshAccessMode,
  type SshAuthType,
  type SshProfileRecord,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

interface SshProfileRow {
  profile_id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: string;
  secret: string;
  passphrase: string;
  host_key_fingerprint: string;
  default_timeout_ms: number;
  access_mode: string;
  allowed_scripts_json: string;
  enabled: number;
  remark: string;
  last_test_at: number | null;
  last_test_ok: number | null;
  last_test_error: string | null;
  created_at: number;
  updated_at: number;
}

const VALID_AUTH_TYPES = new Set<string>(SSH_AUTH_TYPES);
const VALID_ACCESS_MODES = new Set<string>(SSH_ACCESS_MODES);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeAllowedScripts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean.slice(0, 128));
    if (out.length >= 200) break;
  }
  return out;
}

function mapRow(row: SshProfileRow): SshProfileRecord {
  const authType: SshAuthType = VALID_AUTH_TYPES.has(row.auth_type)
    ? (row.auth_type as SshAuthType)
    : "privateKey";
  const accessMode: SshAccessMode = VALID_ACCESS_MODES.has(row.access_mode)
    ? (row.access_mode as SshAccessMode)
    : "all";
  const allowedScripts = normalizeAllowedScripts(
    parseJson<unknown[]>(row.allowed_scripts_json, []),
  );
  return {
    profileId: String(row.profile_id),
    name: String(row.name),
    host: String(row.host),
    port: clampInt(row.port, 1, 65_535, DEFAULT_SSH_PORT),
    username: String(row.username),
    authType,
    secret: String(row.secret ?? ""),
    passphrase: String(row.passphrase ?? ""),
    hostKeyFingerprint: String(row.host_key_fingerprint ?? ""),
    defaultTimeoutMs: clampInt(
      row.default_timeout_ms,
      MIN_SSH_TIMEOUT_MS,
      MAX_SSH_TIMEOUT_MS,
      DEFAULT_SSH_TIMEOUT_MS,
    ),
    accessMode,
    allowedScripts,
    enabled: Number(row.enabled) !== 0,
    remark: String(row.remark ?? ""),
    ...(row.last_test_at !== null && row.last_test_at !== undefined
      ? { lastTestAt: Number(row.last_test_at) }
      : {}),
    ...(row.last_test_ok !== null && row.last_test_ok !== undefined
      ? { lastTestOk: Number(row.last_test_ok) !== 0 }
      : {}),
    ...(row.last_test_error ? { lastTestError: String(row.last_test_error) } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface SshProfileUpsertInput {
  profileId?: string;
  name: string;
  host: string;
  port?: number;
  username: string;
  authType?: SshAuthType;
  secret?: string;
  passphrase?: string;
  hostKeyFingerprint?: string;
  defaultTimeoutMs?: number;
  accessMode?: SshAccessMode;
  allowedScripts?: string[];
  enabled?: boolean;
  remark?: string;
}

export class SshProfileRepository {
  constructor(private readonly db: SqliteDatabase) {}

  list(options?: { enabledOnly?: boolean }): SshProfileRecord[] {
    const where = options?.enabledOnly ? "WHERE enabled = 1" : "";
    const rows = this.db.queryAll<SshProfileRow>(
      `SELECT * FROM ssh_profiles ${where} ORDER BY name ASC, created_at ASC`,
    );
    return rows.map(mapRow);
  }

  getById(profileId: string): SshProfileRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM ssh_profiles WHERE profile_id = ?")
      .get(profileId) as SshProfileRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  getByName(name: string): SshProfileRecord | undefined {
    const trimmed = name.trim();
    if (!trimmed) return undefined;
    const row = this.db.raw.prepare("SELECT * FROM ssh_profiles WHERE name = ?").get(trimmed) as
      | SshProfileRow
      | undefined;
    return row ? mapRow(row) : undefined;
  }

  upsert(input: SshProfileUpsertInput): SshProfileRecord {
    const now = Date.now();
    const profileId =
      input.profileId?.trim() || `ssh_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const existing = this.getById(profileId);
    const name = input.name.trim();
    const host = input.host.trim();
    const port = clampInt(input.port ?? existing?.port, 1, 65_535, DEFAULT_SSH_PORT);
    const username = input.username.trim();
    const authType: SshAuthType =
      input.authType && VALID_AUTH_TYPES.has(input.authType)
        ? input.authType
        : (existing?.authType ?? "privateKey");
    const secret = input.secret !== undefined ? input.secret : (existing?.secret ?? "");
    const passphrase =
      input.passphrase !== undefined ? input.passphrase : (existing?.passphrase ?? "");
    const hostKeyFingerprint =
      input.hostKeyFingerprint !== undefined
        ? input.hostKeyFingerprint.trim()
        : (existing?.hostKeyFingerprint ?? "");
    const defaultTimeoutMs = clampInt(
      input.defaultTimeoutMs ?? existing?.defaultTimeoutMs,
      MIN_SSH_TIMEOUT_MS,
      MAX_SSH_TIMEOUT_MS,
      DEFAULT_SSH_TIMEOUT_MS,
    );
    const accessMode: SshAccessMode =
      input.accessMode && VALID_ACCESS_MODES.has(input.accessMode)
        ? input.accessMode
        : (existing?.accessMode ?? "all");
    const allowedScripts =
      input.allowedScripts !== undefined
        ? normalizeAllowedScripts(input.allowedScripts)
        : (existing?.allowedScripts ?? []);
    const enabled =
      input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
    const remark = input.remark !== undefined ? input.remark.trim() : (existing?.remark ?? "");

    const connectionChanged =
      existing !== undefined &&
      (existing.host !== host ||
        existing.port !== port ||
        existing.username !== username ||
        existing.authType !== authType ||
        existing.secret !== secret ||
        existing.passphrase !== passphrase ||
        existing.hostKeyFingerprint !== hostKeyFingerprint);

    const lastTestAt = connectionChanged ? null : (existing?.lastTestAt ?? null);
    const lastTestOk = connectionChanged
      ? null
      : existing?.lastTestOk !== undefined
        ? existing.lastTestOk
          ? 1
          : 0
        : null;
    const lastTestError = connectionChanged ? null : (existing?.lastTestError ?? null);
    const createdAt = existing?.createdAt ?? now;

    this.db.raw
      .prepare(`
        INSERT INTO ssh_profiles (
          profile_id, name, host, port, username, auth_type, secret, passphrase,
          host_key_fingerprint, default_timeout_ms, access_mode, allowed_scripts_json,
          enabled, remark, last_test_at, last_test_ok, last_test_error, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(profile_id) DO UPDATE SET
          name = excluded.name,
          host = excluded.host,
          port = excluded.port,
          username = excluded.username,
          auth_type = excluded.auth_type,
          secret = excluded.secret,
          passphrase = excluded.passphrase,
          host_key_fingerprint = excluded.host_key_fingerprint,
          default_timeout_ms = excluded.default_timeout_ms,
          access_mode = excluded.access_mode,
          allowed_scripts_json = excluded.allowed_scripts_json,
          enabled = excluded.enabled,
          remark = excluded.remark,
          last_test_at = excluded.last_test_at,
          last_test_ok = excluded.last_test_ok,
          last_test_error = excluded.last_test_error,
          updated_at = excluded.updated_at
      `)
      .run(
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
        JSON.stringify(allowedScripts),
        enabled ? 1 : 0,
        remark,
        lastTestAt,
        lastTestOk,
        lastTestError,
        createdAt,
        now,
      );

    return this.getById(profileId) as SshProfileRecord;
  }

  updateTestStatus(
    profileId: string,
    status: { ok: boolean; error?: string; hostKeyFingerprint?: string },
  ): SshProfileRecord | undefined {
    const existing = this.getById(profileId);
    if (!existing) return undefined;
    const now = Date.now();
    const nextFingerprint =
      status.hostKeyFingerprint !== undefined
        ? status.hostKeyFingerprint.trim()
        : existing.hostKeyFingerprint;
    this.db.raw
      .prepare(`
        UPDATE ssh_profiles
        SET host_key_fingerprint = ?,
            last_test_at = ?,
            last_test_ok = ?,
            last_test_error = ?,
            updated_at = ?
        WHERE profile_id = ?
      `)
      .run(
        nextFingerprint,
        now,
        status.ok ? 1 : 0,
        status.ok ? null : (status.error ?? "Test failed").slice(0, 500),
        now,
        profileId,
      );
    return this.getById(profileId);
  }

  pinHostKeyFingerprintIfEmpty(profileId: string, fingerprint: string): boolean {
    const clean = fingerprint.trim();
    if (!clean) return false;
    const now = Date.now();
    const res = this.db.raw
      .prepare(`
        UPDATE ssh_profiles
        SET host_key_fingerprint = ?, updated_at = ?
        WHERE profile_id = ?
          AND (host_key_fingerprint IS NULL OR TRIM(host_key_fingerprint) = '')
      `)
      .run(clean, now, profileId);
    return Number(res.changes ?? 0) > 0;
  }

  removeScriptFromAllowlists(scriptId: string): number {
    const clean = scriptId.trim();
    if (!clean) return 0;
    const all = this.list();
    let updated = 0;
    const now = Date.now();
    const stmt = this.db.raw.prepare(
      "UPDATE ssh_profiles SET allowed_scripts_json = ?, updated_at = ? WHERE profile_id = ?",
    );
    this.db.withTransaction(() => {
      for (const profile of all) {
        if (!profile.allowedScripts.includes(clean)) continue;
        const next = profile.allowedScripts.filter((id) => id !== clean);
        stmt.run(JSON.stringify(next), now, profile.profileId);
        updated += 1;
      }
    });
    return updated;
  }

  delete(profileId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM ssh_profiles WHERE profile_id = ?").run(profileId);
    return Number(res.changes ?? 0) > 0;
  }
}
