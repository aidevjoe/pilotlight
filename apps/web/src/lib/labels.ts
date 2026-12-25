import { isHeadlessTargetId } from "@pilot/contracts";
import { formatLocaleTime, translate } from "./i18n/index.js";

export type BadgeTone = "neutral" | "success" | "warn" | "danger" | "info" | "amber";

export function formatRunStatus(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case "queued":
      return { label: translate("labels.runStatus.queued"), tone: "info" };
    case "success":
      return { label: translate("labels.runStatus.success"), tone: "success" };
    case "running":
      return { label: translate("labels.runStatus.running"), tone: "amber" };
    case "stopped":
      return { label: translate("labels.runStatus.stopped"), tone: "warn" };
    case "failed":
      return { label: translate("labels.runStatus.failed"), tone: "danger" };
    default:
      return { label: status || translate("labels.runStatus.unknown"), tone: "neutral" };
  }
}

export function formatRunKind(kind: string): string {
  switch (kind) {
    case "queue":
      return translate("labels.runKind.queue");
    case "patrol":
      return translate("labels.runKind.patrol");
    case "script":
      return translate("labels.runKind.script");
    default:
      return kind || translate("labels.runKind.default");
  }
}

export function formatPatrolState(state: string): { label: string; tone: BadgeTone } {
  switch (state) {
    case "claimable":
      return { label: translate("labels.patrolState.claimable"), tone: "success" };
    case "running":
      return { label: translate("labels.patrolState.running"), tone: "amber" };
    case "waiting":
      return { label: translate("labels.patrolState.waiting"), tone: "neutral" };
    case "blocked":
      return { label: translate("labels.patrolState.blocked"), tone: "danger" };
    case "suspended":
      return { label: translate("labels.patrolState.suspended"), tone: "danger" };
    default:
      return { label: translate("labels.patrolState.default"), tone: "neutral" };
  }
}

export function formatTriggerMode(mode?: string): { label: string; tone: BadgeTone } {
  switch (mode) {
    case "cooldown":
      return { label: translate("labels.triggerMode.cooldown"), tone: "info" };
    case "mixed":
      return { label: translate("labels.triggerMode.mixed"), tone: "success" };
    default:
      return { label: translate("labels.triggerMode.standard"), tone: "neutral" };
  }
}

export function formatPlatform(platform: string): string {
  if (platform === "ios") return "iOS";
  if (platform === "android") return "Android";
  if (platform === "headless") return translate("schedules.headlessBadge");
  return platform || translate("labels.runStatus.unknown");
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return translate("labels.duration.sec", { sec });
  const totalMin = Math.floor(sec / 60);
  if (totalMin >= 60) {
    const hour = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    return remMin > 0
      ? translate("labels.duration.hourMin", { hour, min: remMin })
      : translate("labels.duration.hour", { hour });
  }
  const rem = sec % 60;
  return rem > 0
    ? translate("labels.duration.minSec", { min: totalMin, sec: rem })
    : translate("labels.duration.min", { min: totalMin });
}

export function formatTimeShort(ts?: number): string {
  if (!ts) return "—";
  return formatLocaleTime(ts);
}

export function isHeadlessTarget(item: { targetKind?: string; targetId?: string }): boolean {
  return item.targetKind === "headless" || !item.targetId || isHeadlessTargetId(item.targetId);
}

export function formatRunTarget(
  item: { targetKind?: string; targetId?: string },
  deviceNameMap: ReadonlyMap<string, string>,
  headlessLabel = translate("schedules.headlessBadge"),
): string {
  if (isHeadlessTarget(item)) return headlessLabel;
  const id = item.targetId ?? "";
  return deviceNameMap.get(id) ?? id;
}

export function formatActiveRunLabel(
  activeRun?: {
    label?: string | null;
    currentStepIndex?: number;
    steps?: Array<{ label?: string; status?: string }>;
  } | null,
  fallbackOwnerLabel?: string | null,
): string | null {
  const baseLabel = activeRun?.label?.trim() ?? "";
  const steps = activeRun?.steps;
  const currentStep =
    steps && steps.length > 0
      ? (steps.find((s) => s.status === "running") ??
        steps[Math.max(0, Math.min(steps.length - 1, activeRun?.currentStepIndex ?? 0))])
      : undefined;
  const stepLabel = currentStep?.label?.trim() ?? "";

  if (baseLabel && stepLabel) {
    if (
      stepLabel === baseLabel ||
      stepLabel.startsWith(`${baseLabel} · `) ||
      stepLabel.startsWith(`${baseLabel}·`)
    ) {
      return stepLabel;
    }
    return `${baseLabel} · ${stepLabel}`;
  }

  const resolved = baseLabel || stepLabel || (fallbackOwnerLabel?.trim() ?? "");
  return resolved || null;
}

export function formatDeliveryStatus(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case "sent":
      return { label: translate("notify.delivery.sent"), tone: "success" };
    case "failed":
      return { label: translate("notify.delivery.failed"), tone: "danger" };
    case "deduped":
      return { label: translate("notify.delivery.deduped"), tone: "neutral" };
    case "suppressed":
      return { label: translate("notify.delivery.suppressed"), tone: "neutral" };
    case "queued":
      return { label: translate("notify.delivery.queued"), tone: "info" };
    case "skipped":
      return { label: translate("notify.delivery.skipped"), tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}
