import type { ExecutionTargetRef, TargetKind } from "@pilot/contracts";
import { type NotificationService, QueueScheduler } from "@pilot/core";
import type {
  AdminAuthRepository,
  AuditRepository,
  ConfigRepository,
  RunRepository,
  ScheduleRepository,
} from "@pilot/storage";
import type { ApprovalManager } from "./approval-manager.js";
import type { RunArtifactStore } from "./artifact-store.js";
import type { RunManager } from "./run-manager.js";
import type { TargetRuntimeRegistry } from "./runtime/registry.js";

const SCHEDULE_TICK_MS = 15_000;
const PATROL_TICK_MS = 20_000;
const DIGEST_TICK_MS = 30_000;
/** 运行历史清理节奏：每小时一次，避免长跑部署把 run_events 撑爆磁盘。 */
const HISTORY_PRUNE_TICK_MS = 60 * 60 * 1000;
const DEFAULT_MAX_RUNS_KEPT = 300;
const DEFAULT_AUDIT_KEEP_DAYS = 90;
const DEFAULT_AUDIT_MAX_ENTRIES = 10_000;

export interface SchedulerDaemonOptions {
  scheduleRepo: ScheduleRepository;
  runRepo: RunRepository;
  artifactStore?: RunArtifactStore;
  configRepo: ConfigRepository;
  adminAuthRepo?: AdminAuthRepository;
  auditRepo?: AuditRepository;
  notificationService?: NotificationService;
  approvalManager?: ApprovalManager;
  runManager: RunManager;
  runtimeRegistry?: TargetRuntimeRegistry;
  /** 保留的 run 条数上限（含 run_events 级联删除），默认 300。 */
  maxRunsKept?: number;
  /** 历史清理间隔（毫秒），测试可调小。 */
  historyPruneIntervalMs?: number;
  /** 通知汇总轮询间隔（毫秒），默认 30s。 */
  digestIntervalMs?: number;
}

function plannerKey(target: ExecutionTargetRef): string {
  return `${target.kind}\0${target.id}`;
}

/**
 * 完全目标无关的后台调度守护：
 * 遍历 `TargetRuntimeRegistry` 中已注册的运行时（headless 模式下仅含 HeadlessTargetRuntime，
 * full 模式下含 HeadlessTargetRuntime + DeviceTargetRuntime），统一驱动定时调度与冷却巡检。
 */
export class SchedulerDaemon {
  private readonly opts: SchedulerDaemonOptions;
  private readonly registry: TargetRuntimeRegistry;
  private readonly planners = new Map<string, QueueScheduler>();
  private scheduleTimer?: NodeJS.Timeout;
  private patrolTimer?: NodeJS.Timeout;
  private digestTimer?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private tickingSchedule = false;
  private tickingPatrol = false;
  private tickingDigest = false;

  constructor(opts: SchedulerDaemonOptions) {
    this.opts = opts;
    this.registry = opts.runtimeRegistry ?? opts.runManager.runtimeRegistry;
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

    if (this.opts.notificationService || this.opts.approvalManager) {
      const digestIntervalMs = Math.max(
        1_000,
        Math.floor(this.opts.digestIntervalMs ?? DIGEST_TICK_MS),
      );
      this.digestTimer = setInterval(() => {
        void this.tickDigest().catch((error) => {
          console.error(
            `[notify-digest] Tick failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }, digestIntervalMs);
      this.digestTimer.unref();
    }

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

  async tickDigest(nowMs = Date.now()): Promise<{ quietFlushed: number; dailySent: boolean }> {
    if ((!this.opts.notificationService && !this.opts.approvalManager) || this.tickingDigest) {
      return { quietFlushed: 0, dailySent: false };
    }
    this.tickingDigest = true;
    try {
      this.opts.approvalManager?.tick(nowMs);
      if (!this.opts.notificationService) {
        return { quietFlushed: 0, dailySent: false };
      }
      return await this.opts.notificationService.tickDigest(nowMs);
    } finally {
      this.tickingDigest = false;
    }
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
    if (this.digestTimer) {
      clearInterval(this.digestTimer);
      this.digestTimer = undefined;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = undefined;
    }
    this.planners.clear();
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
    const pruned = this.opts.runRepo.pruneHistory({ keepDays, maxRuns: maxKeep });
    if (pruned.deletedRunIds.length > 0) {
      this.opts.artifactStore?.deleteRunArtifacts(pruned.deletedRunIds);
    }
    this.opts.artifactStore?.cleanupOrphans();
    const deletedRuns = pruned.deletedRuns;
    this.opts.auditRepo?.prune({
      keepDays: retention?.auditKeepDays ?? DEFAULT_AUDIT_KEEP_DAYS,
      maxEntries: retention?.auditMaxEntries ?? DEFAULT_AUDIT_MAX_ENTRIES,
    });
    return deletedRuns;
  }

  private getPlanner(target: ExecutionTargetRef, allTargetIds: string[]): QueueScheduler {
    const key = plannerKey(target);
    let planner = this.planners.get(key);
    if (planner) {
      planner.updateTargetIds(allTargetIds);
      return planner;
    }
    const runtime = this.registry.require(target.kind);
    planner = new QueueScheduler({
      target,
      targetIds: allTargetIds,
      scheduleRepo: this.opts.scheduleRepo,
      onTrigger: async (trigger) => {
        const allowQueue = trigger.schedule.overlap === "queue";
        if (!allowQueue && runtime.isBlockedForDrain(target.id)) {
          return "busy";
        }
        if (!(await runtime.ensureReadyForBackgroundTask(target.id, Date.now()))) {
          return "skipped";
        }
        try {
          const steps = trigger.schedule.steps.map((activityId) => ({ activityId }));
          const accountEnv =
            target.kind === "headless"
              ? this.opts.runManager.resolveStepsAccountEnv(steps)
              : undefined;
          if (accountEnv) {
            await this.opts.runManager.startFanOutQueueRun({
              targetKind: target.kind,
              targetId: target.id,
              steps,
              label: trigger.schedule.label || trigger.schedule.id,
              envName: accountEnv,
              accountRun: trigger.schedule.accountRun,
              allowedTaskKinds:
                trigger.schedule.taskKinds.length > 0 ? trigger.schedule.taskKinds : undefined,
              taskTimeoutSeconds: trigger.schedule.taskTimeoutSeconds,
              retryLimit: trigger.schedule.retryLimit,
              retryDelaySeconds: trigger.schedule.retryDelaySeconds,
              recovery: trigger.schedule.recovery,
            });
          } else {
            await this.opts.runManager.startQueueRun({
              targetKind: target.kind,
              targetId: target.id,
              steps,
              label: trigger.schedule.label || trigger.schedule.id,
              allowedTaskKinds:
                trigger.schedule.taskKinds.length > 0 ? trigger.schedule.taskKinds : undefined,
              taskTimeoutSeconds: trigger.schedule.taskTimeoutSeconds,
              retryLimit: trigger.schedule.retryLimit,
              retryDelaySeconds: trigger.schedule.retryDelaySeconds,
              busyPolicy: allowQueue ? "queue" : "reject",
              recovery: trigger.schedule.recovery,
            });
          }
          return "fired";
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (
            msg.toLowerCase().includes("concurrency limit") ||
            msg.toLowerCase().includes("is busy")
          ) {
            return "busy";
          }
          console.error(
            `[scheduler] Failed to start schedule ${trigger.schedule.id} on ${target.kind}:${target.id}: ${msg}`,
          );
          return "skipped";
        }
      },
    });
    this.planners.set(key, planner);
    return planner;
  }

  async tickSchedules(nowMs = Date.now()): Promise<number> {
    if (this.tickingSchedule) {
      return 0;
    }
    this.tickingSchedule = true;
    let triggered = 0;

    try {
      const schedules = this.opts.scheduleRepo.listSchedules({ enabledOnly: true });
      if (schedules.length === 0) {
        return 0;
      }

      const activeKinds = new Set<TargetKind>(schedules.map((s) => s.targetKind));
      for (const runtime of this.registry.list()) {
        if (!activeKinds.has(runtime.kind)) {
          continue;
        }
        const targets = runtime.listSchedulableTargets();
        const allTargetIds = targets.map((t) => t.id);
        const activeKeys = new Set(targets.map((t) => plannerKey(t)));
        const kindPrefix = `${runtime.kind}\0`;
        for (const key of this.planners.keys()) {
          if (key.startsWith(kindPrefix) && !activeKeys.has(key)) {
            this.planners.delete(key);
          }
        }
        for (const target of targets) {
          try {
            const planner = this.getPlanner(target, allTargetIds);
            const res = await planner.poll(nowMs);
            triggered += res.length;
          } catch (error) {
            console.error(
              `[scheduler] Poll failed for ${target.kind}:${target.id}: ${error instanceof Error ? error.message : String(error)}`,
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

      for (const runtime of this.registry.list()) {
        for (const target of runtime.listSchedulableTargets()) {
          try {
            if (runtime.isBlockedForDrain(target.id)) {
              continue;
            }
            const dueIds = this.opts.runManager.listDuePatrolTargets(target, nowMs);
            if (dueIds.length === 0) {
              continue;
            }
            if (!(await runtime.ensureReadyForBackgroundTask(target.id, nowMs))) {
              continue;
            }
            await this.opts.runManager.startPatrolRun({
              targetKind: target.kind,
              targetId: target.id,
              activityIds: dueIds,
              busyPolicy: "reject",
            });
            triggered += 1;
          } catch (error) {
            console.error(
              `[patrol-daemon] Patrol poll failed for ${target.kind}:${target.id}: ${error instanceof Error ? error.message : String(error)}`,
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
