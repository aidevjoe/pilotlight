import type { ScheduleDefinition, ScheduleState } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export class ScheduleRepository {
  private changeVersion = 0;

  constructor(private readonly db: SqliteDatabase) {}

  getChangeVersion(): number {
    return this.changeVersion;
  }

  upsertSchedule(schedule: ScheduleDefinition): ScheduleDefinition {
    this.db
      .prepare(`
        INSERT INTO schedules (schedule_id, label, enabled, config_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(schedule_id) DO UPDATE SET
          label = excluded.label,
          enabled = excluded.enabled,
          config_json = excluded.config_json,
          updated_at = excluded.updated_at
      `)
      .run(
        schedule.id,
        schedule.label,
        schedule.enabled ? 1 : 0,
        JSON.stringify(schedule),
        Date.now(),
      );
    this.changeVersion += 1;
    return schedule;
  }

  getSchedule(scheduleId: string): ScheduleDefinition | undefined {
    const row = this.db
      .prepare("SELECT config_json FROM schedules WHERE schedule_id = ?")
      .get(scheduleId) as { config_json: string } | undefined;
    return row ? parseJson<ScheduleDefinition | undefined>(row.config_json, undefined) : undefined;
  }

  listSchedules(options?: { enabledOnly?: boolean }): ScheduleDefinition[] {
    const sql = options?.enabledOnly
      ? "SELECT config_json FROM schedules WHERE enabled = 1 ORDER BY schedule_id ASC"
      : "SELECT config_json FROM schedules ORDER BY schedule_id ASC";
    const rows = this.db.prepare(sql).all() as Array<{ config_json: string }>;
    return rows
      .map((row) => parseJson<ScheduleDefinition | undefined>(row.config_json, undefined))
      .filter((item): item is ScheduleDefinition => item !== undefined);
  }

  deleteSchedule(scheduleId: string): boolean {
    const deleted = this.db.withTransaction(() => {
      this.db.prepare("DELETE FROM schedule_states WHERE schedule_id = ?").run(scheduleId);
      const res = this.db.prepare("DELETE FROM schedules WHERE schedule_id = ?").run(scheduleId);
      return Number(res.changes) > 0;
    }, "IMMEDIATE");
    if (deleted) {
      this.changeVersion += 1;
    }
    return deleted;
  }

  getState(scheduleId: string, targetId: string): ScheduleState | undefined {
    const row = this.db
      .prepare("SELECT state_json FROM schedule_states WHERE schedule_id = ? AND target_id = ?")
      .get(scheduleId, targetId) as { state_json: string } | undefined;
    return row ? parseJson<ScheduleState | undefined>(row.state_json, undefined) : undefined;
  }

  saveState(state: ScheduleState): void {
    this.db
      .prepare(`
        INSERT INTO schedule_states (schedule_id, target_kind, target_id, state_json, next_fire_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(schedule_id, target_id) DO UPDATE SET
          target_kind = excluded.target_kind,
          state_json = excluded.state_json,
          next_fire_at = excluded.next_fire_at,
          updated_at = excluded.updated_at
      `)
      .run(
        state.scheduleId,
        state.targetKind,
        state.targetId,
        JSON.stringify(state),
        state.nextFireAt ?? null,
        Date.now(),
      );
    this.changeVersion += 1;
  }

  /**
   * 计划时间/抖动/目标变更后清空已缓存的 nextFireAt，保留历史执行记录，
   * 让调度器与预览接口立即按新配置重新排期。
   */
  resetNextFireForSchedule(
    scheduleId: string,
    boundTargetIds?: readonly string[],
    excludeTargetIds?: readonly string[],
  ): void {
    this.db.withTransaction(() => {
      const rows = this.db
        .prepare("SELECT target_id, state_json FROM schedule_states WHERE schedule_id = ?")
        .all(scheduleId) as Array<{ target_id: string; state_json: string }>;
      const boundSet = boundTargetIds && boundTargetIds.length > 0 ? new Set(boundTargetIds) : null;
      const excludeSet =
        excludeTargetIds && excludeTargetIds.length > 0 ? new Set(excludeTargetIds) : null;
      const now = Date.now();
      for (const row of rows) {
        if ((boundSet && !boundSet.has(row.target_id)) || excludeSet?.has(row.target_id)) {
          this.db
            .prepare("DELETE FROM schedule_states WHERE schedule_id = ? AND target_id = ?")
            .run(scheduleId, row.target_id);
          continue;
        }
        const parsed = parseJson<ScheduleState | undefined>(row.state_json, undefined);
        if (!parsed) {
          this.db
            .prepare("DELETE FROM schedule_states WHERE schedule_id = ? AND target_id = ?")
            .run(scheduleId, row.target_id);
          continue;
        }
        const nextState: ScheduleState = {
          ...parsed,
          nextFireAt: undefined,
        };
        this.db
          .prepare(
            "UPDATE schedule_states SET state_json = ?, next_fire_at = NULL, updated_at = ? WHERE schedule_id = ? AND target_id = ?",
          )
          .run(JSON.stringify(nextState), now, scheduleId, row.target_id);
      }
    }, "IMMEDIATE");
    this.changeVersion += 1;
  }

  /** 目标（如物理设备）被删除时清理关联的调度状态。 */
  deleteStatesForTarget(targetId: string): number {
    const res = this.db.prepare("DELETE FROM schedule_states WHERE target_id = ?").run(targetId);
    const changes = Number(res.changes);
    if (changes > 0) {
      this.changeVersion += 1;
    }
    return changes;
  }

  listDueStates(nowMs = Date.now()): ScheduleState[] {
    const rows = this.db
      .prepare(
        "SELECT state_json FROM schedule_states WHERE next_fire_at IS NOT NULL AND next_fire_at <= ? ORDER BY next_fire_at ASC",
      )
      .all(nowMs) as Array<{ state_json: string }>;
    return rows
      .map((row) => parseJson<ScheduleState | undefined>(row.state_json, undefined))
      .filter((item): item is ScheduleState => item !== undefined);
  }
}
