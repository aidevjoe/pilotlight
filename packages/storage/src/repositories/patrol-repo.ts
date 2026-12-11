import type { PatrolEntryState } from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

export class PatrolRepository {
  constructor(private readonly db: SqliteDatabase) {}

  getEntry(deviceId: string, activityId: string): PatrolEntryState | undefined {
    const row = this.db.raw
      .prepare("SELECT state_json FROM patrol_states WHERE device_id = ? AND activity_id = ?")
      .get(deviceId, activityId) as { state_json: string } | undefined;
    return row ? parseJson<PatrolEntryState | undefined>(row.state_json, undefined) : undefined;
  }

  saveEntry(entry: PatrolEntryState): void {
    this.db.raw
      .prepare(`
        INSERT INTO patrol_states (device_id, activity_id, state_json, next_run_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(device_id, activity_id) DO UPDATE SET
          state_json = excluded.state_json,
          next_run_at = excluded.next_run_at,
          updated_at = excluded.updated_at
      `)
      .run(
        entry.deviceId,
        entry.activityId,
        JSON.stringify(entry),
        entry.nextRunAt ?? null,
        Date.now(),
      );
  }

  listByDevice(deviceId: string): PatrolEntryState[] {
    const rows = this.db.raw
      .prepare("SELECT state_json FROM patrol_states WHERE device_id = ? ORDER BY activity_id ASC")
      .all(deviceId) as Array<{ state_json: string }>;
    return rows.map((row) => JSON.parse(row.state_json) as PatrolEntryState);
  }

  listAll(): PatrolEntryState[] {
    const rows = this.db.raw
      .prepare("SELECT state_json FROM patrol_states ORDER BY device_id ASC, activity_id ASC")
      .all() as Array<{ state_json: string }>;
    return rows.map((row) => JSON.parse(row.state_json) as PatrolEntryState);
  }

  /**
   * 重置单条巡检熔断/冷却状态，使其可立即再次调度。
   */
  resetEntry(deviceId: string, activityId: string): boolean {
    const existing = this.getEntry(deviceId, activityId);
    if (!existing) {
      return false;
    }
    this.saveEntry({
      ...existing,
      state: "unknown",
      reason: "Manual reset",
      failStreak: 0,
      nextRunAt: 0,
    });
    return true;
  }

  /**
   * 批量重置某台设备下全部巡检状态，返回重置条目数。
   */
  resetDevice(deviceId: string): number {
    const entries = this.listByDevice(deviceId);
    let count = 0;
    for (const entry of entries) {
      if (this.resetEntry(entry.deviceId, entry.activityId)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * 批量重置所有目标（含所有物理设备与无设备任务）的全部巡检状态，返回重置条目数。
   */
  resetAll(): number {
    const entries = this.listAll();
    let count = 0;
    for (const entry of entries) {
      if (this.resetEntry(entry.deviceId, entry.activityId)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * 删除指定设备的全部巡检状态（用于设备移除时的级联清理）。
   */
  deleteByDevice(deviceId: string): number {
    const res = this.db.raw.prepare("DELETE FROM patrol_states WHERE device_id = ?").run(deviceId);
    return Number(res.changes ?? 0);
  }

  /**
   * 按活动或脚本目标前缀清理巡检状态（例如卸载 `script:foo` 时级联删除 `script:foo` 与 `script:foo:*`）。
   */
  deleteByActivityPrefix(prefix: string): number {
    const clean = prefix.trim();
    if (!clean) {
      return 0;
    }
    const res = this.db.raw
      .prepare("DELETE FROM patrol_states WHERE activity_id = ? OR activity_id LIKE ?")
      .run(clean, `${clean}:%`);
    return Number(res.changes ?? 0);
  }
}
