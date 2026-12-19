/**
 * 统一的脚本运行结论提取与多步骤汇总工具（Single Source of Truth）。
 *
 * 契约：
 * - 人类一句话结论优先取 `outcome.summary`，缺省时回退 `outcome.reason`；
 * - 避免 `script-entries`、`run-manager`、`run-notifications` 各自解析导致四端文案分裂。
 */

export function extractScriptSummary(output: unknown): string | undefined {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return undefined;
  }
  const rec = output as Record<string, unknown>;
  if (typeof rec.summary === "string" && rec.summary.trim()) {
    return rec.summary.trim();
  }
  if (typeof rec.reason === "string" && rec.reason.trim()) {
    return rec.reason.trim();
  }
  return undefined;
}

export function aggregateStepSummaries(
  steps: ReadonlyArray<{ label: string; summary?: string }>,
): string | undefined {
  const withSummary = steps
    .map((s) => ({
      label: s.label.trim(),
      summary: typeof s.summary === "string" ? s.summary.trim() : "",
    }))
    .filter((s) => s.summary.length > 0);

  if (withSummary.length === 0) {
    return undefined;
  }
  if (steps.length === 1 && withSummary.length === 1) {
    return withSummary[0]?.summary;
  }
  return withSummary.map((s) => (s.label ? `${s.label}: ${s.summary}` : s.summary)).join(" · ");
}
