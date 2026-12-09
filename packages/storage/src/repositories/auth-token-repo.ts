import { createHash, randomBytes } from "node:crypto";
import type { SqliteDatabase } from "../db.js";

export type AuthRole = "admin" | "operator" | "viewer";

export interface AuthTokenRecord {
  tokenId: string;
  name: string;
  role: AuthRole;
  enabled: boolean;
  createdAt: number;
  lastUsedAt?: number;
}

interface RawRow {
  token_id: string;
  name: string;
  token_hash: string;
  role: string;
  enabled: number;
  created_at: number;
  last_used_at: number | null;
}

function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function mapRow(row: RawRow): AuthTokenRecord {
  return {
    tokenId: String(row.token_id),
    name: String(row.name),
    role: (row.role === "operator" || row.role === "viewer" ? row.role : "admin") as AuthRole,
    enabled: Number(row.enabled) !== 0,
    createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at ? Number(row.last_used_at) : undefined,
  };
}

export class AuthTokenRepository {
  constructor(private readonly db: SqliteDatabase) {}

  createToken(input: {
    tokenId?: string;
    name: string;
    role?: AuthRole;
    rawToken?: string;
  }): { record: AuthTokenRecord; token: string } {
    const tokenId = input.tokenId?.trim() || `tok-${randomBytes(4).toString("hex")}`;
    const rawToken = input.rawToken?.trim() || `plt_${randomBytes(24).toString("hex")}`;
    const tokenHash = hashToken(rawToken);
    const createdAt = Date.now();
    const role: AuthRole = input.role ?? "admin";

    this.db.raw
      .prepare(`
        INSERT INTO auth_tokens (token_id, name, token_hash, role, enabled, created_at)
        VALUES (?, ?, ?, ?, 1, ?)
      `)
      .run(tokenId, input.name.trim(), tokenHash, role, createdAt);

    return {
      token: rawToken,
      record: {
        tokenId,
        name: input.name.trim(),
        role,
        enabled: true,
        createdAt,
      },
    };
  }

  list(): AuthTokenRecord[] {
    const rows = this.db.raw
      .prepare("SELECT * FROM auth_tokens ORDER BY created_at DESC")
      .all() as unknown as RawRow[];
    return rows.map(mapRow);
  }

  hasAnyEnabled(): boolean {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) as cnt FROM auth_tokens WHERE enabled = 1")
      .get() as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0) > 0;
  }

  verify(rawToken: string): AuthTokenRecord | undefined {
    const hash = hashToken(rawToken.trim());
    const row = this.db.raw
      .prepare("SELECT * FROM auth_tokens WHERE token_hash = ? AND enabled = 1 LIMIT 1")
      .get(hash) as RawRow | undefined;
    if (!row) {
      return undefined;
    }
    const now = Date.now();
    this.db.raw
      .prepare("UPDATE auth_tokens SET last_used_at = ? WHERE token_id = ?")
      .run(now, row.token_id);
    return { ...mapRow(row), lastUsedAt: now };
  }

  setEnabled(tokenId: string, enabled: boolean): boolean {
    const res = this.db.raw
      .prepare("UPDATE auth_tokens SET enabled = ? WHERE token_id = ?")
      .run(enabled ? 1 : 0, tokenId);
    return Number(res.changes) > 0;
  }

  delete(tokenId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM auth_tokens WHERE token_id = ?").run(tokenId);
    return Number(res.changes) > 0;
  }
}
