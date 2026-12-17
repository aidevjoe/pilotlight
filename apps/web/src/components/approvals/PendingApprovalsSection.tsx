import type { ApprovalPublicView } from "@pilot/contracts";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { RunDetailDrawer } from "../history/RunDetailDrawer.js";
import { Button, Card, ConfirmDialog, ErrorState, Skeleton } from "../ui/index.js";
import { type ApprovalActionSubmitPayload, ApprovalItemContent } from "./ApprovalItemContent.js";

export function PendingApprovalsSection({
  onPendingItemsChange,
}: {
  onPendingItemsChange?: (items: ApprovalPublicView[]) => void;
} = {}) {
  const { t } = useI18n();
  const { pendingApprovalsCount, approvalVersion, setTab, pushToast, refreshStatus } =
    useAppStore();

  const [items, setItems] = useState<ApprovalPublicView[]>([]);
  const [scriptLabels, setScriptLabels] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<ApprovalPublicView | null>(null);
  const [confirmAction, setConfirmAction] = useState<ApprovalActionSubmitPayload | null>(null);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);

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

  const loadPending = useCallback(async () => {
    if (pendingApprovalsCount <= 0) {
      setItems([]);
      onPendingItemsChange?.([]);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.listApprovals({ status: "pending", limit: 10 });
      setItems(res.items);
      onPendingItemsChange?.(res.items);
      setNowMs(Date.now());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [onPendingItemsChange, pendingApprovalsCount]);

  useEffect(() => {
    void approvalVersion;
    void loadPending();
  }, [loadPending, approvalVersion]);

  useEffect(() => {
    const onPullRefresh = () => {
      void loadPending();
    };
    window.addEventListener("pilot:pull-refresh", onPullRefresh);
    return () => window.removeEventListener("pilot:pull-refresh", onPullRefresh);
  }, [loadPending]);

  useEffect(() => {
    if (items.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [items.length]);

  if (pendingApprovalsCount <= 0 && !inspectRunId) {
    return null;
  }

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
      await Promise.all([loadPending(), refreshStatus()]);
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
      await Promise.all([loadPending(), refreshStatus()]);
    } catch (err) {
      pushToast(t("approvals.toastActionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const displayCount = items.length > 0 ? items.length : pendingApprovalsCount;

  return (
    <>
      {pendingApprovalsCount > 0 && (
        <Card
          className="pl-pending-approvals-card"
          title={
            <span className="pl-row pl-gap-2">
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "var(--radius-full)",
                  background: "var(--status-warn)",
                  boxShadow: "0 0 0 3px color-mix(in srgb, var(--status-warn) 20%, transparent)",
                  flexShrink: 0,
                }}
              />
              <span>{t("dashboard.pendingApprovalsTitle", { count: displayCount })}</span>
            </span>
          }
          action={
            <Button size="sm" variant="ghost" onClick={() => setTab("approvals")}>
              {t("dashboard.viewAllApprovals")}
            </Button>
          }
        >
          {loadError && items.length === 0 ? (
            <ErrorState
              title={t("approvals.toastLoadFailed")}
              detail={loadError}
              onRetry={() => void loadPending()}
            />
          ) : loading && items.length === 0 ? (
            <Skeleton rows={2} />
          ) : (
            <div className="pl-flex-col pl-gap-3">
              {items.map((item, idx) => (
                <div
                  key={item.approvalId}
                  style={
                    idx > 0
                      ? {
                          paddingTop: 14,
                          borderTop: "1px solid var(--border-subtle)",
                        }
                      : undefined
                  }
                >
                  <ApprovalItemContent
                    item={item}
                    nowMs={nowMs}
                    scriptLabel={item.scriptId ? scriptLabels[item.scriptId] : undefined}
                    busy={busyId === item.approvalId}
                    onNavigateRun={(runId) => setInspectRunId(runId)}
                    onSubmitAction={(payload) => void handleResolve(payload)}
                    onRequestConfirmAction={setConfirmAction}
                    onRequestCancel={setConfirmCancel}
                    onValidationError={(msg) => pushToast(msg, { tone: "warn" })}
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <RunDetailDrawer
        runId={inspectRunId}
        onClose={() => setInspectRunId(null)}
        onSelectRunId={setInspectRunId}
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
