import type { ClaimState, PatrolEntryState, TargetKind } from "@pilot/contracts";
import type {
  ScriptManifest,
  ScriptParamsSchema,
  ScriptPlatform,
  ScriptTaskKindOption,
} from "@pilot/script-sdk";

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
  accountEnv?: string;
  allowedEnv?: string[];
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
    accountEnv: entry.accountEnv ?? manifest?.accountEnv,
    allowedEnv: entry.allowedEnv,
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
    (typeof rec.reason === "string" && rec.reason.trim()) ||
    (typeof rec.summary === "string" && rec.summary.trim()) ||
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
    metadata: {
      source: "script",
      claimed: input.outcome.claimed,
      summary: input.outcome.summary,
    },
  };
}
