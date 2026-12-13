import { GripVertical, X } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";

export interface SortableChipItem {
  id: string;
  label: string;
}

export interface SortableChipsProps {
  items: SortableChipItem[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRemove?: (id: string) => void;
  hint?: string;
}

/**
 * 支持直接拖拽（及方向键微调）的步骤顺序标签组，替代繁琐的上下箭头按钮。
 */
export function SortableChips({ items, onReorder, onRemove, hint }: SortableChipsProps) {
  const { t } = useI18n();
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const resolvedHint = hint === undefined ? t("ui.sortableHint") : hint;

  if (items.length === 0) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
        {items.map((item, idx) => {
          const isDragging = draggingIdx === idx;
          const isDropBefore = overIdx === idx && draggingIdx !== null && draggingIdx > idx;
          const isDropAfter = overIdx === idx && draggingIdx !== null && draggingIdx < idx;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: 可拖拽标签容器内含移除按钮，支持方向键重排
            <div
              key={item.id}
              draggable={items.length > 1}
              tabIndex={items.length > 1 ? 0 : undefined}
              className="pl-sortable-chip"
              data-dragging={isDragging || undefined}
              data-drop={isDropBefore ? "before" : isDropAfter ? "after" : undefined}
              title={items.length > 1 ? t("ui.sortableTitle") : item.label}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" && idx > 0) {
                  e.preventDefault();
                  onReorder(idx, idx - 1);
                } else if (e.key === "ArrowRight" && idx < items.length - 1) {
                  e.preventDefault();
                  onReorder(idx, idx + 1);
                }
              }}
              onDragStart={(e) => {
                setDraggingIdx(idx);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(idx));
              }}
              onDragOver={(e) => {
                if (draggingIdx === null || draggingIdx === idx) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overIdx !== idx) {
                  setOverIdx(idx);
                }
              }}
              onDragLeave={() => {
                if (overIdx === idx) {
                  setOverIdx(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const rawFrom = draggingIdx ?? Number(e.dataTransfer.getData("text/plain"));
                setDraggingIdx(null);
                setOverIdx(null);
                if (!Number.isInteger(rawFrom) || rawFrom === idx) return;
                onReorder(rawFrom, idx);
              }}
              onDragEnd={() => {
                setDraggingIdx(null);
                setOverIdx(null);
              }}
            >
              {items.length > 1 && <GripVertical size={12} className="muted pl-drag-handle" />}
              <span className="muted tabular">{idx + 1}.</span>
              <span className="pl-sortable-chip-label">{item.label}</span>
              {onRemove && (
                <button
                  type="button"
                  className="pl-sortable-chip-remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(item.id);
                  }}
                  aria-label={t("ui.sortableRemove", { label: item.label })}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {items.length > 1 && resolvedHint && (
        <span className="muted" style={{ fontSize: 11.5 }}>
          {resolvedHint}
        </span>
      )}
    </div>
  );
}
