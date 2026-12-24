import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId } from "@pilot/contracts";
import { api } from "../../lib/api/client.js";
import type { RunSummaryItem } from "../../lib/api/types.js";
import type { TranslateFn } from "../../lib/i18n/index.js";

export interface RerunSubmitResult {
  runId?: string;
  status?: "running" | "queued";
  queuePosition?: number;
  headless: boolean;
}

export function isHeadlessRunSummary(run: RunSummaryItem): boolean {
  return run.targetKind === "headless" || isHeadlessTargetId(run.targetId);
}

export function canRerunRunSummary(run: RunSummaryItem | null, isHeadlessMode: boolean): boolean {
  if (!run) return false;
  const hasStepsOrScript = Boolean(
    (run.summary.steps && run.summary.steps.length > 0) || run.scriptId,
  );
  if (!hasStepsOrScript) return false;
  return !isHeadlessMode || isHeadlessRunSummary(run);
}

/** 根据历史运行记录重新发起一次相同目标与步骤的任务。 */
export async function rerunRunSummary(
  run: RunSummaryItem,
  t: TranslateFn,
): Promise<RerunSubmitResult> {
  const headless = isHeadlessRunSummary(run);
  const steps = run.summary.steps ?? [];
  let submitted:
    | { runId?: string; status?: "running" | "queued"; queuePosition?: number }
    | undefined;

  if (run.runKind === "patrol" && steps.length > 0) {
    const res = await api.startPatrol(
      headless
        ? {
            targetKind: "headless",
            targetId: run.targetId || DEFAULT_HEADLESS_POOL_ID,
            activityIds: steps.map((s) => s.activityId),
          }
        : {
            targetKind: "device",
            targetId: run.targetId,
            activityIds: steps.map((s) => s.activityId),
          },
    );
    submitted = res.item;
  } else if (run.runKind === "script" || run.scriptId) {
    let scriptId = run.scriptId ?? "";
    let entryId = run.entryId;
    if (!scriptId && steps[0]?.activityId) {
      const target = steps[0].activityId;
      const clean = target.startsWith("script:") ? target.slice(7) : target;
      const idx = clean.indexOf(":");
      scriptId = idx >= 0 ? clean.slice(0, idx) : clean;
      entryId = idx >= 0 ? clean.slice(idx + 1) : undefined;
    }
    if (!scriptId) {
      throw new Error(t("history.missingScriptId"));
    }
    const res = await api.runScript(
      scriptId,
      headless
        ? {
            targetKind: "headless",
            targetId: run.targetId || DEFAULT_HEADLESS_POOL_ID,
            entryId,
          }
        : { targetKind: "device", targetId: run.targetId, entryId },
    );
    submitted = res.item;
  } else {
    const res = await api.startRun({
      ...(headless
        ? {
            targetKind: "headless" as const,
            targetId: run.targetId || DEFAULT_HEADLESS_POOL_ID,
          }
        : { targetKind: "device" as const, targetId: run.targetId }),
      steps: steps.map((s) => ({ activityId: s.activityId, label: s.label })),
      label: run.label,
    });
    submitted = res.item;
  }

  return { ...submitted, headless };
}
