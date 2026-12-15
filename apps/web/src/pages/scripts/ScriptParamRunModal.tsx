import { Play, Square, X } from "lucide-react";
import { ScriptParamsForm } from "../../components/scripts/ScriptParamsForm.js";
import { Badge, Button, Modal } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import type { RunScope } from "../../lib/store.js";
import type { ParamRunModalState, ScriptRunState } from "./helpers.js";

export interface ScriptParamRunModalProps {
  modal: ParamRunModalState | null;
  targetIds: string[];
  targetLabels: string[];
  values: Record<string, unknown>;
  running: boolean;
  stoppingKey: string | null;
  runState: (scope: RunScope, baseLabel?: string) => ScriptRunState;
  onClose: () => void;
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
  targetIds,
  targetLabels,
  values: paramRunValues,
  running: paramRunning,
  stoppingKey,
  runState,
  onClose,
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
      targetIds,
    },
    targetIds.length > 1
      ? t("scripts.paramModal.runMultiLabel", { count: targetIds.length })
      : undefined,
  );
  const key = `modal:${paramRunModal?.scriptId ?? ""}:${paramRunModal?.entryId ?? ""}`;

  return (
    <Modal
      open={Boolean(paramRunModal)}
      title={t("scripts.paramModal.title")}
      subtitle={paramRunModal?.displayName}
      onClose={onClose}
      footer={
        <>
          {paramRunModal && (
            <Button variant="ghost" style={{ marginRight: "auto" }} onClick={onResetDefault}>
              {t("scripts.paramModal.resetDefault")}
            </Button>
          )}
          <Button disabled={paramRunning} onClick={onSaveOnly}>
            {t("scripts.paramModal.saveOnly")}
          </Button>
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
              <X size={13} /> {st.cancelQueueLabel}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={targetIds.length === 0 || paramRunning || st.busy}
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
          <div className="pl-row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {t("scripts.paramModal.targetDevicesLabel")}:
            </span>
            {targetLabels.length === 0 ? (
              <span className="muted" style={{ fontSize: 12.5 }}>
                {t("scripts.paramModal.noCompatibleDevices")}
              </span>
            ) : (
              targetLabels.map((label, idx) => (
                <Badge key={targetIds[idx] ?? `${idx}-${label}`} tone="neutral">
                  {label}
                </Badge>
              ))
            )}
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
