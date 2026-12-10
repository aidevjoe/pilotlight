import { createSeededRng } from "./random.js";

export type QueueOrderMode = "fixed" | "sequential" | "random" | "seeded";

export interface OrderPlan<T> {
  mode: "sequential" | "random";
  steps: readonly T[];
  note: string;
  seed?: string | number;
}

export function normalizeOrderMode(value: unknown): "sequential" | "random" {
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "random" || lower === "seeded") {
      return "random";
    }
  }
  return "sequential";
}

export function normalizeOrderSeed(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return undefined;
}

function stepLabel(step: unknown): string {
  if (step && typeof step === "object") {
    const rec = step as { label?: unknown; activityId?: unknown };
    if (typeof rec.label === "string" && rec.label) {
      return rec.label;
    }
    if (typeof rec.activityId === "string" && rec.activityId) {
      return rec.activityId;
    }
  }
  return String(step);
}

/**
 * 活动队列执行顺序规划：支持顺序或 Fisher-Yates 洗牌（可指定 seed 复现）。
 */
export function planQueueOrder<T>(
  steps: readonly T[],
  options?: { mode?: unknown; seed?: unknown },
): OrderPlan<T> {
  const ordered = [...steps];
  const mode = normalizeOrderMode(options?.mode);
  const seed = normalizeOrderSeed(options?.seed);

  if (mode !== "random") {
    return { mode: "sequential", steps: ordered, note: "", seed };
  }
  if (ordered.length <= 1) {
    return {
      mode: "sequential",
      steps: ordered,
      note: `Random order: queue has only ${ordered.length} item(s), running in order`,
      seed,
    };
  }

  const rng = seed !== undefined ? createSeededRng(seed) : Math.random;
  for (let i = ordered.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = ordered[i];
    const swap = ordered[j];
    if (tmp !== undefined && swap !== undefined) {
      ordered[i] = swap;
      ordered[j] = tmp;
    }
  }

  const summary = ordered.map(stepLabel).join(" → ");
  const suffix = seed !== undefined ? ` | seed ${seed}` : "";
  return {
    mode: "random",
    steps: ordered,
    note: `Random order: ${summary}${suffix}`,
    seed,
  };
}
