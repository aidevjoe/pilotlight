import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { Play, Square, X } from "lucide-react";
import { ScriptParamsForm } from "../../components/scripts/ScriptParamsForm.js";
import { Button, FilterChip, Modal } from "../../components/ui/index.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import type { RunScope } from "../../lib/store.js";
import {
  type ParamRunModalState,
  type ScriptRunState,
  supportsDevicePlatform,
  supportsHeadless,
} from "./helpers.js";

export interface ScriptParamRunModalProps {
  modal: ParamRunModalState | null;
  devices: FleetDeviceItem[];
  deviceIds: string[];
  values: Record<string, unknown>;
  running: boolean;
  stoppingKey: string | null;
  runState: (scope: RunScope, baseLabel?: string) => ScriptRunState;
  onClose: () => void;
  onToggleTargetId: (targetId: string) => void;
  onSelectAllTargets: (allTargetIds: string[]) => void;
  onValuesChange: (values: Record<string, unknown>) => void;
  onResetDefault: () => void;
  onSaveOnly: () => void;
  onConfirmRun: () => void;
  onStopRuns: (
    key: string,
    runIds: string[],
    displayName: string,
    isQueued?: boolean,
  ) => Promise<void>;
}

export function ScriptParamRunModal({
  modal: paramRunModal,
  devices,
  deviceIds: paramRunDeviceIds,
  values: paramRunValues,
  running: paramRunning,
  stoppingKey,
  runState,
  onClose,
  onToggleTargetId,
  onSelectAllTargets,
  onValuesChange,
  onResetDefault,
  onSaveOnly,
  onConfirmRun,
  onStopRuns,
}: ScriptParamRunModalProps) {
  const { t } = useI18n();

  const st = runState(
    {
      scriptId: paramRunModal?.scriptId ?? "",
      entryId: paramRunModal?.entryId,
      targetIds: paramRunDeviceIds,
    },
    paramRunDeviceIds.length > 1
      ? paramRunDeviceIds.includes(DEFAULT_HEADLESS_POOL_ID)
        ? t("scripts.paramModal.runMultiTargetsLabel", {
            count: paramRunDeviceIds.length,
          })
        : t("scripts.paramModal.runMultiLabel", { count: paramRunDeviceIds.length })
      : undefined,
  );
  const key = `modal:${paramRunModal?.scriptId ?? ""}:${paramRunModal?.entryId ?? ""}`;

  return (
    <Modal
      open={Boolean(paramRunModal)}
      title={t("scripts.paramModal.title", { name: paramRunModal?.displayName ?? "" })}
      onClose={onClose}
      footer={
        <>
          {paramRunModal && (
            <div className="pl-row" style={{ marginRight: "auto", gap: 8 }}>
              <Button onClick={onResetDefault}>{t("scripts.paramModal.resetDefault")}</Button>
              <Button disabled={paramRunning} onClick={onSaveOnly}>
                {t("scripts.paramModal.saveOnly")}
              </Button>
            </div>
          )}
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          {st.runningCount > 0 && paramRunModal ? (
            <Button
              variant="danger"
              disabled={stoppingKey === key}
              onClick={() => void onStopRuns(key, st.runIds, paramRunModal.displayName)}
            >
              <Square size={13} /> {st.stopLabel}
            </Button>
          ) : st.queuedCount > 0 && paramRunModal ? (
            <Button
              title={t("scripts.card.removeFromQueueTitle")}
              disabled={stoppingKey === key}
              onClick={() => void onStopRuns(key, st.queuedRunIds, paramRunModal.displayName, true)}
            >
              <X size={13} /> {t("scripts.paramModal.cancelQueue")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={paramRunDeviceIds.length === 0 || paramRunning || st.busy}
              onClick={onConfirmRun}
            >
              <Play size={13} /> {paramRunning ? t("scripts.batch.starting") : st.label}
            </Button>
          )}
        </>
      }
    >
      {paramRunModal && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="pl-field">
            <span className="pl-label">{t("scripts.paramModal.targetDevicesLabel")}</span>
            {(() => {
              const canHeadless = supportsHeadless(paramRunModal.platforms);
              const eligible = devices.filter((d) =>
                supportsDevicePlatform(paramRunModal.platforms, d),
              );
              if (eligible.length === 0 && !canHeadless) {
                return (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {t("scripts.paramModal.noCompatibleDevices")}
                  </span>
                );
              }
              const allTargetIds = [
                ...(canHeadless ? [DEFAULT_HEADLESS_POOL_ID] : []),
                ...eligible.map((d) => d.deviceId),
              ];
              return (
                <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  {canHeadless && (
                    <FilterChip
                      active={paramRunDeviceIds.includes(DEFAULT_HEADLESS_POOL_ID)}
                      onClick={() => onToggleTargetId(DEFAULT_HEADLESS_POOL_ID)}
                    >
                      {t("schedules.headlessBadge")}
                    </FilterChip>
                  )}
                  {eligible.map((d) => (
                    <FilterChip
                      key={d.deviceId}
                      active={paramRunDeviceIds.includes(d.deviceId)}
                      onClick={() => onToggleTargetId(d.deviceId)}
                    >
                      {d.name} · {formatPlatform(d.platform)}
                    </FilterChip>
                  ))}
                  {allTargetIds.length > 1 && paramRunDeviceIds.length < allTargetIds.length && (
                    <FilterChip active={false} onClick={() => onSelectAllTargets(allTargetIds)}>
                      {t("scripts.page.selectAll")}
                    </FilterChip>
                  )}
                </div>
              );
            })()}
          </div>
          <ScriptParamsForm
            schema={paramRunModal.schema}
            value={paramRunValues}
            onChange={onValuesChange}
          />
        </div>
      )}
    </Modal>
  );
}
