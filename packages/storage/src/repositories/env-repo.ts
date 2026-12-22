import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../db.js";

export type EnvVarStatus = "active" | "expired" | "invalid";

export interface EnvVarRecord {
  id: string;
  name: string;
  value: string;
  remark: string;
  tags: string[];
  enabled: boolean;
  sortOrder: number;
  status: EnvVarStatus;
  statusMessage: string;
  createdAt: number;
  updatedAt: number;
}

export interface EnvVarCreateInput {
  id?: string;
  name: string;
  value: string;
  remark?: string;
  tags?: string[];
  enabled?: boolean;
  sortOrder?: number;
  status?: EnvVarStatus;
  statusMessage?: string;
}

export interface EnvVarUpdateInput {
  name?: string;
  value?: string;
  remark?: string;
  tags?: string[];
  enabled?: boolean;
  sortOrder?: number;
  status?: EnvVarStatus;
  statusMessage?: string;
}

export interface EnvVarUpsertInput {
  id?: string;
  name: string;
  value: string;
  remark?: string;
  tags?: string[];
  enabled?: boolean;
}

export interface EnvVarListFilter {
  name?: string;
  enabled?: boolean;
  status?: EnvVarStatus;
  search?: string;
}

interface EnvVarRow {
  id: string;
  name: string;
  value: string;
  remark: string;
  tags_json: string;
  enabled: number;
  sort_order: number;
  status: string;
  status_message: string;
  created_at: number;
  updated_at: number;
}

const VALID_STATUSES = new Set<EnvVarStatus>(["active", "expired", "invalid"]);

function normalizeStatus(raw: string | undefined): EnvVarStatus {
  if (raw && VALID_STATUSES.has(raw as EnvVarStatus)) {
    return raw as EnvVarStatus;
  }
  return "active";
}

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = String(t).trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean.slice(0, 48));
    if (out.length >= 16) break;
  }
  return out;
}

function rowToRecord(row: EnvVarRow): EnvVarRecord {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags_json);
    if (Array.isArray(parsed)) {
      tags = parsed.map((v) => String(v)).filter(Boolean);
    }
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    name: row.name,
    value: row.value,
    remark: row.remark,
    tags,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    status: normalizeStatus(row.status),
    statusMessage: row.status_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class EnvRepository {
  private onEnvRestored?: (envIds: readonly string[]) => void;

  constructor(private readonly db: SqliteDatabase) {}

  /** 注册环境变量恢复为 active 时的回调（用于自动解冻等待凭据更新的巡检条目）。 */
  setOnEnvRestored(cb: ((envIds: readonly string[]) => void) | undefined): void {
    this.onEnvRestored = cb;
  }

  list(filter: EnvVarListFilter = {}): EnvVarRecord[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (filter.name !== undefined && filter.name.trim() !== "") {
      conditions.push("name = ?");
      params.push(filter.name.trim());
    }
    if (filter.enabled !== undefined) {
      conditions.push("enabled = ?");
      params.push(filter.enabled ? 1 : 0);
    }
    if (filter.status !== undefined) {
      conditions.push("status = ?");
      params.push(filter.status);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.queryAll<EnvVarRow>(
      `SELECT * FROM env_vars ${where} ORDER BY name ASC, sort_order ASC, created_at ASC`,
      ...params,
    );

    let records = rows.map(rowToRecord);
    const search = filter.search?.trim().toLowerCase();
    if (search) {
      records = records.filter(
        (r) =>
          r.name.toLowerCase().includes(search) ||
          r.remark.toLowerCase().includes(search) ||
          r.statusMessage.toLowerCase().includes(search) ||
          r.tags.some((t) => t.toLowerCase().includes(search)),
      );
    }
    return records;
  }

  listByName(name: string, opts: { enabledOnly?: boolean } = {}): EnvVarRecord[] {
    const trimmed = name.trim();
    if (!trimmed) return [];
    const enabledClause = opts.enabledOnly ? "AND enabled = 1" : "";
    const rows = this.db.queryAll<EnvVarRow>(
      `SELECT * FROM env_vars WHERE name = ? ${enabledClause} ORDER BY sort_order ASC, created_at ASC`,
      trimmed,
    );
    return rows.map(rowToRecord);
  }

  getById(id: string): EnvVarRecord | undefined {
    const row = this.db.raw.prepare("SELECT * FROM env_vars WHERE id = ?").get(id) as
      | EnvVarRow
      | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  private getNextSortOrder(name: string): number {
    const row = this.db.raw
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM env_vars WHERE name = ?")
      .get(name) as { max_order: number } | undefined;
    return (row?.max_order ?? -1) + 1;
  }

  create(input: EnvVarCreateInput): EnvVarRecord {
    const now = Date.now();
    const id = input.id?.trim() || `env_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const name = input.name.trim();
    const value = String(input.value ?? "");
    const remark = (input.remark ?? "").trim();
    const tags = normalizeTags(input.tags);
    const enabled = input.enabled !== false;
    const sortOrder =
      typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder)
        ? Math.floor(input.sortOrder)
        : this.getNextSortOrder(name);
    const status = normalizeStatus(input.status);
    const statusMessage = (input.statusMessage ?? "").trim();

    this.db.raw
      .prepare(
        `INSERT INTO env_vars (
          id, name, value, remark, tags_json, enabled, sort_order,
          status, status_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        value,
        remark,
        JSON.stringify(tags),
        enabled ? 1 : 0,
        sortOrder,
        status,
        statusMessage,
        now,
        now,
      );

    return {
      id,
      name,
      value,
      remark,
      tags,
      enabled,
      sortOrder,
      status,
      statusMessage,
      createdAt: now,
      updatedAt: now,
    };
  }

  update(id: string, patch: EnvVarUpdateInput): EnvVarRecord | undefined {
    const existing = this.getById(id);
    if (!existing) return undefined;

    const now = Date.now();
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextValue = patch.value !== undefined ? String(patch.value) : existing.value;
    const nextRemark = patch.remark !== undefined ? patch.remark.trim() : existing.remark;
    const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const nextSortOrder =
      patch.sortOrder !== undefined && Number.isFinite(patch.sortOrder)
        ? Math.floor(patch.sortOrder)
        : existing.sortOrder;
    const nextStatus = patch.status !== undefined ? normalizeStatus(patch.status) : existing.status;
    const nextStatusMessage =
      patch.statusMessage !== undefined ? patch.statusMessage.trim() : existing.statusMessage;

    this.db.raw
      .prepare(
        `UPDATE env_vars
         SET name = ?, value = ?, remark = ?, tags_json = ?, enabled = ?,
             sort_order = ?, status = ?, status_message = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextValue,
        nextRemark,
        JSON.stringify(nextTags),
        nextEnabled ? 1 : 0,
        nextSortOrder,
        nextStatus,
        nextStatusMessage,
        now,
        id,
      );

    if (nextStatus === "active" && (existing.status !== "active" || patch.value !== undefined)) {
      this.onEnvRestored?.([id]);
    }

    return {
      id,
      name: nextName,
      value: nextValue,
      remark: nextRemark,
      tags: nextTags,
      enabled: nextEnabled,
      sortOrder: nextSortOrder,
      status: nextStatus,
      statusMessage: nextStatusMessage,
      createdAt: existing.createdAt,
      updatedAt: now,
    };
  }

  /**
   * 幂等写入（供外部 OpenAPI 刷新 Cookie/Token）：
   * 1. 若传了 `id` 且存在，直接更新该条；
   * 2. 否则按 `name + remark` 查找已有记录更新；
   * 3. 更新时自动将 status 重置为 `active` 并清空 `statusMessage`；未命中则新建。
   */
  upsertByNameAndRemark(input: EnvVarUpsertInput): { record: EnvVarRecord; created: boolean } {
    const name = input.name.trim();
    const remark = (input.remark ?? "").trim();

    let existing: EnvVarRecord | undefined;
    if (input.id?.trim()) {
      existing = this.getById(input.id.trim());
    }
    if (!existing) {
      const row = this.db.raw
        .prepare(
          "SELECT * FROM env_vars WHERE name = ? AND remark = ? ORDER BY sort_order ASC, created_at ASC LIMIT 1",
        )
        .get(name, remark) as EnvVarRow | undefined;
      if (row) existing = rowToRecord(row);
    }

    if (existing) {
      const updated = this.update(existing.id, {
        name,
        value: input.value,
        remark,
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        status: "active",
        statusMessage: "",
      });
      return { record: updated ?? existing, created: false };
    }

    const created = this.create({
      id: input.id,
      name,
      value: input.value,
      remark,
      tags: input.tags,
      enabled: input.enabled ?? true,
      status: "active",
      statusMessage: "",
    });
    return { record: created, created: true };
  }

  delete(id: string): boolean {
    const info = this.db.raw.prepare("DELETE FROM env_vars WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  batchSetEnabled(ids: string[], enabled: boolean): number {
    if (ids.length === 0) return 0;
    const now = Date.now();
    let changed = 0;
    const stmt = this.db.raw.prepare(
      "UPDATE env_vars SET enabled = ?, updated_at = ? WHERE id = ?",
    );
    this.db.withTransaction(() => {
      for (const id of ids) {
        const res = stmt.run(enabled ? 1 : 0, now, id);
        changed += Number(res.changes ?? 0);
      }
    });
    return changed;
  }

  reorder(name: string, orderedIds: string[]): EnvVarRecord[] {
    const trimmed = name.trim();
    const existing = this.listByName(trimmed);
    const idSet = new Set(existing.map((r) => r.id));
    const finalOrder: string[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      if (idSet.has(id) && !seen.has(id)) {
        seen.add(id);
        finalOrder.push(id);
      }
    }
    for (const rec of existing) {
      if (!seen.has(rec.id)) {
        seen.add(rec.id);
        finalOrder.push(rec.id);
      }
    }
    const now = Date.now();
    const stmt = this.db.raw.prepare(
      "UPDATE env_vars SET sort_order = ?, updated_at = ? WHERE id = ?",
    );
    this.db.withTransaction(() => {
      for (let i = 0; i < finalOrder.length; i++) {
        const id = finalOrder[i];
        if (!id) continue;
        stmt.run(i, now, id);
      }
    });
    return this.listByName(trimmed);
  }

  markStatus(id: string, status: EnvVarStatus, message = ""): EnvVarRecord | undefined {
    return this.update(id, {
      status: normalizeStatus(status),
      statusMessage: message.trim().slice(0, 512),
    });
  }

  resetStatus(ids: string[]): number {
    if (ids.length === 0) return 0;
    const now = Date.now();
    let changed = 0;
    const restoredIds: string[] = [];
    const stmt = this.db.raw.prepare(
      "UPDATE env_vars SET status = 'active', status_message = '', updated_at = ? WHERE id = ?",
    );
    this.db.withTransaction(() => {
      for (const id of ids) {
        const res = stmt.run(now, id);
        if (Number(res.changes ?? 0) > 0) {
          changed += Number(res.changes ?? 0);
          restoredIds.push(id);
        }
      }
    });
    if (restoredIds.length > 0) {
      this.onEnvRestored?.(restoredIds);
    }
    return changed;
  }
}
