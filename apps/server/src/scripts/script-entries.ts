import type {
  ClaimState,
  PatrolConfig,
  PatrolEntryState,
  PatrolSuspendReason,
  TargetKind,
} from "@pilot/contracts";
import type {
  ScriptManifest,
  ScriptParamsSchema,
  ScriptPlatform,
  ScriptTaskKindOption,
} from "@pilot/script-sdk";
import { extractScriptSummary } from "../execution/run-result.js";

export interface ScriptEntryWithState {
  id: string;
  name: string;
  exportName?: string;
  description?: string;
  triggerMode?: "standard" | "cooldown";
  platforms?: ScriptPlatform[];
  taskKinds?: ScriptTaskKindOption[];
  params?: ScriptParamsSchema;
  savedParams?: Record<string, unknown>;
  defaultEnabled?: boolean;
  defaultInQueue?: boolean;
  envAllowlist?: string[];
  enabled: boolean;
}

export function mergeScriptEntriesState(
  manifest: Partial<ScriptManifest> | undefined,
  overrides: Record<string, boolean>,
  savedParamsMap?: Record<string, Record<string, unknown>>,
): ScriptEntryWithState[] {
  const list = Array.isArray(manifest?.entries) ? manifest.entries : [];
  return list.map((entry) => ({
    id: entry.id,
    name: entry.name,
    exportName: entry.exportName,
    description: entry.description,
    triggerMode: entry.triggerMode,
    platforms: entry.platforms ?? manifest?.platforms,
    taskKinds: entry.taskKinds ?? manifest?.taskKinds,
    params: entry.params,
    savedParams: savedParamsMap?.[entry.id],
    defaultEnabled: entry.defaultEnabled,
    defaultInQueue: entry.defaultInQueue,
    envAllowlist: entry.envAllowlist,
    enabled:
      overrides[entry.id] !== undefined
        ? Boolean(overrides[entry.id])
        : (entry.defaultEnabled ?? true),
  }));
}

export function parseScriptTargetId(id: string): { scriptId: string; entryId?: string } | null {
  if (!id.startsWith("script:")) {
    return null;
  }
  const rest = id.slice("script:".length);
  if (!rest) {
    return null;
  }
  const sepIdx = rest.indexOf(":");
  if (sepIdx < 0) {
    return { scriptId: rest };
  }
  const scriptId = rest.slice(0, sepIdx).trim();
  const entryId = rest.slice(sepIdx + 1).trim();
  if (!scriptId) {
    return null;
  }
  return { scriptId, entryId: entryId || undefined };
}

export function formatScriptTargetId(scriptId: string, entryId?: string): string {
  return entryId ? `script:${scriptId}:${entryId}` : `script:${scriptId}`;
}

/**
 * 计算脚本当前激活清单中属于 `cooldown` 触发模式的活动 ID 集合。
 */
export function collectCooldownActivityIds(
  scriptId: string,
  manifest: Partial<ScriptManifest> | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!manifest) {
    return ids;
  }
  if (Array.isArray(manifest.entries) && manifest.entries.length > 0) {
    for (const entry of manifest.entries) {
      const mode = entry.triggerMode ?? manifest.triggerMode;
      if (mode === "cooldown") {
        ids.add(formatScriptTargetId(scriptId, entry.id));
      }
    }
  } else if (manifest.triggerMode === "cooldown") {
    ids.add(formatScriptTargetId(scriptId));
  }
  return ids;
}

export interface ExtractedCooldownOutcome {
  claimed: boolean;
  state: ClaimState;
  reason: string;
  nextRunAt?: number;
  summary?: string;
}

export function extractCooldownOutcome(
  output: unknown,
  nowMs = Date.now(),
): ExtractedCooldownOutcome | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return null;
  }
  const rec = output as Record<string, unknown>;
  const rawStatus = typeof rec.status === "string" ? rec.status : undefined;
  const hasNextRunAt = typeof rec.nextRunAt === "number" && Number.isFinite(rec.nextRunAt);
  const hasNextAfter =
    typeof rec.nextRunAfterSec === "number" && Number.isFinite(rec.nextRunAfterSec);

  if (
    !hasNextRunAt &&
    !hasNextAfter &&
    rawStatus !== "waiting" &&
    rawStatus !== "claimed" &&
    rawStatus !== "blocked"
  ) {
    return null;
  }

  let nextRunAt: number | undefined;
  if (hasNextRunAt) {
    nextRunAt = rec.nextRunAt as number;
  } else if (hasNextAfter) {
    nextRunAt = nowMs + Math.max(0, rec.nextRunAfterSec as number) * 1000;
  }

  let state: ClaimState = "unknown";
  if (rawStatus === "blocked") {
    state = "blocked";
  } else if (rawStatus === "waiting" || nextRunAt !== undefined) {
    state = "waiting";
  }

  const reason =
    extractScriptSummary(rec) ||
    (rawStatus === "claimed"
      ? "Completed round; entering cooldown"
      : rawStatus === "blocked"
        ? "Script execution blocked"
        : "Script requested delayed retry");

  const claimed =
    rawStatus === "claimed" ||
    Boolean(
      rec.data &&
        typeof rec.data === "object" &&
        (rec.data as Record<string, unknown>).claimed === true,
    );

  return {
    claimed,
    state,
    reason,
    nextRunAt,
    summary: typeof rec.summary === "string" ? rec.summary : undefined,
  };
}

export function isPatrolStateDue(existing: PatrolEntryState | undefined, nowMs: number): boolean {
  if (existing?.state === "suspended") {
    return false;
  }
  return (existing?.nextRunAt ?? 0) <= nowMs;
}

export function computePatrolFailureBackoffMs(
  failStreak: number,
  patrolConfig?: Partial<PatrolConfig>,
): number {
  const baseSec = Math.max(10, Math.floor(patrolConfig?.failureBackoffBaseSec ?? 120));
  const maxSec = Math.max(baseSec, Math.floor(patrolConfig?.failureBackoffMaxSec ?? 3600));
  const exponent = Math.max(0, Math.min(20, Math.floor(failStreak) - 1));
  const delaySec = Math.min(maxSec, baseSec * 2 ** exponent);
  return delaySec * 1000;
}

export function buildScriptPatrolEntry(input: {
  targetKind: TargetKind;
  targetId: string;
  activityId: string;
  outcome: ExtractedCooldownOutcome;
  previous?: PatrolEntryState;
  nowMs?: number;
}): PatrolEntryState {
  const nowMs = input.nowMs ?? Date.now();
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  const prevStreak = input.previous?.failStreak ?? 0;
  return {
    targetKind: input.targetKind,
    targetId: input.targetId,
    activityId: input.activityId,
    state: input.outcome.state,
    reason: input.outcome.reason,
    nextRunAt: input.outcome.nextRunAt,
    lastRunAt: nowMs,
    failStreak: input.outcome.state === "blocked" ? prevStreak + 1 : 0,
    dayKey,
    suspendedReason: undefined,
    blockedEnvIds: undefined,
    metadata: {
      source: "script",
      claimed: input.outcome.claimed,
      summary: input.outcome.summary,
    },
  };
}

/**
 * 构建巡检失败或受阻（`blocked` / 抛异常 / 凭据过期）时的退避或熔断状态：
 * - 若本次运行标记了环境变量过期/无效，直接进入 `suspended`（`env_expired`），等待凭据恢复后自动解冻；
 * - 若连续失败次数达到 `maxConsecutiveFailures`（>0），进入 `suspended`（`circuit_open`）熔断暂停；
 * - 否则优先尊重脚本返回的未来 `explicitNextRunAt`，未提供或已过期时按指数退避计算 `nextRunAt`。
 */
export function buildScriptPatrolFailureEntry(input: {
  targetKind: TargetKind;
  targetId: string;
  activityId: string;
  reason: string;
  previous?: PatrolEntryState;
  patrolConfig?: Partial<PatrolConfig>;
  unhealthyEnvIds?: readonly string[];
  explicitNextRunAt?: number;
  summary?: string;
  nowMs?: number;
}): { entry: PatrolEntryState; newlySuspended: boolean } {
  const nowMs = input.nowMs ?? Date.now();
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  const failStreak = (input.previous?.failStreak ?? 0) + 1;
  const maxFailures = Math.max(0, Math.floor(input.patrolConfig?.maxConsecutiveFailures ?? 3));
  const uniqueEnvIds = Array.from(
    new Set((input.unhealthyEnvIds ?? []).map((id) => id.trim()).filter(Boolean)),
  );

  let state: ClaimState = "blocked";
  let nextRunAt: number | undefined;
  let suspendedReason: PatrolSuspendReason | undefined;
  let blockedEnvIds: string[] | undefined;

  if (uniqueEnvIds.length > 0) {
    state = "suspended";
    suspendedReason = "env_expired";
    blockedEnvIds = uniqueEnvIds;
    nextRunAt = undefined;
  } else if (maxFailures > 0 && failStreak >= maxFailures) {
    state = "suspended";
    suspendedReason = "circuit_open";
    nextRunAt = undefined;
  } else if (
    typeof input.explicitNextRunAt === "number" &&
    Number.isFinite(input.explicitNextRunAt) &&
    input.explicitNextRunAt > nowMs
  ) {
    nextRunAt = input.explicitNextRunAt;
  } else {
    nextRunAt = nowMs + computePatrolFailureBackoffMs(failStreak, input.patrolConfig);
  }

  const entry: PatrolEntryState = {
    targetKind: input.targetKind,
    targetId: input.targetId,
    activityId: input.activityId,
    state,
    reason: input.reason.trim() || "Script execution failed",
    nextRunAt,
    lastRunAt: nowMs,
    failStreak,
    dayKey,
    ...(suspendedReason ? { suspendedReason } : {}),
    ...(blockedEnvIds ? { blockedEnvIds } : {}),
    metadata: {
      source: "script",
      claimed: false,
      ...(input.summary ? { summary: input.summary } : {}),
    },
  };
  const newlySuspended = state === "suspended" && input.previous?.state !== "suspended";
  return { entry, newlySuspended };
}
