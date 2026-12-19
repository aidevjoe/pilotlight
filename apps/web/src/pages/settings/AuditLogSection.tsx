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
  RotateCcw,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Popover,
  PopoverMenuItem,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
} from "../../components/ui/index.js";
import { type AuditLogQueryParams, api } from "../../lib/api/client.js";
import { readHashQuery, writeHashQuery } from "../../lib/hash-query.js";
import { type Locale, type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

const VALID_AUDIT_RANGES = new Set<TimeRangeKey>(["24h", "7d", "30d", "all"]);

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

const BUILTIN_ACTOR_LABEL_KEY: Record<string, StaticMessageKey> = {
  "Auth Disabled": "settings.audit.actorLabel.authDisabled",
  Local: "settings.audit.actorLabel.local",
  System: "settings.audit.actorLabel.system",
  "API Token": "settings.audit.actorLabel.apiToken",
  "Snippet Eval": "settings.audit.actorLabel.snippetEval",
  "Draft Script": "settings.audit.actorLabel.draftEval",
  "AI Service": "settings.audit.actorLabel.aiService",
  anonymous: "settings.audit.actorLabel.anonymous",
  unknown: "settings.audit.actorLabel.unknown",
};

function localizeActorLabel(
  raw: string,
  t: (key: StaticMessageKey) => string,
  scriptNameById?: ReadonlyMap<string, string>,
): string {
  const directKey = BUILTIN_ACTOR_LABEL_KEY[raw];
  if (directKey) return t(directKey);
  if (raw.startsWith("Script · ")) {
    const ref = raw.slice("Script · ".length).trim();
    if (ref === "__eval_snippet") {
      return t("settings.audit.actorLabel.snippetEval");
    }
    if (ref === "__eval_draft") {
      return t("settings.audit.actorLabel.draftEval");
    }
    const resolvedName = scriptNameById?.get(ref);
    return `${t("settings.audit.actorLabel.scriptPrefix")} · ${resolvedName || ref}`;
  }
  if (raw.startsWith("MCP · ")) {
    const inner = raw.slice("MCP · ".length);
    return `MCP · ${localizeActorLabel(inner, t, scriptNameById)}`;
  }
  return raw;
}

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
  const { locale, t, tryTranslate, formatDateTime, formatTime } = useI18n();

  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [scriptNameById, setScriptNameById] = useState<Map<string, string>>(() => new Map());
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [stats, setStats] = useState<AuditLogStats>({ total: 0, last24h: 0, failures24h: 0 });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState<"json" | "csv" | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const [searchInput, setSearchInput] = useState(() => readHashQuery().get("q") ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(() =>
    (readHashQuery().get("q") ?? "").trim(),
  );
  const [category, setCategory] = useState<AuditCategory | "">(() => {
    const raw = readHashQuery().get("cat") ?? "";
    return (AUDIT_CATEGORIES as readonly string[]).includes(raw) ? (raw as AuditCategory) : "";
  });
  const [actorType, setActorType] = useState<AuditActorType | "">(() => {
    const raw = readHashQuery().get("actor") ?? "";
    return (AUDIT_ACTOR_TYPES as readonly string[]).includes(raw) ? (raw as AuditActorType) : "";
  });
  const [outcome, setOutcome] = useState<OutcomeFilter>(() => {
    const raw = readHashQuery().get("outcome") ?? "";
    if (raw === "anomaly" || (AUDIT_OUTCOMES as readonly string[]).includes(raw)) {
      return raw as OutcomeFilter;
    }
    return "";
  });
  const [timeRange, setTimeRange] = useState<TimeRangeKey>(() => {
    const raw = readHashQuery().get("range") ?? "7d";
    return VALID_AUDIT_RANGES.has(raw as TimeRangeKey) ? (raw as TimeRangeKey) : "7d";
  });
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
    writeHashQuery(
      {
        q: debouncedQuery,
        cat: category,
        actor: actorType,
        outcome,
        range: timeRange,
      },
      { range: "7d" },
    );
  }, [debouncedQuery, category, actorType, outcome, timeRange]);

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
      setLoadError(null);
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
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
        pushToast(t("settings.audit.loadFailed"), {
          tone: "danger",
          detail: msg,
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

  useEffect(() => {
    let active = true;
    void api
      .listScripts()
      .then((res) => {
        if (!active) return;
        const map = new Map<string, string>();
        for (const sc of res.items ?? []) {
          const name = sc.name?.trim();
          if (sc.scriptId && name) {
            map.set(sc.scriptId, name);
          }
        }
        setScriptNameById(map);
      })
      .catch(() => {
        // Non-blocking: fall back to raw actorLabel if script list is unavailable
      });
    return () => {
      active = false;
    };
  }, []);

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
        const labels = detail.changedFields
          .filter((f): f is string => typeof f === "string")
          .map((f) => tryTranslate(`settings.audit.field.${f}`) ?? f);
        if (labels.length > 0) {
          const formatted = new Intl.ListFormat(locale, {
            style: "narrow",
            type: "conjunction",
          }).format(labels);
          return { text: t("settings.audit.changedFields", { fields: formatted }) };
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
    [locale, t, tryTranslate],
  );

  const pageFrom = total === 0 ? 0 : offset + 1;
  const pageTo = Math.min(offset + items.length, total);

  return (
    <>
      {/* 顶部统计 KPI 条 */}
      <div className="pl-grid pl-grid-3 pl-gap-3">
        <Card className="pl-kpi-card">
          <div className="muted pl-text-xs">{t("settings.audit.statTotal")}</div>
          <div
            className="mono tabular"
            style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 4 }}
          >
            {stats.total.toLocaleString(locale)}
          </div>
        </Card>
        <Card className="pl-kpi-card">
          <div className="muted pl-text-xs">{t("settings.audit.statLast24h")}</div>
          <div
            className="mono tabular"
            style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 4 }}
          >
            {stats.last24h.toLocaleString(locale)}
          </div>
        </Card>
        <Card className="pl-kpi-card">
          <div className="muted pl-text-xs">{t("settings.audit.statFailures24h")}</div>
          <div
            className="mono tabular"
            style={{
              fontSize: "var(--text-lg)",
              fontWeight: 700,
              marginTop: 4,
              color: stats.failures24h > 0 ? "var(--status-danger)" : undefined,
            }}
          >
            {stats.failures24h.toLocaleString(locale)}
          </div>
        </Card>
      </div>

      {/* 只追加防篡改提示条 */}
      <div className="pl-audit-notice">
        <div className="pl-audit-notice-main">
          <Lock size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <span className="secondary">{t("settings.audit.appendOnlyNotice")}</span>
        </div>
        <Button size="sm" variant="ghost" onClick={() => navigate("settings", "data")}>
          {t("settings.audit.retentionSettingsLink")}
        </Button>
      </div>

      {/* 主查询卡片 */}
      <Card
        title={t("settings.audit.recordsCardTitle")}
        action={
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={resetFilters}>
                <RotateCcw size={12} /> {t("settings.audit.resetFilters")}
              </Button>
            )}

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
              <Popover
                open={exportMenuOpen}
                onClose={() => setExportMenuOpen(false)}
                containerRef={exportMenuRef}
                mobileSheetTitle={t("settings.audit.exportMenu")}
              >
                <PopoverMenuItem onClick={() => void handleExport("json")}>
                  <FileJson size={14} aria-hidden="true" />
                  <span>{t("settings.audit.exportJson")}</span>
                </PopoverMenuItem>
                <PopoverMenuItem onClick={() => void handleExport("csv")}>
                  <FileSpreadsheet size={14} aria-hidden="true" />
                  <span>{t("settings.audit.exportCsv")}</span>
                </PopoverMenuItem>
              </Popover>
            </div>
          </div>
        }
      >
        {/* 统一 34px 高度的筛选工具栏 */}
        <div className="pl-audit-toolbar">
          <SearchInput
            size="sm"
            width="fill"
            className="pl-audit-search-wrap"
            placeholder={t("settings.audit.searchPlaceholder")}
            ariaLabel={t("settings.audit.searchPlaceholder")}
            value={searchInput}
            onChange={setSearchInput}
          />

          <Select
            className="pl-audit-select"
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
          </Select>

          <Select
            className="pl-audit-select"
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
          </Select>

          <Select
            className="pl-audit-select"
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
          </Select>

          <SegmentedControl<TimeRangeKey>
            compact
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
        ) : loadError && items.length === 0 ? (
          <ErrorState
            title={t("settings.audit.loadFailed")}
            detail={loadError}
            onRetry={() => void loadLogs()}
          />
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
                    <th style={{ width: 176 }}>{t("settings.audit.colActor")}</th>
                    <th style={{ width: 100 }}>{t("settings.audit.colOutcome")}</th>
                    <th className="pl-audit-chevron-cell" aria-label={t("common.details")} />
                  </tr>
                </thead>
                <tbody>
                  {items.map((entry) => {
                    const expanded = expandedIds.has(entry.id);
                    const actionTitle =
                      tryTranslate(`settings.audit.act.${entry.action}`) ?? entry.summary;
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
                            {(() => {
                              const actorDisplay = localizeActorLabel(
                                entry.actorLabel,
                                t,
                                scriptNameById,
                              );
                              const scriptRef =
                                entry.actorId ??
                                (typeof entry.detail?.scriptId === "string"
                                  ? entry.detail.scriptId
                                  : undefined);
                              const actorTitle =
                                scriptRef && !actorDisplay.includes(scriptRef)
                                  ? `${actorDisplay} (${scriptRef})`
                                  : actorDisplay;
                              return (
                                <div className="pl-audit-actor">
                                  <span className="pl-audit-actor-name" title={actorTitle}>
                                    {actorDisplay}
                                  </span>
                                  <span className="pl-audit-actor-role">
                                    {t(ACTOR_LABEL_KEY[entry.actorType])}
                                  </span>
                                </div>
                              );
                            })()}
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
                const actionTitle =
                  tryTranslate(`settings.audit.act.${entry.action}`) ?? entry.summary;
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
                        className="pl-audit-chevron pl-mt-0-5 pl-shrink-0"
                        data-open={expanded || undefined}
                        aria-hidden="true"
                      >
                        <ChevronRight size={14} />
                      </span>
                      <span style={{ display: "block", minWidth: 0, flex: 1 }}>
                        <span className="pl-mobile-card-title" style={{ display: "block" }}>
                          {actionTitle}
                        </span>
                        <span className="pl-mobile-card-meta pl-mt-1">
                          <span className="mono tabular">{formatDateTime(entry.ts)}</span>
                          <span>·</span>
                          <span>{localizeActorLabel(entry.actorLabel, t, scriptNameById)}</span>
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
            <span className="muted tabular pl-text-xs">
              {t("settings.audit.paginationSummary", {
                from: pageFrom,
                to: pageTo,
                total,
              })}
            </span>
            <div className="pl-row pl-gap-1-5">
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
