import type { DatabaseSync } from "node:sqlite";

const V1_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    name TEXT NOT NULL,
    hardware_serial TEXT,
    transport_addr TEXT NOT NULL,
    aliases_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    metadata_json TEXT NOT NULL,
    last_seen_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_devices_transport_addr ON devices (transport_addr);
  CREATE INDEX IF NOT EXISTS idx_devices_hardware_serial ON devices (hardware_serial);

  CREATE TABLE IF NOT EXISTS device_leases (
    device_id TEXT PRIMARY KEY,
    lease_token TEXT NOT NULL,
    owner_label TEXT NOT NULL,
    owner_pid INTEGER NOT NULL,
    acquired_at INTEGER NOT NULL,
    heartbeat_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_config (
    key TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scripts (
    script_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    runtime TEXT NOT NULL,
    source_code TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS script_versions (
    script_id TEXT NOT NULL,
    version TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    install_dir TEXT NOT NULL,
    bundle_path TEXT NOT NULL,
    package_sha256 TEXT NOT NULL,
    bundle_sha256 TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    installed_at TEXT NOT NULL,
    PRIMARY KEY (script_id, version),
    FOREIGN KEY (script_id) REFERENCES scripts (script_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_script_versions_active
    ON script_versions (script_id, is_active);

  CREATE TABLE IF NOT EXISTS script_entry_settings (
    script_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    enabled INTEGER,
    saved_params_json TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (script_id, entry_id),
    FOREIGN KEY (script_id) REFERENCES scripts (script_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS script_target_bindings (
    script_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (script_id, target_id),
    FOREIGN KEY (script_id) REFERENCES scripts (script_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_script_target_bindings_target
    ON script_target_bindings (target_id);

  CREATE TABLE IF NOT EXISTS script_env_bindings (
    script_id TEXT NOT NULL,
    slot_name TEXT NOT NULL,
    target_name TEXT,
    target_env_id TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (script_id, slot_name),
    FOREIGN KEY (script_id) REFERENCES scripts (script_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_script_env_bindings_target_env
    ON script_env_bindings (target_env_id);
  CREATE INDEX IF NOT EXISTS idx_script_env_bindings_target_name
    ON script_env_bindings (target_name);

  CREATE TABLE IF NOT EXISTS schedules (
    schedule_id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schedule_states (
    schedule_id TEXT NOT NULL,
    target_kind TEXT NOT NULL DEFAULT 'device',
    target_id TEXT NOT NULL,
    state_json TEXT NOT NULL,
    next_fire_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (schedule_id, target_id),
    FOREIGN KEY (schedule_id) REFERENCES schedules (schedule_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_states_target
    ON schedule_states (target_kind, target_id);

  CREATE TABLE IF NOT EXISTS patrol_states (
    target_kind TEXT NOT NULL DEFAULT 'device',
    target_id TEXT NOT NULL,
    activity_id TEXT NOT NULL,
    state_json TEXT NOT NULL,
    next_run_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (target_id, activity_id)
  );
  CREATE INDEX IF NOT EXISTS idx_patrol_states_target
    ON patrol_states (target_kind, target_id);

  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    target_kind TEXT NOT NULL DEFAULT 'device',
    target_id TEXT NOT NULL,
    run_kind TEXT NOT NULL,
    label TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    summary_json TEXT NOT NULL,
    script_id TEXT,
    entry_id TEXT,
    batch_id TEXT,
    account_json TEXT,
    output_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs (started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_status_started ON runs (status, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_target_started ON runs (target_id, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_kind_started ON runs (target_kind, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_script_started ON runs (script_id, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_runs_batch_started ON runs (batch_id, started_at DESC);

  CREATE TABLE IF NOT EXISTS run_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT,
    target_kind TEXT,
    target_id TEXT,
    ts INTEGER NOT NULL,
    level TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'log',
    message TEXT NOT NULL,
    reason TEXT,
    step TEXT,
    meta_json TEXT,
    frame_seq INTEGER,
    FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events (run_id, seq);
  CREATE INDEX IF NOT EXISTS idx_run_events_run_level_seq ON run_events (run_id, level, seq);
  CREATE INDEX IF NOT EXISTS idx_run_events_target_seq ON run_events (target_id, seq);
  CREATE INDEX IF NOT EXISTS idx_run_events_kind_seq ON run_events (target_kind, seq);

  CREATE TABLE IF NOT EXISTS run_screen_frames (
    run_id TEXT NOT NULL,
    frame_seq INTEGER NOT NULL,
    captured_at INTEGER NOT NULL,
    package_name TEXT NOT NULL,
    source TEXT NOT NULL,
    screen_size TEXT NOT NULL,
    node_count INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (run_id, frame_seq),
    FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS run_failure_snapshots (
    run_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    captured_at INTEGER NOT NULL,
    mime TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    image_blob BLOB NOT NULL,
    actions_json TEXT NOT NULL,
    error_message TEXT,
    FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_run_failure_snapshots_captured
    ON run_failure_snapshots (captured_at DESC);

  CREATE TABLE IF NOT EXISTS run_artifacts (
    artifact_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    rel_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs (run_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_run_artifacts_run_created
    ON run_artifacts (run_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS notification_channels (
    channel_id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    dedup_key TEXT,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    error_message TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notification_logs_dedup
    ON notification_logs (dedup_key, created_at DESC);

  CREATE TABLE IF NOT EXISTS notification_digest_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    rule_id TEXT,
    quiet_end TEXT,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    event_type TEXT,
    target_kind TEXT,
    target_id TEXT,
    run_id TEXT,
    dedup_key TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notification_digest_queue_channel
    ON notification_digest_queue (channel_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS kv_store (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key)
  );

  CREATE TABLE IF NOT EXISTS market_sources (
    source_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    location TEXT NOT NULL,
    resolved_location TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_rules (
    rule_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    events_json TEXT NOT NULL DEFAULT '[]',
    min_severity TEXT NOT NULL DEFAULT 'info',
    target_ids_json TEXT NOT NULL DEFAULT '[]',
    channel_ids_json TEXT NOT NULL DEFAULT '[]',
    cooldown_seconds INTEGER NOT NULL DEFAULT 60,
    quiet_start TEXT,
    quiet_end TEXT,
    title_template TEXT,
    body_template TEXT,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_tokens (
    token_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS admin_users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    session_id_hash TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (username) REFERENCES admin_users (username) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
    ON auth_sessions (expires_at);

  CREATE TABLE IF NOT EXISTS webhooks (
    webhook_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    secret TEXT NOT NULL UNIQUE,
    action_kind TEXT NOT NULL DEFAULT 'script',
    target_kind TEXT NOT NULL DEFAULT 'device',
    target_id TEXT NOT NULL,
    script_id TEXT,
    entry_id TEXT,
    schedule_id TEXT,
    default_params_json TEXT NOT NULL DEFAULT '{}',
    param_mapping_json TEXT NOT NULL DEFAULT '{}',
    default_wait_sec INTEGER NOT NULL DEFAULT 0,
    response_mode TEXT NOT NULL DEFAULT 'standard',
    response_template TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    trigger_count INTEGER NOT NULL DEFAULT 0,
    last_triggered_at INTEGER,
    last_run_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );


  CREATE TABLE IF NOT EXISTS env_vars (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    remark TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    status_message TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_env_vars_name_sort
    ON env_vars (name, sort_order, created_at);

  CREATE TABLE IF NOT EXISTS cookie_sync_sources (
    source_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'push',
    ingest_key TEXT NOT NULL UNIQUE,
    remote_url TEXT,
    poll_interval_min INTEGER NOT NULL DEFAULT 30,
    uuid TEXT NOT NULL,
    password TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    rules_json TEXT NOT NULL DEFAULT '[]',
    sync_count INTEGER NOT NULL DEFAULT 0,
    last_sync_at INTEGER,
    last_sync_status TEXT,
    last_sync_message TEXT,
    last_sync_stats_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );


  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    actor_label TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id TEXT,
    resource_name TEXT,
    outcome TEXT NOT NULL DEFAULT 'success',
    summary TEXT NOT NULL DEFAULT '',
    detail_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs (ts DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_category_ts ON audit_logs (category, ts DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_ts ON audit_logs (actor_type, ts DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_outcome_ts ON audit_logs (outcome, ts DESC, id DESC);

  CREATE TABLE IF NOT EXISTS ai_providers (
    provider_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    timeout_ms INTEGER NOT NULL DEFAULT 30000,
    enabled INTEGER NOT NULL DEFAULT 1,
    models_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ai_providers_enabled
    ON ai_providers (enabled, created_at ASC);

  CREATE TABLE IF NOT EXISTS ai_usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    model TEXT NOT NULL,
    method TEXT NOT NULL,
    run_id TEXT,
    script_id TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 1,
    error_code TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_created_at
    ON ai_usage_logs (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_run_id
    ON ai_usage_logs (run_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS ai_usage_daily (
    day TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    model TEXT NOT NULL,
    script_id TEXT NOT NULL DEFAULT '',
    calls INTEGER NOT NULL DEFAULT 0,
    ok_calls INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (day, provider_id, model, script_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ai_usage_daily_day
    ON ai_usage_daily (day DESC);

  CREATE TABLE IF NOT EXISTS ssh_profiles (
    profile_id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 22,
    username TEXT NOT NULL,
    auth_type TEXT NOT NULL DEFAULT 'privateKey',
    secret TEXT NOT NULL DEFAULT '',
    passphrase TEXT NOT NULL DEFAULT '',
    host_key_fingerprint TEXT NOT NULL DEFAULT '',
    default_timeout_ms INTEGER NOT NULL DEFAULT 60000,
    access_mode TEXT NOT NULL DEFAULT 'all',
    allowed_scripts_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    remark TEXT NOT NULL DEFAULT '',
    last_test_at INTEGER,
    last_test_ok INTEGER,
    last_test_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );


  CREATE TABLE IF NOT EXISTS web_push_subscriptions (
    subscription_id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );


  CREATE TABLE IF NOT EXISTS approvals (
    approval_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    actions_json TEXT NOT NULL,
    fields_json TEXT,
    attachments_json TEXT,
    payload_json TEXT,
    script_id TEXT,
    run_id TEXT,
    target_kind TEXT,
    target_id TEXT,
    token_hash TEXT,
    chosen_action TEXT,
    resolved_by TEXT,
    note TEXT,
    response_values_json TEXT,
    triggered_run_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    resolved_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_approvals_status_expires
    ON approvals (status, expires_at);
  CREATE INDEX IF NOT EXISTS idx_approvals_run_id
    ON approvals (run_id);
`;

export const CURRENT_SCHEMA_VERSION = 1;

export function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/**
 * 初始化唯一版本 Schema：所有表与索引都在 V1 中一次性创建。
 * 使用 IMMEDIATE 事务保证幂等与原子性。
 */
export function initSchema(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec(V1_SCHEMA_SQL);
    // 兼容已存在的旧版数据库：幂等补齐 approvals.attachments_json 列
    const approvalCols = db.prepare("PRAGMA table_info(approvals)").all() as Array<{
      name?: string;
    }>;
    if (!approvalCols.some((c) => c.name === "attachments_json")) {
      db.exec("ALTER TABLE approvals ADD COLUMN attachments_json TEXT;");
    }
    // 兼容已存在的旧版数据库：若 ai_usage_daily 为空但 ai_usage_logs 已有历史明细，则一次性回填按日汇总
    const dailyCountRow = db.prepare("SELECT COUNT(*) AS cnt FROM ai_usage_daily").get() as
      | { cnt?: number }
      | undefined;
    if (Number(dailyCountRow?.cnt ?? 0) === 0) {
      const logsCountRow = db.prepare("SELECT COUNT(*) AS cnt FROM ai_usage_logs").get() as
        | { cnt?: number }
        | undefined;
      if (Number(logsCountRow?.cnt ?? 0) > 0) {
        db.exec(`
          INSERT OR IGNORE INTO ai_usage_daily (
            day, provider_id, provider_name, model, script_id,
            calls, ok_calls, prompt_tokens, completion_tokens, total_tokens, updated_at
          )
          SELECT
            strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', 'localtime') AS day,
            provider_id,
            MAX(provider_name) AS provider_name,
            model,
            COALESCE(script_id, '') AS script_id,
            COUNT(*) AS calls,
            SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_calls,
            COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens,
            MAX(created_at) AS updated_at
          FROM ai_usage_logs
          GROUP BY day, provider_id, model, COALESCE(script_id, '');
        `);
      }
    }
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback errors if SQLite already aborted the transaction.
    }
    throw error;
  }
}
