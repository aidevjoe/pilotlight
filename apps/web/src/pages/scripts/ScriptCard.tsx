import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId } from "@pilot/contracts";
import {
  ArrowUpCircle,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { hasScriptParams } from "../../components/scripts/ScriptParamsForm.js";
import { Badge, Button, ToggleSwitch } from "../../components/ui/index.js";
import type { ScriptListItem, ScriptPlatformItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatTriggerMode } from "../../lib/labels.js";
import type { RunScope, ScriptUpdateItem } from "../../lib/store.js";
import {
  type ScriptRunState,
  isHeadlessOnly,
  summarizePlatforms,
  supportsDevicePlatform,
  supportsHeadless,
} from "./helpers.js";

export interface ScriptCardProps {
  script: ScriptListItem;
  devices: FleetDeviceItem[];
  effectiveDevices: FleetDeviceItem[];
  isHeadlessMode?: boolean;
  expanded: boolean;
  selectedSet: Set<string>;
  pendingUpdate?: ScriptUpdateItem;
  upgradingScriptId: string | null;
  stoppingKey: string | null;
  runState: (scope: RunScope, baseLabel?: string) => ScriptRunState;
  onToggleExpand: (scriptId: string) => void;
  onToggleSelectTarget: (targetId: string, label: string, platforms?: ScriptPlatformItem[]) => void;
  onOpenDetail: (scriptId: string) => void;
  onTriggerRun: (
    sc: ScriptListItem,
    entry?: NonNullable<ScriptListItem["entries"]>[number],
    forceParamsModal?: boolean,
  ) => void;
  onStopRuns: (
    key: string,
    runIds: string[],
    displayName: string,
    isQueued?: boolean,
  ) => Promise<void>;
  onToggleScript: (scriptId: string, enabled: boolean) => void;
  onToggleEntry: (scriptId: string, entryId: string, enabled: boolean) => void;
  onRequestUpgrade: (update: ScriptUpdateItem) => void;
  onRequestDelete: (script: ScriptListItem) => void;
}

export function ScriptCard({
  script: sc,
  devices,
  effectiveDevices,
  isHeadlessMode = false,
  expanded,
  selectedSet,
  pendingUpdate,
  upgradingScriptId,
  stoppingKey,
  runState,
  onToggleExpand,
  onToggleSelectTarget,
  onOpenDetail,
  onTriggerRun,
  onStopRuns,
  onToggleScript,
  onToggleEntry,
  onRequestUpgrade,
  onRequestDelete,
}: ScriptCardProps) {
  const { t } = useI18n();
  const entries = sc.entries ?? [];
  const isSuite = entries.length > 0;
  const modeMeta = formatTriggerMode(sc.triggerMode);
  const targetId = `script:${sc.scriptId}`;
  const compatibleDevices = effectiveDevices.filter((dev) =>
    supportsDevicePlatform(sc.platforms, dev),
  );
  const compatible = isHeadlessMode
    ? supportsHeadless(sc.platforms)
    : effectiveDevices.length === 0 ||
      compatibleDevices.length > 0 ||
      supportsHeadless(sc.platforms);
  const cardRunTargetIds =
    isHeadlessOnly(sc.platforms) ||
    (compatibleDevices.length === 0 && supportsHeadless(sc.platforms))
      ? [DEFAULT_HEADLESS_POOL_ID]
      : compatibleDevices.map((d) => d.deviceId);
  const effectiveBoundTargets = isHeadlessMode
    ? (sc.targetDevices ?? []).filter((id) => isHeadlessTargetId(id))
    : (sc.targetDevices ?? []);
  const boundCount = effectiveBoundTargets.length;
  const hasCooldownMode =
    sc.triggerMode === "cooldown" ||
    sc.triggerMode === "hybrid" ||
    entries.some((e) => {
      const m = e.triggerMode ?? sc.triggerMode;
      return e.enabled && (m === "cooldown" || m === "hybrid");
    });

  const rootRunState = !isSuite
    ? runState({ scriptId: sc.scriptId, targetIds: cardRunTargetIds })
    : null;
  const rootKey = `script:${sc.scriptId}`;

  return (
    <div
      style={{
        padding: 14,
        borderRadius: 10,
        background: selectedSet.has(targetId) ? "var(--accent-soft)" : "var(--bg-elevated)",
        border: "1px solid var(--border-subtle)",
        opacity: sc.enabled ? 1 : 0.68,
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div className="pl-between" style={{ flexWrap: "wrap", gap: 10 }}>
        <div className="pl-row" style={{ flexWrap: "wrap", gap: 8 }}>
          {!isSuite && (
            <input
              type="checkbox"
              aria-label={t("scripts.card.selectAria", { name: sc.name })}
              checked={selectedSet.has(targetId)}
              disabled={!sc.enabled || (!compatible && !selectedSet.has(targetId))}
              onChange={() => onToggleSelectTarget(targetId, sc.name, sc.platforms)}
            />
          )}
          <strong style={{ fontSize: 15 }}>{sc.name}</strong>
          <Badge tone="amber">v{sc.version}</Badge>
          <Badge tone="neutral">
            {summarizePlatforms(sc.platforms, t("scripts.page.allPlatforms"))}
          </Badge>
          <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>
          {isHeadlessMode && !isSuite && !compatible ? null : boundCount > 0 ? (
            <button
              type="button"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.autoPatrolTitle")}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
              }}
            >
              <Badge tone="info">
                {t("scripts.card.autoPatrolPrefix")}
                {boundCount === 1
                  ? isHeadlessTargetId(effectiveBoundTargets[0] ?? "")
                    ? t("schedules.headlessBadge")
                    : (devices.find((d) => d.deviceId === effectiveBoundTargets[0])?.name ??
                      effectiveBoundTargets[0])
                  : t("scripts.card.deviceCount", { count: boundCount })}
              </Badge>
            </button>
          ) : hasCooldownMode && isHeadlessOnly(sc.platforms) ? (
            <button
              type="button"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.autoPatrolHeadlessTitle")}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
              }}
            >
              <Badge tone="info">{t("scripts.card.autoPatrolHeadless")}</Badge>
            </button>
          ) : hasCooldownMode ? (
            <button
              type="button"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.autoPatrolDisabledTitle")}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
              }}
            >
              <Badge tone="neutral">{t("scripts.card.autoPatrolDisabled")}</Badge>
            </button>
          ) : null}
          {isHeadlessMode && !isSuite && !compatible && (
            <span title={t("scripts.card.fullModeOnlyTitle")}>
              <Badge tone="warn">{t("scripts.card.fullModeOnlyBadge")}</Badge>
            </span>
          )}
          {rootRunState && rootRunState.queuedCount > 0 && (
            <Badge tone="info">
              {rootRunState.queuedCount > 1
                ? t("scripts.card.queuedMulti", { count: rootRunState.queuedCount })
                : t("scripts.card.queuedPos", {
                    pos: rootRunState.queuePosition ?? 1,
                  })}
            </Badge>
          )}
          {!sc.enabled && <Badge tone="warn">{t("scripts.card.disabled")}</Badge>}
        </div>

        <div className="pl-row" style={{ flexWrap: "wrap" }}>
          {pendingUpdate && (
            <Button
              size="sm"
              variant="primary"
              disabled={upgradingScriptId !== null}
              title={t("scripts.card.updateAvailableTitle", {
                version: pendingUpdate.latestVersion,
                source: pendingUpdate.sourceName,
              })}
              onClick={() => onRequestUpgrade(pendingUpdate)}
            >
              <ArrowUpCircle size={12} />{" "}
              {upgradingScriptId === sc.scriptId
                ? t("scripts.card.updatingBtn")
                : t("scripts.card.updateBtn", {
                    version: pendingUpdate.latestVersion,
                  })}
            </Button>
          )}
          {!isSuite && rootRunState && (
            <>
              {hasScriptParams(sc.params) && (
                <Button
                  size="sm"
                  className="pl-quickrun-icon-btn"
                  disabled={!sc.enabled || !compatible}
                  title={t("scripts.card.adjustParamsTitle")}
                  aria-label={t("scripts.card.adjustParamsAria", {
                    name: sc.name,
                  })}
                  onClick={() => onTriggerRun(sc, undefined, true)}
                >
                  <SlidersHorizontal size={13} />
                </Button>
              )}
              {rootRunState.runningCount > 0 ? (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={stoppingKey === rootKey}
                  onClick={() => void onStopRuns(rootKey, rootRunState.runIds, sc.name)}
                >
                  <Square size={12} /> {rootRunState.stopLabel}
                </Button>
              ) : rootRunState.queuedCount > 0 ? (
                <Button
                  size="sm"
                  title={t("scripts.card.removeFromQueueTitle")}
                  disabled={stoppingKey === rootKey}
                  onClick={() => void onStopRuns(rootKey, rootRunState.queuedRunIds, sc.name, true)}
                >
                  <X size={12} /> {rootRunState.cancelQueueLabel}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  title={
                    isHeadlessMode && !compatible ? t("scripts.card.fullModeOnlyTitle") : undefined
                  }
                  disabled={
                    (effectiveDevices.length === 0 &&
                      !supportsHeadless(sc.platforms) &&
                      !hasScriptParams(sc.params)) ||
                    !sc.enabled ||
                    !compatible ||
                    rootRunState.busy
                  }
                  onClick={() => onTriggerRun(sc)}
                >
                  <Play size={12} /> {rootRunState.label}
                </Button>
              )}
            </>
          )}
          {isSuite && (
            <Button size="sm" onClick={() => onToggleExpand(sc.scriptId)}>
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {expanded
                ? t("scripts.card.collapseEntries", { count: entries.length })
                : t("scripts.card.expandEntries", { count: entries.length })}
            </Button>
          )}
          <Button size="sm" onClick={() => onOpenDetail(sc.scriptId)}>
            <Info size={12} /> {t("scripts.card.details")}
          </Button>
          <Button size="sm" onClick={() => onToggleScript(sc.scriptId, !sc.enabled)}>
            {sc.enabled ? t("scripts.card.disable") : t("scripts.card.enable")}
          </Button>
          <Button
            size="sm"
            variant="danger"
            iconOnly
            title={t("scripts.card.uninstallTitle")}
            aria-label={t("scripts.card.uninstallAria", { name: sc.name })}
            onClick={() => onRequestDelete(sc)}
          >
            <Trash2 size={12} />
          </Button>
        </div>
      </div>

      {sc.description && (
        <div className="secondary" style={{ fontSize: 12.5 }}>
          {sc.description}
        </div>
      )}

      {isSuite && expanded && (
        <div className="pl-entry-grid">
          {entries.map((entry) => {
            const entryTargetId = `script:${sc.scriptId}:${entry.id}`;
            const entryModeMeta = formatTriggerMode(entry.triggerMode ?? sc.triggerMode);
            const entryPlats = entry.platforms ?? sc.platforms;
            const entryCompatibleDevices = effectiveDevices.filter((dev) =>
              supportsDevicePlatform(entryPlats, dev),
            );
            const entryCompatible = isHeadlessMode
              ? supportsHeadless(entryPlats)
              : effectiveDevices.length === 0 ||
                entryCompatibleDevices.length > 0 ||
                supportsHeadless(entryPlats);
            const entryRunTargetIds =
              isHeadlessOnly(entryPlats) ||
              (entryCompatibleDevices.length === 0 && supportsHeadless(entryPlats))
                ? [DEFAULT_HEADLESS_POOL_ID]
                : entryCompatibleDevices.map((d) => d.deviceId);
            const st = runState({
              scriptId: sc.scriptId,
              entryId: entry.id,
              targetIds: entryRunTargetIds,
            });
            const key = `entry:${sc.scriptId}:${entry.id}`;
            const displayName = `${sc.name} · ${entry.name}`;

            return (
              <div
                key={entry.id}
                className="pl-entry-card"
                data-selected={selectedSet.has(entryTargetId) || undefined}
                data-disabled={!(sc.enabled && entry.enabled) || undefined}
              >
                <div className="pl-entry-card-head">
                  <label className="pl-entry-card-title">
                    <input
                      type="checkbox"
                      aria-label={t("scripts.card.selectAria", {
                        name: entry.name,
                      })}
                      checked={selectedSet.has(entryTargetId)}
                      disabled={
                        !sc.enabled ||
                        !entry.enabled ||
                        (!entryCompatible && !selectedSet.has(entryTargetId))
                      }
                      onChange={() => onToggleSelectTarget(entryTargetId, displayName, entryPlats)}
                    />
                    <strong title={entry.name}>{entry.name}</strong>
                  </label>
                  <div className="pl-entry-card-badges">
                    {isHeadlessMode && !entryCompatible && (
                      <span title={t("scripts.card.fullModeOnlyTitle")}>
                        <Badge tone="warn">{t("scripts.card.fullModeOnlyBadge")}</Badge>
                      </span>
                    )}
                    {st.queuedCount > 0 && (
                      <Badge tone="info" dot>
                        <span className="tabular">
                          {st.queuedCount > 1
                            ? t("scripts.card.queuedMulti", {
                                count: st.queuedCount,
                              })
                            : t("scripts.card.queuedPos", {
                                pos: st.queuePosition ?? 1,
                              })}
                        </span>
                      </Badge>
                    )}
                    <Badge tone={entryModeMeta.tone}>{entryModeMeta.label}</Badge>
                  </div>
                </div>
                <div className="pl-entry-card-desc" title={entry.description || undefined}>
                  {entry.description || t("scripts.card.noDescription")}
                </div>
                <div className="pl-entry-card-foot">
                  <ToggleSwitch
                    checked={entry.enabled}
                    ariaLabel={
                      entry.enabled
                        ? t("scripts.card.disableEntryAria", {
                            name: entry.name,
                          })
                        : t("scripts.card.enableEntryAria", {
                            name: entry.name,
                          })
                    }
                    onChange={(next) => onToggleEntry(sc.scriptId, entry.id, next)}
                  />
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
                    {hasScriptParams(entry.params ?? sc.params) && (
                      <Button
                        size="sm"
                        className="pl-quickrun-icon-btn"
                        disabled={!sc.enabled || !entry.enabled || !entryCompatible}
                        title={t("scripts.card.adjustParamsTitle")}
                        aria-label={t("scripts.card.adjustParamsAria", {
                          name: entry.name,
                        })}
                        onClick={() => onTriggerRun(sc, entry, true)}
                      >
                        <SlidersHorizontal size={12} />
                      </Button>
                    )}
                    {st.runningCount > 0 ? (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={stoppingKey === key}
                        onClick={() => void onStopRuns(key, st.runIds, displayName)}
                      >
                        <Square size={11} /> {st.stopLabel}
                      </Button>
                    ) : st.queuedCount > 0 ? (
                      <Button
                        size="sm"
                        title={t("scripts.card.removeFromQueueTitle")}
                        disabled={stoppingKey === key}
                        onClick={() => void onStopRuns(key, st.queuedRunIds, displayName, true)}
                      >
                        <X size={11} /> {st.cancelQueueLabel}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        title={
                          isHeadlessMode && !entryCompatible
                            ? t("scripts.card.fullModeOnlyTitle")
                            : undefined
                        }
                        disabled={
                          (effectiveDevices.length === 0 &&
                            !supportsHeadless(entryPlats) &&
                            !hasScriptParams(entry.params ?? sc.params)) ||
                          !sc.enabled ||
                          !entry.enabled ||
                          !entryCompatible ||
                          st.busy
                        }
                        onClick={() => onTriggerRun(sc, entry)}
                      >
                        <Play size={11} /> {st.label}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
