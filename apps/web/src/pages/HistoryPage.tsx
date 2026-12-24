import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RunDetailDrawerTab } from "../components/history/RunDetailDrawer.js";
import { RunHistoryTable } from "../components/history/RunHistoryTable.js";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { readHashQuery, writeHashQuery } from "../lib/hash-query.js";
import { useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";

const RunDetailDrawer = lazy(() =>
  import("../components/history/RunDetailDrawer.js").then((m) => ({
    default: m.RunDetailDrawer,
  })),
);

const VALID_HISTORY_STATUSES = new Set(["all", "queued", "success", "failed", "stopped"]);
const PAGE_SIZE = 50;

export function HistoryPage() {
  const { isHeadlessMode, devices, subTab, pushToast, navigate } = useAppStore();
  const { t } = useI18n();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [deviceFilter, setDeviceFilter] = useState<string>(
    () => readHashQuery().get("device") ?? "",
  );
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const raw = readHashQuery().get("status") ?? "all";
    return VALID_HISTORY_STATUSES.has(raw) ? raw : "all";
  });
  const [runSearch, setRunSearch] = useState(() => readHashQuery().get("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(() =>
    (readHashQuery().get("q") ?? "").trim(),
  );
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [activeRun, setActiveRun] = useState<RunSummaryItem | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  activeRunIdRef.current = activeRun?.runId ?? null;
  const [drawerTab, setDrawerTab] = useState<RunDetailDrawerTab>("overview");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = runSearch.trim();
      setDebouncedSearch((prev) => {
        if (prev !== next) {
          setOffset(0);
        }
        return next;
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [runSearch]);

  const loadRuns = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await api.listRuns({
        limit: PAGE_SIZE,
        offset,
        ...(deviceFilter === DEFAULT_HEADLESS_POOL_ID
          ? { targetKind: "headless" as const }
          : deviceFilter
            ? { targetId: deviceFilter }
            : {}),
        ...(statusFilter !== "all" ? { status: statusFilter } : {}),
        ...(debouncedSearch ? { q: debouncedSearch } : {}),
      });
      if (seq !== requestSeqRef.current) return;
      if (res.items.length === 0 && offset > 0 && res.total > 0) {
        setOffset(Math.max(0, Math.floor((res.total - 1) / PAGE_SIZE) * PAGE_SIZE));
        return;
      }
      hasLoadedRef.current = true;
      setLoadError(null);
      setRuns(res.items);
      setTotal(res.total);
      setHasMore(res.hasMore);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("history.loadFailed"), { tone: "danger", detail: msg });
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [debouncedSearch, deviceFilter, offset, pushToast, statusFilter, t]);

  useEffect(() => {
    if (isHeadlessMode && deviceFilter && deviceFilter !== DEFAULT_HEADLESS_POOL_ID) {
      setDeviceFilter("");
      setOffset(0);
    }
  }, [isHeadlessMode, deviceFilter]);

  useEffect(() => {
    writeHashQuery(
      { q: debouncedSearch, device: deviceFilter, status: statusFilter },
      { status: "all" },
    );
  }, [debouncedSearch, deviceFilter, statusFilter]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // 从概览页或通知深链带入 #/history/<runId> 时：
  // 自动打开该次运行复盘抽屉（不在当前页记录内时按 runId 回退拉取详情）。
  useEffect(() => {
    if (!subTab) return;
    const matched = runs.find((r) => r.runId === subTab);
    if (matched) {
      setActiveRun(matched);
      if (activeRunIdRef.current !== subTab) {
        setDrawerTab("overview");
      }
      return;
    }
    if (loading || activeRunIdRef.current === subTab) return;
    let cancelled = false;
    void api
      .getRun(subTab)
      .then((res) => {
        if (cancelled) return;
        if (!res.item) {
          navigate("history", null, { query: readHashQuery().toString() });
          pushToast(t("history.runNotFoundToast"), { tone: "info" });
          return;
        }
        setActiveRun(res.item);
        setDrawerTab("overview");
      })
      .catch(() => {
        if (cancelled) return;
        navigate("history", null, { query: readHashQuery().toString() });
        pushToast(t("history.runNotFoundToast"), { tone: "info" });
      });
    return () => {
      cancelled = true;
    };
  }, [subTab, runs, loading, navigate, pushToast, t]);

  const hasActiveFilters = Boolean(runSearch.trim() || deviceFilter || statusFilter !== "all");
  const pageFrom = total === 0 ? 0 : offset + 1;
  const pageTo = Math.min(offset + runs.length, total);

  return (
    <>
      <PageHeader title={t("history.title")} subtitle={t("history.subtitle")} />

      <Card>
        <div className="pl-filter-bar">
          <SearchInput
            width="fill"
            ariaLabel={t("history.searchAria")}
            placeholder={t("history.searchPlaceholder")}
            value={runSearch}
            onChange={setRunSearch}
          />
          <Select
            style={{ width: "auto", minWidth: 150 }}
            aria-label={t("history.deviceFilterAria")}
            value={deviceFilter}
            onChange={(e) => {
              setDeviceFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">
              {isHeadlessMode ? t("history.allTargetsHeadless") : t("history.allDevices")}
            </option>
            <option value={DEFAULT_HEADLESS_POOL_ID}>{t("history.headlessOnly")}</option>
            {!isHeadlessMode &&
              devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.name}
                </option>
              ))}
          </Select>
          <Select
            style={{ width: "auto", minWidth: 130 }}
            aria-label={t("history.statusFilterAria")}
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="all">{t("history.allStatuses")}</option>
            <option value="queued">{t("history.statusQueued")}</option>
            <option value="success">{t("history.statusSuccessOnly")}</option>
            <option value="failed">{t("history.statusFailedOnly")}</option>
            <option value="stopped">{t("history.statusStopped")}</option>
          </Select>
        </div>
      </Card>

      <Card
        title={t("history.cardTitle")}
        action={
          !loading && total > 0 ? (
            <Button size="sm" variant="danger" onClick={() => setConfirmClearOpen(true)}>
              <Trash2 size={12} /> {t("history.clearBtn")}
            </Button>
          ) : undefined
        }
      >
        {loading ? (
          <Skeleton rows={4} />
        ) : loadError && runs.length === 0 ? (
          <ErrorState
            title={t("history.loadFailed")}
            detail={loadError}
            onRetry={() => void loadRuns()}
          />
        ) : runs.length === 0 ? (
          hasActiveFilters ? (
            <EmptyState
              title={t("history.emptyFilteredTitle")}
              detail={t("history.emptyFilteredDetail")}
              action={
                <Button
                  onClick={() => {
                    setRunSearch("");
                    setDebouncedSearch("");
                    setStatusFilter("all");
                    setDeviceFilter("");
                    setOffset(0);
                  }}
                >
                  {t("history.resetFilters")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              title={t("history.emptyTitle")}
              detail={t("history.emptyDetail")}
              action={
                <Button size="sm" variant="primary" onClick={() => navigate("automation")}>
                  {t("nav.automation")}
                </Button>
              }
            />
          )
        ) : (
          <RunHistoryTable
            runs={runs}
            deviceNameMap={deviceNameMap}
            onSelectRun={(run, tab) => {
              setActiveRun(run);
              setDrawerTab(tab);
            }}
          />
        )}

        {!loading && total > 0 && (
          <div className="pl-between" style={{ gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
            <span className="muted tabular pl-text-xs">
              {t("history.paginationSummary", {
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
                <ChevronLeft size={13} /> {t("history.prevPage")}
              </Button>
              <Button
                size="sm"
                disabled={!hasMore || refreshing}
                onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              >
                {t("history.nextPage")} <ChevronRight size={13} />
              </Button>
            </div>
          </div>
        )}
      </Card>

      {activeRun && (
        <Suspense fallback={null}>
          <RunDetailDrawer
            runId={activeRun.runId}
            initialRun={activeRun}
            initialTab={drawerTab}
            onClose={() => {
              setActiveRun(null);
              if (subTab) {
                navigate("history", null, { query: readHashQuery().toString() });
              }
            }}
            onSelectRunId={(id) => navigate("history", id, { query: readHashQuery().toString() })}
            onAfterRerun={loadRuns}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(confirmClearOpen)}
        title={
          deviceFilter
            ? t("history.confirmClearTargetTitle", {
                target:
                  deviceFilter === DEFAULT_HEADLESS_POOL_ID
                    ? t("schedules.headlessBadge")
                    : (deviceNameMap.get(deviceFilter) ?? deviceFilter),
              })
            : t("history.confirmClearTitle")
        }
        message={
          deviceFilter
            ? t("history.confirmClearTargetMsg", {
                target:
                  deviceFilter === DEFAULT_HEADLESS_POOL_ID
                    ? t("schedules.headlessBadge")
                    : (deviceNameMap.get(deviceFilter) ?? deviceFilter),
              })
            : t("history.confirmClearMsg")
        }
        danger
        confirmLabel={
          deviceFilter ? t("history.confirmClearTargetBtn") : t("history.confirmClearBtn")
        }
        onConfirm={() =>
          void api
            .clearRuns(
              deviceFilter === DEFAULT_HEADLESS_POOL_ID
                ? { targetKind: "headless" }
                : deviceFilter
                  ? { targetId: deviceFilter }
                  : undefined,
            )
            .then(() => {
              pushToast(t("history.clearedToast"), { tone: "info" });
              if (offset !== 0) {
                setOffset(0);
                return;
              }
              return loadRuns();
            })
            .catch((err) =>
              pushToast(t("history.clearFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            )
        }
        onClose={() => setConfirmClearOpen(false)}
      />
    </>
  );
}
