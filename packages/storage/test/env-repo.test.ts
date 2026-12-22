import { describe, expect, it } from "vitest";
import { EnvRepository, PatrolRepository, SqliteDatabase } from "../src/index.js";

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

  it("notifies onEnvRestored and resumes suspended patrol entries bound to restored env IDs", () => {
    const db = new SqliteDatabase(":memory:");
    try {
      const envRepo = new EnvRepository(db);
      const patrolRepo = new PatrolRepository(db);
      const restoredCalls: string[][] = [];
      envRepo.setOnEnvRestored((envIds) => {
        restoredCalls.push(envIds);
        patrolRepo.resumeByEnvIds(envIds);
      });

      const envA = envRepo.create({ name: "AUTH_TOKEN", value: "v1", remark: "Account A" });
      const envB = envRepo.create({ name: "AUTH_TOKEN", value: "v2", remark: "Account B" });
      envRepo.markStatus(envA.id, "expired", "401 Unauthorized");
      envRepo.markStatus(envB.id, "expired", "401 Unauthorized");

      patrolRepo.saveEntry({
        targetKind: "headless",
        targetId: "headless:default",
        activityId: "script:demo.a",
        state: "suspended",
        suspendedReason: "env_expired",
        blockedEnvIds: [envA.id],
        reason: "Credential expired",
        failStreak: 1,
        dayKey: "2026-12-22",
      });
      patrolRepo.saveEntry({
        targetKind: "headless",
        targetId: "headless:default",
        activityId: "script:demo.b",
        state: "suspended",
        suspendedReason: "env_expired",
        blockedEnvIds: [envB.id],
        reason: "Credential expired",
        failStreak: 1,
        dayKey: "2026-12-22",
      });

      // Updating envA back to active resumes demo.a only
      envRepo.update(envA.id, { value: "v1-new", status: "active" });
      expect(restoredCalls).toEqual([[envA.id]]);

      const entryA = patrolRepo.getEntry("headless:default", "script:demo.a");
      expect(entryA?.state).toBe("unknown");
      expect(entryA?.suspendedReason).toBeUndefined();
      expect(entryA?.blockedEnvIds).toBeUndefined();
      expect(entryA?.failStreak).toBe(0);
      expect(entryA?.nextRunAt).toBe(0);

      const entryB = patrolRepo.getEntry("headless:default", "script:demo.b");
      expect(entryB?.state).toBe("suspended");
      expect(entryB?.suspendedReason).toBe("env_expired");

      // resetStatus on envB resumes demo.b
      envRepo.resetStatus([envB.id]);
      expect(restoredCalls).toEqual([[envA.id], [envB.id]]);
      const resumedB = patrolRepo.getEntry("headless:default", "script:demo.b");
      expect(resumedB?.state).toBe("unknown");
      expect(resumedB?.suspendedReason).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
