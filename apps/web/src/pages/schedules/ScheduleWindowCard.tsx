import type { ScheduleDefinition, ScheduleType } from "@pilot/contracts";
import {
  ChevronDown,
  Clock,
  ListChecks,
  Pencil,
  Play,
  Server,
  Smartphone,
  Trash2,
} from "lucide-react";
import { Fragment, useRef, useState } from "react";
import {
  Badge,
  Button,
  Checkbox,
  EntityActionBar,
  Popover,
  ToggleSwitch,
} from "../../components/ui/index.js";
import type { SchedulePreviewItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import {
  formatCompactNextFire,
  formatCompactNextFireRange,
  getEffectiveTimes,
  getEffectiveWindows,
  getTriggerMode,
  groupScheduleSteps,
  type ScriptTargetOption,
} from "./helpers.js";

export interface ScheduleWindowCardProps {
  window: ScheduleDefinition;
  preview?: SchedulePreviewItem;
  deviceNameMap: ReadonlyMap<string, string>;
  targetOptionMap: ReadonlyMap<string, ScriptTargetOption>;
  targetLabelMap: ReadonlyMap<string, string>;
  isTriggering: boolean;
  isHeadlessMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (scheduleId: string) => void;
  onTagClick?: (tag: string) => void;
  onToggleEnabled: (w: ScheduleDefinition, next: boolean) => void;
  onEdit: (w: ScheduleDefinition) => void;
  onTrigger: (w: ScheduleDefinition) => void;
  onDelete: (w: ScheduleDefinition) => void;
}

export function ScheduleWindowCard({
  window: w,
  preview,
  deviceNameMap,
  targetOptionMap,
  targetLabelMap,
  isTriggering,
  isHeadlessMode = false,
  selected = false,
  onToggleSelect,
  onTagClick,
  onToggleEnabled,
  onEdit,
  onTrigger,
  onDelete,
}: ScheduleWindowCardProps) {
  const { t, formatDateTime } = useI18n();
  const [nextFireOpen, setNextFireOpen] = useState(false);
  const nextFireWrapRef = useRef<HTMLDivElement | null>(null);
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
                ? t("schedules.windowsSummaryTag")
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

  const stepSegments = groupScheduleSteps(w.steps, targetOptionMap, targetLabelMap);
  const fullStepsTooltip =
    w.steps.map((s) => targetLabelMap.get(s) ?? s).join(" → ") || t("common.none");

  const sortedPerTarget =
    perTarget.length > 1 ? [...perTarget].sort((a, b) => a.nextFireAt - b.nextFireAt) : perTarget;
  const earliestTarget = sortedPerTarget[0];
  const latestTarget = sortedPerTarget[sortedPerTarget.length - 1];
  const isMultiDevicePreview = !isHeadless && sortedPerTarget.length > 1;
  const singleNextFireTooltip = earliestTarget
    ? `${t("schedules.nextFirePrefix")}${formatDateTime(earliestTarget.nextFireAt)}`
    : undefined;

  const deviceNames =
    !isHeadless && w.targetIds.length > 0
      ? w.targetIds.map((id) => deviceNameMap.get(id) ?? id)
      : [];

  return (
    <div
      className={`pl-schedule-card${selected ? " pl-schedule-card--selected" : ""}`}
      data-disabled={!w.enabled || undefined}
    >
      <div className="pl-between pl-schedule-card-top pl-flex-wrap pl-gap-2">
        <div className="pl-row pl-flex-wrap pl-schedule-card-head-main pl-disabled-dim">
          {onToggleSelect && (
            <Checkbox
              checked={selected}
              aria-label={w.label}
              onChange={() => onToggleSelect(w.id)}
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
        </div>
        <EntityActionBar
          className="pl-schedule-card-actions"
          toggle={
            <ToggleSwitch
              checked={w.enabled}
              ariaLabel={
                w.enabled
                  ? t("schedules.disableAria", { label: w.label })
                  : t("schedules.enableAria", { label: w.label })
              }
              onChange={(next) => onToggleEnabled(w, next)}
            />
          }
        >
          <Button
            size="sm"
            iconOnly
            disabled={isTriggering || deviceOnlyBlocked}
            title={
              deviceOnlyBlocked
                ? t("schedules.fullModeOnlyRunTitle")
                : isTriggering
                  ? t("common.processing")
                  : t("schedules.runNow")
            }
            aria-label={t("schedules.runNow")}
            onClick={() => onTrigger(w)}
          >
            <Play size={12} />
          </Button>
          <Button
            size="sm"
            iconOnly
            title={t("common.edit")}
            aria-label={t("common.edit")}
            onClick={() => onEdit(w)}
          >
            <Pencil size={12} />
          </Button>
          <Button
            size="sm"
            variant="danger"
            iconOnly
            title={t("common.delete")}
            aria-label={t("schedules.deleteAria", { label: w.label })}
            onClick={() => onDelete(w)}
          >
            <Trash2 size={12} />
          </Button>
        </EntityActionBar>
      </div>

      <div className="pl-schedule-card-body pl-disabled-dim">
        <div className="pl-schedule-card-tasks" title={fullStepsTooltip}>
          <ListChecks size={13} className="pl-schedule-meta-icon" aria-hidden="true" />
          <span className="pl-schedule-card-tasks-text">
            {stepSegments.length === 0
              ? t("common.none")
              : stepSegments.map((seg, idx) => (
                  <Fragment
                    key={
                      seg.kind === "group" ? `g:${seg.groupTitle}:${idx}` : `s:${seg.label}:${idx}`
                    }
                  >
                    {idx > 0 && <span className="pl-schedule-step-sep"> → </span>}
                    {seg.kind === "group" ? (
                      <>
                        <span className="pl-schedule-step-pkg">{seg.groupTitle}</span>
                        <span className="pl-schedule-step-sep"> · </span>
                        <span>{seg.items.join(" → ")}</span>
                      </>
                    ) : (
                      <span>{seg.label}</span>
                    )}
                  </Fragment>
                ))}
          </span>
        </div>

        <div className="pl-schedule-card-meta">
          <div className="pl-schedule-card-meta-left">
            <span className="pl-schedule-meta-group">
              {isHeadless ? (
                <>
                  <Server size={12} className="pl-schedule-meta-icon" aria-hidden="true" />
                  <span>{t("schedules.headlessTargetText")}</span>
                </>
              ) : (
                <>
                  <Smartphone size={12} className="pl-schedule-meta-icon" aria-hidden="true" />
                  {deviceNames.length > 0 ? (
                    <span className="pl-schedule-device-list">
                      {deviceNames.map((name) => (
                        <span key={name} className="pl-schedule-device-pill">
                          {name}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span>{t("schedules.allEnabledDevices")}</span>
                  )}
                </>
              )}
            </span>
            <span className="pl-schedule-meta-dot" aria-hidden="true">
              ·
            </span>
            <span>{jitterSummary}</span>
          </div>

          {w.enabled &&
            earliestTarget &&
            (isMultiDevicePreview && latestTarget ? (
              <div ref={nextFireWrapRef} className="pl-schedule-next-fire-wrap">
                <Button
                  size="sm"
                  variant="ghost"
                  className="pl-schedule-next-fire-trigger tabular"
                  aria-expanded={nextFireOpen}
                  aria-haspopup="dialog"
                  aria-label={t("schedules.nextFirePopoverAria", {
                    count: sortedPerTarget.length,
                  })}
                  onClick={() => setNextFireOpen((prev) => !prev)}
                >
                  <Clock size={12} className="pl-schedule-meta-icon" aria-hidden="true" />
                  <span>
                    {formatCompactNextFireRange(
                      earliestTarget.nextFireAt,
                      latestTarget.nextFireAt,
                      t,
                    )}
                  </span>
                  <span className="pl-schedule-next-fire-count">
                    {t("schedules.nextFireDeviceCount", { count: sortedPerTarget.length })}
                  </span>
                  <ChevronDown size={12} aria-hidden="true" />
                </Button>
                <Popover
                  open={nextFireOpen}
                  onClose={() => setNextFireOpen(false)}
                  containerRef={nextFireWrapRef}
                  align="end"
                  role="dialog"
                  ariaLabel={t("schedules.nextFirePopoverTitle")}
                  mobileSheetTitle={t("schedules.nextFirePopoverTitle")}
                  className="pl-schedule-next-fire-popover"
                >
                  <div className="pl-schedule-next-fire-popover-head">
                    {t("schedules.nextFirePopoverTitle")}
                  </div>
                  <div className="pl-schedule-next-fire-popover-list">
                    {sortedPerTarget.map((pt) => (
                      <div key={pt.targetId} className="pl-schedule-next-fire-popover-row">
                        <span className="pl-schedule-next-fire-popover-device">
                          <Smartphone
                            size={12}
                            className="pl-schedule-meta-icon"
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {deviceNameMap.get(pt.targetId) ?? pt.targetId}
                          </span>
                        </span>
                        <span className="pl-schedule-next-fire-popover-time tabular">
                          {formatDateTime(pt.nextFireAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </Popover>
              </div>
            ) : (
              <span className="pl-schedule-card-next-fire tabular" title={singleNextFireTooltip}>
                <Clock size={12} className="pl-schedule-meta-icon" aria-hidden="true" />
                <span>{formatCompactNextFire(earliestTarget.nextFireAt, t)}</span>
              </span>
            ))}
        </div>
      </div>
    </div>
  );
}
