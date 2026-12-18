import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type PatrolEntryState,
} from "@pilot/contracts";
import { Play, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge, Button, Card, EmptyState } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPatrolState } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import { formatRemaining } from "./helpers.js";

export interface PatrolTasksCardProps {
  patrols: PatrolEntryState[];
  deviceNameMap: ReadonlyMap<string, string>;
  targetLabelMap: ReadonlyMap<string, string>;
  busyActionKey: string | null;
  isHeadlessMode?: boolean;
  setBusyActionKey: (key: string | null) => void;
  onRequestResetAll: () => void;
  onReload: () => Promise<void>;
}

export function PatrolTasksCard({
  patrols,
  deviceNameMap,
  targetLabelMap,
  busyActionKey,
  isHeadlessMode = false,
  setBusyActionKey,
  onRequestResetAll,
  onReload,
}: PatrolTasksCardProps) {
  const { t, formatTime } = useI18n();
  const { pushToast, notifyRunStarted, refreshStatus } = useAppStore();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (patrols.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [patrols.length]);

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

  return (
    <Card
      title={t("schedules.patrolCardTitle")}
      action={
        patrols.length > 0 ? (
          <Button size="sm" onClick={onRequestResetAll}>
            <RotateCcw size={13} /> {t("schedules.resetAllCooldowns")}
          </Button>
        ) : undefined
      }
    >
      {patrols.length === 0 ? (
        <EmptyState
          title={t("schedules.patrolEmptyTitle")}
          detail={t("schedules.patrolEmptyDetail")}
        />
      ) : (
        <>
          <div className="pl-table-wrap pl-desktop-table">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>{t("schedules.colDevice")}</th>
                  <th>{t("schedules.colTaskName")}</th>
                  <th>{t("schedules.colStatus")}</th>
                  <th>{t("schedules.colStatusNote")}</th>
                  <th>{t("schedules.colNextRun")}</th>
                  <th>{t("schedules.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {patrols.map((p) => {
                  const displayName = targetLabelMap.get(p.activityId);
                  const st = formatPatrolState(p.state);
                  const isHeadlessPatrol =
                    p.targetKind === "headless" || isHeadlessTargetId(p.targetId);
                  const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadlessPatrol);
                  const runKey = `patrol:${p.targetId}:${p.activityId}`;
                  const resetKey = `reset:${p.targetId}:${p.activityId}`;
                  return (
                    <tr key={`${p.targetId}-${p.activityId}`}>
                      <td>
                        {isHeadlessPatrol ? (
                          <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
                        ) : (
                          <span className="pl-row pl-gap-1-5 pl-flex-wrap">
                            <span>{deviceNameMap.get(p.targetId) ?? p.targetId}</span>
                            {deviceOnlyBlocked && (
                              <span title={t("schedules.fullModeOnlyRunTitle")}>
                                <Badge tone="warn">{t("schedules.fullModeOnlyBadge")}</Badge>
                              </span>
                            )}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="pl-font-semibold">{displayName ?? p.activityId}</div>
                        {displayName && <div className="mono muted pl-text-xs">{p.activityId}</div>}
                      </td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td className="pl-break-words">{p.reason}</td>
                      <td className="tabular muted">
                        {formatRemaining(p.nextRunAt, formatTime, t, nowMs)}
                      </td>
                      <td>
                        <div className="pl-row">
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
                              handleRunPatrol(p, isHeadlessPatrol, displayName, runKey)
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
                            onClick={() => handleResetPatrol(p, displayName, resetKey)}
                          >
                            <RotateCcw size={12} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pl-mobile-cards">
            {patrols.map((p) => {
              const displayName = targetLabelMap.get(p.activityId);
              const st = formatPatrolState(p.state);
              const isHeadlessPatrol =
                p.targetKind === "headless" || isHeadlessTargetId(p.targetId);
              const deviceOnlyBlocked = Boolean(isHeadlessMode && !isHeadlessPatrol);
              const runKey = `patrol:${p.targetId}:${p.activityId}`;
              const resetKey = `reset:${p.targetId}:${p.activityId}`;
              return (
                <div key={`${p.targetId}-${p.activityId}`} className="pl-mobile-card">
                  <div className="pl-mobile-card-head">
                    <div className="pl-min-w-0 pl-flex-1">
                      <div className="pl-mobile-card-title">{displayName ?? p.activityId}</div>
                      {displayName && (
                        <div className="mono muted truncate pl-text-xs">{p.activityId}</div>
                      )}
                    </div>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>

                  <div className="pl-mobile-card-meta">
                    {isHeadlessPatrol ? (
                      <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
                    ) : (
                      <>
                        <span>{deviceNameMap.get(p.targetId) ?? p.targetId}</span>
                        {deviceOnlyBlocked && (
                          <span title={t("schedules.fullModeOnlyRunTitle")}>
                            <Badge tone="warn">{t("schedules.fullModeOnlyBadge")}</Badge>
                          </span>
                        )}
                      </>
                    )}
                    <span>·</span>
                    <span className="tabular">
                      {formatRemaining(p.nextRunAt, formatTime, t, nowMs)}
                    </span>
                  </div>

                  {p.reason && <div className="muted pl-text-xs">{p.reason}</div>}

                  <div className="pl-mobile-card-foot">
                    <div className="pl-mobile-card-actions">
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
                        onClick={() => handleRunPatrol(p, isHeadlessPatrol, displayName, runKey)}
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
                        onClick={() => handleResetPatrol(p, displayName, resetKey)}
                      >
                        <RotateCcw size={12} />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Card>
  );
}
