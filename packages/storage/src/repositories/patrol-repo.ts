import type { PatrolEntryState, TargetKind } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export class PatrolRepository {
  private changeVersion = 0;

  constructor(private readonly db: SqliteDatabase) {}

  getChangeVersion(): number {
    return this.changeVersion;
  }

  getEntry(targetId: string, activityId: string): PatrolEntryState | undefined {
    const row = this.db
      .prepare("SELECT state_json FROM patrol_states WHERE target_id = ? AND activity_id = ?")
      .get(targetId, activityId) as { state_json: string } | undefined;
    return row ? parseJson<PatrolEntryState | undefined>(row.state_json, undefined) : undefined;
  }

  saveEntry(entry: PatrolEntryState): void {
    this.db
      .prepare(`
        INSERT INTO patrol_states (target_kind, target_id, activity_id, state_json, next_run_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(target_id, activity_id) DO UPDATE SET
          target_kind = excluded.target_kind,
          state_json = excluded.state_json,
          next_run_at = excluded.next_run_at,
          updated_at = excluded.updated_at
      `)
      .run(
        entry.targetKind,
        entry.targetId,
        entry.activityId,
        JSON.stringify(entry),
        entry.nextRunAt ?? null,
        Date.now(),
      );
    this.changeVersion += 1;
  }

  listByTarget(targetId: string): PatrolEntryState[] {
    const rows = this.db
      .prepare("SELECT state_json FROM patrol_states WHERE target_id = ? ORDER BY activity_id ASC")
      .all(targetId) as Array<{ state_json: string }>;
    return rows.map((row) => JSON.parse(row.state_json) as PatrolEntryState);
  }

  listAll(targetKind?: TargetKind): PatrolEntryState[] {
    const rows = targetKind
      ? (this.db
          .prepare(
            "SELECT state_json FROM patrol_states WHERE target_kind = ? ORDER BY target_id ASC, activity_id ASC",
          )
          .all(targetKind) as Array<{ state_json: string }>)
      : (this.db
          .prepare(
            "SELECT state_json FROM patrol_states ORDER BY target_kind ASC, target_id ASC, activity_id ASC",
          )
          .all() as Array<{ state_json: string }>);
    return rows.map((row) => JSON.parse(row.state_json) as PatrolEntryState);
  }

  /**
   * 重置单条巡检熔断/冷却状态，使其可立即再次调度。
   */
  resetEntry(targetId: string, activityId: string): boolean {
    const existing = this.getEntry(targetId, activityId);
    if (!existing) {
      return false;
    }
    this.saveEntry({
      ...existing,
      state: "unknown",
      reason: "Manual reset",
      failStreak: 0,
      nextRunAt: 0,
      suspendedReason: undefined,
      blockedEnvIds: undefined,
    });
    return true;
  }

  /**
   * 当失效环境变量恢复为 active 时，自动解冻依赖这些凭据且处于暂停态的巡检条目。
   */
  resumeByEnvIds(envIds: readonly string[]): number {
    const idSet = new Set(envIds.map((id) => id.trim()).filter(Boolean));
    if (idSet.size === 0) {
      return 0;
    }
    let resumed = 0;
    for (const entry of this.listAll()) {
      if (
        entry.state !== "suspended" ||
        !entry.blockedEnvIds ||
        !entry.blockedEnvIds.some((id) => idSet.has(id))
      ) {
        continue;
      }
      this.saveEntry({
        ...entry,
        state: "unknown",
        reason: "Credential restored; ready to patrol",
        failStreak: 0,
        nextRunAt: 0,
        suspendedReason: undefined,
        blockedEnvIds: undefined,
      });
      resumed += 1;
    }
    return resumed;
  }

  /**
   * 批量重置某个目标下全部巡检状态，返回重置条目数。
   */
  resetTarget(targetId: string): number {
    const entries = this.listByTarget(targetId);
    let count = 0;
    for (const entry of entries) {
      if (this.resetEntry(entry.targetId, entry.activityId)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * 批量重置所有目标（含所有物理设备与无设备执行池）的全部巡检状态，返回重置条目数。
   */
  resetAll(): number {
    const entries = this.listAll();
    let count = 0;
    for (const entry of entries) {
      if (this.resetEntry(entry.targetId, entry.activityId)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * 删除指定目标的全部巡检状态（用于设备移除时的级联清理）。
   */
  deleteByTarget(targetId: string): number {
    const res = this.db.prepare("DELETE FROM patrol_states WHERE target_id = ?").run(targetId);
    const changes = Number(res.changes ?? 0);
    if (changes > 0) {
      this.changeVersion += 1;
    }
    return changes;
  }

  /**
   * 按活动或脚本目标前缀清理巡检状态（例如卸载 `script:foo` 时级联删除 `script:foo` 与 `script:foo:*`）。
   */
  deleteByActivityPrefix(prefix: string): number {
    const clean = prefix.trim();
    if (!clean) {
      return 0;
    }
    const res = this.db
      .prepare("DELETE FROM patrol_states WHERE activity_id = ? OR activity_id LIKE ?")
      .run(clean, `${clean}:%`);
    const changes = Number(res.changes ?? 0);
    if (changes > 0) {
      this.changeVersion += 1;
    }
    return changes;
  }

  /**
   * 删除指定活动 ID 在所有目标下的巡检状态。
   */
  deleteByActivityId(activityId: string): number {
    const clean = activityId.trim();
    if (!clean) {
      return 0;
    }
    const res = this.db.prepare("DELETE FROM patrol_states WHERE activity_id = ?").run(clean);
    const changes = Number(res.changes ?? 0);
    if (changes > 0) {
      this.changeVersion += 1;
    }
    return changes;
  }

  /**
   * 按脚本前缀清理不再属于有效冷却活动集合的残留巡检状态。
   */
  pruneByActivityPrefix(prefix: string, keepActivityIds: ReadonlySet<string>): number {
    const clean = prefix.trim();
    if (!clean) {
      return 0;
    }
    if (keepActivityIds.size === 0) {
      return this.deleteByActivityPrefix(clean);
    }
    const rows = this.db
      .prepare(
        "SELECT DISTINCT activity_id FROM patrol_states WHERE activity_id = ? OR activity_id LIKE ?",
      )
      .all(clean, `${clean}:%`) as Array<{ activity_id: string }>;
    let removed = 0;
    for (const row of rows) {
      if (!keepActivityIds.has(row.activity_id)) {
        removed += this.deleteByActivityId(row.activity_id);
      }
    }
    return removed;
  }
}
