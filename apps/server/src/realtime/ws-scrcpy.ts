import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  type AudioPacket,
  type DeviceMessage,
  encodeReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_DELTA,
  REPLAY_CLIP_FRAME_KEY,
  type ReplayClipFrame,
  type ReplayClipMeta,
  type ScrcpyChannelDiagnostics,
  type ScrcpyPolicyConfig,
  type ScrcpyScreenSummary,
  type VideoPacket,
} from "@pilot/contracts";
import {
  type AndroidPowerState,
  ScrcpyClient,
  type ScrcpyClientCallbacks,
} from "@pilot/device-gateway";
import { type WebSocket, WebSocketServer } from "ws";

export const FRAME_TYPE_CONFIG = 0;
export const FRAME_TYPE_KEY = 1;
export const FRAME_TYPE_DELTA = 2;
export const FRAME_TYPE_AUDIO_CONFIG = 3;
export const FRAME_TYPE_AUDIO_DATA = 4;
export const WS_CLOSE_POLICY_DISABLED = 4003;
export const WS_CLOSE_VIRTUAL_DISPLAY_UNSUPPORTED = 4004;

const CTRL_BIN_TOUCH = 0x01;
const CTRL_BIN_SCROLL = 0x02;
const CODEC_H265 = 0x68323635;

const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_SUBSCRIBERS_PER_DEVICE = 16;
const MAX_TOTAL_SUBSCRIBERS = 64;
// 按码率动态约束背压阈值（~400ms 缓冲），避免低码率下积压数秒旧帧，超过 2MB 硬上限直接断开假死客户端
const MIN_SUBSCRIBER_BUFFERED_BYTES = 64 * 1024;
const MAX_SUBSCRIBER_BUFFERED_BYTES = 256 * 1024;
const HARD_MAX_SUBSCRIBER_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_GOP_CACHE_BYTES = 1_536 * 1024;
const MAX_GOP_CACHE_FRAMES = 120;
// 失败现场环形回放缓冲：按完整 GOP 保留最近 10 秒，上限 4 MB / 600 帧，仅驻留内存、通道停止即释放
const REPLAY_RING_MAX_DURATION_MS = 10_000;
const REPLAY_RING_MAX_BYTES = 4 * 1024 * 1024;
const REPLAY_RING_MAX_FRAMES = 600;
// 仅在短 GOP（帧数与年龄均可控）时直接重放，避免新订阅者瞬时灌入上百帧冲爆浏览器解码队列
const MAX_GOP_REPLAY_FRAMES = 15;
const MAX_GOP_REPLAY_AGE_MS = 800;
const NEW_VIEWER_RESET_COOLDOWN_MS = 1_000;
const PING_INTERVAL_MS = 25_000;
const FRAME_STALL_MS = 10_000;
const RESET_VIDEO_COOLDOWN_MS = 8_000;
const FALLBACK_RESET_VIDEO_COOLDOWN_MS = 400;
const FALLBACK_RESET_BURST_LIMIT = 3;
const BACKPRESSURE_RESET_COOLDOWN_MS = 3_000;
const UNLOCK_RETRY_COOLDOWN_MS = 60_000;
const UNPLUGGED_MIN_SCREEN_TIMEOUT_MS = 300_000;
const UNPLUGGED_TARGET_SCREEN_TIMEOUT_MS = 1_800_000;
const RECOVERY_BURST_WINDOW_MS = 60_000;
const RECOVERY_BURST_LIMIT = 3;
const RECOVERY_BURST_COOLDOWN_MS = 60_000;
const AUTO_RECONNECT_DELAYS_MS = [1_500, 3_000, 6_000, 10_000] as const;

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.writable) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
}

export type ScrcpyScreenStateSummary = ScrcpyScreenSummary;
export type { ScrcpyChannelDiagnostics };

export type ScrcpyUpgradeGuardResult =
  { allowed: true } | { allowed: false; status: number; reason: string };

export interface ScrcpyGuardOptions {
  getScrcpyConfig?: (deviceId?: string) => ScrcpyPolicyConfig;
  canAcceptUpgrade?: (deviceId: string) => ScrcpyUpgradeGuardResult;
  readPowerState?: (deviceId: string) => Promise<AndroidPowerState | null>;
  wakeupDevice?: (deviceId: string) => Promise<void>;
  unlockKeyguard?: (deviceId: string) => Promise<{ wasLocked: boolean; unlocked: boolean }>;
  setScreenOffTimeout?: (deviceId: string, timeoutMs: number) => Promise<boolean>;
  rotateDevice?: (
    deviceId: string,
  ) => Promise<{ ok: boolean; applied: boolean; lockedByApp?: boolean } | boolean>;
  /**
   * 启动前或连接类错误时的设备地址自愈钩子（返回 true 表示已恢复到可用地址，可立即重试）。
   */
  prepareDeviceConnection?: (deviceId: string) => Promise<boolean>;
  /** 仅当已明确确认设备/ROM 不支持虚拟副屏时返回 true（fail-open，避免误杀）。 */
  isVirtualDisplayKnownUnsupported?: (deviceId: string) => boolean;
  /** 虚拟副屏建连后实测 dumpsys display 标志，返回 true/false/null（fail-open）。 */
  verifyVirtualDisplaySupport?: (deviceId: string) => Promise<boolean | null>;
  /** 实测得出明确支持/不支持结论后回写设备能力缓存。 */
  onVirtualDisplaySupportResolved?: (deviceId: string, supported: boolean) => void;
  onStreamReady?: (deviceId: string) => void;
  onStreamError?: (deviceId: string, message: string) => void;
}

export interface StreamableScrcpyClient {
  readonly deviceId: string;
  readonly running: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  injectTouch(action: number, pointerId: bigint, x: number, y: number): Promise<void>;
  injectScroll(x: number, y: number, hscroll: number, vscroll: number): Promise<void>;
  injectKeycode(
    action: number,
    keycode: number,
    options?: { repeat?: number; metastate?: number },
  ): Promise<void>;
  pressBack(): Promise<void>;
  pressHome(): Promise<void>;
  pressAppSwitch?(): Promise<void>;
  pressVolumeUp?(): Promise<void>;
  pressVolumeDown?(): Promise<void>;
  expandNotifications?(): Promise<void>;
  collapsePanels?(): Promise<void>;
  rotateDevice?(): Promise<void>;
  pressWakeup(): Promise<void>;
  swipeUp?(): Promise<void>;
  setDisplayPower(on: boolean): Promise<void>;
  resetVideo(): Promise<void>;
  setClipboard(text: string, options?: { paste?: boolean }): Promise<bigint>;
  getClipboard(): Promise<void>;
}

export type ScrcpyClientFactory = (
  deviceId: string,
  callbacks: ScrcpyClientCallbacks,
  overrides?: { videoCodec?: "h264" | "h265" },
) => StreamableScrcpyClient;

interface SubscriberState {
  ws: WebSocket;
  alive: boolean;
  needKeyFrame: boolean;
  supportsHevc: boolean;
  audioEnabled: boolean;
}

interface ReplayRingGop {
  codec: "h264" | "h265";
  width: number;
  height: number;
  configPayload: Uint8Array;
  startTsMs: number;
  endTsMs: number;
  totalBytes: number;
  truncated: boolean;
  frames: Array<{ frameType: 1 | 2; tsMs: number; payload: Uint8Array }>;
}

export class DeviceStreamChannel {
  private client?: StreamableScrcpyClient;
  private startPromise?: Promise<void>;
  private restartChain: Promise<void> = Promise.resolve();
  private lifecycleGen = 0;
  private lastConfigFrame?: Uint8Array;
  private lastConfigPayload?: Uint8Array;
  private lastAudioConfigFrame?: Uint8Array;
  private audioAvailable = false;
  private audioCodec: "opus" | null = null;
  private lastGopFrames: Buffer[] = [];
  private gopCacheBytes = 0;
  private gopCacheValid = false;
  private gopStartAt = 0;
  private replayGops: ReplayRingGop[] = [];
  private replayRingBytes = 0;
  private replayRingFrames = 0;
  private width = 0;
  private height = 0;
  private videoCodec: "h264" | "h265" = "h264";
  private hevcFallbackToH264 = false;
  private firstFrameHandled = false;
  private restarting = false;
  private lastFrameAt = 0;
  private lastStallResetAt = 0;
  private lastClientResetAt = 0;
  private fallbackResetTimestamps: number[] = [];
  private lastNewViewerResetAt = 0;
  private lastBackpressureResetAt = 0;
  private readonly pendingImeSequences = new Set<bigint>();
  private lastPowerCheckAt = 0;
  private manualOnUntil = 0;
  private unlockBlockedUntil = 0;
  private lastScreenOn: boolean | null = null;
  private savedScreenOffTimeoutMs: number | null = null;
  private timeoutAdjustAttempted = false;
  private recoveryTimestamps: number[] = [];
  private guardTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private backpressureDrops = 0;
  private evictedSlowClients = 0;
  private guardTicking = false;
  private screenSummary: ScrcpyScreenStateSummary;
  private readonly subscribers = new Set<SubscriberState>();

  constructor(
    readonly deviceId: string,
    private readonly clientFactory: ScrcpyClientFactory,
    private readonly onViewerCountChange?: (deviceId: string, count: number) => void,
    private readonly onFirstFrame?: (
      deviceId: string,
      client: StreamableScrcpyClient,
    ) => Promise<void> | void,
    private readonly guardOptions: ScrcpyGuardOptions = {},
  ) {
    const cfg = this.guardOptions.getScrcpyConfig?.();
    this.screenSummary = {
      screenOn: null,
      awake: null,
      locked: null,
      known: false,
      guardEnabled: cfg?.screenGuard ?? true,
      manualOnUntil: 0,
      note: "",
      recoveries: 0,
    };
  }

  get viewerCount(): number {
    return this.subscribers.size;
  }

  get isRunning(): boolean {
    return Boolean(this.client?.running);
  }

  /** 仅当无订阅者、未运行、未在建连/重启/自动重连中时才允许从 Hub 清理，防止误删在途通道形成幽灵流。 */
  get isIdle(): boolean {
    return (
      this.subscribers.size === 0 &&
      !this.isRunning &&
      !this.startPromise &&
      !this.reconnectTimer &&
      !this.restarting
    );
  }

  /** 当前 scrcpy 会话；输入兜底（剪贴板粘贴）复用它，避免重复建连。 */
  getClient(): StreamableScrcpyClient | undefined {
    return this.client;
  }

  getScreenSummary(): ScrcpyScreenStateSummary {
    const cfg = this.guardOptions.getScrcpyConfig?.();
    return {
      ...this.screenSummary,
      guardEnabled: cfg?.screenGuard ?? this.screenSummary.guardEnabled,
      manualOnUntil: this.manualOnUntil,
    };
  }

  /** 返回通道实时只读诊断指标（供健康接口与诊断抽屉展示）。 */
  getDiagnostics(): ScrcpyChannelDiagnostics {
    let wsBufferedBytes = 0;
    for (const sub of this.subscribers) {
      if (sub.ws.readyState === 1) {
        wsBufferedBytes += sub.ws.bufferedAmount;
      }
    }
    return {
      running: this.isRunning,
      viewerCount: this.subscribers.size,
      activeCodec: this.videoCodec,
      hevcFallbackToH264: this.hevcFallbackToH264,
      width: this.width,
      height: this.height,
      gopFrames: this.lastGopFrames.length,
      gopBytes: this.gopCacheBytes,
      backpressureDrops: this.backpressureDrops,
      evictedSlowClients: this.evictedSlowClients,
      wsBufferedBytes,
      reconnectAttempts: this.reconnectAttempts,
      lastFrameAt: this.lastFrameAt,
      screenSummary: this.getScreenSummary(),
    };
  }

  private broadcastScreenState(): void {
    this.broadcastText({
      type: "screen_state",
      ...this.getScreenSummary(),
    });
  }

  async setDisplayPower(on: boolean, customNote?: string): Promise<ScrcpyScreenStateSummary> {
    const client = this.client;
    if (!client?.running) {
      throw new Error(
        "Scrcpy session is not connected; open the live view or connect the device first",
      );
    }
    await client.setDisplayPower(on);
    const cfg = this.guardOptions.getScrcpyConfig?.();
    const now = Date.now();
    if (on) {
      const holdSec = cfg?.screenGuard !== false ? (cfg?.screenGuardHold ?? 30) : 0;
      this.manualOnUntil = holdSec > 0 ? now + holdSec * 1000 : 0;
      this.lastScreenOn = true;
      this.screenSummary = {
        ...this.screenSummary,
        screenOn: true,
        awake: true,
        known: true,
        manualOnUntil: this.manualOnUntil,
        guardEnabled: cfg?.screenGuard ?? true,
        note:
          customNote ??
          (holdSec > 0
            ? `Screen turned on (auto-off in ${Math.round(holdSec)}s)`
            : "Screen turned on"),
      };
    } else {
      this.manualOnUntil = 0;
      this.lastScreenOn = false;
      this.screenSummary = {
        ...this.screenSummary,
        screenOn: false,
        awake: true,
        locked: false,
        known: true,
        manualOnUntil: 0,
        guardEnabled: cfg?.screenGuard ?? true,
        note: customNote ?? "Physical screen turned off (background stream active)",
      };
    }
    this.broadcastScreenState();
    return this.getScreenSummary();
  }

  private startGuardLoop(): void {
    if (this.guardTimer) {
      return;
    }
    this.guardTimer = setInterval(() => {
      void this.runGuardTick();
    }, 1_000);
    this.guardTimer.unref();
  }

  private stopGuardLoop(): void {
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = undefined;
    }
  }

  private async runGuardTick(): Promise<void> {
    if (this.guardTicking || !this.client?.running) {
      return;
    }
    this.guardTicking = true;
    try {
      const now = Date.now();
      const client = this.client;
      if (!client?.running) {
        return;
      }

      // 仅在首帧尚未送达时催促编码器关键帧；已出帧后的静止画面本身不产出新帧，避免每 10s 反复重置编解码器
      if (
        !this.firstFrameHandled &&
        this.lastFrameAt > 0 &&
        now - this.lastFrameAt >= FRAME_STALL_MS &&
        now - this.lastStallResetAt >= FRAME_STALL_MS
      ) {
        this.lastStallResetAt = now;
        await client.resetVideo().catch(() => {});
      }

      // 手动点亮到期：无论 ROM 是否报得出 Display Power，到点自动熄回物理屏
      if (this.manualOnUntil > 0 && now >= this.manualOnUntil) {
        this.manualOnUntil = 0;
        await this.setDisplayPower(
          false,
          "Screen-on timer elapsed; turned off automatically",
        ).catch(() => {});
        return;
      }

      const cfg = this.guardOptions.getScrcpyConfig?.(this.deviceId);
      if (cfg?.newDisplay) {
        return;
      }
      const baseIntervalMs = Math.max(1_000, (cfg?.screenGuardInterval ?? 5) * 1_000);
      // 投屏帧流持续顺畅且物理屏已知熄灭未锁屏时，降低 dumpsys 轮询频率以减少无线 ADB 抖动
      const streamHealthyAndOff =
        this.lastScreenOn === false &&
        this.screenSummary.locked === false &&
        this.lastFrameAt > 0 &&
        now - this.lastFrameAt < 5_000;
      const effectiveIntervalMs = streamHealthyAndOff
        ? Math.max(baseIntervalMs, 15_000)
        : baseIntervalMs;
      if (now - this.lastPowerCheckAt < effectiveIntervalMs) {
        return;
      }
      this.lastPowerCheckAt = now;

      if (cfg?.screenGuard === false || (this.manualOnUntil > 0 && now < this.manualOnUntil)) {
        return;
      }

      const powerState = await this.guardOptions.readPowerState?.(this.deviceId).catch(() => null);
      if (!powerState?.rawOk || !this.client?.running) {
        return;
      }

      // Android 的 stay_awake 仅在插电时生效；未插电且息屏超时过短（如 15s）会导致反复超时休眠与守护唤醒闪屏。
      // 投屏期间临时延长为 30 分钟，断开投屏时自动恢复原始值。
      if (
        !this.timeoutAdjustAttempted &&
        powerState.isPowered === false &&
        powerState.screenOffTimeoutMs !== null &&
        powerState.screenOffTimeoutMs > 0 &&
        powerState.screenOffTimeoutMs < UNPLUGGED_MIN_SCREEN_TIMEOUT_MS &&
        this.guardOptions.setScreenOffTimeout
      ) {
        this.timeoutAdjustAttempted = true;
        const ok = await this.guardOptions
          .setScreenOffTimeout(this.deviceId, UNPLUGGED_TARGET_SCREEN_TIMEOUT_MS)
          .catch(() => false);
        if (ok) {
          this.savedScreenOffTimeoutMs = powerState.screenOffTimeoutMs;
          this.screenSummary = {
            ...this.screenSummary,
            note: `Unplugged device had ${Math.round(powerState.screenOffTimeoutMs / 1000)}s sleep timeout; temporarily extended to 30m during cast`,
          };
          this.broadcastScreenState();
        }
      }

      if (powerState.isKeyguardShowing === true || !powerState.isAwake) {
        if (now < this.unlockBlockedUntil) {
          const leftSec = Math.max(1, Math.ceil((this.unlockBlockedUntil - now) / 1000));
          this.screenSummary = {
            ...this.screenSummary,
            awake: powerState.isAwake,
            locked: powerState.isKeyguardShowing,
            screenOn: powerState.screenOn,
            known: true,
            note: `Auto-unlock cooling down (retry in ${leftSec}s)`,
          };
          this.broadcastScreenState();
          return;
        }

        // 连续闪屏熔断：60s 内重复触发休眠唤醒 >= 3 次时暂停自动唤醒，避免无限黑屏↔亮屏循环
        this.recoveryTimestamps = this.recoveryTimestamps.filter(
          (ts) => now - ts < RECOVERY_BURST_WINDOW_MS,
        );
        if (this.recoveryTimestamps.length >= RECOVERY_BURST_LIMIT) {
          this.unlockBlockedUntil = now + RECOVERY_BURST_COOLDOWN_MS;
          this.recoveryTimestamps = [];
          this.screenSummary = {
            ...this.screenSummary,
            awake: powerState.isAwake,
            locked: powerState.isKeyguardShowing,
            screenOn: powerState.screenOn,
            known: true,
            note:
              powerState.isPowered === false
                ? "Device is unplugged and keeps sleeping; auto-wakeup paused for 60s — plug in charger or increase system sleep timeout"
                : "Repeated sleep/lock loop detected; auto-wakeup paused for 60s",
          };
          this.broadcastScreenState();
          return;
        }
        this.recoveryTimestamps.push(now);

        this.screenSummary.recoveries += 1;
        await client
          .pressWakeup()
          .catch(() => this.guardOptions.wakeupDevice?.(this.deviceId))
          .catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 500));
        const unlockRes = await this.guardOptions
          .unlockKeyguard?.(this.deviceId)
          .catch(() => undefined);
        if (unlockRes?.wasLocked && !unlockRes.unlocked) {
          this.unlockBlockedUntil = Date.now() + UNLOCK_RETRY_COOLDOWN_MS;
        } else {
          this.unlockBlockedUntil = 0;
        }
        await client.setDisplayPower(false).catch(() => {});
        this.lastScreenOn = false;
        this.screenSummary = {
          ...this.screenSummary,
          screenOn: false,
          awake: true,
          locked: Boolean(unlockRes?.wasLocked && !unlockRes.unlocked),
          known: true,
          note: "Lock screen/sleep detected; watchdog woke device and turned screen off",
        };
        this.broadcastScreenState();
        return;
      }

      if (powerState.screenOn === true && this.lastScreenOn === false) {
        this.screenSummary.recoveries += 1;
        await client.setDisplayPower(false).catch(() => {});
        this.lastScreenOn = false;
        this.screenSummary = {
          ...this.screenSummary,
          screenOn: false,
          awake: true,
          locked: false,
          known: true,
          note: "Physical screen turned on; watchdog turned it off again",
        };
        this.broadcastScreenState();
        return;
      }

      this.lastScreenOn = powerState.screenOn;

      const nextScreenOn = powerState.screenOn ?? this.screenSummary.screenOn;
      if (
        this.screenSummary.awake !== powerState.isAwake ||
        this.screenSummary.locked !== powerState.isKeyguardShowing ||
        this.screenSummary.screenOn !== nextScreenOn ||
        !this.screenSummary.known
      ) {
        this.screenSummary = {
          ...this.screenSummary,
          awake: powerState.isAwake,
          locked: powerState.isKeyguardShowing,
          screenOn: nextScreenOn,
          known: true,
        };
        this.broadcastScreenState();
      }
    } finally {
      this.guardTicking = false;
    }
  }

  private resolveEffectiveCodec(): "h264" | "h265" {
    const pref = this.guardOptions.getScrcpyConfig?.(this.deviceId).videoCodec ?? "auto";
    if (pref === "h264") {
      return "h264";
    }
    if (pref === "h265") {
      return "h265";
    }
    if (this.hevcFallbackToH264) {
      return "h264";
    }
    for (const sub of this.subscribers) {
      if (!sub.supportsHevc) {
        return "h264";
      }
    }
    return "h265";
  }

  addSubscriber(ws: WebSocket, options?: { supportsHevc?: boolean }): void {
    const scrcpyCfg = this.guardOptions.getScrcpyConfig?.(this.deviceId);
    if (scrcpyCfg?.mode === "off") {
      this.sendText(ws, {
        type: "stream_error",
        code: "policy_off",
        message: "Casting policy is disabled (off)",
      });
      try {
        ws.close(WS_CLOSE_POLICY_DISABLED, "Casting policy disabled");
      } catch {
        // socket may already be closed
      }
      return;
    }
    if (
      scrcpyCfg?.newDisplay &&
      this.guardOptions.isVirtualDisplayKnownUnsupported?.(this.deviceId)
    ) {
      this.sendText(ws, {
        type: "stream_error",
        code: "virtual_display_unsupported",
        message: "Virtual display is not supported on this device/ROM",
      });
      try {
        ws.close(WS_CLOSE_VIRTUAL_DISPLAY_UNSUPPORTED, "Virtual display unsupported");
      } catch {
        // socket may already be closed
      }
      return;
    }

    const sub: SubscriberState = {
      ws,
      alive: true,
      needKeyFrame: true,
      supportsHevc: options?.supportsHevc ?? false,
      audioEnabled: false,
    };
    this.subscribers.add(sub);
    this.onViewerCountChange?.(this.deviceId, this.subscribers.size);

    ws.on("pong", () => {
      sub.alive = true;
    });

    ws.on("message", (raw, isBinary) => {
      sub.alive = true;
      if (isBinary) {
        void this.handleBinaryControlMessage(sub, raw);
        return;
      }
      const text = typeof raw === "string" ? raw : Buffer.from(raw as Buffer).toString("utf8");
      void this.handleControlMessage(sub, text);
    });

    const removeSubscriber = () => {
      if (!this.subscribers.delete(sub)) {
        return;
      }
      this.onViewerCountChange?.(this.deviceId, this.subscribers.size);
    };

    ws.on("close", removeSubscriber);
    ws.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ECONNRESET" && code !== "EPIPE") {
        console.warn(`[scrcpy:${this.deviceId}] WebSocket subscriber error: ${err.message}`);
      }
      removeSubscriber();
      try {
        ws.terminate();
      } catch {
        // socket may already be destroyed
      }
    });

    const pref = this.guardOptions.getScrcpyConfig?.(this.deviceId).videoCodec ?? "auto";
    if (!this.client?.running) {
      this.videoCodec = this.resolveEffectiveCodec();
    }

    // 先告知当前已知尺寸、编码格式与连接状态，立即发送物理屏看护状态，并补发缓存 SPS/PPS config 帧
    this.sendText(sub.ws, {
      type: "hello",
      deviceId: this.deviceId,
      width: this.width,
      height: this.height,
      codec: this.videoCodec,
      running: this.isRunning,
      audioAvailable: this.audioAvailable,
      audioCodec: this.audioCodec ?? undefined,
    });
    this.sendText(sub.ws, {
      type: "screen_state",
      ...this.getScreenSummary(),
    });

    if (this.client?.running) {
      // 自动模式下若当前正在推 H.265，而新加入的浏览器不支持 HEVC，则无缝重启降级为 H.264
      if (pref === "auto" && this.videoCodec === "h265" && !sub.supportsHevc) {
        void this.restart().catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[scrcpy:${this.deviceId}] Failed to restart after H.264 fallback: ${msg}`);
        });
        return;
      }
      if (this.lastConfigFrame) {
        this.sendBinary(sub, this.lastConfigFrame);
      }
      // 仅在短 GOP（帧数与年龄均可控）时直接重放，否则催促新鲜 IDR，避免一次性灌入上百帧冲爆浏览器解码队列
      const gopAgeMs =
        this.gopStartAt > 0 ? Date.now() - this.gopStartAt : Number.POSITIVE_INFINITY;
      const canReplayGop =
        this.gopCacheValid &&
        this.lastGopFrames.length > 0 &&
        this.lastGopFrames.length <= MAX_GOP_REPLAY_FRAMES &&
        gopAgeMs <= MAX_GOP_REPLAY_AGE_MS;
      if (canReplayGop) {
        let ok = true;
        for (const frame of this.lastGopFrames) {
          if (!this.sendBinary(sub, frame)) {
            ok = false;
            break;
          }
        }
        sub.needKeyFrame = !ok;
      } else {
        sub.needKeyFrame = true;
        const now = Date.now();
        if (now - this.lastNewViewerResetAt >= NEW_VIEWER_RESET_COOLDOWN_MS) {
          this.lastNewViewerResetAt = now;
          void this.client.resetVideo().catch(() => {});
        }
      }
    } else {
      void this.ensureStarted().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message === "Scrcpy start superseded") {
          return;
        }
        console.error(`[scrcpy:${this.deviceId}] Startup failed: ${message}`);
        this.sendText(sub.ws, {
          type: "stream_error",
          code: "startup_failed",
          message,
        });
      });
    }
  }

  private clearGopCache(): void {
    this.lastGopFrames = [];
    this.gopCacheBytes = 0;
    this.gopCacheValid = false;
    this.gopStartAt = 0;
  }

  private clearReplayRing(): void {
    this.replayGops = [];
    this.replayRingBytes = 0;
    this.replayRingFrames = 0;
  }

  private trimReplayRing(nowMs: number): void {
    while (this.replayGops.length > 1) {
      const oldest = this.replayGops[0];
      if (!oldest) {
        break;
      }
      const expired = nowMs - oldest.endTsMs > REPLAY_RING_MAX_DURATION_MS;
      const overBytes = this.replayRingBytes > REPLAY_RING_MAX_BYTES;
      const overFrames = this.replayRingFrames > REPLAY_RING_MAX_FRAMES;
      if (!expired && !overBytes && !overFrames) {
        break;
      }
      this.replayGops.shift();
      this.replayRingBytes -= oldest.totalBytes;
      this.replayRingFrames -= oldest.frames.length;
    }
  }

  private appendReplayFrame(packet: VideoPacket, framed: Buffer, nowMs: number): void {
    const payload = framed.subarray(1);
    if (packet.config) {
      this.lastConfigPayload = payload;
      return;
    }
    if (packet.keyFrame) {
      if (!this.lastConfigPayload || payload.byteLength > REPLAY_RING_MAX_BYTES) {
        return;
      }
      const gop: ReplayRingGop = {
        codec: this.videoCodec,
        width: this.width,
        height: this.height,
        configPayload: this.lastConfigPayload,
        startTsMs: nowMs,
        endTsMs: nowMs,
        totalBytes: payload.byteLength,
        truncated: false,
        frames: [{ frameType: REPLAY_CLIP_FRAME_KEY, tsMs: nowMs, payload }],
      };
      this.replayGops.push(gop);
      this.replayRingBytes += payload.byteLength;
      this.replayRingFrames += 1;
      this.trimReplayRing(nowMs);
      return;
    }
    const current = this.replayGops[this.replayGops.length - 1];
    if (!current || current.truncated || current.codec !== this.videoCodec) {
      return;
    }
    if (
      current.totalBytes + payload.byteLength > REPLAY_RING_MAX_BYTES ||
      current.frames.length + 1 > REPLAY_RING_MAX_FRAMES
    ) {
      current.truncated = true;
      return;
    }
    current.frames.push({ frameType: REPLAY_CLIP_FRAME_DELTA, tsMs: nowMs, payload });
    current.endTsMs = nowMs;
    current.totalBytes += payload.byteLength;
    this.replayRingBytes += payload.byteLength;
    this.replayRingFrames += 1;
    this.trimReplayRing(nowMs);
  }

  /** 导出当前通道最近 5-10 秒的完整 GOP 环形回放片段；无可用关键帧时返回 null。 */
  exportRecentClip(): { bytes: Uint8Array; meta: ReplayClipMeta } | null {
    if (this.replayGops.length === 0) {
      return null;
    }
    const nowMs = Date.now();
    this.trimReplayRing(nowMs);
    const latest = this.replayGops[this.replayGops.length - 1];
    if (!latest) {
      return null;
    }
    const codec = latest.codec;
    const eligible = this.replayGops.filter((g) => g.codec === codec && g.frames.length > 0);
    if (eligible.length === 0) {
      return null;
    }
    const firstEligible = eligible[0];
    const lastEligible = eligible[eligible.length - 1];
    if (!firstEligible || !lastEligible) {
      return null;
    }
    const startTsMs = firstEligible.startTsMs;
    const endTsMs = lastEligible.endTsMs;
    const width = latest.width || this.width;
    const height = latest.height || this.height;

    const frames: ReplayClipFrame[] = [];
    let lastConfigRef: Uint8Array | undefined;
    for (const gop of eligible) {
      if (gop.configPayload !== lastConfigRef) {
        frames.push({
          frameType: REPLAY_CLIP_FRAME_CONFIG,
          offsetMs: Math.max(0, gop.startTsMs - startTsMs),
          payload: gop.configPayload,
        });
        lastConfigRef = gop.configPayload;
      }
      for (const f of gop.frames) {
        frames.push({
          frameType: f.frameType,
          offsetMs: Math.max(0, f.tsMs - startTsMs),
          payload: f.payload,
        });
      }
    }

    const bytes = encodeReplayClip({
      codec,
      width,
      height,
      startTsMs,
      endTsMs,
      frames,
    });
    const videoFrameCount = frames.filter((f) => f.frameType !== REPLAY_CLIP_FRAME_CONFIG).length;
    return {
      bytes,
      meta: {
        codec,
        width,
        height,
        startTsMs,
        endTsMs,
        durationMs: Math.max(0, Math.round(endTsMs - startTsMs)),
        frameCount: videoFrameCount,
        sizeBytes: bytes.byteLength,
      },
    };
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private scheduleAutoReconnect(): void {
    if (this.restarting || this.reconnectTimer || this.subscribers.size === 0) {
      return;
    }
    if (this.reconnectAttempts >= AUTO_RECONNECT_DELAYS_MS.length) {
      this.broadcastText({
        type: "stream_error",
        code: "reconnect_exhausted",
        message: "Stream disconnected; auto-reconnect exhausted",
      });
      return;
    }
    const delayMs =
      AUTO_RECONNECT_DELAYS_MS[this.reconnectAttempts] ??
      AUTO_RECONNECT_DELAYS_MS[AUTO_RECONNECT_DELAYS_MS.length - 1] ??
      10_000;
    this.reconnectAttempts += 1;
    const retryInSec = Math.max(1, Math.round(delayMs / 1000));
    this.broadcastText({
      type: "stream_reconnecting",
      code: "server_reconnecting",
      attempt: this.reconnectAttempts,
      retryInSec,
      message: `Stream disconnected unexpectedly; reconnecting in ${retryInSec}s (attempt ${this.reconnectAttempts})`,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.subscribers.size === 0 || this.client?.running) {
        return;
      }
      for (const sub of this.subscribers) {
        sub.needKeyFrame = true;
      }
      void this.ensureStarted().catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[scrcpy:${this.deviceId}] Auto-reconnect failed: ${msg}`);
        this.scheduleAutoReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private async startWithCodec(codec: "h264" | "h265", gen: number): Promise<void> {
    if (this.lifecycleGen !== gen) {
      throw new Error("Scrcpy start superseded");
    }
    this.videoCodec = codec;
    this.broadcastText({ type: "video_codec", codec });
    const client = this.clientFactory(
      this.deviceId,
      {
        onVideo: (packet) => {
          if (this.client === client && this.lifecycleGen === gen) {
            this.broadcastVideo(packet);
          }
        },
        onAudio: (packet) => {
          if (this.client === client && this.lifecycleGen === gen) {
            this.broadcastAudio(packet);
          }
        },
        onAudioState: (available, codec) => {
          if (this.client === client && this.lifecycleGen === gen) {
            this.audioAvailable = available;
            this.audioCodec = available ? (codec ?? "opus") : null;
            if (!available) {
              this.lastAudioConfigFrame = undefined;
            }
            this.broadcastText({
              type: "audio_state",
              available: this.audioAvailable,
              codec: this.audioCodec ?? undefined,
            });
          }
        },
        onDeviceMessage: (msg) => {
          if (this.client === client && this.lifecycleGen === gen) {
            this.broadcastDeviceMessage(msg);
          }
        },
        onError: (err) => {
          console.error(`[scrcpy:${this.deviceId}] Stream error: ${err.message}`);
          if (this.client === client && !this.restarting && this.lifecycleGen === gen) {
            this.client = undefined;
            this.lastConfigFrame = undefined;
            this.clearGopCache();
            this.stopGuardLoop();
            this.guardOptions.onStreamError?.(this.deviceId, err.message);
            if (this.subscribers.size > 0) {
              this.scheduleAutoReconnect();
            } else {
              this.broadcastText({
                type: "stream_error",
                message: err.message,
              });
            }
          }
        },
      },
      { videoCodec: codec },
    );
    this.client = client;
    this.firstFrameHandled = false;
    this.backpressureDrops = 0;
    this.evictedSlowClients = 0;
    this.fallbackResetTimestamps = [];
    this.clearGopCache();
    this.lastFrameAt = Date.now();
    try {
      await client.start();
    } catch (err) {
      if (this.client === client) {
        this.client = undefined;
      }
      await client.stop().catch(() => {});
      throw err;
    }
    if (this.lifecycleGen !== gen) {
      if (this.client === client) {
        this.client = undefined;
      }
      await client.stop().catch(() => {});
      throw new Error("Scrcpy start superseded");
    }
  }

  private isConnectionFailureMessage(message: string): boolean {
    return /not connected|offline|connection refused|not online|device .* not found|failed to connect/i.test(
      message,
    );
  }

  async ensureStarted(): Promise<void> {
    if (this.client?.running) {
      return;
    }
    if (this.startPromise) {
      return await this.startPromise;
    }
    this.clearReconnectTimer();
    const initialCfg = this.guardOptions.getScrcpyConfig?.(this.deviceId);
    if (
      initialCfg?.newDisplay &&
      this.guardOptions.isVirtualDisplayKnownUnsupported?.(this.deviceId)
    ) {
      this.closeSubscribers(
        WS_CLOSE_VIRTUAL_DISPLAY_UNSUPPORTED,
        "Virtual display is not supported on this device/ROM",
        "virtual_display_unsupported",
      );
      return;
    }
    const myGen = this.lifecycleGen;

    let task!: Promise<void>;
    task = (async () => {
      const pref = this.guardOptions.getScrcpyConfig?.(this.deviceId).videoCodec ?? "auto";
      const codec = this.resolveEffectiveCodec();
      const startWithRecovery = async (targetCodec: "h264" | "h265") => {
        try {
          await this.startWithCodec(targetCodec, myGen);
        } catch (err) {
          if (this.lifecycleGen !== myGen) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (this.guardOptions.prepareDeviceConnection && this.isConnectionFailureMessage(msg)) {
            this.client = undefined;
            this.lastConfigFrame = undefined;
            this.clearGopCache();
            const recovered = await this.guardOptions
              .prepareDeviceConnection(this.deviceId)
              .catch(() => false);
            if (this.lifecycleGen !== myGen) {
              throw new Error("Scrcpy start superseded");
            }
            if (recovered) {
              await this.startWithCodec(targetCodec, myGen);
              return;
            }
          }
          throw err;
        }
      };
      try {
        try {
          await startWithRecovery(codec);
        } catch (firstError) {
          if (this.lifecycleGen !== myGen) {
            throw firstError;
          }
          const firstMsg = firstError instanceof Error ? firstError.message : String(firstError);
          if (pref === "auto" && codec === "h265" && !this.isConnectionFailureMessage(firstMsg)) {
            console.warn(
              `[scrcpy:${this.deviceId}] H.265 startup failed, falling back to H.264: ${firstMsg}`,
            );
            this.hevcFallbackToH264 = true;
            this.client = undefined;
            this.lastConfigFrame = undefined;
            this.clearGopCache();
            await startWithRecovery("h264");
          } else {
            throw firstError;
          }
        }
        if (this.lifecycleGen !== myGen) {
          return;
        }
        const activeCfg = this.guardOptions.getScrcpyConfig?.(this.deviceId);
        if (activeCfg?.newDisplay && this.guardOptions.verifyVirtualDisplaySupport) {
          const supported = await this.guardOptions
            .verifyVirtualDisplaySupport(this.deviceId)
            .catch(() => null);
          if (this.lifecycleGen !== myGen) {
            return;
          }
          if (supported !== null) {
            this.guardOptions.onVirtualDisplaySupportResolved?.(this.deviceId, supported);
          }
          if (supported === false) {
            const clientToStop = this.client;
            this.client = undefined;
            this.lastConfigFrame = undefined;
            this.clearGopCache();
            this.stopGuardLoop();
            this.closeSubscribers(
              WS_CLOSE_VIRTUAL_DISPLAY_UNSUPPORTED,
              "Virtual display is not supported on this device/ROM",
              "virtual_display_unsupported",
            );
            if (clientToStop) {
              await clientToStop.stop().catch(() => {});
            }
            return;
          }
        }
        this.reconnectAttempts = 0;
        this.startGuardLoop();
        this.guardOptions.onStreamReady?.(this.deviceId);
        this.broadcastText({ type: "stream_ready", deviceId: this.deviceId });
      } catch (error) {
        if (this.lifecycleGen === myGen) {
          this.client = undefined;
          this.lastConfigFrame = undefined;
          this.clearGopCache();
          this.stopGuardLoop();
          const message = error instanceof Error ? error.message : String(error);
          this.guardOptions.onStreamError?.(this.deviceId, message);
        }
        throw error;
      } finally {
        if (this.startPromise === task) {
          this.startPromise = undefined;
        }
      }
    })();

    this.startPromise = task;
    return await task;
  }

  async stop(): Promise<void> {
    this.lifecycleGen += 1;
    this.clearReconnectTimer();
    this.stopGuardLoop();
    const client = this.client;
    const inflightStart = this.startPromise;
    this.client = undefined;
    this.lastConfigFrame = undefined;
    this.lastConfigPayload = undefined;
    this.lastAudioConfigFrame = undefined;
    this.audioAvailable = false;
    this.audioCodec = null;
    this.clearGopCache();
    this.clearReplayRing();
    this.firstFrameHandled = false;
    this.manualOnUntil = 0;
    this.reconnectAttempts = 0;
    this.recoveryTimestamps = [];
    this.fallbackResetTimestamps = [];
    this.pendingImeSequences.clear();
    if (!this.restarting) {
      const origTimeout = this.savedScreenOffTimeoutMs;
      this.savedScreenOffTimeoutMs = null;
      this.timeoutAdjustAttempted = false;
      if (origTimeout !== null) {
        await this.guardOptions.setScreenOffTimeout?.(this.deviceId, origTimeout).catch(() => {});
      }
    }
    if (client) {
      await client.stop().catch(() => {});
    }
    if (inflightStart) {
      await inflightStart.catch(() => {});
    }
    if (!this.restarting) {
      this.broadcastText({ type: "stream_stopped", deviceId: this.deviceId });
    }
  }

  /** 按业务关闭码主动断开当前所有 WS 订阅者（如策略切换为 off 时立即下发 4003 阻止重连循环）。 */
  closeSubscribers(code: number, reason: string, errorCode?: string): void {
    const subs = Array.from(this.subscribers);
    if (subs.length === 0) {
      return;
    }
    this.subscribers.clear();
    for (const sub of subs) {
      if (errorCode) {
        this.sendText(sub.ws, {
          type: "stream_error",
          code: errorCode,
          message: reason,
        });
      }
      try {
        sub.ws.close(code, reason);
      } catch {
        // socket may already be closed
      }
    }
    this.onViewerCountChange?.(this.deviceId, 0);
  }

  /** 热更新画质或断开锁屏配置时重连投屏流，保留当前浏览器订阅者不断开 WS，并串行化并发重启。 */
  async restart(options?: { resetFallback?: boolean }): Promise<void> {
    const run = async () => {
      if (options?.resetFallback) {
        this.hevcFallbackToH264 = false;
      }
      if (!this.client && !this.startPromise) {
        return;
      }
      this.restarting = true;
      try {
        await this.stop();
        for (const sub of this.subscribers) {
          sub.needKeyFrame = true;
        }
        await this.ensureStarted();
      } finally {
        this.restarting = false;
      }
    };
    const next = this.restartChain.then(run, run);
    this.restartChain = next.catch(() => {});
    return await next;
  }

  closeAllSubscribers(): void {
    for (const sub of this.subscribers) {
      sub.ws.terminate();
    }
    this.subscribers.clear();
  }

  heartbeat(): void {
    let removed = 0;
    for (const sub of this.subscribers) {
      if (!sub.alive) {
        try {
          sub.ws.terminate();
        } catch {
          // socket 可能已销毁，忽略
        }
        this.subscribers.delete(sub);
        removed += 1;
        continue;
      }
      sub.alive = false;
      try {
        sub.ws.ping();
      } catch {
        this.subscribers.delete(sub);
        removed += 1;
      }
    }
    if (removed > 0) {
      // 不能依赖 terminate() 触发的 close 事件：socket 已销毁时不会再触发，
      // 投屏策略会因此拿不到最新观看数而延迟释放设备流。
      this.onViewerCountChange?.(this.deviceId, this.subscribers.size);
    }
  }

  private broadcastVideo(packet: VideoPacket): void {
    if (packet.codec !== undefined) {
      const detectedCodec: "h264" | "h265" = packet.codec === CODEC_H265 ? "h265" : "h264";
      if (detectedCodec !== this.videoCodec) {
        this.videoCodec = detectedCodec;
        this.broadcastText({ type: "video_codec", codec: this.videoCodec });
      }
    }

    if (
      packet.width > 0 &&
      packet.height > 0 &&
      (packet.width !== this.width || packet.height !== this.height)
    ) {
      this.width = packet.width;
      this.height = packet.height;
      this.broadcastText({
        type: "video_size",
        width: this.width,
        height: this.height,
      });
    }

    const frameType = packet.config
      ? FRAME_TYPE_CONFIG
      : packet.keyFrame
        ? FRAME_TYPE_KEY
        : FRAME_TYPE_DELTA;

    // 复用协议层预装帧的 [frameType, ...payload] 零拷贝缓冲；单测或自定义 mock 未提供 framed 时回退装帧
    let framed: Buffer;
    if (packet.framed && packet.framed.byteLength === 1 + packet.payload.byteLength) {
      framed = Buffer.from(
        packet.framed.buffer,
        packet.framed.byteOffset,
        packet.framed.byteLength,
      );
    } else {
      framed = Buffer.allocUnsafe(1 + packet.payload.byteLength);
      framed.writeUInt8(frameType, 0);
      framed.set(packet.payload, 1);
    }

    this.lastFrameAt = Date.now();
    this.appendReplayFrame(packet, framed, this.lastFrameAt);
    if (packet.config) {
      this.lastConfigFrame = framed;
      this.clearGopCache();
    } else {
      if (packet.keyFrame) {
        if (framed.byteLength <= MAX_GOP_CACHE_BYTES) {
          this.lastGopFrames = [framed];
          this.gopCacheBytes = framed.byteLength;
          this.gopCacheValid = true;
          this.gopStartAt = this.lastFrameAt;
        } else {
          this.clearGopCache();
        }
      } else if (this.gopCacheValid) {
        if (
          this.lastGopFrames.length < MAX_GOP_CACHE_FRAMES &&
          this.gopCacheBytes + framed.byteLength <= MAX_GOP_CACHE_BYTES
        ) {
          this.lastGopFrames.push(framed);
          this.gopCacheBytes += framed.byteLength;
        } else {
          this.clearGopCache();
        }
      }

      if (!this.firstFrameHandled && this.client) {
        this.firstFrameHandled = true;
        const activeClient = this.client;
        void this.handleFirstFrame(activeClient).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[scrcpy:${this.deviceId}] First-frame handling error: ${msg}`);
        });
      }
    }

    const bitRate = this.guardOptions.getScrcpyConfig?.(this.deviceId).videoBitRate ?? 2_000_000;
    const maxBufferedBytes = Math.max(
      MIN_SUBSCRIBER_BUFFERED_BYTES,
      Math.min(MAX_SUBSCRIBER_BUFFERED_BYTES, Math.round((bitRate / 8) * 0.4)),
    );
    let needBackpressureReset = false;
    const evictedSubscribers: SubscriberState[] = [];
    for (const sub of this.subscribers) {
      if (sub.ws.readyState !== 1) {
        continue;
      }
      if (sub.ws.bufferedAmount > HARD_MAX_SUBSCRIBER_BUFFERED_BYTES) {
        evictedSubscribers.push(sub);
        continue;
      }
      if (frameType === FRAME_TYPE_CONFIG) {
        this.sendBinary(sub, framed);
        continue;
      }
      // 慢客户端背压保护：按当前码率动态限流，单订阅者时带冷却催促关键帧，多订阅者时避免慢端连坐快端
      if (sub.ws.bufferedAmount > maxBufferedBytes) {
        if (!sub.needKeyFrame && this.subscribers.size === 1) {
          needBackpressureReset = true;
        }
        sub.needKeyFrame = true;
        this.backpressureDrops += 1;
        continue;
      }
      if (sub.needKeyFrame) {
        if (frameType !== FRAME_TYPE_KEY) {
          this.backpressureDrops += 1;
          continue;
        }
        sub.needKeyFrame = false;
      }
      this.sendBinary(sub, framed);
    }

    if (evictedSubscribers.length > 0) {
      this.evictedSlowClients += evictedSubscribers.length;
      for (const sub of evictedSubscribers) {
        this.subscribers.delete(sub);
        try {
          sub.ws.terminate();
        } catch {
          // socket may already be destroyed
        }
      }
      this.onViewerCountChange?.(this.deviceId, this.subscribers.size);
    }

    if (needBackpressureReset && this.client?.running) {
      const now = Date.now();
      if (now - this.lastBackpressureResetAt >= BACKPRESSURE_RESET_COOLDOWN_MS) {
        this.lastBackpressureResetAt = now;
        void this.client.resetVideo().catch(() => {});
      }
    }
  }

  private async handleFirstFrame(client: StreamableScrcpyClient): Promise<void> {
    if (this.client !== client) {
      return;
    }
    const cfg = this.guardOptions.getScrcpyConfig?.(this.deviceId);
    if (!cfg?.newDisplay) {
      if (cfg?.autoUnlock !== false && this.guardOptions.unlockKeyguard) {
        await this.guardOptions.unlockKeyguard(this.deviceId).catch(() => undefined);
      }
      if (
        this.client === client &&
        cfg?.turnScreenOffOnConnect !== false &&
        this.manualOnUntil <= Date.now()
      ) {
        await this.setDisplayPower(
          false,
          "Connected; turned off physical screen (--turn-screen-off)",
        ).catch(() => undefined);
      }
    }
    if (this.onFirstFrame && this.client === client) {
      await this.onFirstFrame(this.deviceId, client);
    }
  }

  private broadcastDeviceMessage(msg: DeviceMessage): void {
    const syncEnabled = this.guardOptions.getScrcpyConfig?.().clipboardSync !== false;
    if (msg.type === "clipboard") {
      if (syncEnabled) {
        this.broadcastText({ type: "clipboard", text: msg.text ?? "" });
      }
    } else if (msg.type === "ack_clipboard") {
      const isIme = msg.sequence !== undefined && this.pendingImeSequences.delete(msg.sequence);
      this.broadcastText({
        type: "ack_clipboard",
        sequence: msg.sequence?.toString() ?? "0",
        ...(isIme ? { source: "ime" } : {}),
      });
    }
  }

  private sendBinary(sub: SubscriberState, data: Uint8Array): boolean {
    if (sub.ws.readyState !== 1) {
      return false;
    }
    try {
      sub.ws.send(data, { binary: true });
      return true;
    } catch {
      return false;
    }
  }

  private broadcastAudio(packet: AudioPacket): void {
    const frameType = packet.config ? FRAME_TYPE_AUDIO_CONFIG : FRAME_TYPE_AUDIO_DATA;
    let framed: Buffer;
    if (packet.framed && packet.framed.byteLength === 1 + packet.payload.byteLength) {
      framed = Buffer.from(
        packet.framed.buffer,
        packet.framed.byteOffset,
        packet.framed.byteLength,
      );
    } else {
      framed = Buffer.allocUnsafe(1 + packet.payload.byteLength);
      framed.writeUInt8(frameType, 0);
      framed.set(packet.payload, 1);
    }

    if (packet.config) {
      this.lastAudioConfigFrame = framed;
    }

    for (const sub of this.subscribers) {
      if (sub.ws.readyState !== 1 || !sub.audioEnabled) {
        continue;
      }
      if (sub.ws.bufferedAmount > MAX_SUBSCRIBER_BUFFERED_BYTES) {
        continue;
      }
      this.sendBinary(sub, framed);
    }
  }

  private broadcastText(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const sub of this.subscribers) {
      if (sub.ws.readyState === 1) {
        try {
          sub.ws.send(raw);
        } catch {
          // 单个订阅者断连不影响其他订阅者
        }
      }
    }
  }

  private sendText(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // socket may already be closed
      }
    }
  }

  private async handleBinaryControlMessage(sub: SubscriberState, raw: unknown): Promise<void> {
    const client = this.client;
    if (!client) {
      return;
    }
    const buf = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw)
        ? Buffer.concat(raw as Buffer[])
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : ArrayBuffer.isView(raw)
            ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
            : null;
    if (!buf || buf.byteLength < 1) {
      return;
    }
    try {
      const kind = buf.readUInt8(0);
      if (kind === CTRL_BIN_TOUCH && buf.byteLength >= 10) {
        const action = buf.readUInt8(1);
        const pointerId = buf.readUInt32BE(2);
        const x = buf.readUInt16BE(6);
        const y = buf.readUInt16BE(8);
        await client.injectTouch(action, BigInt(pointerId), x, y);
      } else if (kind === CTRL_BIN_SCROLL && buf.byteLength >= 9) {
        const x = buf.readUInt16BE(1);
        const y = buf.readUInt16BE(3);
        const hscroll = buf.readInt16BE(5) / 256;
        const vscroll = buf.readInt16BE(7) / 256;
        await client.injectScroll(x, y, hscroll, vscroll);
      }
    } catch (error) {
      this.sendText(sub.ws, {
        type: "control_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleControlMessage(sub: SubscriberState, rawText: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      this.sendText(sub.ws, {
        type: "control_error",
        message: "Control command is not valid JSON",
      });
      return;
    }

    const client = this.client;
    if (!client) {
      this.sendText(sub.ws, { type: "control_error", message: "Scrcpy session is not connected" });
      return;
    }

    try {
      const type = String(msg.type ?? "");
      switch (type) {
        case "audio": {
          const enabled = Boolean(msg.enabled);
          sub.audioEnabled = enabled;
          if (enabled && this.lastAudioConfigFrame) {
            this.sendBinary(sub, this.lastAudioConfigFrame);
          }
          break;
        }
        case "touch": {
          const action = Number(msg.action ?? 0);
          const pointerRaw = Number(msg.pointerId ?? 1);
          const x = Number(msg.x ?? 0);
          const y = Number(msg.y ?? 0);
          if (
            !Number.isFinite(action) ||
            !Number.isInteger(pointerRaw) ||
            !Number.isFinite(x) ||
            !Number.isFinite(y)
          ) {
            this.sendText(sub.ws, {
              type: "control_error",
              message: "Invalid touch command parameters",
            });
            return;
          }
          await client.injectTouch(action, BigInt(pointerRaw), x, y);
          break;
        }
        case "scroll": {
          const x = Number(msg.x ?? 0);
          const y = Number(msg.y ?? 0);
          const hscroll = Number(msg.hscroll ?? 0);
          const vscroll = Number(msg.vscroll ?? 0);
          if (
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            !Number.isFinite(hscroll) ||
            !Number.isFinite(vscroll)
          ) {
            this.sendText(sub.ws, {
              type: "control_error",
              message: "Invalid scroll command parameters",
            });
            return;
          }
          await client.injectScroll(x, y, hscroll, vscroll);
          break;
        }
        case "key": {
          const action = Number(msg.action ?? 0);
          const keycode = Number(msg.keycode ?? 0);
          const metastate = Number(msg.metastate ?? 0);
          if (
            !Number.isFinite(action) ||
            !Number.isFinite(keycode) ||
            !Number.isFinite(metastate)
          ) {
            this.sendText(sub.ws, {
              type: "control_error",
              message: "Invalid key command parameters",
            });
            return;
          }
          await client.injectKeycode(action, keycode, metastate ? { metastate } : undefined);
          break;
        }
        case "back":
          await client.pressBack();
          break;
        case "home":
          await client.pressHome();
          break;
        case "app_switch":
          await client.pressAppSwitch?.();
          break;
        case "volume_up":
          await client.pressVolumeUp?.();
          break;
        case "volume_down":
          await client.pressVolumeDown?.();
          break;
        case "expand_notifications":
          await client.expandNotifications?.();
          break;
        case "collapse_panels":
          await client.collapsePanels?.();
          break;
        case "rotate": {
          const raw = await this.guardOptions.rotateDevice?.(this.deviceId).catch(() => false);
          const result =
            typeof raw === "boolean"
              ? { ok: raw, applied: raw, lockedByApp: false }
              : (raw ?? { ok: false, applied: false, lockedByApp: false });
          if (result.ok && result.applied) {
            // 旋转后主动请求关键帧与最新分辨率配置，静止画面也能实时同步方向变化
            await client.resetVideo().catch(() => {});
          } else if (result.ok && result.lockedByApp) {
            this.sendText(sub.ws, {
              type: "control_notice",
              code: "rotate_locked_by_app",
            });
          } else {
            await client.rotateDevice?.();
            await client.resetVideo().catch(() => {});
          }
          break;
        }
        case "wakeup":
          await client.pressWakeup();
          break;
        case "unlock":
          await client.pressWakeup();
          await new Promise((resolve) => setTimeout(resolve, 300));
          await client.swipeUp?.();
          break;
        case "power":
          await this.setDisplayPower(Boolean(msg.on));
          break;
        case "reset_video": {
          const now = Date.now();
          if (msg.reason === "decoder_fallback") {
            // 浏览器异步硬解三级降级链允许短窗内最多 3 次突发关键帧请求，避免静止画面被 8s 冷却截断卡死
            this.fallbackResetTimestamps = this.fallbackResetTimestamps.filter(
              (ts) => now - ts < RESET_VIDEO_COOLDOWN_MS,
            );
            const lastFallback =
              this.fallbackResetTimestamps[this.fallbackResetTimestamps.length - 1] ?? 0;
            if (
              this.fallbackResetTimestamps.length < FALLBACK_RESET_BURST_LIMIT &&
              now - lastFallback >= FALLBACK_RESET_VIDEO_COOLDOWN_MS
            ) {
              this.fallbackResetTimestamps.push(now);
              await client.resetVideo();
            }
          } else if (now - this.lastClientResetAt >= RESET_VIDEO_COOLDOWN_MS) {
            this.lastClientResetAt = now;
            await client.resetVideo();
          }
          break;
        }
        case "fallback_h264": {
          const pref = this.guardOptions.getScrcpyConfig?.(this.deviceId).videoCodec ?? "auto";
          if (pref === "auto" && this.videoCodec === "h265" && !this.hevcFallbackToH264) {
            this.hevcFallbackToH264 = true;
            void this.restart().catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              console.error(
                `[scrcpy:${this.deviceId}] Browser-requested H.264 fallback failed: ${msg}`,
              );
            });
          }
          break;
        }
        case "clipboard:set": {
          const isIme = msg.source === "ime" && Boolean(msg.paste);
          if (!isIme && this.guardOptions.getScrcpyConfig?.().clipboardSync === false) {
            this.sendText(sub.ws, {
              type: "control_notice",
              code: "clipboard_sync_disabled",
            });
            break;
          }
          const seq = await client.setClipboard(String(msg.text ?? ""), {
            paste: Boolean(msg.paste),
          });
          if (isIme) {
            this.pendingImeSequences.add(seq);
            if (this.pendingImeSequences.size > 64) {
              const oldest = this.pendingImeSequences.values().next().value;
              if (oldest !== undefined) {
                this.pendingImeSequences.delete(oldest);
              }
            }
          }
          this.sendText(sub.ws, {
            type: "clipboard_sent",
            sequence: seq.toString(),
            source: isIme ? "ime" : "clipboard",
          });
          break;
        }
        case "clipboard:get":
          if (this.guardOptions.getScrcpyConfig?.().clipboardSync === false) {
            break;
          }
          await client.getClipboard();
          break;
        default:
          this.sendText(sub.ws, { type: "control_error", message: `Unknown command: ${type}` });
      }
    } catch (error) {
      this.sendText(sub.ws, {
        type: "control_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export class ScrcpyStreamHub {
  private readonly wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });
  private readonly channels = new Map<string, DeviceStreamChannel>();
  private pingTimer?: NodeJS.Timeout;

  constructor(
    private readonly clientFactory: ScrcpyClientFactory,
    private readonly onViewerCountChange?: (deviceId: string, count: number) => void,
    private readonly onFirstFrame?: (
      deviceId: string,
      client: StreamableScrcpyClient,
    ) => Promise<void> | void,
    private readonly guardOptions: ScrcpyGuardOptions = {},
  ) {
    this.wss.on("error", (err) => {
      console.error(`[scrcpy] WebSocket server error: ${err.message}`);
    });
  }

  private ensurePingTimer(): void {
    if (this.pingTimer) {
      return;
    }
    this.pingTimer = setInterval(() => {
      for (const [id, ch] of this.channels.entries()) {
        ch.heartbeat();
        if (ch.isIdle) {
          this.channels.delete(id);
        }
      }
      if (this.channels.size === 0 && this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = undefined;
      }
    }, PING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  static createDefaultFactory(
    resolveTarget: (deviceId: string) =>
      | string
      | {
          transportAddr: string;
          serverPath?: string;
          maxSize?: number;
          maxFps?: number;
          videoBitRate?: number;
          iFrameInterval?: number;
          videoCodec?: "auto" | "h264" | "h265";
          newDisplay?: string;
          powerOffOnClose?: boolean;
        },
  ): ScrcpyClientFactory {
    return (deviceId, callbacks, overrides) => {
      const target = resolveTarget(deviceId);
      const opts =
        typeof target === "string"
          ? {
              deviceId,
              transportAddr: target,
              videoCodec: overrides?.videoCodec,
            }
          : {
              deviceId,
              transportAddr: target.transportAddr,
              serverPath: target.serverPath,
              maxSize: target.maxSize,
              maxFps: target.maxFps,
              videoBitRate: target.videoBitRate,
              iFrameInterval: target.iFrameInterval,
              videoCodec: overrides?.videoCodec ?? (target.videoCodec === "h265" ? "h265" : "h264"),
              newDisplay: target.newDisplay,
              powerOffOnClose: target.powerOffOnClose,
            };
      return new ScrcpyClient(opts, callbacks);
    };
  }

  getViewerCount(deviceId: string): number {
    return this.channels.get(deviceId)?.viewerCount ?? 0;
  }

  isStreamRunning(deviceId: string): boolean {
    return this.channels.get(deviceId)?.isRunning ?? false;
  }

  /**
   * 取当前 scrcpy 会话客户端（不主动启动）。
   * 文本输入兜底会先 ensureDeviceStream 再取，确保拿到的是最新会话。
   */
  getStreamClient(deviceId: string): StreamableScrcpyClient | undefined {
    return this.channels.get(deviceId)?.getClient();
  }

  listRunningDeviceIds(): string[] {
    return Array.from(this.channels.values())
      .filter((ch) => ch.isRunning)
      .map((ch) => ch.deviceId);
  }

  getScreenSummary(deviceId: string): ScrcpyScreenStateSummary {
    const ch = this.channels.get(deviceId);
    if (ch) {
      return ch.getScreenSummary();
    }
    const cfg = this.guardOptions.getScrcpyConfig?.();
    return {
      screenOn: null,
      awake: null,
      locked: null,
      known: false,
      guardEnabled: cfg?.screenGuard ?? true,
      manualOnUntil: 0,
      note: "",
      recoveries: 0,
    };
  }

  /** 返回指定设备通道的实时诊断快照；无活跃通道时返回空态指标。 */
  getChannelDiagnostics(deviceId: string): ScrcpyChannelDiagnostics {
    const ch = this.channels.get(deviceId);
    if (ch) {
      return ch.getDiagnostics();
    }
    return {
      running: false,
      viewerCount: 0,
      activeCodec: "h264",
      hevcFallbackToH264: false,
      width: 0,
      height: 0,
      gopFrames: 0,
      gopBytes: 0,
      backpressureDrops: 0,
      evictedSlowClients: 0,
      wsBufferedBytes: 0,
      reconnectAttempts: 0,
      lastFrameAt: 0,
      screenSummary: this.getScreenSummary(deviceId),
    };
  }

  /** 导出指定设备通道最近 5-10 秒的环形回放片段；通道未运行或尚无关键帧时返回 null。 */
  exportRecentClip(deviceId: string): { bytes: Uint8Array; meta: ReplayClipMeta } | null {
    return this.channels.get(deviceId)?.exportRecentClip() ?? null;
  }

  async setDeviceDisplayPower(deviceId: string, on: boolean): Promise<ScrcpyScreenStateSummary> {
    const ch = this.channels.get(deviceId);
    if (!ch?.isRunning) {
      throw new Error(
        "Scrcpy session is not connected; open the live view or connect the device first",
      );
    }
    return await ch.setDisplayPower(on);
  }

  async ensureDeviceStream(deviceId: string): Promise<void> {
    await this.getOrCreateChannel(deviceId).ensureStarted();
  }

  async restartDeviceStream(
    deviceId: string,
    options?: { resetFallback?: boolean },
  ): Promise<void> {
    const ch = this.channels.get(deviceId);
    if (ch) {
      await ch.restart(options);
    }
  }

  async stopDeviceStream(deviceId: string): Promise<void> {
    const ch = this.channels.get(deviceId);
    if (ch) {
      await ch.stop();
    }
  }

  /** 以指定业务关闭码断开全部通道上的 WS 订阅者（例如策略切换为 off 时）。 */
  closeAllSubscribers(code: number, reason: string, errorCode?: string): void {
    for (const ch of this.channels.values()) {
      ch.closeSubscribers(code, reason, errorCode);
    }
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL;
    let deviceId: string;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!url.pathname.startsWith("/ws/scrcpy/")) {
        return false;
      }
      deviceId = decodeURIComponent(url.pathname.slice("/ws/scrcpy/".length)).trim();
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return true;
    }
    if (!deviceId) {
      rejectUpgrade(socket, 400, "Bad Request");
      return true;
    }

    if (this.guardOptions.canAcceptUpgrade) {
      const check = this.guardOptions.canAcceptUpgrade(deviceId);
      if (!check.allowed) {
        rejectUpgrade(socket, check.status, check.reason);
        return true;
      }
    }

    let totalSubscribers = 0;
    for (const ch of this.channels.values()) {
      totalSubscribers += ch.viewerCount;
    }
    const existingChannel = this.channels.get(deviceId);
    if (
      totalSubscribers >= MAX_TOTAL_SUBSCRIBERS ||
      (existingChannel && existingChannel.viewerCount >= MAX_SUBSCRIBERS_PER_DEVICE)
    ) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return true;
    }

    const supportsHevc = url.searchParams.get("hevc") === "1";
    (socket as Duplex & { setNoDelay?: (noDelay?: boolean) => void }).setNoDelay?.(true);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const channel = this.getOrCreateChannel(deviceId);
      channel.addSubscriber(ws, { supportsHevc });
    });
    return true;
  }

  async close(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    for (const ch of this.channels.values()) {
      ch.closeAllSubscribers();
      await ch.stop();
    }
    this.channels.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private getOrCreateChannel(deviceId: string): DeviceStreamChannel {
    let ch = this.channels.get(deviceId);
    if (!ch) {
      ch = new DeviceStreamChannel(
        deviceId,
        this.clientFactory,
        this.onViewerCountChange,
        this.onFirstFrame,
        this.guardOptions,
      );
      this.channels.set(deviceId, ch);
      this.ensurePingTimer();
    }
    return ch;
  }
}
