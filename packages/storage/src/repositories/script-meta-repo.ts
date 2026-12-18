import { isPlainObject } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export const SCRIPT_ROOT_ENTRY_KEY = "__root__";

interface EntrySettingRow {
  script_id: string;
  entry_id: string;
  enabled: number | null;
  saved_params_json: string | null;
  updated_at: number;
}

interface TargetBindingRow {
  script_id: string;
  target_id: string;
  created_at: number;
}

interface EnvBindingRow {
  script_id: string;
  slot_name: string;
  target_name: string | null;
  target_env_id: string | null;
  updated_at: number;
}

export interface ScriptEnvBinding {
  targetName?: string;
  targetEnvId?: string;
}

export type ScriptEnvBindingMap = Record<string, ScriptEnvBinding>;

export interface ScriptEnvBindingRef {
  scriptId: string;
  slotName: string;
  targetName?: string;
  targetEnvId?: string;
}

/**
 * 强类型脚本元数据仓储，替代原先散落在 `kv_store` 中的隐式命名空间：
 * - `script_entry_settings`: 子入口启停覆写与脚本/入口持久化参数
 * - `script_target_bindings`: 脚本后台自动巡检绑定的目标设备 / headless
 * - `script_env_bindings`: 脚本声明环境变量槽位到环境变量中心物理变量/条目的显式绑定
 * 均通过 `FOREIGN KEY (script_id) REFERENCES scripts(script_id) ON DELETE CASCADE` 保证引用一致性。
 */
export class ScriptMetaRepository {
  constructor(private readonly db: SqliteDatabase) {}

  getEntryEnabledMap(scriptId: string): Record<string, boolean> {
    const rows = this.db.queryAll<Pick<EntrySettingRow, "entry_id" | "enabled">>(
      `SELECT entry_id, enabled
       FROM script_entry_settings
       WHERE script_id = ? AND entry_id != ? AND enabled IS NOT NULL`,
      scriptId,
      SCRIPT_ROOT_ENTRY_KEY,
    );
    const out: Record<string, boolean> = {};
    for (const row of rows) {
      out[String(row.entry_id)] = Number(row.enabled) !== 0;
    }
    return out;
  }

  setEntryEnabled(scriptId: string, entryId: string, enabled: boolean): Record<string, boolean> {
    const now = Date.now();
    this.db.execute(
      `INSERT INTO script_entry_settings (script_id, entry_id, enabled, saved_params_json, updated_at)
       VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(script_id, entry_id) DO UPDATE SET
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      scriptId,
      entryId,
      enabled ? 1 : 0,
      now,
    );
    return this.getEntryEnabledMap(scriptId);
  }

  getSavedParamsMap(scriptId: string): Record<string, Record<string, unknown>> {
    const rows = this.db.queryAll<Pick<EntrySettingRow, "entry_id" | "saved_params_json">>(
      `SELECT entry_id, saved_params_json
       FROM script_entry_settings
       WHERE script_id = ? AND saved_params_json IS NOT NULL`,
      scriptId,
    );
    const out: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      const parsed = parseJson<unknown>(row.saved_params_json, undefined);
      if (isPlainObject(parsed) && Object.keys(parsed).length > 0) {
        out[String(row.entry_id)] = parsed;
      }
    }
    return out;
  }

  getSavedParams(scriptId: string, entryId?: string): Record<string, unknown> | undefined {
    const key = entryId?.trim() || SCRIPT_ROOT_ENTRY_KEY;
    const row = this.db.queryGet<Pick<EntrySettingRow, "saved_params_json">>(
      `SELECT saved_params_json
       FROM script_entry_settings
       WHERE script_id = ? AND entry_id = ?`,
      scriptId,
      key,
    );
    const parsed = parseJson<unknown>(row?.saved_params_json, undefined);
    return isPlainObject(parsed) && Object.keys(parsed).length > 0 ? parsed : undefined;
  }

  setSavedParams(
    scriptId: string,
    params: Record<string, unknown> | null | undefined,
    entryId?: string,
  ): Record<string, unknown> | undefined {
    const key = entryId?.trim() || SCRIPT_ROOT_ENTRY_KEY;
    const now = Date.now();
    const hasValues = isPlainObject(params) && Object.keys(params).length > 0;

    if (!hasValues) {
      this.db.withTransaction(() => {
        this.db.execute(
          `UPDATE script_entry_settings
           SET saved_params_json = NULL, updated_at = ?
           WHERE script_id = ? AND entry_id = ?`,
          now,
          scriptId,
          key,
        );
        this.db.execute(
          `DELETE FROM script_entry_settings
           WHERE script_id = ? AND entry_id = ? AND enabled IS NULL AND saved_params_json IS NULL`,
          scriptId,
          key,
        );
      });
      return undefined;
    }

    const cloned = { ...params };
    this.db.execute(
      `INSERT INTO script_entry_settings (script_id, entry_id, enabled, saved_params_json, updated_at)
       VALUES (?, ?, NULL, ?, ?)
       ON CONFLICT(script_id, entry_id) DO UPDATE SET
         saved_params_json = excluded.saved_params_json,
         updated_at = excluded.updated_at`,
      scriptId,
      key,
      JSON.stringify(cloned),
      now,
    );
    return cloned;
  }

  deleteSavedParams(scriptId: string): void {
    const now = Date.now();
    this.db.withTransaction(() => {
      this.db.execute(
        `UPDATE script_entry_settings
         SET saved_params_json = NULL, updated_at = ?
         WHERE script_id = ?`,
        now,
        scriptId,
      );
      this.db.execute(
        `DELETE FROM script_entry_settings
         WHERE script_id = ? AND enabled IS NULL AND saved_params_json IS NULL`,
        scriptId,
      );
    });
  }

  getTargetBindings(scriptId: string): string[] {
    const rows = this.db.queryAll<Pick<TargetBindingRow, "target_id">>(
      `SELECT target_id
       FROM script_target_bindings
       WHERE script_id = ?
       ORDER BY created_at ASC, target_id ASC`,
      scriptId,
    );
    return rows.map((r) => String(r.target_id));
  }

  setTargetBindings(scriptId: string, targetIds: readonly string[]): string[] {
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const raw of targetIds) {
      if (typeof raw !== "string") continue;
      const id = raw.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        clean.push(id);
      }
    }
    const now = Date.now();
    this.db.withTransaction(() => {
      this.db.execute("DELETE FROM script_target_bindings WHERE script_id = ?", scriptId);
      for (let i = 0; i < clean.length; i += 1) {
        const targetId = clean[i];
        if (!targetId) continue;
        this.db.execute(
          `INSERT INTO script_target_bindings (script_id, target_id, created_at)
           VALUES (?, ?, ?)`,
          scriptId,
          targetId,
          now + i,
        );
      }
    }, "IMMEDIATE");
    return clean;
  }

  removeTargetFromAllScripts(targetId: string): number {
    const clean = targetId.trim();
    if (!clean) {
      return 0;
    }
    const res = this.db.execute("DELETE FROM script_target_bindings WHERE target_id = ?", clean);
    return Number(res.changes);
  }

  getEnvBindings(scriptId: string): ScriptEnvBindingMap {
    const rows = this.db.queryAll<
      Pick<EnvBindingRow, "slot_name" | "target_name" | "target_env_id">
    >(
      `SELECT slot_name, target_name, target_env_id
       FROM script_env_bindings
       WHERE script_id = ?
       ORDER BY slot_name ASC`,
      scriptId,
    );
    const out: ScriptEnvBindingMap = {};
    for (const row of rows) {
      const slotName = String(row.slot_name).trim();
      if (!slotName) continue;
      const targetEnvId = row.target_env_id ? String(row.target_env_id).trim() : undefined;
      const targetName = row.target_name ? String(row.target_name).trim() : undefined;
      if (targetEnvId) {
        out[slotName] = { targetEnvId, ...(targetName ? { targetName } : {}) };
      } else if (targetName) {
        out[slotName] = { targetName };
      }
    }
    return out;
  }

  setEnvBindings(scriptId: string, bindings: ScriptEnvBindingMap): ScriptEnvBindingMap {
    const normalized: Array<{
      slotName: string;
      targetName: string | null;
      targetEnvId: string | null;
    }> = [];
    for (const [rawSlot, rawTarget] of Object.entries(bindings)) {
      const slotName = rawSlot.trim();
      if (!slotName || !rawTarget || typeof rawTarget !== "object") continue;
      const targetEnvId =
        typeof rawTarget.targetEnvId === "string" ? rawTarget.targetEnvId.trim() : "";
      const targetName =
        typeof rawTarget.targetName === "string" ? rawTarget.targetName.trim() : "";
      if (targetEnvId) {
        normalized.push({ slotName, targetName: targetName || null, targetEnvId });
      } else if (targetName) {
        normalized.push({ slotName, targetName, targetEnvId: null });
      }
    }
    const now = Date.now();
    this.db.withTransaction(() => {
      this.db.execute("DELETE FROM script_env_bindings WHERE script_id = ?", scriptId);
      for (const item of normalized) {
        this.db.execute(
          `INSERT INTO script_env_bindings (script_id, slot_name, target_name, target_env_id, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          scriptId,
          item.slotName,
          item.targetName,
          item.targetEnvId,
          now,
        );
      }
    }, "IMMEDIATE");
    return this.getEnvBindings(scriptId);
  }

  listEnvBindingRefs(): ScriptEnvBindingRef[] {
    const rows = this.db.queryAll<
      Pick<EnvBindingRow, "script_id" | "slot_name" | "target_name" | "target_env_id">
    >(
      `SELECT script_id, slot_name, target_name, target_env_id
       FROM script_env_bindings
       ORDER BY script_id ASC, slot_name ASC`,
    );
    const out: ScriptEnvBindingRef[] = [];
    for (const row of rows) {
      const targetEnvId = row.target_env_id ? String(row.target_env_id).trim() : undefined;
      const targetName = row.target_name ? String(row.target_name).trim() : undefined;
      if (!targetEnvId && !targetName) continue;
      out.push({
        scriptId: String(row.script_id),
        slotName: String(row.slot_name),
        ...(targetEnvId ? { targetEnvId } : {}),
        ...(targetName && !targetEnvId ? { targetName } : {}),
      });
    }
    return out;
  }

  deleteByScript(scriptId: string): void {
    this.db.withTransaction(() => {
      this.db.execute("DELETE FROM script_entry_settings WHERE script_id = ?", scriptId);
      this.db.execute("DELETE FROM script_target_bindings WHERE script_id = ?", scriptId);
      this.db.execute("DELETE FROM script_env_bindings WHERE script_id = ?", scriptId);
    });
  }
}
