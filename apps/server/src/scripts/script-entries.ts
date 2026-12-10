import type { ClaimState, PatrolEntryState } from "@pilot/contracts";
import type {
  ScriptManifest,
  ScriptParamsSchema,
  ScriptPlatform,
  ScriptTaskKindOption,
} from "@pilot/script-sdk";
import type { KvRepository } from "@pilot/storage";

export const SCRIPT_ENTRY_KV_NAMESPACE = "script-entries";
export const SCRIPT_TARGET_DEVICES_KV_NAMESPACE = "script_target_devices";

export function getScriptTargetDevices(
  kvRepo: KvRepository | undefined,
  scriptId: string,
): string[] {
  if (!kvRepo) {
    return [];
  }
  const raw = kvRepo.get<unknown>(SCRIPT_TARGET_DEVICES_KV_NAMESPACE, scriptId);
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function setScriptTargetDevices(
  kvRepo: KvRepository,
  scriptId: string,
  deviceIds: readonly string[],
): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of deviceIds) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  if (clean.length === 0) {
    kvRepo.delete(SCRIPT_TARGET_DEVICES_KV_NAMESPACE, scriptId);
    return [];
  }
  kvRepo.set(SCRIPT_TARGET_DEVICES_KV_NAMESPACE, scriptId, clean);
  return clean;
}

/** 设备被删除时，从所有脚本的「后台自动巡检设备」绑定列表中清理该设备 ID。 */
export function removeDeviceFromAllScriptTargets(
  kvRepo: KvRepository | undefined,
  deviceId: string,
): number {
  if (!kvRepo || !deviceId) {
    return 0;
  }
  const all = kvRepo.listByNamespace(SCRIPT_TARGET_DEVICES_KV_NAMESPACE);
  let updated = 0;
  for (const [scriptId, raw] of Object.entries(all)) {
    if (!Array.isArray(raw)) continue;
    const filtered = raw.filter(
      (item): item is string => typeof item === "string" && item !== deviceId,
    );
    if (filtered.length !== raw.length) {
      setScriptTargetDevices(kvRepo, scriptId, filtered);
      updated += 1;
    }
  }
  return updated;
}

export interface ScriptEntryWithState {
  id: string;
  name: string;
  exportName?: string;
  description?: string;
  triggerMode?: "manual" | "queue" | "cooldown" | "hybrid";
  platforms?: ScriptPlatform[];
  taskKinds?: ScriptTaskKindOption[];
  params?: ScriptParamsSchema;
  defaultEnabled?: boolean;
  defaultInQueue?: boolean;
  enabled: boolean;
}

export function getScriptEntryEnabledMap(
  kvRepo: KvRepository | undefined,
  scriptId: string,
): Record<string, boolean> {
  if (!kvRepo) {
    return {};
  }
  const raw = kvRepo.get<Record<string, boolean>>(SCRIPT_ENTRY_KV_NAMESPACE, scriptId);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return raw;
}

export function setScriptEntryEnabled(
  kvRepo: KvRepository,
  scriptId: string,
  entryId: string,
  enabled: boolean,
): Record<string, boolean> {
  const next = {
    ...getScriptEntryEnabledMap(kvRepo, scriptId),
    [entryId]: enabled,
  };
  kvRepo.set(SCRIPT_ENTRY_KV_NAMESPACE, scriptId, next);
  return next;
}

export function mergeScriptEntriesState(
  manifest: Partial<ScriptManifest> | undefined,
  overrides: Record<string, boolean>,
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
    defaultEnabled: entry.defaultEnabled,
    defaultInQueue: entry.defaultInQueue,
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
  deviceId: string;
  activityId: string;
  outcome: ExtractedCooldownOutcome;
  previous?: PatrolEntryState;
  nowMs?: number;
}): PatrolEntryState {
  const nowMs = input.nowMs ?? Date.now();
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  const prevStreak = input.previous?.failStreak ?? 0;
  return {
    deviceId: input.deviceId,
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
