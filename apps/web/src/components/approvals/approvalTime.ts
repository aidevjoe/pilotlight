import type { TranslateFn } from "../../lib/i18n/index.js";

function toMillis(value: number | string): number {
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

export function formatRelativeCreated(
  createdAt: number | string,
  nowMs: number,
  t: TranslateFn,
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - toMillis(createdAt)) / 1000));
  if (diffSec < 60) return t("approvals.justNow");
  if (diffSec < 3600) return t("approvals.minutesAgo", { count: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t("approvals.hoursAgo", { count: Math.floor(diffSec / 3600) });
  return t("approvals.daysAgo", { count: Math.floor(diffSec / 86400) });
}

export function formatRemainingExpires(
  expiresAt: number | string,
  nowMs: number,
  t: TranslateFn,
): { text: string; urgent: boolean; expired: boolean } {
  const diffMs = toMillis(expiresAt) - nowMs;
  if (diffMs <= 0) {
    return { text: t("approvals.expiredLabel"), urgent: true, expired: true };
  }
  if (diffMs < 60_000) {
    return { text: t("approvals.expiresInSoon"), urgent: true, expired: false };
  }
  if (diffMs < 3_600_000) {
    const mins = Math.ceil(diffMs / 60_000);
    return {
      text: t("approvals.expiresInMinutes", { count: mins }),
      urgent: mins <= 5,
      expired: false,
    };
  }
  if (diffMs < 86_400_000) {
    return {
      text: t("approvals.expiresInHours", { count: Math.floor(diffMs / 3_600_000) }),
      urgent: false,
      expired: false,
    };
  }
  return {
    text: t("approvals.expiresInDays", { count: Math.floor(diffMs / 86_400_000) }),
    urgent: false,
    expired: false,
  };
}
