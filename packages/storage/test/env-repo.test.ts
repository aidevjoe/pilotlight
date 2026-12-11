import { describe, expect, it } from "vitest";
import { EnvRepository, SqliteDatabase } from "../src/index.js";

describe("@pilot/storage EnvRepository", () => {
  it("supports CRUD, grouped ordering, batch toggle, status marking, and idempotent upsert", () => {
    const db = new SqliteDatabase(":memory:");
    try {
      const repo = new EnvRepository(db);

      const a1 = repo.create({
        name: "SERVICE_COOKIE",
        value: "session=aaa;uid=user1;",
        remark: "Main Account",
        tags: ["primary", "vip"],
      });
      const a2 = repo.create({
        name: "SERVICE_COOKIE",
        value: "session=bbb;uid=user2;",
        remark: "Alt Account",
        enabled: false,
      });
      const b1 = repo.create({
        name: "API_TOKEN",
        value: "token-xyz",
        remark: "Primary",
      });

      expect(repo.list()).toHaveLength(3);
      expect(repo.listByName("SERVICE_COOKIE", { enabledOnly: true }).map((r) => r.id)).toEqual([
        a1.id,
      ]);

      // Batch enable & reorder
      expect(repo.batchSetEnabled([a2.id], true)).toBe(1);
      const reordered = repo.reorder("SERVICE_COOKIE", [a2.id, a1.id]);
      expect(reordered.map((r) => r.id)).toEqual([a2.id, a1.id]);

      // Mark expired then reset
      const marked = repo.markStatus(a1.id, "expired", "401 Unauthorized");
      expect(marked?.status).toBe("expired");
      expect(marked?.statusMessage).toBe("401 Unauthorized");
      expect(repo.list({ status: "expired" }).map((r) => r.id)).toEqual([a1.id]);

      // Idempotent upsert by name + remark resets status to active
      const upserted = repo.upsertByNameAndRemark({
        name: "SERVICE_COOKIE",
        remark: "Main Account",
        value: "session=refreshed;uid=user1;",
      });
      expect(upserted.created).toBe(false);
      expect(upserted.record.id).toBe(a1.id);
      expect(upserted.record.value).toBe("session=refreshed;uid=user1;");
      expect(upserted.record.status).toBe("active");
      expect(upserted.record.statusMessage).toBe("");

      // Search & delete
      expect(repo.list({ search: "vip" }).map((r) => r.id)).toEqual([a1.id]);
      expect(repo.delete(b1.id)).toBe(true);
      expect(repo.getById(b1.id)).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
