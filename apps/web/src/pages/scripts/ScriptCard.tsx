import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId } from "@pilot/contracts";
import {
  ArrowUpCircle,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { useId } from "react";
import { hasScriptParams } from "../../components/scripts/ScriptParamsForm.js";
import {
  Badge,
  Button,
  Checkbox,
  EntityActionBar,
  ToggleSwitch,
} from "../../components/ui/index.js";
import type { ScriptListItem, ScriptPlatformItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatTriggerMode } from "../../lib/labels.js";
import type { RunScope, ScriptUpdateItem } from "../../lib/store.js";
import {
  hasCooldownTrigger,
  isHeadlessOnly,
  resolveEffectiveTriggerMode,
  type ScriptRunState,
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
  showSelection?: boolean;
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
  onIgnoreUpdate?: (update: ScriptUpdateItem) => void;
}

export function ScriptCard({
  script: sc,
  devices,
  effectiveDevices,
  isHeadlessMode = false,
  expanded,
  showSelection = true,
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
  onIgnoreUpdate,
}: ScriptCardProps) {
  const { t } = useI18n();
  const entryCheckboxPrefix = useId();
  const entries = sc.entries ?? [];
  const isSuite = entries.length > 0;
  const effectiveTriggerMode = resolveEffectiveTriggerMode(sc);
  const modeMeta = formatTriggerMode(effectiveTriggerMode);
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
  const hasCooldownMode = hasCooldownTrigger(sc, { enabledOnly: true });

  const rootRunState = !isSuite
    ? runState({ scriptId: sc.scriptId, targetIds: cardRunTargetIds })
    : null;
  const rootKey = `script:${sc.scriptId}`;

  return (
    <div
      className="pl-script-card"
      data-selected={selectedSet.has(targetId) || undefined}
      data-disabled={!sc.enabled || undefined}
    >
      <div className="pl-between pl-script-card-head pl-flex-wrap pl-gap-2-5">
        <div className="pl-row pl-script-card-info pl-flex-wrap pl-gap-2 pl-disabled-dim">
          {isSuite ? (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              aria-expanded={expanded}
              title={
                expanded
                  ? t("scripts.card.collapseEntries", { count: entries.length })
                  : t("scripts.card.expandEntries", { count: entries.length })
              }
              aria-label={
                expanded
                  ? t("scripts.card.collapseEntries", { count: entries.length })
                  : t("scripts.card.expandEntries", { count: entries.length })
              }
              onClick={() => onToggleExpand(sc.scriptId)}
            >
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </Button>
          ) : (
            showSelection && (
              <Checkbox
                aria-label={t("scripts.card.selectAria", { name: sc.name })}
                checked={selectedSet.has(targetId)}
                disabled={!sc.enabled || (!compatible && !selectedSet.has(targetId))}
                onChange={() => onToggleSelectTarget(targetId, sc.name, sc.platforms)}
              />
            )
          )}
          <strong className="pl-text-md">{sc.name}</strong>
          <span className="pl-script-version mono">v{sc.version}</span>
          <Badge tone="neutral">
            {summarizePlatforms(sc.platforms, t("scripts.page.allPlatforms"))}
          </Badge>
          {effectiveTriggerMode !== "standard" && (
            <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>
          )}
          {isHeadlessMode && !isSuite && !compatible ? null : boundCount > 0 ? (
            <button
              type="button"
              className="pl-badge-btn"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.autoPatrolTitle")}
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
          ) : hasCooldownMode ? (
            <button
              type="button"
              className="pl-badge-btn"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.autoPatrolDisabledTitle")}
            >
              <Badge tone="neutral">{t("scripts.card.autoPatrolDisabled")}</Badge>
            </button>
          ) : null}
          {isHeadlessMode && !isSuite && !compatible && (
            <span title={t("scripts.card.fullModeOnlyTitle")}>
              <Badge tone="warn">{t("scripts.card.fullModeOnlyBadge")}</Badge>
            </span>
          )}
          {(sc.envSlots ?? []).some((s) => s.status === "broken") && (
            <button
              type="button"
              className="pl-badge-btn"
              onClick={() => onOpenDetail(sc.scriptId)}
              title={t("scripts.card.brokenEnvTitle")}
            >
              <Badge tone="danger">{t("scripts.card.brokenEnvBadge")}</Badge>
            </button>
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
        </div>

        <EntityActionBar
          className="pl-script-card-actions"
          toggle={
            <ToggleSwitch
              checked={sc.enabled}
              ariaLabel={
                sc.enabled
                  ? `${t("scripts.card.disable")} ${sc.name}`
                  : `${t("scripts.card.enable")} ${sc.name}`
              }
              onChange={(next) => onToggleScript(sc.scriptId, next)}
            />
          }
        >
          {pendingUpdate && (
            <div className="pl-row pl-gap-1">
              <Button
                size="sm"
                variant="primary"
                loading={upgradingScriptId === sc.scriptId}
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
              {onIgnoreUpdate && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  disabled={upgradingScriptId !== null}
                  title={t("scripts.card.ignoreUpdateTitle", {
                    version: pendingUpdate.latestVersion,
                  })}
                  aria-label={t("scripts.card.ignoreUpdateAria", {
                    name: sc.name,
                    version: pendingUpdate.latestVersion,
                  })}
                  onClick={() => onIgnoreUpdate(pendingUpdate)}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
          )}
          {!isSuite && rootRunState && (
            <>
              {hasScriptParams(sc.params) && (
                <Button
                  size="sm"
                  iconOnly
                  disabled={!sc.enabled || !compatible}
                  title={t("scripts.card.adjustParamsTitle")}
                  aria-label={t("scripts.card.adjustParamsAria", {
                    name: sc.name,
                  })}
                  onClick={() => onTriggerRun(sc, undefined, true)}
                >
                  <SlidersHorizontal size={12} />
                </Button>
              )}
              {rootRunState.runningCount > 0 ? (
                <Button
                  size="sm"
                  variant="danger"
                  iconOnly
                  title={rootRunState.stopLabel}
                  aria-label={rootRunState.stopLabel}
                  loading={stoppingKey === rootKey}
                  onClick={() => void onStopRuns(rootKey, rootRunState.runIds, sc.name)}
                >
                  <Square size={12} />
                </Button>
              ) : rootRunState.queuedCount > 0 ? (
                <Button
                  size="sm"
                  iconOnly
                  title={t("scripts.card.removeFromQueueTitle")}
                  aria-label={rootRunState.cancelQueueLabel}
                  loading={stoppingKey === rootKey}
                  onClick={() => void onStopRuns(rootKey, rootRunState.queuedRunIds, sc.name, true)}
                >
                  <X size={12} />
                </Button>
              ) : (
                <Button
                  size="sm"
                  iconOnly
                  title={
                    isHeadlessMode && !compatible
                      ? t("scripts.card.fullModeOnlyTitle")
                      : rootRunState.label
                  }
                  aria-label={rootRunState.label}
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
                  <Play size={12} />
                </Button>
              )}
            </>
          )}
          <Button
            size="sm"
            iconOnly
            title={t("scripts.card.details")}
            aria-label={t("scripts.card.details")}
            onClick={() => onOpenDetail(sc.scriptId)}
          >
            <Info size={12} />
          </Button>
        </EntityActionBar>
      </div>

      {sc.description && (
        <div className="secondary pl-script-card-desc pl-disabled-dim" title={sc.description}>
          {sc.description}
        </div>
      )}

      {isSuite && expanded && (
        <div className="pl-entry-grid">
          {entries.map((entry) => {
            const entryTargetId = `script:${sc.scriptId}:${entry.id}`;
            const entryTriggerMode = entry.triggerMode ?? sc.triggerMode;
            const entryModeMeta = formatTriggerMode(entryTriggerMode);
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
                <div className="pl-entry-card-head pl-disabled-dim">
                  <label
                    className="pl-entry-card-title"
                    htmlFor={showSelection ? `${entryCheckboxPrefix}-${entry.id}` : undefined}
                  >
                    {showSelection && (
                      <Checkbox
                        id={`${entryCheckboxPrefix}-${entry.id}`}
                        aria-label={t("scripts.card.selectAria", {
                          name: entry.name,
                        })}
                        checked={selectedSet.has(entryTargetId)}
                        disabled={
                          !sc.enabled ||
                          !entry.enabled ||
                          (!entryCompatible && !selectedSet.has(entryTargetId))
                        }
                        onChange={() =>
                          onToggleSelectTarget(entryTargetId, displayName, entryPlats)
                        }
                      />
                    )}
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
                    {entryTriggerMode && entryTriggerMode !== "standard" && (
                      <Badge tone={entryModeMeta.tone}>{entryModeMeta.label}</Badge>
                    )}
                  </div>
                </div>
                <div
                  className="pl-entry-card-desc pl-disabled-dim"
                  title={entry.description || undefined}
                >
                  {entry.description || t("scripts.card.noDescription")}
                </div>
                <EntityActionBar
                  footer
                  toggle={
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
                  }
                >
                  {hasScriptParams(entry.params ?? sc.params) && (
                    <Button
                      size="sm"
                      iconOnly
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
                      iconOnly
                      title={st.stopLabel}
                      aria-label={st.stopLabel}
                      loading={stoppingKey === key}
                      onClick={() => void onStopRuns(key, st.runIds, displayName)}
                    >
                      <Square size={12} />
                    </Button>
                  ) : st.queuedCount > 0 ? (
                    <Button
                      size="sm"
                      iconOnly
                      title={t("scripts.card.removeFromQueueTitle")}
                      aria-label={st.cancelQueueLabel}
                      loading={stoppingKey === key}
                      onClick={() => void onStopRuns(key, st.queuedRunIds, displayName, true)}
                    >
                      <X size={12} />
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      iconOnly
                      title={
                        isHeadlessMode && !entryCompatible
                          ? t("scripts.card.fullModeOnlyTitle")
                          : st.label
                      }
                      aria-label={st.label}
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
                      <Play size={12} />
                    </Button>
                  )}
                </EntityActionBar>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
