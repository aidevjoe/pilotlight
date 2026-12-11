import { HEADLESS_TARGET_ID } from "@pilot/contracts";
import { QueueScheduler } from "@pilot/core";
import type {
  AdminAuthRepository,
  ConfigRepository,
  DeviceRepository,
  LeaseRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
} from "@pilot/storage";
import type { RunManager } from "./run-manager.js";

const SCHEDULE_TICK_MS = 15_000;
const PATROL_TICK_MS = 20_000;
/** 运行历史清理节奏：每小时一次，避免长跑部署把 run_events 撑爆磁盘。 */
const HISTORY_PRUNE_TICK_MS = 60 * 60 * 1000;
const DEFAULT_MAX_RUNS_KEPT = 300;

export interface SchedulerDeviceConnectionState {
  status: "unknown" | "online" | "error";
  lastError?: string;
  updatedAt: number;
  consecutiveFailures?: number;
  nextRetryAt?: number;
}

export interface SchedulerDaemonOptions {
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseRepository;
  scheduleRepo: ScheduleRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  configRepo: ConfigRepository;
  adminAuthRepo?: AdminAuthRepository;
  runManager: RunManager;
  mode?: "full" | "headless";
  getDeviceConnectionState?: (deviceId: string) => SchedulerDeviceConnectionState | undefined;
  probeDeviceReachable?: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  /** 保留的 run 条数上限（含 run_events 级联删除），默认 300。 */
  maxRunsKept?: number;
  /** 历史清理间隔（毫秒），测试可调小。 */
  historyPruneIntervalMs?: number;
}

/**
 * 控制面后台调度守护：
 * 1. 按设备（以及独立的 Headless 执行池）维护 QueueScheduler 实例，周期轮询并按时间窗/固定间隔/Cron 策略触发任务；
 * 2. 当全局巡检总开关开启且设备空闲时，周期检查到期的常驻巡检入口并触发。
 */
export class SchedulerDaemon {
  private readonly opts: SchedulerDaemonOptions;
  private readonly devicePlanners = new Map<string, QueueScheduler>();
  private headlessPlanner?: QueueScheduler;
  private scheduleTimer?: NodeJS.Timeout;
  private patrolTimer?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private tickingSchedule = false;
  private tickingPatrol = false;

  constructor(opts: SchedulerDaemonOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.scheduleTimer || this.patrolTimer) {
      return;
    }
    this.scheduleTimer = setInterval(() => {
      void this.tickSchedules().catch((error) => {
        console.error(
          `[scheduler] Poll failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, SCHEDULE_TICK_MS);
    this.scheduleTimer.unref();

    this.patrolTimer = setInterval(() => {
      void this.tickPatrols().catch((error) => {
        console.error(
          `[patrol-daemon] Poll failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, PATROL_TICK_MS);
    this.patrolTimer.unref();

    const pruneIntervalMs = Math.max(
      1_000,
      Math.floor(this.opts.historyPruneIntervalMs ?? HISTORY_PRUNE_TICK_MS),
    );
    this.pruneTimer = setInterval(() => {
      try {
        const removed = this.pruneHistory();
        if (removed > 0) {
          console.log(`[history-prune] Pruned ${removed} expired run record(s)`);
        }
        this.opts.adminAuthRepo?.pruneExpiredSessions();
      } catch (error) {
        console.error(
          `[history-prune] Failed to prune run history: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, pruneIntervalMs);
    this.pruneTimer.unref();
  }

  stop(): void {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = undefined;
    }
    if (this.patrolTimer) {
      clearInterval(this.patrolTimer);
      this.patrolTimer = undefined;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = undefined;
    }
    this.devicePlanners.clear();
    this.headlessPlanner = undefined;
  }

  /**
   * 按配置中的 `retention` 策略（保留天数 + 最大条数）清理过期运行历史与关联日志。
   * 仅清理已结束记录，不会影响运行中或排队中的任务。
   */
  pruneHistory(): number {
    const retention = this.opts.configRepo.getConfig().retention;
    if (retention && !retention.enabled) {
      return 0;
    }
    const maxKeep = Math.max(
      1,
      Math.floor(this.opts.maxRunsKept ?? retention?.maxRuns ?? DEFAULT_MAX_RUNS_KEPT) ||
        DEFAULT_MAX_RUNS_KEPT,
    );
    const keepDays =
      this.opts.maxRunsKept !== undefined
        ? undefined
        : retention?.keepDays && Number.isFinite(retention.keepDays)
          ? retention.keepDays
          : undefined;
    return this.opts.runRepo.pruneHistory({ keepDays, maxRuns: maxKeep }).deletedRuns;
  }

  /**
   * 离线/异常设备的后台调度守门：
   * - 处于退避窗口内：直接跳过，避免每 20s 反复创建任务导致卡片闪烁与历史刷屏；
   * - 退避到期：先做轻量静默探活，仅确认恢复在线后才真正发起任务。
   */
  private async ensureDeviceReadyForBackgroundTask(
    deviceId: string,
    nowMs: number,
  ): Promise<boolean> {
    const conn = this.opts.getDeviceConnectionState?.(deviceId);
    if (!conn || conn.status !== "error") {
      return true;
    }
    if (conn.nextRetryAt && nowMs < conn.nextRetryAt) {
      return false;
    }
    if (!this.opts.probeDeviceReachable) {
      return true;
    }
    const probe = await this.opts.probeDeviceReachable(deviceId).catch(() => ({ ok: false }));
    return probe.ok;
  }

  private getHeadlessPlanner(): QueueScheduler {
    if (this.headlessPlanner) {
      return this.headlessPlanner;
    }
    this.headlessPlanner = new QueueScheduler({
      deviceId: HEADLESS_TARGET_ID,
      deviceIds: [HEADLESS_TARGET_ID],
      scheduleRepo: this.opts.scheduleRepo,
      onTrigger: async (trigger) => {
        try {
          const steps = trigger.window.steps.map((activityId) => ({ activityId }));
          await this.opts.runManager.startQueueRun({
            targetType: "headless",
            steps,
            label: trigger.window.label || trigger.window.id,
            allowedTaskKinds:
              trigger.window.taskKinds.length > 0 ? trigger.window.taskKinds : undefined,
            taskTimeoutSeconds: trigger.window.taskTimeoutSeconds,
            retryLimit: trigger.window.retryLimit,
            retryDelaySeconds: trigger.window.retryDelaySeconds,
            busyPolicy: trigger.window.overlap === "queue" ? "queue" : "reject",
            recovery: trigger.window.recovery,
          });
          return "fired";
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.toLowerCase().includes("concurrency limit")) {
            return "busy";
          }
          console.error(`[scheduler] Failed to start headless window ${trigger.window.id}: ${msg}`);
          return "skipped";
        }
      },
    });
    return this.headlessPlanner;
  }

  private getPlanner(deviceId: string, allDeviceIds: string[]): QueueScheduler {
    let planner = this.devicePlanners.get(deviceId);
    if (planner) {
      planner.updateDeviceIds(allDeviceIds);
      return planner;
    }
    planner = new QueueScheduler({
      deviceId,
      deviceIds: allDeviceIds,
      scheduleRepo: this.opts.scheduleRepo,
      onTrigger: async (trigger) => {
        const allowQueue = trigger.window.overlap === "queue";
        if (!allowQueue && this.opts.leaseRepo.getOwner(deviceId)) {
          return "busy";
        }
        if (!(await this.ensureDeviceReadyForBackgroundTask(deviceId, Date.now()))) {
          return "skipped";
        }
        try {
          const steps = trigger.window.steps.map((activityId) => ({ activityId }));
          await this.opts.runManager.startQueueRun({
            deviceId,
            steps,
            label: trigger.window.label || trigger.window.id,
            allowedTaskKinds:
              trigger.window.taskKinds.length > 0 ? trigger.window.taskKinds : undefined,
            taskTimeoutSeconds: trigger.window.taskTimeoutSeconds,
            retryLimit: trigger.window.retryLimit,
            retryDelaySeconds: trigger.window.retryDelaySeconds,
            busyPolicy: allowQueue ? "queue" : "reject",
          });
          return "fired";
        } catch (error) {
          console.error(
            `[scheduler] Failed to start window ${trigger.window.id} on ${deviceId}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return "skipped";
        }
      },
    });
    this.devicePlanners.set(deviceId, planner);
    return planner;
  }

  async tickSchedules(nowMs = Date.now()): Promise<number> {
    if (this.tickingSchedule) {
      return 0;
    }
    this.tickingSchedule = true;
    let triggered = 0;

    try {
      const windows = this.opts.scheduleRepo.listWindows({ enabledOnly: true });
      if (windows.length === 0) {
        return 0;
      }

      if (windows.some((w) => w.targetType === "headless")) {
        try {
          const headlessRes = await this.getHeadlessPlanner().poll(nowMs);
          triggered += headlessRes.length;
        } catch (error) {
          console.error(
            `[scheduler] Poll failed for headless pool: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (
        this.opts.mode !== "headless" &&
        windows.some((w) => (w.targetType ?? "device") === "device")
      ) {
        const devices = this.opts.deviceRepo.list().filter((d) => d.enabled);
        const allDeviceIds = devices.map((d) => d.deviceId);

        for (const dev of devices) {
          try {
            const planner = this.getPlanner(dev.deviceId, allDeviceIds);
            const res = await planner.poll(nowMs);
            triggered += res.length;
          } catch (error) {
            console.error(
              `[scheduler] Poll failed for device ${dev.deviceId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    } finally {
      this.tickingSchedule = false;
    }

    return triggered;
  }

  async tickPatrols(nowMs = Date.now()): Promise<number> {
    if (this.tickingPatrol) {
      return 0;
    }
    this.tickingPatrol = true;
    let triggered = 0;

    try {
      const cfg = this.opts.configRepo.getConfig();
      if (!cfg.patrol.enabled) {
        return 0;
      }

      if (typeof this.opts.runManager.listDuePatrolTargetsForHeadless === "function") {
        try {
          const dueHeadlessIds = this.opts.runManager.listDuePatrolTargetsForHeadless(nowMs);
          if (dueHeadlessIds.length > 0) {
            await this.opts.runManager.startPatrolRun({
              targetType: "headless",
              activityIds: dueHeadlessIds,
              busyPolicy: "reject",
            });
            triggered += 1;
          }
        } catch (error) {
          console.error(
            `[patrol-daemon] Patrol poll failed for headless pool: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (this.opts.mode !== "headless") {
        const devices = this.opts.deviceRepo.list().filter((d) => d.enabled);
        for (const dev of devices) {
          try {
            if (this.opts.leaseRepo.getOwner(dev.deviceId)) {
              continue;
            }
            const dueIds = this.opts.runManager.listDuePatrolTargetsForDevice(dev.deviceId, nowMs);
            if (dueIds.length === 0) {
              continue;
            }
            if (!(await this.ensureDeviceReadyForBackgroundTask(dev.deviceId, nowMs))) {
              continue;
            }
            await this.opts.runManager.startPatrolRun({
              deviceId: dev.deviceId,
              activityIds: dueIds,
              busyPolicy: "reject",
            });
            triggered += 1;
          } catch (error) {
            console.error(
              `[patrol-daemon] Patrol poll failed for device ${dev.deviceId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    } finally {
      this.tickingPatrol = false;
    }

    return triggered;
  }
}
