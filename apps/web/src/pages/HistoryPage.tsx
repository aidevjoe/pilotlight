import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId } from "@pilot/contracts";
import { Camera, ChevronRight, Paperclip, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RunDetailDrawer, type RunDetailDrawerTab } from "../components/history/RunDetailDrawer.js";
import { extractInlineOutputEntries } from "../components/history/RunOutputPanel.js";
import {
  Badge,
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
import { formatDuration, formatRunKind, formatRunStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

const VALID_HISTORY_STATUSES = new Set(["all", "queued", "success", "failed", "stopped"]);

export function HistoryPage() {
  const { isHeadlessMode, devices, subTab, pushToast, navigate } = useAppStore();
  const { t, formatDateTime } = useI18n();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string>(
    () => readHashQuery().get("device") ?? "",
  );
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const raw = readHashQuery().get("status") ?? "all";
    return VALID_HISTORY_STATUSES.has(raw) ? raw : "all";
  });
  const [runSearch, setRunSearch] = useState(() => readHashQuery().get("q") ?? "");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [activeRun, setActiveRun] = useState<RunSummaryItem | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  activeRunIdRef.current = activeRun?.runId ?? null;
  const [drawerTab, setDrawerTab] = useState<RunDetailDrawerTab>("overview");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const loadRuns = useCallback(async () => {
    try {
      const res =
        deviceFilter === DEFAULT_HEADLESS_POOL_ID
          ? await api.listRuns(80, undefined, "headless")
          : await api.listRuns(80, deviceFilter || undefined);
      setLoadError(null);
      setRuns(res.items);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("history.loadFailed"), { tone: "danger", detail: msg });
    } finally {
      setLoading(false);
    }
  }, [deviceFilter, pushToast, t]);

  useEffect(() => {
    if (isHeadlessMode && deviceFilter && deviceFilter !== DEFAULT_HEADLESS_POOL_ID) {
      setDeviceFilter("");
    }
  }, [isHeadlessMode, deviceFilter]);

  useEffect(() => {
    writeHashQuery({ q: runSearch, device: deviceFilter, status: statusFilter }, { status: "all" });
  }, [runSearch, deviceFilter, statusFilter]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // 从概览页或通知深链带入 #/history/<runId> 时：
  // 自动打开该次运行复盘抽屉（不在当前 80 条记录内时按 runId 回退拉取详情）。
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

  const isHeadlessRun = useCallback(
    (r: RunSummaryItem) => r.targetKind === "headless" || isHeadlessTargetId(r.targetId),
    [],
  );

  const formatRunTarget = useCallback(
    (r: RunSummaryItem) =>
      isHeadlessRun(r)
        ? t("schedules.headlessBadge")
        : (deviceNameMap.get(r.targetId) ?? r.targetId),
    [deviceNameMap, isHeadlessRun, t],
  );

  const filteredRuns = useMemo(() => {
    const q = runSearch.trim().toLowerCase();
    return runs.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (q) {
        const targetName = formatRunTarget(r).toLowerCase();
        const headline = (r.summary.headline ?? "").toLowerCase();
        if (
          !r.label.toLowerCase().includes(q) &&
          !r.targetId.toLowerCase().includes(q) &&
          !targetName.includes(q) &&
          !headline.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [formatRunTarget, runSearch, runs, statusFilter]);

  const renderRunRow = (r: RunSummaryItem) => {
    const st = formatRunStatus(r.status);
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    return (
      <tr
        key={r.runId}
        tabIndex={0}
        style={{ cursor: "pointer" }}
        onClick={() => {
          setActiveRun(r);
          setDrawerTab("overview");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setActiveRun(r);
            setDrawerTab("overview");
          }
        }}
      >
        <td>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <span>{r.label}</span>
            {r.artifactCount ? (
              <Badge tone="neutral">
                <Paperclip size={10} /> {r.artifactCount}
              </Badge>
            ) : null}
          </div>
          {(() => {
            if (r.summary.headline) {
              return (
                <div
                  className="muted truncate pl-text-xs"
                  style={{ marginTop: 2, maxWidth: 420 }}
                  title={r.summary.headline}
                >
                  {r.summary.headline}
                </div>
              );
            }
            const kvs = extractInlineOutputEntries(r.output, 4);
            if (kvs.length === 0) return null;
            return (
              <div className="pl-output-inline-list">
                {kvs.map(([k, v]) => (
                  <span key={k} className="pl-output-pill mono">
                    <span className="pl-output-pill-key">{k}</span>
                    <span className="pl-output-pill-val">{v}</span>
                  </span>
                ))}
              </div>
            );
          })()}
        </td>
        <td>{formatRunTarget(r)}</td>
        <td>{formatRunKind(r.runKind)}</td>
        <td>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <Badge tone={st.tone}>{st.label}</Badge>
            {r.summary.hasFailureSnapshot && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                className="pl-text-danger"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveRun(r);
                  setDrawerTab("replay");
                }}
              >
                <Camera size={13} />
              </Button>
            )}
          </div>
        </td>
        <td className="tabular muted">{formatDuration(dur)}</td>
        <td className="tabular muted">{formatDateTime(r.startedAt)}</td>
        <td style={{ width: 32, textAlign: "right" }}>
          <ChevronRight size={15} className="muted" aria-hidden="true" />
        </td>
      </tr>
    );
  };

  const renderMobileRunCard = (r: RunSummaryItem) => {
    const st = formatRunStatus(r.status);
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    const kvs = extractInlineOutputEntries(r.output, 3);
    return (
      <div key={r.runId} className="pl-mobile-card">
        <div className="pl-mobile-card-head">
          <button
            type="button"
            className="pl-mobile-card-title"
            style={{
              background: "transparent",
              border: 0,
              padding: 0,
              textAlign: "left",
              cursor: "pointer",
              flex: 1,
            }}
            onClick={() => {
              setActiveRun(r);
              setDrawerTab("overview");
            }}
          >
            {r.label}
          </button>
          <div className="pl-row pl-gap-1 pl-shrink-0">
            <Badge tone={st.tone}>{st.label}</Badge>
            {r.summary.hasFailureSnapshot && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                className="pl-text-danger"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={() => {
                  setActiveRun(r);
                  setDrawerTab("replay");
                }}
              >
                <Camera size={13} />
              </Button>
            )}
          </div>
        </div>

        <div className="pl-mobile-card-meta">
          <span>{formatRunTarget(r)}</span>
          <span>·</span>
          <span>{formatRunKind(r.runKind)}</span>
          {r.artifactCount ? (
            <Badge tone="neutral">
              <Paperclip size={10} /> {r.artifactCount}
            </Badge>
          ) : null}
        </div>

        {r.summary.headline ? (
          <div className="muted truncate pl-text-xs" title={r.summary.headline}>
            {r.summary.headline}
          </div>
        ) : kvs.length > 0 ? (
          <div className="pl-output-inline-list">
            {kvs.map(([k, v]) => (
              <span key={k} className="pl-output-pill mono">
                <span className="pl-output-pill-key">{k}</span>
                <span className="pl-output-pill-val">{v}</span>
              </span>
            ))}
          </div>
        ) : null}

        <div className="pl-mobile-card-foot">
          <span className="muted tabular pl-text-xs">
            {formatDuration(dur)} · {formatDateTime(r.startedAt)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label={t("history.viewDetails")}
            onClick={() => {
              setActiveRun(r);
              setDrawerTab("overview");
            }}
          >
            <ChevronRight size={15} className="muted" aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  };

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
            onChange={(e) => setDeviceFilter(e.target.value)}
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
            onChange={(e) => setStatusFilter(e.target.value)}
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
        title={t("history.cardTitle", { count: filteredRuns.length })}
        action={
          !loading && runs.length > 0 ? (
            <div className="pl-row pl-gap-2 pl-items-center">
              {runs.length >= 80 && (
                <span className="muted pl-text-xs pl-hide-mobile">
                  {t("history.latestLimitHint", { limit: 80 })}
                </span>
              )}
              <Button size="sm" variant="danger" onClick={() => setConfirmClearOpen(true)}>
                <Trash2 size={12} /> {t("history.clearBtn")}
              </Button>
            </div>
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
          <EmptyState
            title={t("history.emptyTitle")}
            detail={t("history.emptyDetail")}
            action={
              <Button size="sm" variant="primary" onClick={() => navigate("automation")}>
                {t("nav.automation")}
              </Button>
            }
          />
        ) : filteredRuns.length === 0 ? (
          <EmptyState
            title={t("history.emptyFilteredTitle")}
            detail={t("history.emptyFilteredDetail")}
            action={
              <Button
                onClick={() => {
                  setRunSearch("");
                  setStatusFilter("all");
                  setDeviceFilter("");
                }}
              >
                {t("history.resetFilters")}
              </Button>
            }
          />
        ) : (
          <>
            <div className="pl-table-wrap pl-desktop-table">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>{t("history.colTask")}</th>
                    <th>{t("history.colDevice")}</th>
                    <th>{t("history.colKind")}</th>
                    <th>{t("history.colStatus")}</th>
                    <th>{t("history.colDuration")}</th>
                    <th>{t("history.colStartedAt")}</th>
                    <th style={{ width: 32 }} aria-label={t("history.colActions")} />
                  </tr>
                </thead>
                <tbody>{filteredRuns.map((r) => renderRunRow(r))}</tbody>
              </table>
            </div>

            <div className="pl-mobile-cards">{filteredRuns.map((r) => renderMobileRunCard(r))}</div>
          </>
        )}
      </Card>

      <RunDetailDrawer
        runId={activeRun?.runId ?? null}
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
