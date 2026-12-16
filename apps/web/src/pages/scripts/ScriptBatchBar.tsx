import { CalendarPlus, Play } from "lucide-react";
import { Button, SortableChips } from "../../components/ui/index.js";
import type { ScriptPlatformItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";

export interface ScriptBatchBarProps {
  selectedOrder: string[];
  batchOrderMode: "fixed" | "random";
  batchRunning: boolean;
  canRun: boolean;
  targetMetaMap: Map<string, { label: string; platforms?: ScriptPlatformItem[]; enabled: boolean }>;
  onOrderModeChange: (mode: "fixed" | "random") => void;
  onClear: () => void;
  onSaveAsSchedule: () => void;
  onLaunch: () => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRemove: (id: string) => void;
}

export function ScriptBatchBar({
  selectedOrder,
  batchOrderMode,
  batchRunning,
  canRun,
  targetMetaMap,
  onOrderModeChange,
  onClear,
  onSaveAsSchedule,
  onLaunch,
  onReorder,
  onRemove,
}: ScriptBatchBarProps) {
  const { t } = useI18n();
  if (selectedOrder.length === 0) return null;

  return (
    <aside className="pl-batch-bar" aria-label={t("scripts.batch.aria")}>
      <div className="pl-between pl-flex-wrap pl-gap-2">
        <div className="pl-row pl-flex-wrap">
          <strong>{t("scripts.batch.selectedCount", { count: selectedOrder.length })}</strong>
          <select
            className="pl-select"
            aria-label={t("scripts.batch.orderAria")}
            style={{ width: "auto", minHeight: 34, padding: "4px 8px", fontSize: "var(--text-sm)" }}
            value={batchOrderMode}
            onChange={(e) => onOrderModeChange(e.target.value as "fixed" | "random")}
          >
            <option value="fixed">{t("scripts.batch.orderFixed")}</option>
            <option value="random">{t("scripts.batch.orderRandom")}</option>
          </select>
        </div>

        <div className="pl-row pl-flex-wrap">
          <Button size="sm" onClick={onClear}>
            {t("scripts.batch.clearSelection")}
          </Button>
          <Button size="sm" onClick={onSaveAsSchedule}>
            <CalendarPlus size={13} /> {t("scripts.batch.saveAsSchedule")}
          </Button>
          <Button size="sm" variant="primary" disabled={!canRun || batchRunning} onClick={onLaunch}>
            <Play size={13} />{" "}
            {batchRunning ? t("scripts.batch.starting") : t("scripts.batch.runNow")}
          </Button>
        </div>
      </div>

      <SortableChips
        items={selectedOrder.map((id) => ({
          id,
          label: targetMetaMap.get(id)?.label ?? id,
        }))}
        onReorder={onReorder}
        onRemove={onRemove}
      />
    </aside>
  );
}
