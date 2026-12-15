import type { ScheduleDefinition, ScheduleType } from "@pilot/contracts";
import { Copy, Edit3, Play, Trash2 } from "lucide-react";
import { Badge, Button, ToggleSwitch } from "../../components/ui/index.js";
import type { SchedulePreviewItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { getEffectiveTimes, getEffectiveWindows, getTriggerMode } from "./helpers.js";

export interface ScheduleWindowCardProps {
  window: ScheduleDefinition;
  preview?: SchedulePreviewItem;
  deviceNameMap: ReadonlyMap<string, string>;
  targetLabelMap: ReadonlyMap<string, string>;
  accountEnv?: string;
  isTriggering: boolean;
  isHeadlessMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (scheduleId: string) => void;
  onTagClick?: (tag: string) => void;
  onToggleEnabled: (w: ScheduleDefinition, next: boolean) => void;
  onDuplicate: (w: ScheduleDefinition) => void;
  onEdit: (w: ScheduleDefinition) => void;
  onTrigger: (w: ScheduleDefinition) => void;
  onDelete: (w: ScheduleDefinition) => void;
}

export function ScheduleWindowCard({
  window: w,
  preview,
  deviceNameMap,
  targetLabelMap,
  accountEnv,
  isTriggering,
  isHeadlessMode = false,
  selected = false,
  onToggleSelect,
  onTagClick,
  onToggleEnabled,
  onDuplicate,
  onEdit,
  onTrigger,
  onDelete,
}: ScheduleWindowCardProps) {
  const { t, formatDateTime } = useI18n();
  const perTarget = preview ? preview.perTarget : [];
  const schedType: ScheduleType = w.scheduleType ?? "window";
  const isHeadless = w.targetKind === "headless";
  const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadless);
  const mode = getTriggerMode(w);
  const slots = getEffectiveTimes(w);
  const winRanges = getEffectiveWindows(w);
  const keyedWinRanges = (() => {
    const counts = new Map<string, number>();
    return winRanges.map((win) => {
      const base = `${win.start}-${win.end}`;
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      return { ...win, key: n === 1 ? base : `${base}#${n}` };
    });
  })();
  const keyedSlots = (() => {
    const counts = new Map<string, number>();
    return slots.map((slot) => {
      const n = (counts.get(slot) ?? 0) + 1;
      counts.set(slot, n);
      return { slot, key: n === 1 ? slot : `${slot}#${n}` };
    });
  })();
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
                    start: winRanges[0]?.start ?? "09:00",
                    end: winRanges[0]?.end ?? "09:30",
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
      className="pl-schedule-card"
      style={{
        padding: 12,
        borderRadius: 10,
        background: "var(--bg-elevated)",
        border: selected ? "1px solid var(--accent-primary)" : "1px solid var(--border-subtle)",
      }}
    >
      <div className="pl-between pl-schedule-card-top" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="pl-row" style={{ flexWrap: "wrap" }}>
          {onToggleSelect && (
            <input
              type="checkbox"
              checked={selected}
              aria-label={w.label}
              onChange={() => onToggleSelect(w.id)}
              style={{ cursor: "pointer", marginRight: 2 }}
            />
          )}
          <strong>{w.label}</strong>
          {w.tags?.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => onTagClick?.(tag)}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                cursor: onTagClick ? "pointer" : "default",
              }}
            >
              <Badge tone="neutral">#{tag}</Badge>
            </button>
          ))}
          {isHeadless && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
          {deviceOnlyBlocked && (
            <span title={t("schedules.fullModeOnlyRunTitle")}>
              <Badge tone="warn">{t("schedules.fullModeOnlyBadge")}</Badge>
            </span>
          )}
          {isHeadless && !isHeadlessMode && w.recovery?.enabled && w.recovery.recoveryStep && (
            <Badge tone="success">{t("schedules.recoveryBadge")}</Badge>
          )}
          {accountEnv && (
            <Badge tone="info">{t("schedules.accountRunBadge", { envName: accountEnv })}</Badge>
          )}
          {accountEnv && w.accountRun?.accountTags && w.accountRun.accountTags.length > 0 && (
            <Badge tone="neutral">
              {t("schedules.accountRunTagsBadge", { tags: w.accountRun.accountTags.join(", ") })}
            </Badge>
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
            keyedWinRanges.map((win) => (
              <Badge key={win.key} tone="amber">
                {win.start}–{win.end}
              </Badge>
            ))
          ) : (
            keyedSlots.map(({ slot, key }) => (
              <Badge key={key} tone="amber">
                {slot}
              </Badge>
            ))
          )}
          {!w.enabled && <Badge tone="warn">{t("schedules.disabledBadge")}</Badge>}
        </div>
        <div className="pl-row pl-schedule-card-actions">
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
              {w.targetIds.length > 0
                ? w.targetIds.map((id) => deviceNameMap.get(id) ?? id).join(", ")
                : t("schedules.allEnabledDevices")}
            </>
          )}
          {" · "}
          {jitterSummary}
        </span>
        {w.enabled && perTarget.length > 0 && (
          <span className="tabular">
            {t("schedules.nextFirePrefix")}
            {perTarget
              .slice(0, 2)
              .map(
                (pt) =>
                  `${!isHeadless && perTarget.length > 1 ? `${deviceNameMap.get(pt.targetId) ?? pt.targetId} ` : ""}${formatDateTime(pt.nextFireAt)}`,
              )
              .join(" / ")}
            {perTarget.length > 2
              ? t("schedules.moreDevicesSuffix", { count: perTarget.length })
              : ""}
          </span>
        )}
      </div>
    </div>
  );
}
