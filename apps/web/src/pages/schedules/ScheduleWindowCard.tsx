import type { ScheduleType, ScheduleWindow } from "@pilot/contracts";
import { Copy, Edit3, Play, Trash2 } from "lucide-react";
import { Badge, Button, ToggleSwitch } from "../../components/ui/index.js";
import type { SchedulePreviewItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { getEffectiveTimes, getEffectiveWindows, getTriggerMode } from "./helpers.js";

export interface ScheduleWindowCardProps {
  window: ScheduleWindow;
  preview?: SchedulePreviewItem;
  deviceNameMap: ReadonlyMap<string, string>;
  targetLabelMap: ReadonlyMap<string, string>;
  isTriggering: boolean;
  isHeadlessMode?: boolean;
  onToggleEnabled: (w: ScheduleWindow, next: boolean) => void;
  onDuplicate: (w: ScheduleWindow) => void;
  onEdit: (w: ScheduleWindow) => void;
  onTrigger: (w: ScheduleWindow) => void;
  onDelete: (w: ScheduleWindow) => void;
}

export function ScheduleWindowCard({
  window: w,
  preview,
  deviceNameMap,
  targetLabelMap,
  isTriggering,
  isHeadlessMode = false,
  onToggleEnabled,
  onDuplicate,
  onEdit,
  onTrigger,
  onDelete,
}: ScheduleWindowCardProps) {
  const { t, formatDateTime } = useI18n();
  const perDev = preview ? preview.perDevice : [];
  const schedType: ScheduleType = w.scheduleType ?? "window";
  const isHeadless = w.targetType === "headless";
  const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadless);
  const mode = getTriggerMode(w);
  const slots = getEffectiveTimes(w);
  const winRanges = getEffectiveWindows(w);
  const weeklyTag =
    Array.isArray(w.daysOfWeek) && w.daysOfWeek.length > 0
      ? `${t("schedules.weeklySummaryPrefix")}${w.daysOfWeek.map((d) => t(`schedules.weekday.${d}` as "schedules.weekday.0")).join("/")}`
      : "";
  const jitterSummary =
    schedType === "cron"
      ? `Cron ${w.cronExpr ?? ""}`
      : schedType === "interval"
        ? `${t("schedules.intervalSummaryTag", { minutes: w.intervalMinutes ?? 60 })}${w.intervalWindow ? ` (${w.intervalWindow.start}–${w.intervalWindow.end})` : ""}${weeklyTag ? ` · ${weeklyTag}` : ""}`
        : `${
            mode === "window"
              ? winRanges.length > 1
                ? t("schedules.windowsSummaryTag", { count: winRanges.length })
                : t("schedules.windowSummaryTag", {
                    start: winRanges[0]?.start ?? w.jitter.windowStart,
                    end: winRanges[0]?.end ?? w.jitter.windowEnd,
                  })
              : mode === "offset"
                ? t("schedules.offsetSummaryTag", {
                    min: w.jitter.offsetMin,
                    max: w.jitter.offsetMax,
                  })
                : t("schedules.jitterOffTag")
          }${weeklyTag ? ` · ${weeklyTag}` : ""}`;

  return (
    <div
      style={{
        padding: 12,
        borderRadius: 10,
        background: "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="pl-row" style={{ flexWrap: "wrap" }}>
          <strong>{w.label}</strong>
          {isHeadless && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
          {deviceOnlyBlocked && (
            <span title={t("schedules.fullModeOnlyRunTitle")}>
              <Badge tone="warn">{t("schedules.fullModeOnlyBadge")}</Badge>
            </span>
          )}
          {isHeadless && !isHeadlessMode && w.recovery?.enabled && w.recovery.recoveryStep && (
            <Badge tone="success">{t("schedules.recoveryBadge")}</Badge>
          )}
          {schedType === "cron" ? (
            <Badge tone="amber">{w.cronExpr}</Badge>
          ) : schedType === "interval" ? (
            <Badge tone="amber">
              {t("schedules.intervalSummaryTag", {
                minutes: w.intervalMinutes ?? 60,
              })}
            </Badge>
          ) : mode === "window" ? (
            winRanges.map((win, idx) => (
              <Badge key={`${idx}-${win.start}-${win.end}`} tone="amber">
                {win.start}–{win.end}
              </Badge>
            ))
          ) : (
            slots.map((slot, idx) => (
              <Badge key={`${idx}-${slot}`} tone="amber">
                {slot}
              </Badge>
            ))
          )}
          {!w.enabled && <Badge tone="warn">{t("schedules.disabledBadge")}</Badge>}
        </div>
        <div className="pl-row" style={{ flexShrink: 0, flexWrap: "nowrap" }}>
          <ToggleSwitch
            checked={w.enabled}
            ariaLabel={
              w.enabled
                ? t("schedules.disableAria", { label: w.label })
                : t("schedules.enableAria", { label: w.label })
            }
            onChange={(next) => onToggleEnabled(w, next)}
          />
          <Button size="sm" onClick={() => onDuplicate(w)}>
            <Copy size={12} /> {t("schedules.duplicateBtn")}
          </Button>
          <Button size="sm" onClick={() => onEdit(w)}>
            <Edit3 size={12} /> {t("common.edit")}
          </Button>
          <Button
            size="sm"
            disabled={isTriggering || deviceOnlyBlocked}
            title={deviceOnlyBlocked ? t("schedules.fullModeOnlyRunTitle") : undefined}
            onClick={() => onTrigger(w)}
          >
            <Play size={12} /> {isTriggering ? t("common.processing") : t("schedules.runNow")}
          </Button>
          <Button
            size="sm"
            variant="danger"
            iconOnly
            aria-label={t("schedules.deleteAria")}
            onClick={() => onDelete(w)}
          >
            <Trash2 size={12} />
          </Button>
        </div>
      </div>
      <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
        {t("schedules.tasksPrefix")}
        {w.steps.map((s) => targetLabelMap.get(s) ?? s).join(" → ") || t("common.none")}
      </div>
      <div className="pl-between muted" style={{ fontSize: 11.5, marginTop: 4, gap: 8 }}>
        <span>
          {isHeadless ? (
            t("schedules.headlessTargetText")
          ) : (
            <>
              {t("schedules.devicesPrefix")}
              {w.devices.length > 0
                ? w.devices.map((id) => deviceNameMap.get(id) ?? id).join(", ")
                : t("schedules.allEnabledDevices")}
            </>
          )}
          {" · "}
          {jitterSummary}
        </span>
        {w.enabled && perDev.length > 0 && (
          <span className="tabular">
            {t("schedules.nextFirePrefix")}
            {perDev
              .slice(0, 2)
              .map(
                (pd) =>
                  `${!isHeadless && perDev.length > 1 ? `${deviceNameMap.get(pd.deviceId) ?? pd.deviceId} ` : ""}${formatDateTime(pd.nextFireAt)}`,
              )
              .join(" / ")}
            {perDev.length > 2 ? t("schedules.moreDevicesSuffix", { count: perDev.length }) : ""}
          </span>
        )}
      </div>
    </div>
  );
}
