import { describe, expect, it } from "vitest";
import { AuditRepository, SqliteDatabase, sanitizeAuditDetail } from "../src/index.js";

describe("@pilot/storage AuditRepository", () => {
  it("appends, queries with filters/pagination, computes stats, and prunes by age and count", () => {
    const db = new SqliteDatabase(":memory:");
    try {
      const repo = new AuditRepository(db);
      const now = 1_750_000_000_000;
      const dayMs = 24 * 60 * 60 * 1000;

      const e1 = repo.append({
        ts: now - 10 * dayMs,
        actorType: "admin",
        actorId: "admin",
        actorLabel: "admin",
        ip: "10.0.0.5",
        category: "auth",
        action: "auth.login",
        outcome: "success",
        summary: "Admin logged in",
      });
      const e2 = repo.append({
        ts: now - 2 * 60 * 60 * 1000,
        actorType: "anonymous",
        actorLabel: "admin",
        ip: "203.0.113.9",
        category: "auth",
        action: "auth.login",
        outcome: "failure",
        summary: "Invalid password attempt",
        detail: { reason: "invalid_credentials" },
      });
      const e3 = repo.append({
        ts: now - 60 * 60 * 1000,
        actorType: "token",
        actorId: "tok_abc",
        actorLabel: "ci-runner",
        ip: "127.0.0.1",
        category: "env",
        action: "env.reveal",
        resourceType: "env_var",
        resourceId: "env_1",
        resourceName: "API_COOKIE",
        outcome: "success",
        summary: "Revealed env var API_COOKIE",
      });
      const e4 = repo.append({
        ts: now - 10 * 60 * 1000,
        actorType: "mcp",
        actorId: "tok_abc",
        actorLabel: "MCP · ci-runner",
        category: "script",
        action: "script.save",
        resourceType: "script",
        resourceId: "demo.job",
        resourceName: "Demo Job",
        outcome: "denied",
        summary: "Blocked unsafe script save",
      });

      // Default descending order (ts DESC, id DESC)
      const all = repo.query({ limit: 2, offset: 0 });
      expect(all.total).toBe(4);
      expect(all.hasMore).toBe(true);
      expect(all.items.map((x) => x.id)).toEqual([e4.id, e3.id]);

      const page2 = repo.query({ limit: 2, offset: 2 });
      expect(page2.hasMore).toBe(false);
      expect(page2.items.map((x) => x.id)).toEqual([e2.id, e1.id]);

      // Filters
      expect(repo.query({ category: "auth" }).items.map((x) => x.id)).toEqual([e2.id, e1.id]);
      expect(repo.query({ actorType: "mcp" }).items.map((x) => x.id)).toEqual([e4.id]);
      expect(repo.query({ outcome: "failure" }).items.map((x) => x.id)).toEqual([e2.id]);
      expect(repo.query({ outcomes: ["failure", "denied"] }).items.map((x) => x.id)).toEqual([
        e4.id,
        e2.id,
      ]);
      expect(repo.query({ action: "env.reveal" }).items.map((x) => x.id)).toEqual([e3.id]);
      expect(repo.query({ resourceType: "script", resourceId: "demo.job" }).total).toBe(1);
      expect(repo.query({ q: "api_cookie" }).items.map((x) => x.id)).toEqual([e3.id]);
      expect(repo.query({ q: "203.0.113.9" }).items.map((x) => x.id)).toEqual([e2.id]);
      expect(repo.query({ sinceMs: now - dayMs }).items.map((x) => x.id)).toEqual([
        e4.id,
        e3.id,
        e2.id,
      ]);
      expect(repo.query({ untilMs: now - 5 * dayMs }).items.map((x) => x.id)).toEqual([e1.id]);

      // Stats
      expect(repo.getStats(now)).toEqual({
        total: 4,
        last24h: 3,
        failures24h: 2,
      });

      // Prune by age (removes e1 which is 10 days old)
      const deletedByAge = repo.prune({ keepDays: 7, now });
      expect(deletedByAge).toBe(1);
      expect(repo.query().items.map((x) => x.id)).toEqual([e4.id, e3.id, e2.id]);

      // Prune by maxEntries (keeps newest 2: e4 and e3)
      const deletedByCount = repo.prune({ maxEntries: 2, now });
      expect(deletedByCount).toBe(1);
      expect(repo.query().items.map((x) => x.id)).toEqual([e4.id, e3.id]);
    } finally {
      db.close();
    }
  });

  it("scrubs sensitive keys recursively while preserving safe metadata and bounding size", () => {
    const cleaned = sanitizeAuditDetail({
      tokenId: "tok_123",
      tokenName: "deploy-bot",
      secretRotated: true,
      changedFields: ["value", "remark"],
      password: "super-secret-password",
      apiKey: "sk-live-12345",
      nested: {
        cookie: "session=xyz",
        authorization: "Bearer raw-secret",
        safeField: "ok",
      },
      usage: {
        promptTokens: 1200,
        completionTokens: 450,
        totalTokens: 1650,
      },
      maxTokens: 2048,
      longText: "a".repeat(800),
    });

    expect(cleaned).toBeDefined();
    if (!cleaned) {
      throw new Error("expected sanitized detail");
    }
    expect(cleaned.tokenId).toBe("tok_123");
    expect(cleaned.tokenName).toBe("deploy-bot");
    expect(cleaned.secretRotated).toBe(true);
    expect(cleaned.changedFields).toEqual(["value", "remark"]);
    expect(cleaned.password).toBe("[REDACTED]");
    expect(cleaned.apiKey).toBe("[REDACTED]");
    const nested = cleaned.nested as Record<string, unknown>;
    expect(nested.cookie).toBe("[REDACTED]");
    expect(nested.authorization).toBe("[REDACTED]");
    expect(nested.safeField).toBe("ok");
    expect(cleaned.usage).toEqual({
      promptTokens: 1200,
      completionTokens: 450,
      totalTokens: 1650,
    });
    expect(cleaned.maxTokens).toBe(2048);
    expect((cleaned.longText as string).length).toBeLessThanOrEqual(512);

    // Oversized detail payload gets safely truncated instead of throwing or bloating SQLite
    const db = new SqliteDatabase(":memory:");
    try {
      const repo = new AuditRepository(db);
      const bigDetail: Record<string, unknown> = {};
      for (let i = 0; i < 40; i++) {
        bigDetail[`k${i}`] = "v".repeat(200);
      }
      const entry = repo.append({
        actorType: "system",
        actorLabel: "System",
        category: "system",
        action: "system.test",
        summary: "Large detail test",
        detail: bigDetail,
      });
      expect(entry.detail?._truncated).toBe(true);
    } finally {
      db.close();
    }
  });
});
