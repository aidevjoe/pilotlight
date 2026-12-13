import type { ScheduleDefinition, ScheduleType, TimeWindowRange } from "@pilot/contracts";
import { Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  FilterChip,
  SegmentedControl,
  TimeInput,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import {
  addMinutesHHMM,
  CRON_PRESETS,
  getEffectiveTimes,
  getEffectiveWindows,
  getTriggerMode,
  HHMM_RE,
  INTERVAL_PRESETS,
  suggestNextTime,
  suggestNextWindow,
  type TriggerMode,
  WEEKDAY_ORDER,
} from "./helpers.js";

export interface ScheduleTriggerSectionProps {
  open: boolean;
  draft: ScheduleDefinition;
  onChangeDraft: (next: ScheduleDefinition) => void;
}

export function ScheduleTriggerSection({
  open,
  draft,
  onChangeDraft,
}: ScheduleTriggerSectionProps) {
  const { t, formatDateTime } = useI18n();

  const slotKeySeqRef = useRef(0);
  const makeSlotKeys = useCallback(
    (count: number) => Array.from({ length: count }, () => `slot-${++slotKeySeqRef.current}`),
    [],
  );
  const [timeSlotKeys, setTimeSlotKeys] = useState<string[]>(() =>
    makeSlotKeys(getEffectiveTimes(draft).length),
  );
  const [windowSlotKeys, setWindowSlotKeys] = useState<string[]>(() =>
    makeSlotKeys(getEffectiveWindows(draft).length),
  );
  const [cronPreview, setCronPreview] = useState<{
    ok: boolean;
    fires: number[];
    error: string | null;
    loading: boolean;
  }>({ ok: false, fires: [], error: null, loading: false });

  const draftScheduleType: ScheduleType = draft.scheduleType ?? "window";
  const draftCronExpr = draft.cronExpr ?? "";

  useEffect(() => {
    if (!open || draftScheduleType !== "cron") {
      return;
    }
    const trimmed = draftCronExpr.trim();
    if (!trimmed) {
      setCronPreview({ ok: false, fires: [], error: null, loading: false });
      return;
    }
    let cancelled = false;
    setCronPreview((prev) => ({ ...prev, loading: true }));
    const timer = setTimeout(() => {
      void api
        .previewCron(trimmed, 5)
        .then((res) => {
          if (!cancelled) {
            setCronPreview({ ok: res.ok, fires: res.fires, error: res.error, loading: false });
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setCronPreview({ ok: false, fires: [], error: String(err), loading: false });
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, draftScheduleType, draftCronExpr]);

  const setDraftTriggerMode = (mode: TriggerMode) => {
    const prevMode = getTriggerMode(draft);
    if (mode === "off" || mode === "offset") {
      const times =
        prevMode === "window"
          ? getEffectiveWindows(draft).map((item) => item.start)
          : getEffectiveTimes(draft);
      setTimeSlotKeys(makeSlotKeys(times.length));
      onChangeDraft({
        ...draft,
        time: times[0] ?? "09:00",
        times,
        jitter: {
          ...draft.jitter,
          enabled: mode === "offset",
          mode,
        },
      });
    } else {
      const existingWindows =
        Array.isArray(draft.jitter.windows) && draft.jitter.windows.length > 0
          ? draft.jitter.windows
          : null;
      const isLegacyDefault =
        draft.jitter.windowStart === "00:00" && draft.jitter.windowEnd === "00:10";
      const curTimes = getEffectiveTimes(draft);
      let nextWindows: TimeWindowRange[];
      if (existingWindows) {
        nextWindows = existingWindows;
      } else if (
        !isLegacyDefault &&
        HHMM_RE.test(draft.jitter.windowStart) &&
        HHMM_RE.test(draft.jitter.windowEnd) &&
        curTimes.length <= 1 &&
        curTimes[0] === draft.jitter.windowStart
      ) {
        nextWindows = [{ start: draft.jitter.windowStart, end: draft.jitter.windowEnd }];
      } else {
        nextWindows = curTimes.map((tVal) => {
          const start = HHMM_RE.test(tVal) ? tVal : "09:00";
          return { start, end: addMinutesHHMM(start, 30) };
        });
      }
      const first = nextWindows[0] ?? { start: "09:00", end: "09:30" };
      setWindowSlotKeys(makeSlotKeys(nextWindows.length));
      onChangeDraft({
        ...draft,
        time: first.start,
        jitter: {
          ...draft.jitter,
          enabled: true,
          mode: "window",
          windowStart: first.start,
          windowEnd: first.end,
          windows: nextWindows,
        },
      });
    }
  };

  const updateDraftTimeAt = (index: number, value: string) => {
    const next = [...getEffectiveTimes(draft)];
    next[index] = value;
    onChangeDraft({
      ...draft,
      time: next[0] ?? draft.time,
      times: next,
    });
  };

  const addDraftTime = () => {
    const cur = getEffectiveTimes(draft);
    if (cur.length >= 12) return;
    const next = [...cur, suggestNextTime(cur)];
    setTimeSlotKeys((prev) => [...prev, ...makeSlotKeys(1)]);
    onChangeDraft({
      ...draft,
      time: next[0] ?? draft.time,
      times: next,
    });
  };

  const removeDraftTimeAt = (index: number) => {
    const cur = getEffectiveTimes(draft);
    if (cur.length <= 1) return;
    const next = cur.filter((_, idx) => idx !== index);
    setTimeSlotKeys((prev) => prev.filter((_, idx) => idx !== index));
    onChangeDraft({
      ...draft,
      time: next[0] ?? "09:00",
      times: next,
    });
  };

  const updateDraftWindowAt = (index: number, field: "start" | "end", value: string) => {
    const next = getEffectiveWindows(draft).map((item, idx) =>
      idx === index ? { ...item, [field]: value } : item,
    );
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    onChangeDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const addDraftWindow = () => {
    const cur = getEffectiveWindows(draft);
    if (cur.length >= 12) return;
    const next = [...cur, suggestNextWindow(cur)];
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    setWindowSlotKeys((prev) => [...prev, ...makeSlotKeys(1)]);
    onChangeDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const removeDraftWindowAt = (index: number) => {
    const cur = getEffectiveWindows(draft);
    if (cur.length <= 1) return;
    const next = cur.filter((_, idx) => idx !== index);
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    setWindowSlotKeys((prev) => prev.filter((_, idx) => idx !== index));
    onChangeDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const toggleDraftWeekday = (day: number) => {
    const cur = draft.daysOfWeek ?? [];
    const next = cur.includes(day)
      ? cur.filter((d) => d !== day)
      : [...cur, day].sort((a, b) => a - b);
    onChangeDraft({ ...draft, daysOfWeek: next.length > 0 ? next : undefined });
  };

  const draftMode = getTriggerMode(draft);
  const draftTimes = getEffectiveTimes(draft);
  const draftWindows = getEffectiveWindows(draft);
  const crossDayWindows = (() => {
    if (draftMode !== "window") return [];
    const counts = new Map<string, number>();
    return draftWindows
      .filter((item) => HHMM_RE.test(item.start) && HHMM_RE.test(item.end) && item.end < item.start)
      .map((win) => {
        const base = `${win.start}-${win.end}`;
        const n = (counts.get(base) ?? 0) + 1;
        counts.set(base, n);
        return { ...win, key: n === 1 ? base : `${base}#${n}` };
      });
  })();

  return (
    <div className="pl-schedule-trigger-box">
      <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="pl-label" style={{ color: "var(--text-primary)", fontWeight: 600 }}>
          {t("schedules.scheduleTypeLabel")}
        </span>
        <SegmentedControl<ScheduleType>
          value={draftScheduleType}
          ariaLabel={t("schedules.scheduleTypeLabel")}
          onChange={(nextType) =>
            onChangeDraft({
              ...draft,
              scheduleType: nextType,
              intervalMinutes:
                nextType === "interval" ? (draft.intervalMinutes ?? 30) : draft.intervalMinutes,
              cronExpr: nextType === "cron" ? draft.cronExpr || "*/15 * * * *" : draft.cronExpr,
            })
          }
          options={[
            { value: "window", label: t("schedules.scheduleTypeWindow") },
            { value: "interval", label: t("schedules.scheduleTypeInterval") },
            { value: "cron", label: t("schedules.scheduleTypeCron") },
          ]}
        />
      </div>

      {draftScheduleType === "interval" ? (
        <>
          <div className="pl-field">
            <span className="pl-label">{t("schedules.intervalMinutesLabel")}</span>
            <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <input
                type="number"
                min={1}
                max={10080}
                className="pl-input mono"
                style={{ width: 120 }}
                value={draft.intervalMinutes ?? 30}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    intervalMinutes: Math.max(1, Math.min(10080, Number(e.target.value) || 1)),
                  })
                }
              />
              {INTERVAL_PRESETS.map((mins) => (
                <FilterChip
                  key={mins}
                  active={draft.intervalMinutes === mins}
                  onClick={() => onChangeDraft({ ...draft, intervalMinutes: mins })}
                >
                  {t("schedules.intervalSummaryTag", { minutes: mins })}
                </FilterChip>
              ))}
            </div>
          </div>
          <div className="pl-field">
            <span className="pl-label">{t("schedules.intervalActiveWindowLabel")}</span>
            <div className="pl-row" style={{ gap: 8 }}>
              <TimeInput
                ariaLabel={t("schedules.fieldWindowStart")}
                value={draft.intervalWindow?.start ?? ""}
                onChange={(val) =>
                  onChangeDraft({
                    ...draft,
                    intervalWindow:
                      val || draft.intervalWindow?.end
                        ? { start: val, end: draft.intervalWindow?.end ?? "23:59" }
                        : undefined,
                  })
                }
              />
              <span className="muted" style={{ fontSize: 12 }}>
                ~
              </span>
              <TimeInput
                ariaLabel={t("schedules.fieldWindowEnd")}
                value={draft.intervalWindow?.end ?? ""}
                onChange={(val) =>
                  onChangeDraft({
                    ...draft,
                    intervalWindow:
                      val || draft.intervalWindow?.start
                        ? { start: draft.intervalWindow?.start ?? "00:00", end: val }
                        : undefined,
                  })
                }
              />
              {draft.intervalWindow && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onChangeDraft({ ...draft, intervalWindow: undefined })}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
          </div>
          <div className="pl-field">
            <span className="pl-label">{t("schedules.repeatDaysLabel")}</span>
            <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
              {WEEKDAY_ORDER.map((day) => (
                <FilterChip
                  key={day}
                  active={Boolean(draft.daysOfWeek?.includes(day))}
                  onClick={() => toggleDraftWeekday(day)}
                >
                  {t(`schedules.weekday.${day}` as "schedules.weekday.0")}
                </FilterChip>
              ))}
            </div>
          </div>
        </>
      ) : draftScheduleType === "cron" ? (
        <>
          <label className="pl-field">
            <span className="pl-label">{t("schedules.cronExprLabel")}</span>
            <input
              className="pl-input mono"
              value={draft.cronExpr ?? ""}
              onChange={(e) => onChangeDraft({ ...draft, cronExpr: e.target.value })}
              placeholder={t("schedules.cronExprPlaceholder")}
            />
          </label>
          <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {t("schedules.cronPresetsLabel")}:{" "}
            </span>
            {CRON_PRESETS.map((preset) => (
              <FilterChip
                key={preset}
                active={(draft.cronExpr ?? "").trim() === preset}
                onClick={() => onChangeDraft({ ...draft, cronExpr: preset })}
              >
                <span className="mono">{preset}</span>
              </FilterChip>
            ))}
          </div>
          {draftCronExpr.trim() && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                fontSize: 12,
              }}
            >
              {cronPreview.error ? (
                <span style={{ color: "var(--danger)" }}>
                  {t("schedules.cronPreviewInvalid", { error: cronPreview.error })}
                </span>
              ) : (
                <>
                  <div className="muted" style={{ marginBottom: 4, fontSize: 11.5 }}>
                    {t("schedules.cronPreviewTitle")}
                  </div>
                  <div className="pl-row tabular" style={{ flexWrap: "wrap", gap: 8 }}>
                    {cronPreview.fires.map((ts) => (
                      <Badge key={ts} tone="amber">
                        {formatDateTime(ts)}
                      </Badge>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="pl-between" style={{ gap: 8 }}>
            <span className="pl-label">{t("schedules.triggerMode")}</span>
            <SegmentedControl<TriggerMode>
              value={draftMode}
              ariaLabel={t("schedules.triggerMode")}
              onChange={setDraftTriggerMode}
              options={[
                { value: "off", label: t("schedules.modeFixed") },
                { value: "offset", label: t("schedules.modeOffset") },
                { value: "window", label: t("schedules.modeWindow") },
              ]}
            />
          </div>

          {draftMode === "window" ? (
            <>
              <div className="pl-field">
                <span className="pl-label">{t("schedules.fieldWindows")}</span>
                <div className="pl-schedule-time-list">
                  {draftWindows.map((win, idx) => (
                    <div
                      key={windowSlotKeys[idx] ?? `win-${win.start}-${win.end}`}
                      className="pl-schedule-time-pill"
                    >
                      <TimeInput
                        ariaLabel={t("schedules.fieldWindowStart")}
                        value={win.start}
                        onChange={(val) => updateDraftWindowAt(idx, "start", val)}
                      />
                      <span className="muted" style={{ fontSize: 12 }}>
                        ~
                      </span>
                      <TimeInput
                        ariaLabel={t("schedules.fieldWindowEnd")}
                        value={win.end}
                        onChange={(val) => updateDraftWindowAt(idx, "end", val)}
                      />
                      {draftWindows.length > 1 && (
                        <button
                          type="button"
                          className="pl-sortable-chip-remove"
                          aria-label={t("schedules.removeWindowAria", {
                            start: win.start,
                            end: win.end,
                          })}
                          onClick={() => removeDraftWindowAt(idx)}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                  {draftWindows.length < 12 && (
                    <Button size="sm" onClick={addDraftWindow}>
                      <Plus size={12} /> {t("schedules.addWindowBtn")}
                    </Button>
                  )}
                </div>
              </div>
              {crossDayWindows.map((win) => (
                <div key={win.key} className="pl-schedule-warn-note">
                  {t("schedules.windowCrossDayHint", {
                    start: win.start,
                    end: win.end,
                  })}
                </div>
              ))}
            </>
          ) : (
            <>
              <div className="pl-field">
                <span className="pl-label">{t("schedules.fieldTimes")}</span>
                <div className="pl-schedule-time-list">
                  {draftTimes.map((timeVal, idx) => (
                    <div
                      key={timeSlotKeys[idx] ?? `time-${timeVal}`}
                      className="pl-schedule-time-pill"
                    >
                      <TimeInput
                        ariaLabel={t("schedules.fieldTimes")}
                        value={timeVal}
                        onChange={(val) => updateDraftTimeAt(idx, val)}
                      />
                      {draftTimes.length > 1 && (
                        <button
                          type="button"
                          className="pl-sortable-chip-remove"
                          aria-label={t("schedules.removeTimeAria", { time: timeVal })}
                          onClick={() => removeDraftTimeAt(idx)}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                  {draftTimes.length < 12 && (
                    <Button size="sm" onClick={addDraftTime}>
                      <Plus size={12} /> {t("schedules.addTimeBtn")}
                    </Button>
                  )}
                </div>
              </div>
              {draftMode === "offset" && (
                <div className="pl-grid pl-grid-2">
                  <label className="pl-field">
                    <span className="pl-label">{t("schedules.fieldOffsetMin")}</span>
                    <input
                      type="number"
                      className="pl-input mono"
                      value={draft.jitter.offsetMin}
                      onChange={(e) =>
                        onChangeDraft({
                          ...draft,
                          jitter: {
                            ...draft.jitter,
                            offsetMin: Number(e.target.value) || 0,
                          },
                        })
                      }
                    />
                  </label>
                  <label className="pl-field">
                    <span className="pl-label">{t("schedules.fieldOffsetMax")}</span>
                    <input
                      type="number"
                      className="pl-input mono"
                      value={draft.jitter.offsetMax}
                      onChange={(e) =>
                        onChangeDraft({
                          ...draft,
                          jitter: {
                            ...draft.jitter,
                            offsetMax: Number(e.target.value) || 0,
                          },
                        })
                      }
                    />
                  </label>
                </div>
              )}
            </>
          )}
          <div className="pl-field">
            <span className="pl-label">{t("schedules.repeatDaysLabel")}</span>
            <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
              {WEEKDAY_ORDER.map((day) => (
                <FilterChip
                  key={day}
                  active={Boolean(draft.daysOfWeek?.includes(day))}
                  onClick={() => toggleDraftWeekday(day)}
                >
                  {t(`schedules.weekday.${day}` as "schedules.weekday.0")}
                </FilterChip>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
