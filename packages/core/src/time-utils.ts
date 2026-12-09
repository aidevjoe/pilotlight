import { createSeededRng } from "./random.js";

export const DAY_MS = 86_400_000;
export const DEFAULT_QUIET_HOURS: readonly [number, number] = [1, 7];

export function dayKey(tsMs = Date.now()): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function inQuietHours(
  nowMs = Date.now(),
  quietHours: readonly [number, number] = DEFAULT_QUIET_HOURS,
): boolean {
  const [start, end] = quietHours;
  const hour = new Date(nowMs).getHours();
  if (start <= end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

function atLocalHourMinute(tsMs: number, hour: number, minute: number): number {
  const d = new Date(tsMs);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

export function nextWindow(options: {
  nowMs: number;
  start: readonly [number, number];
  end: readonly [number, number];
  key: string;
  deviceId?: string;
  graceSec?: number;
}): number {
  const { nowMs, start, end, key, deviceId, graceSec = 90 } = options;
  const day = dayKey(nowMs);
  const seed = deviceId ? `${deviceId}|${key}|${day}` : `${key}|${day}`;
  const rng = createSeededRng(seed);

  let startTs = atLocalHourMinute(nowMs, start[0], start[1]);
  let endTs = atLocalHourMinute(nowMs, end[0], end[1]);
  if (endTs <= startTs) {
    endTs += DAY_MS;
  }

  if (nowMs > endTs) {
    startTs += DAY_MS;
    endTs += DAY_MS;
  } else if (nowMs >= startTs) {
    const waitMs = (5 + rng() * Math.max(1, graceSec - 5)) * 1000;
    return Math.min(endTs, nowMs + waitMs);
  }

  const picked = startTs + rng() * (endTs - startTs);
  return Math.max(picked, nowMs + 1000);
}
