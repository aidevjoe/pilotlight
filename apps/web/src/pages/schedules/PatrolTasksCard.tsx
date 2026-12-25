import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type PatrolEntryState,
} from "@pilot/contracts";
import { Play, RotateCcw, Settings, Smartphone, Terminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, EmptyState, EntityActionBar } from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPatrolState } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import {
  formatPatrolNextRunParts,
  formatShortCountdown,
  groupPatrolsByTarget,
  type PatrolTargetGroup,
  resolvePatrolAutoStatus,
  type ScriptTargetOption,
  splitPatrolTaskTitle,
} from "./helpers.js";

export interface PatrolTasksCardProps {
  patrols: PatrolEntryState[];
  patrolEnabled: boolean;
  scripts: ScriptListItem[];
  deviceMap: ReadonlyMap<string, FleetDeviceItem>;
  deviceNameMap: ReadonlyMap<string, string>;
  targetOptionMap?: ReadonlyMap<string, ScriptTargetOption>;
  targetLabelMap: ReadonlyMap<string, string>;
  busyActionKey: string | null;
  isHeadlessMode?: boolean;
  setBusyActionKey: (key: string | null) => void;
  onRequestResetAll: () => void;
  onReload: () => Promise<void>;
}

export function PatrolTasksCard({
  patrols,
  patrolEnabled,
  scripts,
  deviceMap,
  deviceNameMap,
  targetOptionMap,
  targetLabelMap,
  busyActionKey,
  isHeadlessMode = false,
  setBusyActionKey,
  onRequestResetAll,
  onReload,
}: PatrolTasksCardProps) {
  const { t, formatTime } = useI18n();
  const { pushToast, notifyRunStarted, refreshStatus, navigate } = useAppStore();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedReasons, setExpandedReasons] = useState<Set<string>>(() => new Set());

  const scriptMap = useMemo(() => new Map(scripts.map((s) => [s.scriptId, s])), [scripts]);

  useEffect(() => {
    if (patrols.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [patrols.length]);

  const groups = useMemo(
    () =>
      groupPatrolsByTarget(patrols, {
        deviceNameMap,
        headlessLabel: t("schedules.headlessBadge"),
        nowMs,
      }),
    [patrols, deviceNameMap, t, nowMs],
  );

  const overview = useMemo(() => {
    let alertCount = 0;
    let dueCount = 0;
    let soonestNextRunAt: number | undefined;
    for (const g of groups) {
      alertCount += g.alertCount;
      dueCount += g.dueCount;
      if (
        g.earliestNextRunAt !== undefined &&
        (soonestNextRunAt === undefined || g.earliestNextRunAt < soonestNextRunAt)
      ) {
        soonestNextRunAt = g.earliestNextRunAt;
      }
    }
    return { alertCount, dueCount, soonestNextRunAt };
  }, [groups]);

  const toggleReasonExpanded = (rowKey: string) => {
    setExpandedReasons((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const handleRunPatrol = (
    p: PatrolEntryState,
    isHeadlessPatrol: boolean,
    displayName: string | undefined,
    runKey: string,
  ) => {
    if (busyActionKey) return;
    setBusyActionKey(runKey);
    void api
      .startPatrol(
        isHeadlessPatrol
          ? {
              targetKind: "headless",
              targetId: p.targetId || DEFAULT_HEADLESS_POOL_ID,
              activityIds: [p.activityId],
            }
          : {
              targetKind: "device",
              targetId: p.targetId,
              activityIds: [p.activityId],
            },
      )
      .then((res) => {
        notifyRunStarted(
          t("schedules.rerunTriggeredToast", {
            label: displayName ?? p.activityId,
          }),
          res.item?.runId,
          isHeadlessPatrol
            ? t("schedules.headlessBadge")
            : (deviceNameMap.get(p.targetId) ?? p.targetId),
          { targetKind: isHeadlessPatrol ? "headless" : "device" },
        );
        return refreshStatus();
      })
      .catch((e) =>
        pushToast(t("schedules.rerunFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setBusyActionKey(null));
  };

  const handleResetPatrol = (
    p: PatrolEntryState,
    displayName: string | undefined,
    resetKey: string,
  ) => {
    if (busyActionKey) return;
    setBusyActionKey(resetKey);
    void api
      .resetPatrols(p.targetId, p.activityId)
      .then(() => {
        pushToast(
          t("schedules.patrolResetToast", {
            label: displayName ?? p.activityId,
          }),
          { tone: "info" },
        );
        return onReload();
      })
      .catch((e) =>
        pushToast(t("schedules.patrolResetFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setBusyActionKey(null));
  };

  const handleRunGroup = (group: PatrolTargetGroup) => {
    const runKey = `patrol-group:${group.key}`;
    if (busyActionKey) return;
    setBusyActionKey(runKey);
    const activityIds = group.items.map((item) => item.activityId);
    void api
      .startPatrol(
        group.isHeadless
          ? {
              targetKind: "headless",
              targetId: group.targetId || DEFAULT_HEADLESS_POOL_ID,
              activityIds,
            }
          : {
              targetKind: "device",
              targetId: group.targetId,
              activityIds,
            },
      )
      .then((res) => {
        notifyRunStarted(
          t("schedules.rerunTriggeredToast", { label: group.targetName }),
          res.item?.runId,
          group.targetName,
          { targetKind: group.isHeadless ? "headless" : "device" },
        );
        return refreshStatus();
      })
      .catch((e) =>
        pushToast(t("schedules.rerunFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setBusyActionKey(null));
  };

  const handleResetGroup = (group: PatrolTargetGroup) => {
    const resetKey = `reset-group:${group.key}`;
    if (busyActionKey) return;
    setBusyActionKey(resetKey);
    void api
      .resetPatrols(group.targetId)
      .then(() => {
        pushToast(t("schedules.patrolGroupResetToast", { target: group.targetName }), {
          tone: "info",
        });
        return onReload();
      })
      .catch((e) =>
        pushToast(t("schedules.patrolResetFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setBusyActionKey(null));
  };

  const cardAction =
    !patrolEnabled || patrols.length > 0 ? (
      <div className="pl-row pl-gap-2">
        {!patrolEnabled && (
          <Button size="sm" variant="ghost" onClick={() => navigate("settings", "runtime")}>
            <Settings size={13} /> {t("schedules.patrolGoSettings")}
          </Button>
        )}
        {patrols.length > 0 && (
          <Button size="sm" onClick={onRequestResetAll}>
            <RotateCcw size={13} /> {t("schedules.resetAllCooldowns")}
          </Button>
        )}
      </div>
    ) : undefined;

  return (
    <Card
      title={
        <span className="pl-row pl-flex-wrap pl-gap-2">
          <span>{t("schedules.patrolCardTitle")}</span>
          {patrols.length > 0 && (
            <Badge tone="neutral">
              {t("schedules.patrolCountBadge", { count: patrols.length })}
            </Badge>
          )}
          {overview.alertCount > 0 && (
            <Badge tone="danger">
              {t("schedules.patrolAlertBadge", { count: overview.alertCount })}
            </Badge>
          )}
          {overview.dueCount > 0 && (
            <Badge tone="warn">{t("schedules.patrolDueBadge", { count: overview.dueCount })}</Badge>
          )}
          {overview.alertCount === 0 &&
            overview.dueCount === 0 &&
            overview.soonestNextRunAt !== undefined && (
              <span className="pl-text-xs muted tabular">
                {t("schedules.patrolNextSoonest", {
                  time: formatShortCountdown(overview.soonestNextRunAt, t, nowMs),
                })}
              </span>
            )}
          {!patrolEnabled && (
            <Badge tone="neutral" title={t("schedules.patrolGlobalOffHint")}>
              {t("schedules.patrolGlobalOffBadge")}
            </Badge>
          )}
        </span>
      }
      action={cardAction}
    >
      {patrols.length === 0 ? (
        <EmptyState
          title={t("schedules.patrolEmptyTitle")}
          detail={t("schedules.patrolEmptyDetail")}
        />
      ) : (
        <div className="pl-patrol-groups">
          {groups.map((group) => {
            const groupBlocked = Boolean(isHeadlessMode && !group.isHeadless);
            const groupRunKey = `patrol-group:${group.key}`;
            const groupResetKey = `reset-group:${group.key}`;
            return (
              <section key={group.key} className="pl-patrol-group">
                <div className="pl-patrol-group-head">
                  <div className="pl-patrol-group-title">
                    {group.isHeadless ? (
                      <Terminal size={14} className="pl-patrol-group-icon" />
                    ) : (
                      <Smartphone size={14} className="pl-patrol-group-icon" />
                    )}
                    <span className="pl-patrol-group-name">{group.targetName}</span>
                    {groupBlocked && (
                      <span title={t("schedules.fullModeOnlyRunTitle")}>
                        <Badge tone="warn">{t("schedules.fullModeOnlyBadge")}</Badge>
                      </span>
                    )}
                  </div>
                  {group.items.length > 1 && (
                    <div className="pl-patrol-group-actions">
                      <Button
                        size="sm"
                        iconOnly
                        disabled={busyActionKey === groupRunKey || groupBlocked}
                        title={
                          groupBlocked
                            ? t("schedules.fullModeOnlyRunTitle")
                            : busyActionKey === groupRunKey
                              ? t("common.processing")
                              : t("schedules.patrolGroupRunBtn")
                        }
                        aria-label={t("schedules.patrolGroupRunBtn")}
                        onClick={() => handleRunGroup(group)}
                      >
                        <Play size={12} />
                      </Button>
                      <Button
                        size="sm"
                        iconOnly
                        disabled={busyActionKey === groupResetKey}
                        title={
                          busyActionKey === groupResetKey
                            ? t("common.processing")
                            : t("schedules.patrolGroupResetBtn")
                        }
                        aria-label={t("schedules.patrolGroupResetBtn")}
                        onClick={() => handleResetGroup(group)}
                      >
                        <RotateCcw size={12} />
                      </Button>
                    </div>
                  )}
                </div>

                <div className="pl-table-wrap pl-desktop-table pl-patrol-table-wrap">
                  <table className="pl-table pl-patrol-table">
                    <thead>
                      <tr>
                        <th style={{ width: "26%", minWidth: 210 }}>
                          {t("schedules.colTaskName")}
                        </th>
                        <th className="pl-nowrap" style={{ width: 92 }}>
                          {t("schedules.colStatus")}
                        </th>
                        <th>{t("schedules.colStatusNote")}</th>
                        <th className="pl-nowrap pl-text-right" style={{ width: 128 }}>
                          {t("schedules.colNextRun")}
                        </th>
                        <th className="pl-text-right pl-nowrap" style={{ width: 88 }}>
                          {t("schedules.colActions")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.items.map((p) => {
                        const rowKey = `${p.targetId}:${p.activityId}`;
                        const { title, suite } = splitPatrolTaskTitle(
                          p.activityId,
                          targetOptionMap,
                          targetLabelMap,
                        );
                        const fullLabel = targetLabelMap.get(p.activityId) ?? title;
                        const st = formatPatrolState(p.state);
                        const isHeadlessPatrol =
                          p.targetKind === "headless" || isHeadlessTargetId(p.targetId);
                        const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadlessPatrol);
                        const autoStatus = resolvePatrolAutoStatus(p, {
                          patrolEnabled,
                          isHeadlessMode,
                          scriptMap,
                          deviceMap,
                        });
                        const nextRun = formatPatrolNextRunParts(
                          p.nextRunAt,
                          autoStatus,
                          formatTime,
                          t,
                          nowMs,
                          p,
                        );
                        const runKey = `patrol:${rowKey}`;
                        const resetKey = `reset:${rowKey}`;
                        const reasonText = p.reason?.trim() ?? "";
                        const isLongReason = reasonText.length > 68;
                        const isExpanded = expandedReasons.has(rowKey);
                        return (
                          <tr key={rowKey}>
                            <td>
                              <div className="pl-patrol-task-cell">
                                <div className="pl-patrol-task-title">{title}</div>
                                {suite && <div className="pl-patrol-task-suite">{suite}</div>}
                              </div>
                            </td>
                            <td className="pl-nowrap">
                              <Badge tone={st.tone}>{st.label}</Badge>
                            </td>
                            <td className="pl-patrol-reason-cell">
                              {reasonText ? (
                                isLongReason ? (
                                  <Button
                                    variant="ghost"
                                    className={`pl-patrol-reason-btn${isExpanded ? " is-expanded" : ""}`}
                                    title={reasonText}
                                    aria-expanded={isExpanded}
                                    aria-label={
                                      isExpanded
                                        ? t("schedules.patrolReasonCollapse")
                                        : t("schedules.patrolReasonExpand")
                                    }
                                    onClick={() => toggleReasonExpanded(rowKey)}
                                  >
                                    {reasonText}
                                  </Button>
                                ) : (
                                  <span className="pl-patrol-reason-text" title={reasonText}>
                                    {reasonText}
                                  </span>
                                )
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td className="pl-text-right pl-nowrap" title={nextRun.title}>
                              <div
                                className={`pl-patrol-next-run tabular pl-patrol-next-run--${nextRun.tone}`}
                              >
                                <span className="pl-patrol-next-primary">{nextRun.primary}</span>
                                {nextRun.secondary && (
                                  <span className="pl-patrol-next-secondary">
                                    {nextRun.secondary}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="pl-text-right pl-nowrap pl-actions-cell">
                              <EntityActionBar>
                                <Button
                                  size="sm"
                                  iconOnly
                                  disabled={busyActionKey === runKey || deviceOnlyBlocked}
                                  title={
                                    deviceOnlyBlocked
                                      ? t("schedules.fullModeOnlyRunTitle")
                                      : busyActionKey === runKey
                                        ? t("common.processing")
                                        : t("schedules.runNow")
                                  }
                                  aria-label={t("schedules.runNow")}
                                  onClick={() =>
                                    handleRunPatrol(p, isHeadlessPatrol, fullLabel, runKey)
                                  }
                                >
                                  <Play size={12} />
                                </Button>
                                <Button
                                  size="sm"
                                  iconOnly
                                  disabled={busyActionKey === resetKey}
                                  title={
                                    busyActionKey === resetKey
                                      ? t("common.processing")
                                      : t("schedules.resetBtn")
                                  }
                                  aria-label={t("schedules.resetBtn")}
                                  onClick={() => handleResetPatrol(p, fullLabel, resetKey)}
                                >
                                  <RotateCcw size={12} />
                                </Button>
                              </EntityActionBar>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="pl-mobile-cards pl-patrol-mobile-cards">
                  {group.items.map((p) => {
                    const rowKey = `${p.targetId}:${p.activityId}`;
                    const { title, suite } = splitPatrolTaskTitle(
                      p.activityId,
                      targetOptionMap,
                      targetLabelMap,
                    );
                    const fullLabel = targetLabelMap.get(p.activityId) ?? title;
                    const st = formatPatrolState(p.state);
                    const isHeadlessPatrol =
                      p.targetKind === "headless" || isHeadlessTargetId(p.targetId);
                    const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadlessPatrol);
                    const autoStatus = resolvePatrolAutoStatus(p, {
                      patrolEnabled,
                      isHeadlessMode,
                      scriptMap,
                      deviceMap,
                    });
                    const nextRun = formatPatrolNextRunParts(
                      p.nextRunAt,
                      autoStatus,
                      formatTime,
                      t,
                      nowMs,
                      p,
                    );
                    const runKey = `patrol:${rowKey}`;
                    const resetKey = `reset:${rowKey}`;
                    const reasonText = p.reason?.trim() ?? "";
                    const isLongReason = reasonText.length > 68;
                    const isExpanded = expandedReasons.has(rowKey);
                    return (
                      <div key={rowKey} className="pl-mobile-card">
                        <div className="pl-mobile-card-head">
                          <div className="pl-min-w-0 pl-flex-1">
                            <div className="pl-mobile-card-title">{title}</div>
                            {suite && <div className="pl-patrol-task-suite">{suite}</div>}
                          </div>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </div>

                        {reasonText &&
                          (isLongReason ? (
                            <Button
                              variant="ghost"
                              className={`pl-patrol-reason-btn pl-text-xs${isExpanded ? " is-expanded" : ""}`}
                              aria-expanded={isExpanded}
                              onClick={() => toggleReasonExpanded(rowKey)}
                            >
                              {reasonText}
                            </Button>
                          ) : (
                            <div className="muted pl-text-xs">{reasonText}</div>
                          ))}

                        <div className="pl-mobile-card-foot pl-patrol-mobile-foot">
                          <span
                            className={`tabular pl-patrol-next-inline pl-patrol-next-run--${nextRun.tone}`}
                            title={nextRun.title}
                          >
                            <span className="pl-patrol-next-primary">{nextRun.primary}</span>
                            {nextRun.secondary && (
                              <span className="pl-patrol-next-secondary">
                                {" · "}
                                {nextRun.secondary}
                              </span>
                            )}
                          </span>
                          <div className="pl-mobile-card-actions pl-patrol-mobile-actions">
                            <Button
                              size="sm"
                              iconOnly
                              disabled={busyActionKey === runKey || deviceOnlyBlocked}
                              title={
                                deviceOnlyBlocked
                                  ? t("schedules.fullModeOnlyRunTitle")
                                  : busyActionKey === runKey
                                    ? t("common.processing")
                                    : t("schedules.runNow")
                              }
                              aria-label={t("schedules.runNow")}
                              onClick={() =>
                                handleRunPatrol(p, isHeadlessPatrol, fullLabel, runKey)
                              }
                            >
                              <Play size={12} />
                            </Button>
                            <Button
                              size="sm"
                              iconOnly
                              disabled={busyActionKey === resetKey}
                              title={
                                busyActionKey === resetKey
                                  ? t("common.processing")
                                  : t("schedules.resetBtn")
                              }
                              aria-label={t("schedules.resetBtn")}
                              onClick={() => handleResetPatrol(p, fullLabel, resetKey)}
                            >
                              <RotateCcw size={12} />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}
