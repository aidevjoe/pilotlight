import { DEFAULT_SCRCPY_POLICY, type ScrcpyPolicyConfig } from "@pilot/contracts";

export interface PolicyTaskTime {
  source: "queue" | "patrol";
  id: string;
  atMs: number;
  label?: string;
}

export interface ScrcpyPolicySnapshot {
  deviceId: string;
  mode: ScrcpyPolicyConfig["mode"];
  wantConnect: boolean;
  reason: string;
  holds: Array<{ key: string; reason: string; expiresAt?: number }>;
  nextTask?: PolicyTaskTime;
  releaseAt: number;
  decidedAt: number;
}

export interface ScrcpyPolicyProviders {
  deviceId: string;
  supported?: () => boolean;
  config?: ScrcpyPolicyConfig;
  getScheduledTimes?: () => PolicyTaskTime[];
  hasActiveLease?: () => boolean;
  getViewerCount?: () => number;
  onConnect?: () => Promise<void> | void;
  onDisconnect?: () => Promise<void> | void;
  onChange?: (snapshot: ScrcpyPolicySnapshot) => void;
  nowFn?: () => number;
}

const STALE_TASK_GRACE_MS = 120_000;

export class ScrcpyPolicyController {
  readonly deviceId: string;
  private config: ScrcpyPolicyConfig;
  private readonly supported: () => boolean;
  private readonly getScheduledTimes: () => PolicyTaskTime[];
  private readonly hasActiveLease: () => boolean;
  private readonly getViewerCount: () => number;
  private readonly onConnect?: () => Promise<void> | void;
  private readonly onDisconnect?: () => Promise<void> | void;
  private readonly onChange?: (snapshot: ScrcpyPolicySnapshot) => void;
  private readonly nowFn: () => number;

  private manualHoldUntil = 0;
  private releaseAt = 0;
  // 显式区分 disconnected / connecting / connected，并用 connectEpoch 防止旧异步建连失败误覆盖新连接状态
  private connState: "disconnected" | "connecting" | "connected" = "disconnected";
  private connectEpoch = 0;
  private timer?: NodeJS.Timeout;
  private snapshot: ScrcpyPolicySnapshot;

  private get isActiveOrConnecting(): boolean {
    return this.connState !== "disconnected";
  }

  constructor(providers: ScrcpyPolicyProviders) {
    this.deviceId = providers.deviceId;
    this.config = { ...DEFAULT_SCRCPY_POLICY, ...providers.config };
    this.supported = providers.supported ?? (() => true);
    this.getScheduledTimes = providers.getScheduledTimes ?? (() => []);
    this.hasActiveLease = providers.hasActiveLease ?? (() => false);
    this.getViewerCount = providers.getViewerCount ?? (() => 0);
    this.onConnect = providers.onConnect;
    this.onDisconnect = providers.onDisconnect;
    this.onChange = providers.onChange;
    this.nowFn = providers.nowFn ?? Date.now;
    this.snapshot = {
      deviceId: this.deviceId,
      mode: this.config.mode,
      wantConnect: false,
      reason: "init",
      holds: [],
      releaseAt: 0,
      decidedAt: this.nowFn(),
    };
  }

  getSnapshot(): ScrcpyPolicySnapshot {
    return this.snapshot;
  }

  updateConfig(patch: Partial<ScrcpyPolicyConfig>): ScrcpyPolicySnapshot {
    const prevInterval = this.config.policyIntervalSeconds;
    this.config = { ...this.config, ...patch };
    if (this.timer && this.config.policyIntervalSeconds !== prevInterval) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.start();
    }
    return this.evaluate();
  }

  acquireManualHold(ttlSeconds = this.config.manualHoldTtlSeconds): ScrcpyPolicySnapshot {
    const ttlMs = Math.max(1_000, ttlSeconds * 1000);
    this.manualHoldUntil = this.nowFn() + ttlMs;
    return this.evaluate();
  }

  releaseManualHold(): ScrcpyPolicySnapshot {
    this.manualHoldUntil = 0;
    return this.evaluate();
  }

  /** 底层流由外部路径（如 WS 直连或文本输入）建立时同步 connected 状态，确保空闲释放策略接管。 */
  notifyConnected(): void {
    this.connState = "connected";
    this.releaseAt = 0;
  }

  /** 底层流意外崩溃时同步重置 connected 状态，避免策略层误判仍在线而不再触发重连。 */
  notifyDisconnected(): void {
    this.connectEpoch += 1;
    this.connState = "disconnected";
    this.releaseAt = 0;
  }

  evaluate(nowMs = this.nowFn()): ScrcpyPolicySnapshot {
    if (!this.supported()) {
      return this.applyDecision(
        false,
        "Scrcpy casting is only supported on Android devices",
        [],
        undefined,
        nowMs,
      );
    }
    if (this.config.mode === "off") {
      this.manualHoldUntil = 0;
      return this.applyDecision(false, "Casting policy is disabled (off)", [], undefined, nowMs);
    }
    if (this.config.mode === "resident") {
      return this.applyDecision(
        true,
        "Resident casting mode (resident)",
        [{ key: "resident", reason: "Resident mode" }],
        undefined,
        nowMs,
      );
    }

    const holds: ScrcpyPolicySnapshot["holds"] = [];
    if (this.getViewerCount() > 0) {
      holds.push({ key: "ws-viewer", reason: "Console is viewing live stream" });
    }
    if (this.config.deviceLeaseCountsAsHold && this.hasActiveLease()) {
      holds.push({ key: "device-lease", reason: "Device is executing a task" });
    }
    if (this.manualHoldUntil > nowMs) {
      holds.push({
        key: "manual",
        reason: "Manual keep-alive active",
        expiresAt: this.manualHoldUntil,
      });
    } else {
      this.manualHoldUntil = 0;
    }

    const leadMs = Math.max(0, this.config.preconnectLeadSeconds * 1000);
    const upcoming = this.getScheduledTimes()
      .filter((t) => t.atMs >= nowMs - STALE_TASK_GRACE_MS)
      .sort((a, b) => a.atMs - b.atMs);
    const nextTask = upcoming[0];

    if (nextTask && nextTask.atMs - nowMs <= leadMs) {
      holds.push({
        key: `${nextTask.source}:${nextTask.id}`,
        reason: `Upcoming scheduled task "${nextTask.label || nextTask.id}"`,
      });
    }

    if (holds.length > 0) {
      this.releaseAt = 0;
      return this.applyDecision(true, holds[0]?.reason ?? "Active hold", holds, nextTask, nowMs);
    }

    // 空闲延时释放：防止任务间隙短暂空窗频繁断开重连
    const releaseDelayMs = Math.max(0, this.config.idleReleaseDelaySeconds * 1000);
    if (this.isActiveOrConnecting) {
      if (this.releaseAt === 0) {
        this.releaseAt = nowMs + releaseDelayMs;
      }
      if (nowMs < this.releaseAt) {
        return this.applyDecision(
          true,
          `Idle, releasing in ${Math.ceil((this.releaseAt - nowMs) / 1000)}s`,
          [],
          nextTask,
          nowMs,
        );
      }
    }

    this.releaseAt = 0;
    return this.applyDecision(
      false,
      "No active viewers or tasks; connection released",
      [],
      nextTask,
      nowMs,
    );
  }

  private applyDecision(
    wantConnect: boolean,
    reason: string,
    holds: ScrcpyPolicySnapshot["holds"],
    nextTask: PolicyTaskTime | undefined,
    nowMs: number,
  ): ScrcpyPolicySnapshot {
    const prevHoldKeys = this.snapshot.holds.map((h) => h.key).join(",");
    const nextHoldKeys = holds.map((h) => h.key).join(",");
    const prevChanged =
      this.snapshot.mode !== this.config.mode ||
      this.snapshot.wantConnect !== wantConnect ||
      this.snapshot.reason !== reason ||
      prevHoldKeys !== nextHoldKeys;

    if (wantConnect && this.connState === "disconnected") {
      const epoch = ++this.connectEpoch;
      this.connState = "connecting";
      void Promise.resolve(this.onConnect?.())
        .then(() => {
          if (this.connectEpoch === epoch && this.connState === "connecting") {
            this.connState = "connected";
          }
        })
        .catch(() => {
          // 仅当该建连仍属当前代数时才回退状态，防止旧失败覆盖新一轮已成功的连接
          if (this.connectEpoch === epoch) {
            this.connState = "disconnected";
            this.releaseAt = 0;
          }
        });
    } else if (!wantConnect && this.isActiveOrConnecting) {
      this.connectEpoch += 1;
      this.connState = "disconnected";
      void Promise.resolve(this.onDisconnect?.()).catch(() => {});
    }

    this.snapshot = {
      deviceId: this.deviceId,
      mode: this.config.mode,
      wantConnect,
      reason,
      holds,
      nextTask,
      releaseAt: this.releaseAt,
      decidedAt: nowMs,
    };

    if (prevChanged) {
      this.onChange?.(this.snapshot);
    }
    return this.snapshot;
  }

  start(): void {
    if (this.timer) {
      return;
    }
    const intervalMs = Math.max(200, this.config.policyIntervalSeconds * 1000);
    this.timer = setInterval(() => {
      this.evaluate();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.manualHoldUntil = 0;
    this.releaseAt = 0;
    this.connectEpoch += 1;
    if (this.isActiveOrConnecting) {
      this.connState = "disconnected";
      void Promise.resolve(this.onDisconnect?.()).catch(() => {});
    }
  }
}
