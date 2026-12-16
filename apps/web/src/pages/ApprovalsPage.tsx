import type { ApprovalPublicView, ApprovalStatus } from "@pilot/contracts";
import { Clock, ExternalLink, FileCode2, RefreshCw, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  formatRelativeCreated,
  formatRemainingExpires,
} from "../components/approvals/approvalTime.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Tabs,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import { useI18n } from "../lib/i18n/index.js";
import type { BadgeTone } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

type FilterTab = "pending" | "all" | "resolved" | "expired" | "cancelled";

function statusTone(status: ApprovalStatus): BadgeTone {
  switch (status) {
    case "pending":
      return "warn";
    case "resolved":
      return "success";
    case "cancelled":
      return "danger";
    default:
      return "neutral";
  }
}

export function ApprovalsPage() {
  const { t, formatDateTime } = useI18n();
  const { subTab, navigate, pushToast, refreshStatus, approvalVersion, pendingApprovalsCount } =
    useAppStore();
  const [filter, setFilter] = useState<FilterTab>("pending");
  const [items, setItems] = useState<ApprovalPublicView[]>([]);
  const [scriptLabels, setScriptLabels] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [focusedItem, setFocusedItem] = useState<ApprovalPublicView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<ApprovalPublicView | null>(null);
  const [confirmDangerAction, setConfirmDangerAction] = useState<{
    item: ApprovalPublicView;
    actionId: string;
    actionLabel: string;
  } | null>(null);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const statusParam: ApprovalStatus | undefined = filter === "all" ? undefined : filter;
      const [res, scriptsRes] = await Promise.all([
        api.listApprovals({ status: statusParam, limit: 100 }),
        api.listScripts().catch(() => ({ items: [] })),
      ]);
      const labels: Record<string, string> = {};
      for (const sc of scriptsRes.items) {
        const label = sc.targetApp?.name || sc.name;
        if (label) labels[sc.scriptId] = label;
      }
      setScriptLabels(labels);
      setItems(res.items);
      setNowMs(Date.now());
      if (subTab) {
        const found = res.items.find((it) => it.approvalId === subTab);
        if (found) {
          setFocusedItem(found);
        } else {
          try {
            const detail = await api.getApproval(subTab);
            setFocusedItem(detail.approval);
          } catch {
            setFocusedItem(null);
          }
        }
      } else {
        setFocusedItem(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("approvals.toastLoadFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [filter, pushToast, subTab, t]);

  useEffect(() => {
    void approvalVersion;
    void loadApprovals();
  }, [loadApprovals, approvalVersion]);

  useEffect(() => {
    if (!items.some((it) => it.status === "pending")) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [items]);

  const displayedItems = useMemo(() => {
    if (!focusedItem) return items;
    const rest = items.filter((it) => it.approvalId !== focusedItem.approvalId);
    return [focusedItem, ...rest];
  }, [focusedItem, items]);

  const handleResolve = async (item: ApprovalPublicView, actionId: string) => {
    setBusyId(item.approvalId);
    try {
      const res = await api.resolveApproval(item.approvalId, actionId);
      if (res.alreadyResolved) {
        pushToast(t("approvals.toastAlreadyHandled"), { tone: "info" });
      } else if (res.ok) {
        pushToast(t("approvals.toastResolved"), {
          tone: "success",
          detail: res.message,
        });
      } else {
        pushToast(t("approvals.toastActionFailed"), {
          tone: "warn",
          detail: res.message,
        });
      }
      await Promise.all([loadApprovals(), refreshStatus()]);
    } catch (err) {
      pushToast(t("approvals.toastActionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (item: ApprovalPublicView) => {
    setBusyId(item.approvalId);
    try {
      await api.cancelApproval(item.approvalId);
      pushToast(t("approvals.toastCancelled"), { tone: "info" });
      await Promise.all([loadApprovals(), refreshStatus()]);
    } catch (err) {
      pushToast(t("approvals.toastActionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const renderCard = (item: ApprovalPublicView) => {
    const isFocused = Boolean(subTab && item.approvalId === subTab);
    const isBusy = busyId === item.approvalId;
    const chosenSpec = item.chosenAction
      ? item.actions.find((a) => a.id === item.chosenAction)
      : undefined;

    return (
      <div
        key={item.approvalId}
        style={
          isFocused
            ? {
                borderRadius: 12,
                boxShadow: "0 0 0 2px var(--accent)",
              }
            : undefined
        }
      >
        <Card>
          <div className="pl-row pl-justify-between pl-items-start pl-gap-2-5">
            <div className="pl-min-w-0 pl-flex-1">
              <div className="pl-row pl-gap-2 pl-flex-wrap">
                <span className="pl-font-semibold pl-text-md">{item.title}</span>
                <Badge tone={statusTone(item.status)}>{t(`approvals.status.${item.status}`)}</Badge>
                <Badge tone="info">{t(`approvals.mode.${item.mode}`)}</Badge>
              </div>
              <div className="pl-row muted pl-gap-3 pl-text-xs pl-mt-1 pl-flex-wrap">
                <span className="pl-row pl-gap-1-5">
                  {item.status === "pending" ? (
                    <>
                      <span
                        title={t("approvals.createdAt", { time: formatDateTime(item.createdAt) })}
                      >
                        <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                        {formatRelativeCreated(item.createdAt, nowMs, t)}
                      </span>
                      <span aria-hidden="true">·</span>
                      {(() => {
                        const expiresRemaining = formatRemainingExpires(item.expiresAt, nowMs, t);
                        return (
                          <span
                            title={t("approvals.expiresAt", {
                              time: formatDateTime(item.expiresAt),
                            })}
                            style={
                              expiresRemaining.urgent
                                ? {
                                    color: expiresRemaining.expired
                                      ? "var(--status-danger)"
                                      : "var(--status-warn)",
                                    fontWeight: 500,
                                  }
                                : undefined
                            }
                          >
                            {expiresRemaining.text}
                          </span>
                        );
                      })()}
                    </>
                  ) : (
                    <>
                      <span>
                        <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                        {t("approvals.createdAt", { time: formatDateTime(item.createdAt) })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t("approvals.expiresAt", { time: formatDateTime(item.expiresAt) })}
                      </span>
                    </>
                  )}
                </span>
                {item.scriptId && (
                  <span
                    className={`pl-row pl-gap-1 pl-flex-nowrap pl-items-start pl-min-w-0 ${scriptLabels[item.scriptId] ? "" : "mono"}`}
                    title={item.scriptId}
                  >
                    <FileCode2 size={12} style={{ flexShrink: 0, marginTop: 3 }} />
                    <span className="pl-min-w-0">
                      {scriptLabels[item.scriptId] ?? item.scriptId}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="pl-row pl-gap-1-5 pl-shrink-0">
              {item.runId && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => navigate("history", item.runId)}
                  title={item.runId}
                >
                  <ExternalLink size={13} />
                  {t("approvals.sourceRun")}
                </Button>
              )}
              {item.triggeredRunId && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => navigate("history", item.triggeredRunId)}
                  title={item.triggeredRunId}
                >
                  <ExternalLink size={13} />
                  {t("approvals.triggeredRun")}
                </Button>
              )}
            </div>
          </div>

          {item.body && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: 8,
                background: "var(--bg-subtle)",
                fontSize: "var(--text-sm)",
                lineHeight: 1.55,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {item.body}
            </div>
          )}

          {item.status === "pending" ? (
            <div>
              <div className="pl-row pl-gap-2 pl-flex-wrap">
                {item.actions.map((action) => (
                  <Button
                    key={action.id}
                    size="sm"
                    variant={
                      action.style === "primary"
                        ? "primary"
                        : action.style === "danger"
                          ? "danger"
                          : "default"
                    }
                    disabled={isBusy}
                    onClick={() => {
                      if (action.style === "danger") {
                        setConfirmDangerAction({
                          item,
                          actionId: action.id,
                          actionLabel: action.label,
                        });
                      } else {
                        void handleResolve(item, action.id);
                      }
                    }}
                  >
                    {action.label}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => setConfirmCancel(item)}
                  style={{ marginLeft: "auto" }}
                >
                  <XCircle size={13} />
                  {t("approvals.cancelBtn")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="muted" style={{ fontSize: "var(--text-sm)" }}>
              {item.chosenAction && item.resolvedAt ? (
                <span>
                  {t("approvals.resolvedSummary", {
                    action: chosenSpec?.label ?? item.chosenAction,
                    time: formatDateTime(item.resolvedAt),
                  })}
                </span>
              ) : null}
              {item.note ? <div className="pl-mt-1">{item.note}</div> : null}
            </div>
          )}
        </Card>
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title={t("approvals.title")}
        subtitle={t("approvals.subtitle")}
        actions={
          <Button
            size="sm"
            variant="default"
            onClick={() => void loadApprovals()}
            disabled={loading}
          >
            <RefreshCw size={14} />
            {loading ? t("common.refreshing") : t("common.refresh")}
          </Button>
        }
      />

      <Tabs
        value={filter}
        onChange={(next) => setFilter(next as FilterTab)}
        items={[
          {
            id: "pending",
            label:
              pendingApprovalsCount > 0
                ? `${t("approvals.tabPending")} (${pendingApprovalsCount})`
                : t("approvals.tabPending"),
          },
          { id: "all", label: t("approvals.tabAll") },
          { id: "resolved", label: t("approvals.tabResolved") },
          { id: "expired", label: t("approvals.tabExpired") },
          { id: "cancelled", label: t("approvals.tabCancelled") },
        ]}
      />

      <div role="tabpanel">
        {loadError && displayedItems.length === 0 ? (
          <Card>
            <ErrorState
              title={t("approvals.toastLoadFailed")}
              detail={loadError}
              onRetry={() => void loadApprovals()}
            />
          </Card>
        ) : loading && displayedItems.length === 0 ? (
          <Card>
            <Skeleton rows={4} />
          </Card>
        ) : displayedItems.length === 0 ? (
          <Card>
            <EmptyState
              title={
                filter === "pending" ? t("approvals.emptyPendingTitle") : t("approvals.emptyTitle")
              }
              detail={
                filter === "pending"
                  ? t("approvals.emptyPendingDetail")
                  : t("approvals.emptyDetail")
              }
            />
          </Card>
        ) : (
          <div className="pl-flex-col pl-gap-3">{displayedItems.map(renderCard)}</div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(confirmCancel)}
        danger
        title={t("approvals.confirmCancelTitle", { title: confirmCancel?.title ?? "" })}
        message={t("approvals.confirmCancelMsg")}
        confirmLabel={t("approvals.cancelBtn")}
        onClose={() => setConfirmCancel(null)}
        onConfirm={() => {
          const target = confirmCancel;
          setConfirmCancel(null);
          if (target) void handleCancel(target);
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDangerAction)}
        danger
        title={t("approvals.confirmActionTitle", {
          action: confirmDangerAction?.actionLabel ?? "",
        })}
        message={t("approvals.confirmActionMsg", {
          title: confirmDangerAction?.item.title ?? "",
          action: confirmDangerAction?.actionLabel ?? "",
        })}
        confirmLabel={confirmDangerAction?.actionLabel ?? t("common.confirmAction")}
        onClose={() => setConfirmDangerAction(null)}
        onConfirm={() => {
          const target = confirmDangerAction;
          setConfirmDangerAction(null);
          if (target) void handleResolve(target.item, target.actionId);
        }}
      />
    </>
  );
}
