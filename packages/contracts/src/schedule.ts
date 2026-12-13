import type { ExecutionTargetRef, TargetKind } from "./target.js";

export type JitterMode = "off" | "window" | "offset";
export type JitterGranularity = "second" | "minute";
export type OverlapPolicy = "skip" | "queue";
export type TriggerStatus = "fired" | "skipped" | "busy" | "error";
export type FinalRunStatus = "success" | "failed" | "skipped" | "error" | "queued";
export type ScheduleType = "window" | "interval" | "cron";

export interface TimeWindowRange {
  start: string;
  end: string;
}

export interface JitterConfig {
  enabled: boolean;
  mode: JitterMode;
  windowStart: string;
  windowEnd: string;
  /** 可选：按时间段随机模式下的多个时间段（如 [{ start: "09:00", end: "09:30" }, { start: "21:00", end: "21:30" }]）。 */
  windows?: TimeWindowRange[];
  offsetMin: number;
  offsetMax: number;
  granularity: JitterGranularity;
  deviceStagger: boolean;
  staggerSeconds: number;
}

export interface ScheduleRecoveryConfig {
  /** 启用无设备脚本返回 blocked 时的真机自动恢复联动。 */
  enabled: boolean;
  /** 负责刷新凭证/解封的真机脚本步骤（如 `script:acme.refresh-cookie` 或 `script:acme.refresh-cookie:entry`）。 */
  recoveryStep: string;
  /** 执行恢复脚本的目标物理设备 ID（留空时自动挑选第一台已启用的物理设备）。 */
  deviceId?: string;
  /** 恢复脚本成功后是否自动重试当前 headless 步骤（默认 true）。 */
  retryAfterRecovery?: boolean;
  /** 单次运行最多触发恢复的次数（默认 1，上限 3）。 */
  maxAttempts?: number;
}

export interface ScheduleAccountRunConfig {
  /** 同时执行的账号并发数（1 = 串行，默认 1，上限 8）。 */
  concurrency?: number;
  /** 账号间错峰延迟秒数（0 = 无延迟，默认 0，上限 300）。 */
  staggerSeconds?: number;
  /** 跳过已标记为 `expired` 或 `invalid` 的异常账号（默认 true）。 */
  skipAbnormal?: boolean;
  /** 可选：仅执行包含指定标签的账号子集（匹配任一标签即命中；为空表示全部启用账号）。 */
  accountTags?: string[];
}

export interface ScheduleDefinition {
  id: string;
  label: string;
  enabled: boolean;
  /** 可选：业务分组标签（如 ["签到", "监控"]），用于列表筛选与批量管理。 */
  tags?: string[];
  /** 触发模式：时间窗口（默认）、固定间隔或 Cron 表达式。 */
  scheduleType?: ScheduleType;
  /** 执行目标类型：物理设备或无设备 Headless 执行池。 */
  targetKind: TargetKind;
  /** 绑定的目标 ID 列表（空数组表示该 targetKind 下所有可用目标）。 */
  targetIds: string[];
  /** 主触发时间（HH:MM）；多时间点模式下同步保存为 times[0]，按时间段随机模式下同步保存为 windowStart。 */
  time: string;
  /** 可选：每日多个触发时间点（HH:MM 数组，如 ["09:00", "21:00"]）。 */
  times?: string[];
  /** 可选：按周重复（0=周日 .. 6=周六）；为空表示每天。 */
  daysOfWeek?: number[];
  /** 可选：按月重复（1..31）；为空表示不限日期。 */
  daysOfMonth?: number[];
  /** 固定间隔模式下的间隔分钟数（1..10080）。 */
  intervalMinutes?: number;
  /** 固定间隔模式下的可选生效时段（如 08:00 - 23:00）。 */
  intervalWindow?: TimeWindowRange;
  /** Cron 模式下的 5 位或 6 位表达式（支持 @hourly/@daily/@weekly/@monthly 宏）。 */
  cronExpr?: string;
  jitter: JitterConfig;
  overlap: OverlapPolicy;
  catchup: boolean;
  catchupWindowSeconds: number;
  taskTimeoutSeconds: number;
  retryLimit: number;
  retryDelaySeconds: number;
  steps: string[];
  taskKinds: string[];
  /** 可选：无设备（Headless）任务遇到 blocked 时的真机恢复联动配置。 */
  recovery?: ScheduleRecoveryConfig;
  /** 可选：多账号脚本的并发、错峰与异常账号跳过微调参数（脚本在 manifest.json 声明 accountEnv 时自动生效）。 */
  accountRun?: ScheduleAccountRunConfig;
}

export interface ScheduleHistoryRecord {
  dayKey: string;
  plannedAt: number;
  firedAt?: number;
  finishedAt?: number;
  triggerStatus: TriggerStatus;
  finalStatus?: FinalRunStatus;
  runId?: string;
  message?: string;
}

export interface ScheduleState {
  scheduleId: string;
  targetKind: TargetKind;
  targetId: string;
  lastDayKey?: string;
  nextFireAt?: number;
  lastFiredAt?: number;
  history: ScheduleHistoryRecord[];
}

export interface ScheduleTrigger {
  schedule: ScheduleDefinition;
  target: ExecutionTargetRef;
  plannedAt: number;
  catchup: boolean;
}
