import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type PatrolEntryState,
} from "@pilot/contracts";
import { Play, RotateCcw, Settings } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, EmptyState, EntityActionBar } from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPatrolState } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import { formatPatrolNextRun, resolvePatrolAutoStatus } from "./helpers.js";

export interface PatrolTasksCardProps {
  patrols: PatrolEntryState[];
  patrolEnabled: boolean;
  scripts: ScriptListItem[];
  deviceMap: ReadonlyMap<string, FleetDeviceItem>;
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
  patrolEnabled,
  scripts,
  deviceMap,
  deviceNameMap,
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

  const scriptMap = useMemo(() => new Map(scripts.map((s) => [s.scriptId, s])), [scripts]);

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
        <span className="pl-row pl-gap-2">
          <span>{t("schedules.patrolCardTitle")}</span>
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
        <>
          <div className="pl-table-wrap pl-desktop-table">
            <table className="pl-table">
              <thead>
                <tr>
                  <th style={{ minWidth: 260, width: "30%" }}>{t("schedules.colTaskName")}</th>
                  <th className="pl-nowrap">{t("schedules.colDevice")}</th>
                  <th className="pl-nowrap">{t("schedules.colStatus")}</th>
                  <th>{t("schedules.colStatusNote")}</th>
                  <th className="pl-nowrap">{t("schedules.colNextRun")}</th>
                  <th className="pl-text-right pl-nowrap">{t("schedules.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {patrols.map((p) => {
                  const displayName = targetLabelMap.get(p.activityId);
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
                  const nextRun = formatPatrolNextRun(
                    p.nextRunAt,
                    autoStatus,
                    formatTime,
                    t,
                    nowMs,
                    p,
                  );
                  const runKey = `patrol:${p.targetId}:${p.activityId}`;
                  const resetKey = `reset:${p.targetId}:${p.activityId}`;
                  return (
                    <tr key={`${p.targetId}-${p.activityId}`}>
                      <td>
                        <div className="pl-font-semibold">{displayName ?? p.activityId}</div>
                      </td>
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
                      <td className="pl-nowrap">
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td className="pl-break-words">{p.reason}</td>
                      <td className="tabular muted pl-nowrap" title={nextRun.title}>
                        {nextRun.text}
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
                        </EntityActionBar>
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
              const autoStatus = resolvePatrolAutoStatus(p, {
                patrolEnabled,
                isHeadlessMode,
                scriptMap,
                deviceMap,
              });
              const nextRun = formatPatrolNextRun(p.nextRunAt, autoStatus, formatTime, t, nowMs, p);
              const runKey = `patrol:${p.targetId}:${p.activityId}`;
              const resetKey = `reset:${p.targetId}:${p.activityId}`;
              return (
                <div key={`${p.targetId}-${p.activityId}`} className="pl-mobile-card">
                  <div className="pl-mobile-card-head">
                    <div className="pl-min-w-0 pl-flex-1">
                      <div className="pl-mobile-card-title">{displayName ?? p.activityId}</div>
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
                    <span className="tabular" title={nextRun.title}>
                      {nextRun.text}
                    </span>
                  </div>

                  {p.reason && <div className="muted pl-text-xs">{p.reason}</div>}

                  <EntityActionBar footer>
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
                  </EntityActionBar>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Card>
  );
}
