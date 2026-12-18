import { parseJson, type SqliteDatabase } from "../db.js";

export interface ScriptVersionRow {
  scriptId: string;
  version: string;
  manifest: Record<string, unknown>;
  installDir: string;
  bundlePath: string;
  packageSha256: string;
  bundleSha256: string;
  isActive: boolean;
  installedAt: string;
}

interface RawRow {
  script_id: string;
  version: string;
  manifest_json: string;
  install_dir: string;
  bundle_path: string;
  package_sha256: string;
  bundle_sha256: string;
  is_active: number;
  installed_at: string;
}

function mapRow(row: RawRow): ScriptVersionRow {
  return {
    scriptId: String(row.script_id),
    version: String(row.version),
    manifest: parseJson<Record<string, unknown>>(row.manifest_json, {}),
    installDir: String(row.install_dir),
    bundlePath: String(row.bundle_path),
    packageSha256: String(row.package_sha256),
    bundleSha256: String(row.bundle_sha256),
    isActive: Number(row.is_active) !== 0,
    installedAt: String(row.installed_at),
  };
}

export type ScriptVersionUpsertInput = Omit<ScriptVersionRow, "manifest"> & {
  manifest: object;
};

export class ScriptVersionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsertVersion(input: ScriptVersionUpsertInput): ScriptVersionRow {
    const manifestRecord = input.manifest as Record<string, unknown>;
    return this.db.withTransaction(() => {
      if (input.isActive) {
        this.db.raw
          .prepare("UPDATE script_versions SET is_active = 0 WHERE script_id = ?")
          .run(input.scriptId);
      }
      this.db.raw
        .prepare(`
          INSERT INTO script_versions (
            script_id, version, manifest_json, install_dir, bundle_path,
            package_sha256, bundle_sha256, is_active, installed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(script_id, version) DO UPDATE SET
            manifest_json = excluded.manifest_json,
            install_dir = excluded.install_dir,
            bundle_path = excluded.bundle_path,
            package_sha256 = excluded.package_sha256,
            bundle_sha256 = excluded.bundle_sha256,
            is_active = excluded.is_active,
            installed_at = excluded.installed_at
        `)
        .run(
          input.scriptId,
          input.version,
          JSON.stringify(manifestRecord),
          input.installDir,
          input.bundlePath,
          input.packageSha256,
          input.bundleSha256,
          input.isActive ? 1 : 0,
          input.installedAt,
        );
      return { ...input, manifest: manifestRecord };
    }, "IMMEDIATE");
  }

  listByScript(scriptId: string): ScriptVersionRow[] {
    const rows = this.db.queryAll<RawRow>(
      "SELECT * FROM script_versions WHERE script_id = ? ORDER BY installed_at DESC",
      scriptId,
    );
    return rows.map(mapRow);
  }

  getActive(scriptId: string): ScriptVersionRow | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM script_versions WHERE script_id = ? AND is_active = 1 LIMIT 1")
      .get(scriptId) as RawRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  setActive(scriptId: string, version: string): boolean {
    return this.db.withTransaction(() => {
      const exists = this.db.raw
        .prepare("SELECT 1 AS ok FROM script_versions WHERE script_id = ? AND version = ?")
        .get(scriptId, version) as { ok?: number } | undefined;
      if (!exists?.ok) {
        return false;
      }
      this.db.raw
        .prepare("UPDATE script_versions SET is_active = 0 WHERE script_id = ?")
        .run(scriptId);
      const res = this.db.raw
        .prepare("UPDATE script_versions SET is_active = 1 WHERE script_id = ? AND version = ?")
        .run(scriptId, version);
      return Number(res.changes) > 0;
    }, "IMMEDIATE");
  }

  deleteVersion(scriptId: string, version: string): boolean {
    const res = this.db.raw
      .prepare("DELETE FROM script_versions WHERE script_id = ? AND version = ?")
      .run(scriptId, version);
    return Number(res.changes) > 0;
  }

  deleteByScript(scriptId: string): number {
    const res = this.db.raw
      .prepare("DELETE FROM script_versions WHERE script_id = ?")
      .run(scriptId);
    return Number(res.changes);
  }
}
