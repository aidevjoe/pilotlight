import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { SqliteDatabase } from "../db.js";

const scryptAsync = promisify(scrypt);
const DEFAULT_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 天滑动过期
const SCRYPT_KEY_LEN = 64;
const DUMMY_SALT = "00000000000000000000000000000000";

interface RawAdminRow {
  username: string;
  password_hash: string;
  salt: string;
  created_at: number;
  updated_at: number;
}

interface RawSessionRow {
  session_id_hash: string;
  username: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
}

export interface AdminUserSummary {
  username: string;
  createdAt: number;
  updatedAt: number;
}

export interface VerifiedSession {
  username: string;
  expiresAt: number;
}

function hashSessionId(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function derivePasswordHash(password: string, saltHex: string): string {
  return scryptSync(password, saltHex, SCRYPT_KEY_LEN).toString("hex");
}

async function derivePasswordHashAsync(password: string, saltHex: string): Promise<Buffer> {
  return (await scryptAsync(password, saltHex, SCRYPT_KEY_LEN)) as Buffer;
}

function validateCredentials(
  username: string,
  password: string,
): {
  username: string;
  password: string;
} {
  const cleanUser = username.trim();
  if (cleanUser.length < 2 || cleanUser.length > 32) {
    throw new Error("Username must be between 2 and 32 characters");
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanUser)) {
    throw new Error("Username may only contain letters, digits, dots, underscores, and hyphens");
  }
  if (password.length < 8 || password.length > 128) {
    throw new Error("Password must be between 8 and 128 characters");
  }
  return { username: cleanUser, password };
}

/**
 * 轻量级单管理员账号与 Session 会话仓库（基于 Node 原生 crypto.scrypt + timingSafeEqual）。
 */
export class AdminAuthRepository {
  constructor(private readonly db: SqliteDatabase) {}

  hasAdmin(): boolean {
    const row = this.db.raw.prepare("SELECT COUNT(*) as cnt FROM admin_users").get() as
      | { cnt: number }
      | undefined;
    return Number(row?.cnt ?? 0) > 0;
  }

  getAdmin(): AdminUserSummary | undefined {
    const row = this.db.raw
      .prepare("SELECT username, created_at, updated_at FROM admin_users LIMIT 1")
      .get() as { username: string; created_at: number; updated_at: number } | undefined;
    if (!row) return undefined;
    return {
      username: String(row.username),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  createAdmin(username: string, password: string): AdminUserSummary {
    const clean = validateCredentials(username, password);
    const salt = randomBytes(16).toString("hex");
    const passwordHash = derivePasswordHash(clean.password, salt);
    const now = Date.now();
    return this.db.withTransaction(() => {
      if (this.hasAdmin()) {
        throw new Error("Admin account is already initialized");
      }
      this.db.raw
        .prepare(`
          INSERT INTO admin_users (username, password_hash, salt, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `)
        .run(clean.username, passwordHash, salt, now, now);
      return { username: clean.username, createdAt: now, updatedAt: now };
    }, "IMMEDIATE");
  }

  verifyPassword(username: string, password: string): boolean {
    const cleanUser = username.trim();
    if (!cleanUser || !password) return false;
    const row = this.db.raw
      .prepare("SELECT * FROM admin_users WHERE username = ? LIMIT 1")
      .get(cleanUser) as RawAdminRow | undefined;
    if (!row) return false;
    const expectedBuf = Buffer.from(row.password_hash, "hex");
    const actualBuf = Buffer.from(derivePasswordHash(password, row.salt), "hex");
    if (expectedBuf.byteLength !== actualBuf.byteLength) return false;
    return timingSafeEqual(expectedBuf, actualBuf);
  }

  /** 异步密码校验：不阻塞事件循环，并在用户名不存在时执行等耗时虚拟哈希防侧信道枚举。 */
  async verifyPasswordAsync(username: string, password: string): Promise<boolean> {
    const cleanUser = username.trim();
    if (!cleanUser || !password) return false;
    const row = this.db.raw
      .prepare("SELECT * FROM admin_users WHERE username = ? LIMIT 1")
      .get(cleanUser) as RawAdminRow | undefined;
    if (!row) {
      await derivePasswordHashAsync(password, DUMMY_SALT);
      return false;
    }
    const expectedBuf = Buffer.from(row.password_hash, "hex");
    const actualBuf = await derivePasswordHashAsync(password, row.salt);
    if (expectedBuf.byteLength !== actualBuf.byteLength) return false;
    return timingSafeEqual(expectedBuf, actualBuf);
  }

  changePassword(username: string, newPassword: string): void {
    const clean = validateCredentials(username, newPassword);
    const salt = randomBytes(16).toString("hex");
    const passwordHash = derivePasswordHash(clean.password, salt);
    const now = Date.now();
    this.db.withTransaction(() => {
      const res = this.db.raw
        .prepare(
          "UPDATE admin_users SET password_hash = ?, salt = ?, updated_at = ? WHERE username = ?",
        )
        .run(passwordHash, salt, now, clean.username);
      if (Number(res.changes) === 0) {
        throw new Error(`Admin account not found: ${clean.username}`);
      }
      // 改密后立即吊销所有旧会话
      this.db.raw.prepare("DELETE FROM auth_sessions").run();
    });
  }

  /** 供 CLI 或环境变量恢复/重置管理员密码。 */
  resetPassword(newPassword: string, preferredUsername?: string): AdminUserSummary {
    const existing = this.getAdmin();
    const targetUser = preferredUsername?.trim() || existing?.username || "admin";
    const clean = validateCredentials(targetUser, newPassword);
    const salt = randomBytes(16).toString("hex");
    const passwordHash = derivePasswordHash(clean.password, salt);
    const now = Date.now();
    this.db.withTransaction(() => {
      this.db.raw.prepare("DELETE FROM admin_users").run();
      this.db.raw
        .prepare(`
          INSERT INTO admin_users (username, password_hash, salt, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `)
        .run(clean.username, passwordHash, salt, existing?.createdAt ?? now, now);
      this.db.raw.prepare("DELETE FROM auth_sessions").run();
    });
    return { username: clean.username, createdAt: existing?.createdAt ?? now, updatedAt: now };
  }

  createSession(
    username: string,
    opts?: { ttlMs?: number; ip?: string; userAgent?: string },
  ): { sessionId: string; expiresAt: number } {
    this.pruneExpiredSessions();
    const sessionId = randomBytes(32).toString("hex");
    const sessionHash = hashSessionId(sessionId);
    const now = Date.now();
    const ttlMs = Math.max(60_000, opts?.ttlMs ?? DEFAULT_SESSION_TTL_MS);
    const expiresAt = now + ttlMs;
    this.db.raw
      .prepare(`
        INSERT INTO auth_sessions (session_id_hash, username, created_at, expires_at, last_seen_at, user_agent, ip)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        sessionHash,
        username,
        now,
        expiresAt,
        now,
        (opts?.userAgent ?? "").slice(0, 200),
        (opts?.ip ?? "").slice(0, 80),
      );
    return { sessionId, expiresAt };
  }

  verifySession(rawSessionId: string): VerifiedSession | undefined {
    const clean = rawSessionId.trim();
    if (!clean) return undefined;
    const hash = hashSessionId(clean);
    const row = this.db.raw
      .prepare("SELECT * FROM auth_sessions WHERE session_id_hash = ? LIMIT 1")
      .get(hash) as RawSessionRow | undefined;
    if (!row) return undefined;
    const now = Date.now();
    if (Number(row.expires_at) <= now) {
      this.db.raw.prepare("DELETE FROM auth_sessions WHERE session_id_hash = ?").run(hash);
      return undefined;
    }
    // 滑动续期（距上次活跃超过 1 小时才写盘，避免每次 API 请求写 SQLite）
    if (now - Number(row.last_seen_at) > 3_600_000) {
      const nextExpires = now + DEFAULT_SESSION_TTL_MS;
      this.db.raw
        .prepare(
          "UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE session_id_hash = ?",
        )
        .run(now, nextExpires, hash);
      return { username: String(row.username), expiresAt: nextExpires };
    }
    return { username: String(row.username), expiresAt: Number(row.expires_at) };
  }

  deleteSession(rawSessionId: string): void {
    const clean = rawSessionId.trim();
    if (!clean) return;
    this.db.raw
      .prepare("DELETE FROM auth_sessions WHERE session_id_hash = ?")
      .run(hashSessionId(clean));
  }

  deleteAllSessions(): void {
    this.db.raw.prepare("DELETE FROM auth_sessions").run();
  }

  pruneExpiredSessions(nowMs = Date.now()): number {
    const res = this.db.raw.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(nowMs);
    return Number(res.changes ?? 0);
  }
}
