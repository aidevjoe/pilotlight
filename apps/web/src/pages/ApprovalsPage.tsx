import type { ApprovalPublicView, ApprovalStatus } from "@pilot/contracts";
import { Clock, ExternalLink, RefreshCw, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Card, EmptyState, PageHeader, Skeleton, Tabs } from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import { useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";

type FilterTab = "pending" | "all" | "resolved" | "expired" | "cancelled";

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function statusTone(status: ApprovalStatus): "warn" | "ok" | "danger" | "muted" {
  switch (status) {
    case "pending":
      return "warn";
    case "resolved":
      return "ok";
    case "cancelled":
      return "danger";
    default:
      return "muted";
  }
}

export function ApprovalsPage() {
  const { t } = useI18n();
  const { subTab, navigate, pushToast, refreshStatus, approvalVersion } = useAppStore();
  const [filter, setFilter] = useState<FilterTab>("pending");
  const [items, setItems] = useState<ApprovalPublicView[]>([]);
  const [focusedItem, setFocusedItem] = useState<ApprovalPublicView | null>(null);
  const [loading, setLoading] = useState(true);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    try {
      const statusParam: ApprovalStatus | undefined = filter === "all" ? undefined : filter;
      const res = await api.listApprovals({ status: statusParam, limit: 100 });
      setItems(res.items);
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
      pushToast(t("approvals.toastLoadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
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
    const rest = items.filter((it) => it.approvalId !== focusedItem.approvalId);
    return [focusedItem, ...rest];
  }, [focusedItem, items]);

  const handleResolve = async (item: ApprovalPublicView, actionId: string) => {
    setBusyId(item.approvalId);
    try {
      const note = notes[item.approvalId]?.trim() || undefined;
      const res = await api.resolveApproval(item.approvalId, actionId, note);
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
      const note = notes[item.approvalId]?.trim() || undefined;
      await api.cancelApproval(item.approvalId, note);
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
          <div
            className="pl-row"
            style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{item.title}</span>
                <span className="pl-badge" data-tone={statusTone(item.status)}>
                  {t(`approvals.status.${item.status}`)}
                </span>
                <span className="pl-badge" data-tone="info">
                  {t(`approvals.mode.${item.mode}`)}
                </span>
                {item.scriptId && (
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {item.scriptId}
                  </span>
                )}
              </div>
              <div
                className="pl-row muted"
                style={{ gap: 12, fontSize: 12, marginTop: 4, flexWrap: "wrap" }}
              >
                <span>
                  <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  {t("approvals.createdAt", { time: formatDateTime(item.createdAt) })}
                </span>
                <span>{t("approvals.expiresAt", { time: formatDateTime(item.expiresAt) })}</span>
              </div>
            </div>

            <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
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
                marginTop: 10,
                padding: "10px 12px",
                borderRadius: 8,
                background: "var(--bg-subtle)",
                fontSize: 13,
                lineHeight: 1.6,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {item.body}
            </div>
          )}

          {item.status === "pending" ? (
            <div
              style={{
                marginTop: 12,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <input
                type="text"
                className="pl-input"
                placeholder={t("approvals.notePlaceholder")}
                value={notes[item.approvalId] ?? ""}
                onChange={(e) =>
                  setNotes((prev) => ({
                    ...prev,
                    [item.approvalId]: e.target.value,
                  }))
                }
                disabled={isBusy}
              />
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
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
                    onClick={() => void handleResolve(item, action.id)}
                  >
                    {action.label}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => void handleCancel(item)}
                  style={{ marginLeft: "auto" }}
                >
                  <XCircle size={13} />
                  {t("approvals.cancelBtn")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="muted" style={{ marginTop: 10, fontSize: 12.5 }}>
              {item.chosenAction && item.resolvedAt ? (
                <span>
                  {t("approvals.resolvedSummary", {
                    action: chosenSpec?.label ?? item.chosenAction,
                    by: item.resolvedBy ?? "system",
                    time: formatDateTime(item.resolvedAt),
                  })}
                </span>
              ) : null}
              {item.note ? <div style={{ marginTop: 4 }}>{item.note}</div> : null}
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

      {subTab && (
        <div
          className="pl-row"
          style={{
            justifyContent: "space-between",
            padding: "8px 12px",
            borderRadius: 8,
            background: "var(--bg-subtle)",
            fontSize: 12.5,
          }}
        >
          <span>{t("approvals.focusedBanner")}</span>
          <Button size="sm" variant="ghost" onClick={() => navigate("approvals", null)}>
            {t("approvals.showAllBtn")}
          </Button>
        </div>
      )}

      <Tabs
        value={filter}
        onChange={(next) => setFilter(next as FilterTab)}
        items={[
          { id: "pending", label: t("approvals.tabPending") },
          { id: "all", label: t("approvals.tabAll") },
          { id: "resolved", label: t("approvals.tabResolved") },
          { id: "expired", label: t("approvals.tabExpired") },
          { id: "cancelled", label: t("approvals.tabCancelled") },
        ]}
      />

      {loading && displayedItems.length === 0 ? (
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
              filter === "pending" ? t("approvals.emptyPendingDetail") : t("approvals.emptyDetail")
            }
          />
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {displayedItems.map(renderCard)}
        </div>
      )}
    </>
  );
}
