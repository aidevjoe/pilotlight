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
import { formatRunKind } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, ConfirmDialog } from "../ui/index.js";

export interface DeviceQueuePanelProps {
  deviceId: string;
  deviceName?: string;
  items?: QueuedRunItem[];
  compact?: boolean;
  collapsible?: boolean;
}

export function DeviceQueuePanel({
  deviceId,
  deviceName,
  items: itemsProp,
  compact = false,
  collapsible = false,
}: DeviceQueuePanelProps) {
  const { queuedRuns, pushToast, refreshStatus } = useAppStore();
  const [expanded, setExpanded] = useState(!collapsible);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const items = itemsProp ?? queuedRuns.filter((r) => r.deviceId === deviceId);
  if (items.length === 0) {
    return null;
  }

  const draggingIndex = draggingId ? items.findIndex((x) => x.runId === draggingId) : -1;

  const handleReorder = async (runId: string, targetIndex: number) => {
    setBusyId(runId);
    try {
      await api.reorderQueuedRun(runId, targetIndex);
      await refreshStatus();
    } catch (err) {
      pushToast("调整队列顺序失败", {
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
      await api.stopRun(run.runId, "从待执行队列移出");
      pushToast(`已移出队列「${run.label}」`, { tone: "info" });
      await refreshStatus();
    } catch (err) {
      pushToast("移出队列失败", {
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
      const res = await api.clearRunQueue(deviceId);
      pushToast(`已清空${deviceName ? `「${deviceName}」` : ""}待执行队列 (${res.cleared} 项)`, {
        tone: "info",
      });
      await refreshStatus();
    } catch (err) {
      pushToast("清空队列失败", {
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
        aria-label="设备待执行任务队列"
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
        <div
          className="pl-row"
          style={{ gap: 6, minWidth: 0, flex: 1, flexWrap: "nowrap", overflow: "hidden" }}
        >
          <ListOrdered size={13} className="text-amber" style={{ flexShrink: 0 }} />
          <strong style={{ fontSize: 12, flexShrink: 0 }}>待执行队列 ({items.length})</strong>
          {nextItem && (
            <>
              <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
                ·
              </span>
              <span
                className="secondary truncate"
                style={{ fontSize: 12, minWidth: 0 }}
                title={nextItem.label}
              >
                下一项：{nextItem.label}
              </span>
            </>
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setExpanded(true)}
          aria-label="展开待执行队列管理"
          style={{ minHeight: 24, padding: "2px 8px", fontSize: 12, flexShrink: 0 }}
        >
          展开管理 <ChevronDown size={12} />
        </Button>
      </section>
    );
  }

  return (
    <section
      aria-label="设备待执行任务队列"
      style={{
        padding: compact ? 8 : 10,
        borderRadius: 10,
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div className="pl-between" style={{ gap: 8 }}>
        <div className="pl-row" style={{ gap: 6 }}>
          <ListOrdered size={14} className="text-amber" />
          <strong style={{ fontSize: 12.5 }}>待执行队列 ({items.length})</strong>
          {items.length > 1 && (
            <span className="muted" style={{ fontSize: 11 }}>
              拖拽调整顺序
            </span>
          )}
        </div>
        <div className="pl-row" style={{ gap: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            disabled={clearing}
            onClick={() => setConfirmClearOpen(true)}
            aria-label="清空待执行队列"
          >
            <Trash2 size={11} /> 清空队列
          </Button>
          {collapsible && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setExpanded(false)}
              aria-label="收起待执行队列"
            >
              收起 <ChevronUp size={12} />
            </Button>
          )}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {items.map((item, idx) => {
          const isBusy = busyId === item.runId || clearing;
          const isDragging = draggingId === item.runId;
          const isDropBefore =
            dragOverId === item.runId && draggingIndex >= 0 && draggingIndex > idx;
          const isDropAfter =
            dragOverId === item.runId && draggingIndex >= 0 && draggingIndex < idx;
          return (
            <div
              key={item.runId}
              className="pl-queue-row"
              draggable={!isBusy && items.length > 1}
              data-dragging={isDragging || undefined}
              data-drop={isDropBefore ? "before" : isDropAfter ? "after" : undefined}
              title={items.length > 1 ? "拖拽调整执行顺序" : item.label}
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
              <div className="pl-row" style={{ gap: 6, minWidth: 0, flex: 1, flexWrap: "nowrap" }}>
                {items.length > 1 && <GripVertical size={12} className="muted pl-drag-handle" />}
                <span className="muted mono tabular" style={{ fontSize: 11, flexShrink: 0 }}>
                  #{idx + 1}
                </span>
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 500,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={item.label}
                >
                  {item.label}
                </span>
                <Badge tone="neutral">{formatRunKind(item.runKind)}</Badge>
                {item.dryRun && <Badge tone="warn">演练</Badge>}
              </div>

              <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
                {idx > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    title="置顶（下一个执行）"
                    aria-label={`置顶 ${item.label}`}
                    onClick={() => void handleReorder(item.runId, 0)}
                  >
                    <ArrowUpToLine size={11} />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  title="移出队列"
                  aria-label={`移出队列 ${item.label}`}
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
        title={`清空${deviceName ? `「${deviceName}」` : ""}待执行队列？`}
        message={`将取消队列中全部 ${items.length} 个待执行任务，正在运行中的任务不受影响。`}
        danger
        confirmLabel="确认清空"
        onConfirm={() => void handleClear()}
        onClose={() => setConfirmClearOpen(false)}
      />
    </section>
  );
}
