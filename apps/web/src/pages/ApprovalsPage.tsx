import type { ApprovalPublicView, ApprovalStatus } from "@pilot/contracts";
import { Trash2 } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ApprovalActionSubmitPayload,
  ApprovalItemContent,
} from "../components/approvals/ApprovalItemContent.js";
import {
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
import { useAppStore } from "../lib/store.js";

const RunDetailDrawer = lazy(() =>
  import("../components/history/RunDetailDrawer.js").then((m) => ({
    default: m.RunDetailDrawer,
  })),
);

type FilterTab = "pending" | "all" | "resolved" | "expired" | "cancelled";

export function ApprovalsPage() {
  const { t } = useI18n();
  const { subTab, navigate, pushToast, refreshStatus, approvalVersion, pendingApprovalsCount } =
    useAppStore();
  const [filter, setFilter] = useState<FilterTab>(() =>
    !subTab && pendingApprovalsCount > 0 ? "pending" : "all",
  );
  const [items, setItems] = useState<ApprovalPublicView[]>([]);
  const [finishedCount, setFinishedCount] = useState(0);
  const [scriptLabels, setScriptLabels] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [focusedItem, setFocusedItem] = useState<ApprovalPublicView | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState<ApprovalPublicView | null>(null);
  const [confirmAction, setConfirmAction] = useState<ApprovalActionSubmitPayload | null>(null);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);
  const autoAlignedSubTabRef = useRef<string | null>(null);
  const userPickedFilterRef = useRef(false);
  const autoSelectedPendingRef = useRef(!subTab && pendingApprovalsCount > 0);

  useEffect(() => {
    if (subTab || userPickedFilterRef.current || autoSelectedPendingRef.current) return;
    if (pendingApprovalsCount > 0) {
      autoSelectedPendingRef.current = true;
      setFilter("pending");
    }
  }, [pendingApprovalsCount, subTab]);

  useEffect(() => {
    let cancelled = false;
    api
      .listScripts()
      .then((scriptsRes) => {
        if (cancelled) return;
        const labels: Record<string, string> = {};
        for (const sc of scriptsRes.items) {
          const label = sc.targetApp?.name || sc.name;
          if (label) labels[sc.scriptId] = label;
        }
        setScriptLabels(labels);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const statusParam: ApprovalStatus | undefined = filter === "all" ? undefined : filter;
      const res = await api.listApprovals({ status: statusParam, limit: 100 });
      setItems(res.items);
      setFinishedCount(
        res.finishedCount ?? res.items.filter((it) => it.status !== "pending").length,
      );
      setNowMs(Date.now());
      if (subTab) {
        const found = res.items.find((it) => it.approvalId === subTab);
        if (found) {
          setFocusedItem(found);
          if (autoAlignedSubTabRef.current !== subTab && found.status !== filter) {
            autoAlignedSubTabRef.current = subTab;
            setFilter(found.status);
          } else {
            autoAlignedSubTabRef.current = subTab;
          }
        } else {
          try {
            const detail = await api.getApproval(subTab);
            setFocusedItem(detail.approval);
            if (autoAlignedSubTabRef.current !== subTab && detail.approval.status !== filter) {
              autoAlignedSubTabRef.current = subTab;
              setFilter(detail.approval.status);
            }
          } catch {
            setFocusedItem(null);
          }
        }
      } else {
        autoAlignedSubTabRef.current = null;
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

  const displayedItems = useMemo(() => {
    if (!focusedItem) return items;
    if (filter !== "all" && focusedItem.status !== filter) return items;
    const rest = items.filter((it) => it.approvalId !== focusedItem.approvalId);
    return [focusedItem, ...rest];
  }, [filter, focusedItem, items]);

  const hasPending = displayedItems.some((it) => it.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [hasPending]);

  const handleResolve = async ({ item, action, values }: ApprovalActionSubmitPayload) => {
    setBusyId(item.approvalId);
    try {
      const res = await api.resolveApproval(item.approvalId, action.id, values);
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
      if ((res.ok || res.alreadyResolved) && subTab === item.approvalId) {
        navigate("approvals", null);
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
      if (subTab === item.approvalId) {
        navigate("approvals", null);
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

  const handleClearHistory = async () => {
    setClearing(true);
    try {
      const res = await api.clearApprovals();
      pushToast(t("approvals.toastCleared", { count: res.deleted }), { tone: "info" });
      await loadApprovals();
    } catch (err) {
      pushToast(t("approvals.toastClearFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t("approvals.title")}
        subtitle={t("approvals.subtitle")}
        actions={
          finishedCount > 0 ? (
            <Button variant="danger" disabled={clearing} onClick={() => setConfirmClearOpen(true)}>
              <Trash2 size={14} /> {t("approvals.clearBtn")}
            </Button>
          ) : undefined
        }
      />

      <Tabs
        value={filter}
        onChange={(next) => {
          userPickedFilterRef.current = true;
          setFilter(next as FilterTab);
        }}
        items={[
          { id: "all", label: t("approvals.tabAll") },
          {
            id: "pending",
            label:
              pendingApprovalsCount > 0
                ? `${t("approvals.tabPending")} (${pendingApprovalsCount})`
                : t("approvals.tabPending"),
          },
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
          <div className="pl-flex-col pl-gap-3">
            {displayedItems.map((item) => {
              const isFocused = Boolean(subTab && item.approvalId === subTab);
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
                    <ApprovalItemContent
                      item={item}
                      nowMs={nowMs}
                      scriptLabel={item.scriptId ? scriptLabels[item.scriptId] : undefined}
                      showStatusBadge
                      busy={busyId === item.approvalId}
                      onNavigateRun={(runId) => setInspectRunId(runId)}
                      onSubmitAction={(payload) => void handleResolve(payload)}
                      onRequestConfirmAction={setConfirmAction}
                      onRequestCancel={setConfirmCancel}
                      onValidationError={(msg) => pushToast(msg, { tone: "warn" })}
                    />
                  </Card>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {inspectRunId && (
        <Suspense fallback={null}>
          <RunDetailDrawer
            runId={inspectRunId}
            onClose={() => setInspectRunId(null)}
            onSelectRunId={setInspectRunId}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        danger
        title={t("approvals.confirmClearTitle")}
        message={t("approvals.confirmClearMsg")}
        confirmLabel={t("approvals.confirmClearBtn")}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          setConfirmClearOpen(false);
          void handleClearHistory();
        }}
      />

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
        open={Boolean(confirmAction)}
        danger={confirmAction?.action.style === "danger"}
        title={t("approvals.confirmActionTitle", {
          action: confirmAction?.action.label ?? "",
        })}
        message={t(
          confirmAction?.action.style === "danger"
            ? "approvals.confirmDangerActionMsg"
            : "approvals.confirmActionMsg",
          {
            title: confirmAction?.item.title ?? "",
            action: confirmAction?.action.label ?? "",
          },
        )}
        confirmLabel={confirmAction?.action.label ?? t("common.confirmAction")}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          const target = confirmAction;
          setConfirmAction(null);
          if (target) void handleResolve(target);
        }}
      />
    </>
  );
}
