/**
 * 统一的脚本与任务执行目标模型：
 * - `device`: 物理设备（Android / iOS）
 * - `headless`: 无设备沙箱执行池（默认池 `headless:default`，支持未来扩展多池/分组）
 */
export type TargetKind = "device" | "headless";

/** 默认的无设备执行池目标标识。 */
export const DEFAULT_HEADLESS_POOL_ID = "headless:default";

export interface ExecutionTargetRef {
  readonly kind: TargetKind;
  readonly id: string;
}

export function headlessTarget(poolId = DEFAULT_HEADLESS_POOL_ID): ExecutionTargetRef {
  return { kind: "headless", id: poolId };
}

export function deviceTarget(deviceId: string): ExecutionTargetRef {
  return { kind: "device", id: deviceId };
}

export function isHeadlessTargetId(targetId: string | undefined): boolean {
  return Boolean(
    targetId && (targetId === DEFAULT_HEADLESS_POOL_ID || targetId.startsWith("headless:")),
  );
}

export function normalizeTargetId(kind: TargetKind, targetId?: string): string {
  if (kind === "headless") {
    const clean = targetId?.trim();
    return clean && isHeadlessTargetId(clean) ? clean : DEFAULT_HEADLESS_POOL_ID;
  }
  return targetId?.trim() ?? "";
}

export type DeviceSlotStatus = "idle" | "busy" | "offline";
