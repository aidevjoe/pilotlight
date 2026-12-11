import type { ScheduleWindow, ScheduleWindowState } from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

export class ScheduleRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsertWindow(window: ScheduleWindow): ScheduleWindow {
    this.db.raw
      .prepare(`
        INSERT INTO schedule_windows (window_id, label, enabled, config_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(window_id) DO UPDATE SET
          label = excluded.label,
          enabled = excluded.enabled,
          config_json = excluded.config_json,
          updated_at = excluded.updated_at
      `)
      .run(window.id, window.label, window.enabled ? 1 : 0, JSON.stringify(window), Date.now());
    return window;
  }

  listWindows(options?: { enabledOnly?: boolean }): ScheduleWindow[] {
    const sql = options?.enabledOnly
      ? "SELECT config_json FROM schedule_windows WHERE enabled = 1 ORDER BY window_id ASC"
      : "SELECT config_json FROM schedule_windows ORDER BY window_id ASC";
    const rows = this.db.raw.prepare(sql).all() as Array<{ config_json: string }>;
    return rows.map((row) => JSON.parse(row.config_json) as ScheduleWindow);
  }

  deleteWindow(windowId: string): boolean {
    return this.db.withTransaction(() => {
      this.db.raw.prepare("DELETE FROM schedule_states WHERE window_id = ?").run(windowId);
      const res = this.db.raw
        .prepare("DELETE FROM schedule_windows WHERE window_id = ?")
        .run(windowId);
      return Number(res.changes) > 0;
    }, "IMMEDIATE");
  }

  getState(windowId: string, deviceId: string): ScheduleWindowState | undefined {
    const row = this.db.raw
      .prepare("SELECT state_json FROM schedule_states WHERE window_id = ? AND device_id = ?")
      .get(windowId, deviceId) as { state_json: string } | undefined;
    return row ? parseJson<ScheduleWindowState | undefined>(row.state_json, undefined) : undefined;
  }

  saveState(state: ScheduleWindowState): void {
    this.db.raw
      .prepare(`
        INSERT INTO schedule_states (window_id, device_id, state_json, next_fire_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(window_id, device_id) DO UPDATE SET
          state_json = excluded.state_json,
          next_fire_at = excluded.next_fire_at,
          updated_at = excluded.updated_at
      `)
      .run(
        state.windowId,
        state.deviceId,
        JSON.stringify(state),
        state.nextFireAt ?? null,
        Date.now(),
      );
  }

  /**
   * 计划时间/抖动/设备变更后清空已缓存的 nextFireAt，保留历史执行记录，
   * 让调度器与预览接口立即按新配置重新排期。
   */
  resetNextFireForWindow(
    windowId: string,
    boundDevices?: readonly string[],
    excludeDeviceIds?: readonly string[],
  ): void {
    this.db.withTransaction(() => {
      const rows = this.db.raw
        .prepare("SELECT device_id, state_json FROM schedule_states WHERE window_id = ?")
        .all(windowId) as Array<{ device_id: string; state_json: string }>;
      const boundSet = boundDevices && boundDevices.length > 0 ? new Set(boundDevices) : null;
      const excludeSet =
        excludeDeviceIds && excludeDeviceIds.length > 0 ? new Set(excludeDeviceIds) : null;
      const now = Date.now();
      for (const row of rows) {
        if ((boundSet && !boundSet.has(row.device_id)) || excludeSet?.has(row.device_id)) {
          this.db.raw
            .prepare("DELETE FROM schedule_states WHERE window_id = ? AND device_id = ?")
            .run(windowId, row.device_id);
          continue;
        }
        const parsed = parseJson<ScheduleWindowState | undefined>(row.state_json, undefined);
        if (!parsed) {
          this.db.raw
            .prepare("DELETE FROM schedule_states WHERE window_id = ? AND device_id = ?")
            .run(windowId, row.device_id);
          continue;
        }
        const nextState: ScheduleWindowState = {
          ...parsed,
          nextFireAt: undefined,
        };
        this.db.raw
          .prepare(
            "UPDATE schedule_states SET state_json = ?, next_fire_at = NULL, updated_at = ? WHERE window_id = ? AND device_id = ?",
          )
          .run(JSON.stringify(nextState), now, windowId, row.device_id);
      }
    }, "IMMEDIATE");
  }

  /** 设备被删除时清理关联的调度状态，避免残留无效设备记录。 */
  deleteStatesForDevice(deviceId: string): number {
    const res = this.db.raw
      .prepare("DELETE FROM schedule_states WHERE device_id = ?")
      .run(deviceId);
    return Number(res.changes);
  }

  listDueStates(nowMs = Date.now()): ScheduleWindowState[] {
    const rows = this.db.raw
      .prepare(
        "SELECT state_json FROM schedule_states WHERE next_fire_at IS NOT NULL AND next_fire_at <= ? ORDER BY next_fire_at ASC",
      )
      .all(nowMs) as Array<{ state_json: string }>;
    return rows.map((row) => JSON.parse(row.state_json) as ScheduleWindowState);
  }
}
