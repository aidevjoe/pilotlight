import { describe, expect, it } from "vitest";
import { KvRepository, SqliteDatabase } from "../src/index.js";

describe("@pilot/storage KvRepository inspector & TTL pruning", () => {
  it("lists entries with metadata and counts/prunes expired TTL wrappers", () => {
    const db = new SqliteDatabase(":memory:");
    try {
      const repo = new KvRepository(db);
      const now = 1_700_000_000_000;

      repo.set("script:demo", "plain", { page: 2 });
      repo.set("script:demo", "active_ttl", {
        __pilotTtl: 1,
        exp: now + 60_000,
        v: "alive",
      });
      repo.set("script:demo:env:acc1", "expired_ttl", {
        __pilotTtl: 1,
        exp: now - 1_000,
        v: "stale",
      });

      const sharedEntries = repo.listEntriesByNamespace("script:demo");
      expect(sharedEntries.map((e) => e.key)).toEqual(["active_ttl", "plain"]);
      expect(sharedEntries.every((e) => e.sizeBytes > 0 && e.updatedAt > 0)).toBe(true);

      expect(repo.countExpiredTtlEntries(now)).toBe(1);
      expect(repo.pruneExpiredTtlEntries(now)).toBe(1);
      expect(repo.countExpiredTtlEntries(now)).toBe(0);
      expect(repo.listEntriesByNamespace("script:demo:env:acc1")).toHaveLength(0);
      expect(repo.listEntriesByNamespace("script:demo")).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
