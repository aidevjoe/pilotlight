import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId, type TargetKind } from "@pilot/contracts";
import {
  ArrowUpToLine,
  ChevronDown,
  ChevronUp,
  GripVertical,
  ListOrdered,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api/client.js";
import type { QueuedRunItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatRunKind } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, ConfirmDialog } from "../ui/index.js";

export interface ExecutionQueuePanelProps {
  targetKind: TargetKind;
  targetId: string;
  targetName?: string;
  items?: QueuedRunItem[];
  compact?: boolean;
  collapsible?: boolean;
}

export function ExecutionQueuePanel({
  targetKind,
  targetId,
  targetName,
  items: itemsProp,
  compact = false,
  collapsible = false,
}: ExecutionQueuePanelProps) {
  const { queuedRuns, pushToast, refreshStatus } = useAppStore();
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(!collapsible);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const isHeadless = targetKind === "headless" || !targetId || isHeadlessTargetId(targetId);
  const normalizedTargetId = isHeadless ? targetId || DEFAULT_HEADLESS_POOL_ID : targetId;
  const items =
    itemsProp ??
    queuedRuns.filter((r) =>
      isHeadless
        ? r.targetKind === "headless" || isHeadlessTargetId(r.targetId)
        : r.targetKind === "device" && r.targetId === normalizedTargetId,
    );
  if (items.length === 0) {
    return null;
  }

  // 无障碍标签需区分设备队列与服务端(headless)队列，避免读屏用户听到错误的"设备"限定。
  const sectionAriaLabel = t(isHeadless ? "queue.sectionAriaHeadless" : "queue.sectionAria");

  const draggingIndex = draggingId ? items.findIndex((x) => x.runId === draggingId) : -1;

  const handleReorder = async (runId: string, targetIndex: number) => {
    setBusyId(runId);
    try {
      await api.reorderQueuedRun(runId, targetIndex);
      await refreshStatus();
    } catch (err) {
      pushToast(t("queue.reorderFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (run: QueuedRunItem) => {
    setBusyId(run.runId);
    try {
      await api.stopRun(run.runId, t("queue.removeReason"));
      pushToast(t("queue.removedToast", { label: run.label }), { tone: "info" });
      await refreshStatus();
    } catch (err) {
      pushToast(t("queue.removeFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const res = await api.clearRunQueue(
        isHeadless
          ? { targetKind: "headless", targetId: normalizedTargetId }
          : { targetKind: "device", targetId: normalizedTargetId },
      );
      pushToast(
        targetName
          ? t("queue.clearedToastNamed", { target: targetName, count: res.cleared })
          : t("queue.clearedToast", { count: res.cleared }),
        {
          tone: "info",
        },
      );
      await refreshStatus();
    } catch (err) {
      pushToast(t("queue.clearFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setClearing(false);
    }
  };

  if (collapsible && !expanded) {
    const nextItem = items[0];
    return (
      <section
        aria-label={sectionAriaLabel}
        className="pl-between"
        style={{
          padding: "5px 10px",
          borderRadius: 8,
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-subtle)",
          gap: 8,
          minHeight: 32,
        }}
      >
        <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-1 pl-flex-nowrap pl-overflow-hidden">
          <ListOrdered size={13} className="text-amber" style={{ flexShrink: 0 }} />
          <strong className="pl-text-xs pl-shrink-0">
            {t("queue.title", { count: items.length })}
          </strong>
          {nextItem && (
            <>
              <span className="muted pl-text-xs pl-shrink-0">·</span>
              <span className="secondary truncate pl-text-xs pl-min-w-0" title={nextItem.label}>
                {t("queue.nextItem", { label: nextItem.label })}
              </span>
            </>
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setExpanded(true)}
          aria-label={t("queue.expandAria")}
          style={{ minHeight: 24, padding: "2px 8px", fontSize: "var(--text-xs)", flexShrink: 0 }}
        >
          {t("queue.expandBtn")} <ChevronDown size={12} />
        </Button>
      </section>
    );
  }

  return (
    <section
      aria-label={sectionAriaLabel}
      className={compact ? "pl-queue-panel pl-queue-panel--compact" : "pl-queue-panel"}
    >
      <div className="pl-between pl-gap-2">
        <div className="pl-row pl-gap-1-5">
          <ListOrdered size={14} className="text-amber" />
          <strong className="pl-text-sm">{t("queue.title", { count: items.length })}</strong>
          {items.length > 1 && (
            <span className="muted pl-text-2xs pl-queue-drag-hint">{t("queue.dragHint")}</span>
          )}
        </div>
        <div className="pl-row pl-gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={clearing}
            onClick={() => setConfirmClearOpen(true)}
            aria-label={t("queue.clearAria")}
          >
            <Trash2 size={11} /> {t("queue.clearBtn")}
          </Button>
          {collapsible && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setExpanded(false)}
              aria-label={t("queue.collapseAria")}
            >
              {t("common.collapse")} <ChevronUp size={12} />
            </Button>
          )}
        </div>
      </div>

      <div className={compact ? "pl-queue-list pl-queue-list--compact" : "pl-flex-col pl-gap-1"}>
        {items.map((item, idx) => {
          const isBusy = busyId === item.runId || clearing;
          const isDragging = draggingId === item.runId;
          const isDropBefore =
            dragOverId === item.runId && draggingIndex >= 0 && draggingIndex > idx;
          const isDropAfter =
            dragOverId === item.runId && draggingIndex >= 0 && draggingIndex < idx;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: 可拖拽队列行容器内含按钮，不可套 role="button"
            <div
              key={item.runId}
              className="pl-queue-row"
              draggable={!isBusy && items.length > 1}
              data-dragging={isDragging || undefined}
              data-drop={isDropBefore ? "before" : isDropAfter ? "after" : undefined}
              title={items.length > 1 ? t("queue.dragTitle") : item.label}
              onDragStart={(e) => {
                setDraggingId(item.runId);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", item.runId);
              }}
              onDragOver={(e) => {
                if (!draggingId || draggingId === item.runId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverId !== item.runId) {
                  setDragOverId(item.runId);
                }
              }}
              onDragLeave={() => {
                if (dragOverId === item.runId) {
                  setDragOverId(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const sourceId = draggingId || e.dataTransfer.getData("text/plain");
                setDraggingId(null);
                setDragOverId(null);
                if (!sourceId || sourceId === item.runId) return;
                void handleReorder(sourceId, idx);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDragOverId(null);
              }}
            >
              <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-1 pl-flex-nowrap">
                {items.length > 1 && <GripVertical size={12} className="muted pl-drag-handle" />}
                <span className="muted mono tabular pl-text-2xs pl-shrink-0">#{idx + 1}</span>
                <span
                  style={{
                    fontSize: "var(--text-sm)",
                    fontWeight: 500,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={item.label}
                >
                  {item.label}
                </span>
                {item.runKind !== "script" && (
                  <Badge tone="neutral">{formatRunKind(item.runKind)}</Badge>
                )}
                {item.dryRun && <Badge tone="warn">{t("monitor.dryRunTag")}</Badge>}
              </div>

              <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
                {idx > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    disabled={isBusy}
                    title={t("queue.pinTopTitle")}
                    aria-label={t("queue.pinTopAria", { label: item.label })}
                    onClick={() => void handleReorder(item.runId, 0)}
                  >
                    <ArrowUpToLine size={11} />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  disabled={isBusy}
                  title={t("queue.removeTitle")}
                  aria-label={t("queue.removeAria", { label: item.label })}
                  onClick={() => void handleRemove(item)}
                >
                  <X size={12} />
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={confirmClearOpen}
        title={
          targetName
            ? t("queue.confirmClearTitleNamed", { target: targetName })
            : t("queue.confirmClearTitle")
        }
        message={t("queue.confirmClearMsg", { count: items.length })}
        danger
        confirmLabel={t("queue.confirmClearBtn")}
        onConfirm={() => void handleClear()}
        onClose={() => setConfirmClearOpen(false)}
      />
    </section>
  );
}
