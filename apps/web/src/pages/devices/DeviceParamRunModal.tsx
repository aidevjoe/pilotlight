import { Play, Square, X } from "lucide-react";
import {
  buildDefaultScriptParams,
  ScriptParamsForm,
} from "../../components/scripts/ScriptParamsForm.js";
import { Button, Modal } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import type { ParamRunTarget, QuickRunEntry, QuickRunState } from "./types.js";

interface DeviceParamRunModalProps {
  target: ParamRunTarget | null;
  values: Record<string, unknown>;
  running: boolean;
  stoppingKey: string | null;
  getQuickRunState: (
    item: Pick<QuickRunEntry, "scriptId" | "entryId">,
    baseLabel?: string,
  ) => QuickRunState;
  onChangeValues: (next: Record<string, unknown>) => void;
  onConfirm: () => void;
  onStopQuickRuns: (key: string, runIds: string[], name: string, isQueued?: boolean) => void;
  onClose: () => void;
}

export function DeviceParamRunModal({
  target,
  values,
  running,
  stoppingKey,
  getQuickRunState,
  onChangeValues,
  onConfirm,
  onStopQuickRuns,
  onClose,
}: DeviceParamRunModalProps) {
  const { t } = useI18n();

  const modalScopeKey = target
    ? target.entryId
      ? `${target.scriptId}:${target.entryId}`
      : target.scriptId
    : "";
  const st = target ? getQuickRunState(target, t("devices.paramModal.runNow")) : null;
  const key = `modal:${modalScopeKey}`;

  return (
    <Modal
      open={Boolean(target)}
      title={t("devices.paramModal.title", { name: target?.displayName ?? "" })}
      onClose={onClose}
      footer={
        <>
          {target && (
            <Button
              variant="ghost"
              style={{ marginRight: "auto" }}
              onClick={() => onChangeValues(buildDefaultScriptParams(target.schema))}
            >
              {t("devices.paramModal.resetDefault")}
            </Button>
          )}
          {st && st.runningCount > 0 && target ? (
            <Button
              variant="danger"
              disabled={stoppingKey === key}
              onClick={() => onStopQuickRuns(key, st.runIds, target.displayName)}
            >
              <Square size={13} /> {st.stopLabel}
            </Button>
          ) : st && st.queuedCount > 0 && target ? (
            <Button
              title={t("devices.quickRun.removeFromQueueTitle")}
              disabled={stoppingKey === key}
              onClick={() => onStopQuickRuns(key, st.queuedRunIds, target.displayName, true)}
            >
              <X size={13} /> {t("devices.paramModal.cancelQueue")}
            </Button>
          ) : (
            <Button variant="primary" disabled={running || Boolean(st?.busy)} onClick={onConfirm}>
              <Play size={13} />{" "}
              {running
                ? t("devices.paramModal.starting")
                : (st?.label ?? t("devices.paramModal.runNow"))}
            </Button>
          )}
        </>
      }
    >
      {target && (
        <ScriptParamsForm schema={target.schema} value={values} onChange={onChangeValues} />
      )}
    </Modal>
  );
}
