import type { ApprovalPublicView } from "@pilot/contracts";
import { Clock, ExternalLink, FileCode2, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, Card, ConfirmDialog, ErrorState, Skeleton } from "../ui/index.js";
import { formatRelativeCreated, formatRemainingExpires } from "./approvalTime.js";

export function PendingApprovalsSection() {
  const { t, formatDateTime } = useI18n();
  const { pendingApprovalsCount, approvalVersion, navigate, setTab, pushToast, refreshStatus } =
    useAppStore();

  const [items, setItems] = useState<ApprovalPublicView[]>([]);
  const [scriptLabels, setScriptLabels] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<ApprovalPublicView | null>(null);
  const [confirmDangerAction, setConfirmDangerAction] = useState<{
    item: ApprovalPublicView;
    actionId: string;
    actionLabel: string;
  } | null>(null);

  const loadPending = useCallback(async () => {
    if (pendingApprovalsCount <= 0) {
      setItems([]);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [res, scriptsRes] = await Promise.all([
        api.listApprovals({ status: "pending", limit: 10 }),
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [pendingApprovalsCount]);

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

  if (pendingApprovalsCount <= 0) {
    return null;
  }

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
            {items.map((item, idx) => {
              const isBusy = busyId === item.approvalId;
              const createdRelative = formatRelativeCreated(item.createdAt, nowMs, t);
              const expiresRemaining = formatRemainingExpires(item.expiresAt, nowMs, t);
              return (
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
                  <div className="pl-row pl-justify-between pl-items-start pl-gap-2-5">
                    <div className="pl-min-w-0 pl-flex-1">
                      <div className="pl-row pl-gap-2 pl-flex-wrap">
                        <span className="pl-font-semibold pl-text-md">{item.title}</span>
                        <Badge tone="info">{t(`approvals.mode.${item.mode}`)}</Badge>
                      </div>
                      <div className="pl-row muted pl-gap-3 pl-text-xs pl-mt-1 pl-flex-wrap">
                        <span className="pl-row pl-gap-1-5">
                          <span
                            title={t("approvals.createdAt", {
                              time: formatDateTime(item.createdAt),
                            })}
                          >
                            <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                            {createdRelative}
                          </span>
                          <span aria-hidden="true">·</span>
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
                  </div>

                  {item.body && (
                    <div
                      style={{
                        marginTop: 10,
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

                  <div className="pl-mt-3">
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
                        className="muted"
                        disabled={isBusy}
                        onClick={() => setConfirmCancel(item)}
                        style={{ marginLeft: "auto" }}
                      >
                        <XCircle size={13} />
                        {t("approvals.cancelBtn")}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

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
