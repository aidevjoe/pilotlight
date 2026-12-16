import {
  AUDIT_ACTOR_TYPES,
  AUDIT_CATEGORIES,
  AUDIT_OUTCOMES,
  type AuditActorType,
  type AuditCategory,
  type AuditLogEntry,
  type AuditLogStats,
  type AuditOutcome,
} from "@pilot/contracts";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  SegmentedControl,
  Skeleton,
} from "../../components/ui/index.js";
import { type AuditLogQueryParams, api } from "../../lib/api/client.js";
import { type Locale, type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

type TimeRangeKey = "24h" | "7d" | "30d" | "all";
type OutcomeFilter = AuditOutcome | "anomaly" | "";
const ANOMALY_OUTCOMES: AuditOutcome[] = ["failure", "denied"];

const PAGE_SIZE = 50;

const TIME_RANGE_MS: Record<Exclude<TimeRangeKey, "all">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

const SENSITIVE_READ_ACTIONS = new Set([
  "env.reveal",
  "ai.provider_reveal",
  "ssh.profile_reveal",
  "notification.channel_reveal",
  "config.secrets_reveal",
  "backup.export",
  "audit.export",
]);

const CATEGORY_LABEL_KEY: Record<AuditCategory, StaticMessageKey> = {
  auth: "settings.audit.cat.auth",
  env: "settings.audit.cat.env",
  script: "settings.audit.cat.script",
  schedule: "settings.audit.cat.schedule",
  webhook: "settings.audit.cat.webhook",
  device: "settings.audit.cat.device",
  notification: "settings.audit.cat.notification",
  ai: "settings.audit.cat.ai",
  ssh: "settings.audit.cat.ssh",
  system: "settings.audit.cat.system",
};

const ACTOR_LABEL_KEY: Record<AuditActorType, StaticMessageKey> = {
  admin: "settings.audit.actor.admin",
  token: "settings.audit.actor.token",
  mcp: "settings.audit.actor.mcp",
  webhook: "settings.audit.actor.webhook",
  open: "settings.audit.actor.open",
  system: "settings.audit.actor.system",
  anonymous: "settings.audit.actor.anonymous",
};

const OUTCOME_LABEL_KEY: Record<AuditOutcome, StaticMessageKey> = {
  success: "settings.audit.outcome.success",
  failure: "settings.audit.outcome.failure",
  denied: "settings.audit.outcome.denied",
};

const ACTION_LABEL_KEY: Record<string, StaticMessageKey> = {
  "auth.setup": "settings.audit.act.auth.setup",
  "auth.login": "settings.audit.act.auth.login",
  "auth.logout": "settings.audit.act.auth.logout",
  "auth.password.change": "settings.audit.act.auth.password.change",
  "auth.token.create": "settings.audit.act.auth.token.create",
  "auth.token.delete": "settings.audit.act.auth.token.delete",
  "env.create": "settings.audit.act.env.create",
  "env.batch_create": "settings.audit.act.env.batch_create",
  "env.batch_toggle": "settings.audit.act.env.batch_toggle",
  "env.reset_status": "settings.audit.act.env.reset_status",
  "env.reveal": "settings.audit.act.env.reveal",
  "env.update": "settings.audit.act.env.update",
  "env.delete": "settings.audit.act.env.delete",
  "env.open_upsert": "settings.audit.act.env.open_upsert",
  "env.cookie_sync": "settings.audit.act.env.cookie_sync",
  "cookie_sync.create": "settings.audit.act.cookie_sync.create",
  "cookie_sync.update": "settings.audit.act.cookie_sync.update",
  "cookie_sync.rotate": "settings.audit.act.cookie_sync.rotate",
  "cookie_sync.pull": "settings.audit.act.cookie_sync.pull",
  "cookie_sync.delete": "settings.audit.act.cookie_sync.delete",
  "script.install_template": "settings.audit.act.script.install_template",
  "script.install_zip": "settings.audit.act.script.install_zip",
  "script.save": "settings.audit.act.script.save",
  "script.run": "settings.audit.act.script.run",
  "script.eval_snippet": "settings.audit.act.script.eval_snippet",
  "script.asset_put": "settings.audit.act.script.asset_put",
  "script.asset_delete": "settings.audit.act.script.asset_delete",
  "script.store_delete": "settings.audit.act.script.store_delete",
  "script.store_clear": "settings.audit.act.script.store_clear",
  "script.entry_toggle": "settings.audit.act.script.entry_toggle",
  "script.target_devices": "settings.audit.act.script.target_devices",
  "script.toggle": "settings.audit.act.script.toggle",
  "script.rollback": "settings.audit.act.script.rollback",
  "script.versions_prune": "settings.audit.act.script.versions_prune",
  "script.version_delete": "settings.audit.act.script.version_delete",
  "script.delete": "settings.audit.act.script.delete",
  "market.source_save": "settings.audit.act.market.source_save",
  "market.source_delete": "settings.audit.act.market.source_delete",
  "market.install": "settings.audit.act.market.install",
  "intervention.resolve": "settings.audit.act.intervention.resolve",
  "run.cancel": "settings.audit.act.run.cancel",
  "batch.retry_failed": "settings.audit.act.batch.retry_failed",
  "runs.clear": "settings.audit.act.runs.clear",
  "logs.clear": "settings.audit.act.logs.clear",
  "schedule.save": "settings.audit.act.schedule.save",
  "schedule.batch": "settings.audit.act.schedule.batch",
  "schedule.delete": "settings.audit.act.schedule.delete",
  "schedule.trigger": "settings.audit.act.schedule.trigger",
  "patrol.reset": "settings.audit.act.patrol.reset",
  "webhook.create": "settings.audit.act.webhook.create",
  "webhook.update": "settings.audit.act.webhook.update",
  "webhook.rotate_secret": "settings.audit.act.webhook.rotate_secret",
  "webhook.delete": "settings.audit.act.webhook.delete",
  "webhook.trigger": "settings.audit.act.webhook.trigger",
  "device.pair": "settings.audit.act.device.pair",
  "device.register": "settings.audit.act.device.register",
  "device.update": "settings.audit.act.device.update",
  "device.delete": "settings.audit.act.device.delete",
  "device.gesture": "settings.audit.act.device.gesture",
  "device.open_app": "settings.audit.act.device.open_app",
  "device.open_url": "settings.audit.act.device.open_url",
  "device.diagnose": "settings.audit.act.device.diagnose",
  "device.shell": "settings.audit.act.device.shell",
  "notification.channel_save": "settings.audit.act.notification.channel_save",
  "notification.channel_reveal": "settings.audit.act.notification.channel_reveal",
  "notification.channel_delete": "settings.audit.act.notification.channel_delete",
  "notification.rule_save": "settings.audit.act.notification.rule_save",
  "notification.rule_delete": "settings.audit.act.notification.rule_delete",
  "ai.provider_save": "settings.audit.act.ai.provider_save",
  "ai.provider_reveal": "settings.audit.act.ai.provider_reveal",
  "ai.provider_delete": "settings.audit.act.ai.provider_delete",
  "ai.provider_test": "settings.audit.act.ai.provider_test",
  "ai.routing_save": "settings.audit.act.ai.routing_save",
  "ssh.exec": "settings.audit.act.ssh.exec",
  "ssh.profile_save": "settings.audit.act.ssh.profile_save",
  "ssh.profile_reveal": "settings.audit.act.ssh.profile_reveal",
  "ssh.profile_tofu_pin": "settings.audit.act.ssh.profile_tofu_pin",
  "ssh.profile_delete": "settings.audit.act.ssh.profile_delete",
  "ssh.profile_test": "settings.audit.act.ssh.profile_test",
  "config.update": "settings.audit.act.config.update",
  "config.secrets_reveal": "settings.audit.act.config.secrets_reveal",
  "history.prune": "settings.audit.act.history.prune",
  "backup.export": "settings.audit.act.backup.export",
  "backup.import": "settings.audit.act.backup.import",
  "audit.export": "settings.audit.act.audit.export",
};

const FIELD_LABEL_KEY: Record<string, StaticMessageKey> = {
  name: "settings.audit.field.name",
  value: "settings.audit.field.value",
  remark: "settings.audit.field.remark",
  tags: "settings.audit.field.tags",
  enabled: "settings.audit.field.enabled",
  group: "settings.audit.field.group",
  status: "settings.audit.field.status",
  targetKind: "settings.audit.field.targetKind",
  targetId: "settings.audit.field.targetId",
  entryId: "settings.audit.field.entryId",
  defaultParams: "settings.audit.field.defaultParams",
  paramMapping: "settings.audit.field.paramMapping",
  defaultWaitSec: "settings.audit.field.defaultWaitSec",
  responseMode: "settings.audit.field.responseMode",
  responseTemplate: "settings.audit.field.responseTemplate",
};

function formatDateOnly(ts: number, locale: Locale): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function AuditLogSection() {
  const { pushToast, navigate } = useAppStore();
  const { locale, t, formatDateTime, formatTime } = useI18n();

  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [stats, setStats] = useState<AuditLogStats>({ total: 0, last24h: 0, failures24h: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState<"json" | "csv" | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState<AuditCategory | "">("");
  const [actorType, setActorType] = useState<AuditActorType | "">("");
  const [outcome, setOutcome] = useState<OutcomeFilter>("");
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("7d");
  const [offset, setOffset] = useState(0);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [exportMenuOpen]);

  const queryParams = useMemo<AuditLogQueryParams>(() => {
    const sinceMs = timeRange === "all" ? undefined : Date.now() - TIME_RANGE_MS[timeRange];
    return {
      ...(category ? { category } : {}),
      ...(actorType ? { actorType } : {}),
      ...(outcome === "anomaly" ? { outcomes: ANOMALY_OUTCOMES } : outcome ? { outcome } : {}),
      ...(debouncedQuery ? { q: debouncedQuery } : {}),
      ...(sinceMs !== undefined ? { sinceMs } : {}),
      limit: PAGE_SIZE,
      offset,
    };
  }, [category, actorType, outcome, debouncedQuery, timeRange, offset]);

  const hasActiveFilters = Boolean(
    category || actorType || outcome || searchInput.trim() || timeRange !== "7d",
  );

  const loadLogs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await api.listAuditLogs(queryParams);
        setItems(res.items);
        setTotal(res.total);
        setHasMore(res.hasMore);
        setStats(res.stats);
      } catch (err) {
        pushToast(t("settings.audit.loadFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast, queryParams, t],
  );

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const resetFilters = () => {
    setSearchInput("");
    setDebouncedQuery("");
    setCategory("");
    setActorType("");
    setOutcome("");
    setTimeRange("7d");
    setOffset(0);
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = async (format: "json" | "csv") => {
    if (exporting) return;
    setExportMenuOpen(false);
    setExporting(format);
    try {
      const exportParams: AuditLogQueryParams = {
        ...(category ? { category } : {}),
        ...(actorType ? { actorType } : {}),
        ...(outcome === "anomaly" ? { outcomes: ANOMALY_OUTCOMES } : outcome ? { outcome } : {}),
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
        ...(timeRange !== "all" ? { sinceMs: Date.now() - TIME_RANGE_MS[timeRange] } : {}),
      };
      const { blob, filename } = await api.exportAuditLogs(format, exportParams);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast(t("settings.audit.exportSuccess", { format: format.toUpperCase() }), {
        tone: "success",
      });
      void loadLogs({ silent: true });
    } catch (err) {
      pushToast(t("settings.audit.exportFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(null);
    }
  };

  const handleCopyEntry = (entry: AuditLogEntry) => {
    const text = `${JSON.stringify(entry, null, 2)}\n`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast(t("settings.audit.copiedDetail"), { tone: "success" }))
      .catch(() => pushToast(t("common.copyFailed"), { tone: "danger" }));
  };

  const formatDetailHint = useCallback(
    (entry: AuditLogEntry): { text: string; tone?: "danger" } | null => {
      const detail = entry.detail;
      if (!detail) return null;

      if (entry.outcome !== "success") {
        const errText =
          (typeof detail.reason === "string" && detail.reason) ||
          (typeof detail.error === "string" && detail.error);
        if (errText) {
          return { text: errText, tone: "danger" };
        }
      }

      if (Array.isArray(detail.changedFields) && detail.changedFields.length > 0) {
        const sep = locale === "zh-CN" ? "、" : ", ";
        const labels = detail.changedFields
          .filter((f): f is string => typeof f === "string")
          .map((f) => {
            const key = FIELD_LABEL_KEY[f];
            return key ? t(key) : f;
          });
        if (labels.length > 0) {
          return { text: t("settings.audit.changedFields", { fields: labels.join(sep) }) };
        }
      }

      if (typeof detail.format === "string") {
        return { text: detail.format.toUpperCase() };
      }

      if (typeof detail.count === "number" && detail.count > 0) {
        const verb = typeof detail.action === "string" ? `${detail.action} · ` : "";
        return { text: `${verb}${detail.count}` };
      }

      return null;
    },
    [locale, t],
  );

  const pageFrom = total === 0 ? 0 : offset + 1;
  const pageTo = Math.min(offset + items.length, total);

  return (
    <>
      {/* 顶部统计 KPI 条 */}
      <div className="pl-grid pl-grid-3" style={{ gap: 12 }}>
        <Card className="pl-kpi-card">
          <div className="muted" style={{ fontSize: 12 }}>
            {t("settings.audit.statTotal")}
          </div>
          <div className="mono tabular" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
            {stats.total.toLocaleString()}
          </div>
        </Card>
        <Card className="pl-kpi-card">
          <div className="muted" style={{ fontSize: 12 }}>
            {t("settings.audit.statLast24h")}
          </div>
          <div className="mono tabular" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
            {stats.last24h.toLocaleString()}
          </div>
        </Card>
        <Card className="pl-kpi-card">
          <div className="pl-between" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              {t("settings.audit.statFailures24h")}
            </span>
            {stats.failures24h > 0 && (
              <Button
                size="sm"
                variant="ghost"
                style={{ height: 22, minHeight: 22, padding: "0 6px", fontSize: 11 }}
                onClick={() => {
                  if (outcome === "anomaly" && timeRange === "24h") {
                    setOutcome("");
                  } else {
                    setTimeRange("24h");
                    setOutcome("anomaly");
                    setOffset(0);
                  }
                }}
              >
                {outcome === "anomaly" && timeRange === "24h"
                  ? t("common.clear")
                  : t("settings.audit.filterAnomalies")}
              </Button>
            )}
          </div>
          <div
            className="mono tabular"
            style={{
              fontSize: 22,
              fontWeight: 700,
              marginTop: 4,
              color: stats.failures24h > 0 ? "var(--status-danger)" : undefined,
            }}
          >
            {stats.failures24h.toLocaleString()}
          </div>
        </Card>
      </div>

      {/* 只追加防篡改提示条 */}
      <div className="pl-audit-notice">
        <div className="pl-audit-notice-main">
          <Lock size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <span className="secondary">{t("settings.audit.appendOnlyNotice")}</span>
        </div>
        <Button size="sm" variant="ghost" onClick={() => navigate("settings", "runtime")}>
          {t("settings.audit.retentionSettingsLink")}
        </Button>
      </div>

      {/* 主查询卡片 */}
      <Card
        title={t("settings.audit.recordsCardTitle")}
        action={
          <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={resetFilters}>
                <RotateCcw size={12} /> {t("settings.audit.resetFilters")}
              </Button>
            )}
            <Button
              size="sm"
              disabled={refreshing || loading}
              onClick={() => void loadLogs({ silent: true })}
            >
              <RefreshCw size={12} className={refreshing ? "pl-spin" : undefined} />{" "}
              {t("common.refresh")}
            </Button>
            <div className="pl-audit-export-wrap" ref={exportMenuRef}>
              <Button
                size="sm"
                disabled={exporting !== null}
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                onClick={() => setExportMenuOpen((v) => !v)}
              >
                <Download size={12} />{" "}
                {exporting ? t("common.processing") : t("settings.audit.exportMenu")}
                <ChevronDown size={12} aria-hidden="true" />
              </Button>
              {exportMenuOpen && (
                <div className="pl-popover-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="pl-popover-item"
                    onClick={() => void handleExport("json")}
                  >
                    <FileJson size={14} aria-hidden="true" />
                    <span>{t("settings.audit.exportJson")}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="pl-popover-item"
                    onClick={() => void handleExport("csv")}
                  >
                    <FileSpreadsheet size={14} aria-hidden="true" />
                    <span>{t("settings.audit.exportCsv")}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        }
      >
        {/* 统一 34px 高度的筛选工具栏 */}
        <div className="pl-audit-toolbar">
          <div className="pl-audit-search-wrap">
            <Search size={14} aria-hidden="true" className="pl-audit-search-icon" />
            <input
              type="text"
              className="pl-input pl-audit-search-input"
              placeholder={t("settings.audit.searchPlaceholder")}
              aria-label={t("settings.audit.searchPlaceholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            {searchInput && (
              <button
                type="button"
                className="pl-audit-search-clear"
                aria-label={t("common.clear")}
                onClick={() => setSearchInput("")}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <select
            className="pl-select pl-audit-select"
            aria-label={t("settings.audit.filterCategoryAria")}
            value={category}
            onChange={(e) => {
              setCategory(e.target.value as AuditCategory | "");
              setOffset(0);
            }}
          >
            <option value="">{t("settings.audit.allCategories")}</option>
            {AUDIT_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {t(CATEGORY_LABEL_KEY[cat])}
              </option>
            ))}
          </select>

          <select
            className="pl-select pl-audit-select"
            aria-label={t("settings.audit.filterActorAria")}
            value={actorType}
            onChange={(e) => {
              setActorType(e.target.value as AuditActorType | "");
              setOffset(0);
            }}
          >
            <option value="">{t("settings.audit.allActors")}</option>
            {AUDIT_ACTOR_TYPES.map((actor) => (
              <option key={actor} value={actor}>
                {t(ACTOR_LABEL_KEY[actor])}
              </option>
            ))}
          </select>

          <select
            className="pl-select pl-audit-select"
            aria-label={t("settings.audit.filterOutcomeAria")}
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value as OutcomeFilter);
              setOffset(0);
            }}
          >
            <option value="">{t("settings.audit.allOutcomes")}</option>
            <option value="anomaly">{t("settings.audit.outcome.anomaly")}</option>
            {AUDIT_OUTCOMES.map((out) => (
              <option key={out} value={out}>
                {t(OUTCOME_LABEL_KEY[out])}
              </option>
            ))}
          </select>

          <SegmentedControl<TimeRangeKey>
            ariaLabel={t("settings.audit.timeRangeAria")}
            value={timeRange}
            onChange={(next) => {
              setTimeRange(next);
              setOffset(0);
            }}
            options={[
              { value: "24h", label: t("settings.audit.range24h") },
              { value: "7d", label: t("settings.audit.range7d") },
              { value: "30d", label: t("settings.audit.range30d") },
              { value: "all", label: t("common.all") },
            ]}
          />
        </div>

        {/* 表格区域 */}
        {loading ? (
          <Skeleton rows={6} />
        ) : items.length === 0 ? (
          <EmptyState
            title={
              hasActiveFilters
                ? t("settings.audit.emptyFilteredTitle")
                : t("settings.audit.emptyTitle")
            }
            detail={
              hasActiveFilters
                ? t("settings.audit.emptyFilteredDetail")
                : t("settings.audit.emptyDetail")
            }
            action={
              hasActiveFilters ? (
                <Button size="sm" onClick={resetFilters}>
                  {t("settings.audit.resetFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="pl-audit-shell">
            <div className="pl-table-wrap pl-desktop-table">
              <table className="pl-table pl-audit-table">
                <thead>
                  <tr>
                    <th style={{ width: 112 }}>{t("settings.audit.colTime")}</th>
                    <th>{t("settings.audit.colEvent")}</th>
                    <th style={{ width: 140 }}>{t("settings.audit.colActor")}</th>
                    <th style={{ width: 100 }}>{t("settings.audit.colOutcome")}</th>
                    <th className="pl-audit-chevron-cell" aria-label={t("common.details")} />
                  </tr>
                </thead>
                <tbody>
                  {items.map((entry) => {
                    const expanded = expandedIds.has(entry.id);
                    const actionKey = ACTION_LABEL_KEY[entry.action];
                    const actionTitle = actionKey ? t(actionKey) : entry.summary;
                    const rawTarget = entry.resourceName || entry.resourceId || "";
                    const isRedundantSessionTarget =
                      entry.resourceType === "session" && rawTarget === entry.actorLabel;
                    const showTargetChip = Boolean(rawTarget) && !isRedundantSessionTarget;
                    const isSensitiveRead = SENSITIVE_READ_ACTIONS.has(entry.action);
                    const detailHint = formatDetailHint(entry);
                    const hasDetailPayload = Boolean(
                      entry.detail && Object.keys(entry.detail).length > 0,
                    );
                    const fullTime = formatDateTime(entry.ts);

                    return (
                      <Fragment key={entry.id}>
                        <tr
                          className="pl-audit-row"
                          tabIndex={0}
                          aria-expanded={expanded}
                          data-expanded={expanded || undefined}
                          data-outcome={entry.outcome}
                          data-anomaly={entry.outcome === "failure" ? "true" : undefined}
                          onClick={() => toggleExpand(entry.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleExpand(entry.id);
                            }
                          }}
                        >
                          <td title={fullTime}>
                            <div className="pl-audit-time">
                              <span className="pl-audit-time-main mono tabular">
                                {formatTime(entry.ts)}
                              </span>
                              <span className="pl-audit-time-sub mono tabular">
                                {formatDateOnly(entry.ts, locale)}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="pl-audit-event">
                              <div className="pl-audit-event-main">
                                <span className="pl-audit-event-title">{actionTitle}</span>
                                {showTargetChip && (
                                  <code className="pl-audit-target-chip mono" title={rawTarget}>
                                    {rawTarget}
                                  </code>
                                )}
                                {isSensitiveRead && (
                                  <span className="pl-audit-sensitive-tag">
                                    <Eye size={11} aria-hidden="true" />
                                    {t("settings.audit.sensitiveRead")}
                                  </span>
                                )}
                              </div>
                              <div className="pl-audit-event-sub">
                                <span className="pl-audit-cat">
                                  <span
                                    className="pl-audit-cat-dot"
                                    data-cat={entry.category}
                                    aria-hidden="true"
                                  />
                                  {t(CATEGORY_LABEL_KEY[entry.category])}
                                </span>
                                <span className="pl-audit-sep" aria-hidden="true">
                                  ·
                                </span>
                                <code className="pl-audit-action-code mono">{entry.action}</code>
                                {detailHint && (
                                  <>
                                    <span className="pl-audit-sep" aria-hidden="true">
                                      ·
                                    </span>
                                    <span
                                      className="pl-audit-detail-hint"
                                      data-tone={detailHint.tone}
                                      title={detailHint.text}
                                    >
                                      {detailHint.text}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <div className="pl-audit-actor">
                              <span className="pl-audit-actor-name" title={entry.actorLabel}>
                                {entry.actorLabel}
                              </span>
                              <span className="pl-audit-actor-role">
                                {t(ACTOR_LABEL_KEY[entry.actorType])}
                              </span>
                            </div>
                          </td>
                          <td>
                            {entry.outcome === "success" ? (
                              <span className="pl-audit-outcome-ok">
                                <span className="pl-audit-outcome-dot" aria-hidden="true" />
                                {t(OUTCOME_LABEL_KEY.success)}
                              </span>
                            ) : (
                              <Badge tone={entry.outcome === "failure" ? "danger" : "warn"} dot>
                                {t(OUTCOME_LABEL_KEY[entry.outcome])}
                              </Badge>
                            )}
                          </td>
                          <td className="pl-audit-chevron-cell">
                            <span
                              className="pl-audit-chevron"
                              data-expanded={expanded || undefined}
                              aria-hidden="true"
                            >
                              <ChevronRight size={14} />
                            </span>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="pl-audit-detail-row">
                            <td colSpan={5}>
                              <div className="pl-audit-detail-panel">
                                <div className="pl-audit-detail-head">
                                  <span className="pl-audit-detail-summary">
                                    <span className="muted">
                                      {t("settings.audit.detailSummary")}:{" "}
                                    </span>
                                    {entry.summary}
                                  </span>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    style={{ height: 26, minHeight: 26, padding: "0 8px" }}
                                    onClick={() => handleCopyEntry(entry)}
                                  >
                                    <Copy size={11} /> {t("settings.audit.copyJson")}
                                  </Button>
                                </div>

                                <div className="pl-audit-kv-grid">
                                  <div className="pl-audit-kv-cell">
                                    <span className="pl-audit-kv-label">ID</span>
                                    <span className="pl-audit-kv-val mono tabular">
                                      #{entry.id}
                                    </span>
                                  </div>
                                  <div className="pl-audit-kv-cell">
                                    <span className="pl-audit-kv-label">
                                      {t("settings.audit.detailTime")}
                                    </span>
                                    <span className="pl-audit-kv-val mono tabular">{fullTime}</span>
                                  </div>
                                  <div className="pl-audit-kv-cell">
                                    <span className="pl-audit-kv-label">
                                      {t("settings.audit.detailAction")}
                                    </span>
                                    <span className="pl-audit-kv-val mono" title={entry.action}>
                                      {entry.action}
                                    </span>
                                  </div>
                                  {entry.actorId && (
                                    <div className="pl-audit-kv-cell">
                                      <span className="pl-audit-kv-label">
                                        {t("settings.audit.detailActorId")}
                                      </span>
                                      <span className="pl-audit-kv-val mono" title={entry.actorId}>
                                        {entry.actorId}
                                      </span>
                                    </div>
                                  )}
                                  {entry.ip && (
                                    <div className="pl-audit-kv-cell">
                                      <span className="pl-audit-kv-label">IP</span>
                                      <span className="pl-audit-kv-val mono" title={entry.ip}>
                                        {entry.ip}
                                      </span>
                                    </div>
                                  )}
                                  {(entry.resourceType || entry.resourceId) && (
                                    <div className="pl-audit-kv-cell">
                                      <span className="pl-audit-kv-label">
                                        {t("settings.audit.detailResource")}
                                      </span>
                                      <span
                                        className="pl-audit-kv-val mono"
                                        title={`${entry.resourceType ?? ""}${entry.resourceId ? `:${entry.resourceId}` : ""}`}
                                      >
                                        {[
                                          entry.resourceType,
                                          entry.resourceName || entry.resourceId,
                                        ]
                                          .filter(Boolean)
                                          .join(" · ")}
                                      </span>
                                    </div>
                                  )}
                                  {entry.resourceId && entry.resourceId !== entry.resourceName && (
                                    <div className="pl-audit-kv-cell">
                                      <span className="pl-audit-kv-label">
                                        {t("settings.audit.detailResourceId")}
                                      </span>
                                      <span
                                        className="pl-audit-kv-val mono"
                                        title={entry.resourceId}
                                      >
                                        {entry.resourceId}
                                      </span>
                                    </div>
                                  )}
                                  {entry.userAgent && (
                                    <div className="pl-audit-kv-cell pl-audit-kv-cell--wide">
                                      <span className="pl-audit-kv-label">
                                        {t("settings.audit.detailUserAgent")}
                                      </span>
                                      <span className="pl-audit-kv-val mono">
                                        {entry.userAgent}
                                      </span>
                                    </div>
                                  )}
                                </div>

                                {hasDetailPayload && (
                                  <div className="pl-audit-json-wrap">
                                    <div className="pl-audit-json-head">
                                      <span>{t("settings.audit.detailPayload")}</span>
                                    </div>
                                    <pre className="pl-audit-json-pre mono">
                                      {JSON.stringify(entry.detail, null, 2)}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pl-mobile-cards" style={{ padding: 10 }}>
              {items.map((entry) => {
                const expanded = expandedIds.has(entry.id);
                const actionKey = ACTION_LABEL_KEY[entry.action];
                const actionTitle = actionKey ? t(actionKey) : entry.summary;
                const rawTarget = entry.resourceName || entry.resourceId || "";
                const isRedundantSessionTarget =
                  entry.resourceType === "session" && rawTarget === entry.actorLabel;
                const showTargetChip = Boolean(rawTarget) && !isRedundantSessionTarget;
                const isSensitiveRead = SENSITIVE_READ_ACTIONS.has(entry.action);
                const detailHint = formatDetailHint(entry);
                const hasDetailPayload = Boolean(
                  entry.detail && Object.keys(entry.detail).length > 0,
                );
                return (
                  <div key={entry.id} className="pl-mobile-card">
                    <button
                      type="button"
                      className="pl-mobile-card-head"
                      style={{
                        background: "transparent",
                        border: 0,
                        padding: 0,
                        width: "100%",
                        textAlign: "left",
                        cursor: "pointer",
                        color: "inherit",
                      }}
                      aria-expanded={expanded}
                      onClick={() => toggleExpand(entry.id)}
                    >
                      <span
                        className="pl-audit-chevron"
                        data-open={expanded || undefined}
                        style={{ marginTop: 2, flexShrink: 0 }}
                        aria-hidden="true"
                      >
                        <ChevronRight size={14} />
                      </span>
                      <span style={{ display: "block", minWidth: 0, flex: 1 }}>
                        <span className="pl-mobile-card-title" style={{ display: "block" }}>
                          {actionTitle}
                        </span>
                        <span className="pl-mobile-card-meta" style={{ marginTop: 4 }}>
                          <span className="mono tabular">{formatDateTime(entry.ts)}</span>
                          <span>·</span>
                          <span>{entry.actorLabel}</span>
                        </span>
                      </span>
                      <Badge
                        tone={
                          entry.outcome === "success"
                            ? "success"
                            : entry.outcome === "failure"
                              ? "danger"
                              : "warn"
                        }
                      >
                        {t(OUTCOME_LABEL_KEY[entry.outcome])}
                      </Badge>
                    </button>

                    {(showTargetChip || isSensitiveRead || detailHint) && (
                      <div className="pl-mobile-card-meta">
                        {showTargetChip && (
                          <code className="pl-audit-target-chip mono" title={rawTarget}>
                            {rawTarget}
                          </code>
                        )}
                        {isSensitiveRead && (
                          <span className="pl-audit-sensitive-tag">
                            <Eye size={11} aria-hidden="true" />
                            {t("settings.audit.sensitiveRead")}
                          </span>
                        )}
                        {detailHint && (
                          <span className="pl-audit-detail-hint" data-tone={detailHint.tone}>
                            {detailHint.text}
                          </span>
                        )}
                      </div>
                    )}

                    {expanded && (
                      <div
                        className="pl-audit-detail-panel"
                        style={{
                          padding: "8px 0 0",
                          borderTop: "1px solid var(--border-subtle)",
                          background: "transparent",
                        }}
                      >
                        <div className="pl-audit-detail-head">
                          <span className="pl-audit-detail-summary">
                            <span className="muted">{t("settings.audit.detailSummary")}: </span>
                            {entry.summary}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            style={{ height: 26, minHeight: 26, padding: "0 8px" }}
                            onClick={() => handleCopyEntry(entry)}
                          >
                            <Copy size={11} /> {t("settings.audit.copyJson")}
                          </Button>
                        </div>

                        <div className="pl-audit-kv-grid">
                          <div className="pl-audit-kv-cell">
                            <span className="pl-audit-kv-label">ID</span>
                            <span className="pl-audit-kv-val mono tabular">#{entry.id}</span>
                          </div>
                          <div className="pl-audit-kv-cell">
                            <span className="pl-audit-kv-label">
                              {t("settings.audit.detailAction")}
                            </span>
                            <span className="pl-audit-kv-val mono">{entry.action}</span>
                          </div>
                          {entry.actorId && (
                            <div className="pl-audit-kv-cell">
                              <span className="pl-audit-kv-label">
                                {t("settings.audit.detailActorId")}
                              </span>
                              <span className="pl-audit-kv-val mono">{entry.actorId}</span>
                            </div>
                          )}
                          {entry.ip && (
                            <div className="pl-audit-kv-cell">
                              <span className="pl-audit-kv-label">IP</span>
                              <span className="pl-audit-kv-val mono">{entry.ip}</span>
                            </div>
                          )}
                          {(entry.resourceType || entry.resourceId) && (
                            <div className="pl-audit-kv-cell">
                              <span className="pl-audit-kv-label">
                                {t("settings.audit.detailResource")}
                              </span>
                              <span className="pl-audit-kv-val mono">
                                {[entry.resourceType, entry.resourceName || entry.resourceId]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </div>
                          )}
                          {entry.resourceId && entry.resourceId !== entry.resourceName && (
                            <div className="pl-audit-kv-cell">
                              <span className="pl-audit-kv-label">
                                {t("settings.audit.detailResourceId")}
                              </span>
                              <span className="pl-audit-kv-val mono">{entry.resourceId}</span>
                            </div>
                          )}
                          {entry.userAgent && (
                            <div className="pl-audit-kv-cell pl-audit-kv-cell--wide">
                              <span className="pl-audit-kv-label">
                                {t("settings.audit.detailUserAgent")}
                              </span>
                              <span className="pl-audit-kv-val mono">{entry.userAgent}</span>
                            </div>
                          )}
                        </div>

                        {hasDetailPayload && (
                          <div className="pl-audit-json-wrap">
                            <div className="pl-audit-json-head">
                              <span>{t("settings.audit.detailPayload")}</span>
                            </div>
                            <pre className="pl-audit-json-pre mono">
                              {JSON.stringify(entry.detail, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 分页脚 */}
        {!loading && total > 0 && (
          <div className="pl-between" style={{ gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
            <span className="muted tabular" style={{ fontSize: 12 }}>
              {t("settings.audit.paginationSummary", {
                from: pageFrom,
                to: pageTo,
                total,
              })}
            </span>
            <div className="pl-row" style={{ gap: 6 }}>
              <Button
                size="sm"
                disabled={offset <= 0 || refreshing}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              >
                <ChevronLeft size={13} /> {t("settings.audit.prevPage")}
              </Button>
              <Button
                size="sm"
                disabled={!hasMore || refreshing}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                {t("settings.audit.nextPage")} <ChevronRight size={13} />
              </Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
