import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { DeviceMessage, ScrcpyPolicyConfig, VideoPacket } from "@pilot/contracts";
import {
  type AndroidPowerState,
  ScrcpyClient,
  type ScrcpyClientCallbacks,
} from "@pilot/device-gateway";
import { type WebSocket, WebSocketServer } from "ws";

export const FRAME_TYPE_CONFIG = 0;
export const FRAME_TYPE_KEY = 1;
export const FRAME_TYPE_DELTA = 2;

const MAX_SUBSCRIBER_BUFFERED_BYTES = 512 * 1024;
const PING_INTERVAL_MS = 25_000;
const FRAME_STALL_MS = 10_000;
const RESET_VIDEO_COOLDOWN_MS = 8_000;
const UNLOCK_RETRY_COOLDOWN_MS = 60_000;

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.writable) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
}

export interface ScrcpyScreenStateSummary {
  screenOn: boolean | null;
  awake: boolean | null;
  locked: boolean | null;
  known: boolean;
  guardEnabled: boolean;
  manualOnUntil: number;
  note: string;
  recoveries: number;
}

export interface ScrcpyGuardOptions {
  getScrcpyConfig?: () => ScrcpyPolicyConfig;
  readPowerState?: (deviceId: string) => Promise<AndroidPowerState | null>;
  wakeupDevice?: (deviceId: string) => Promise<void>;
  unlockKeyguard?: (deviceId: string) => Promise<{ wasLocked: boolean; unlocked: boolean }>;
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
  injectKeycode(action: number, keycode: number): Promise<void>;
  pressBack(): Promise<void>;
  pressHome(): Promise<void>;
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
) => StreamableScrcpyClient;

interface SubscriberState {
  ws: WebSocket;
  alive: boolean;
  needKeyFrame: boolean;
}

export class DeviceStreamChannel {
  private client?: StreamableScrcpyClient;
  private startPromise?: Promise<void>;
  private lastConfigFrame?: Uint8Array;
  private width = 0;
  private height = 0;
  private firstFrameHandled = false;
  private restarting = false;
  private lastFrameAt = 0;
  private lastStallResetAt = 0;
  private lastClientResetAt = 0;
  private lastPowerCheckAt = 0;
  private manualOnUntil = 0;
  private unlockBlockedUntil = 0;
  private lastScreenOn: boolean | null = null;
  private guardTimer?: NodeJS.Timeout;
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

  private broadcastScreenState(): void {
    this.broadcastText({
      type: "screen_state",
      ...this.getScreenSummary(),
    });
  }

  async setDisplayPower(on: boolean, customNote?: string): Promise<ScrcpyScreenStateSummary> {
    const client = this.client;
    if (!client || !client.running) {
      throw new Error("Scrcpy 会话尚未连接，请先打开实时画面或连接设备");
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
          (holdSec > 0 ? `已点亮物理屏（${Math.round(holdSec)}s 后自动熄回）` : "已点亮物理屏"),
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
        note: customNote ?? "已熄灭物理屏（后台投屏继续）",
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

      // A3：投屏活跃期间若超过 10s 未收到新视频帧，主动催一次编码器关键帧防止画面冻结
      if (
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
        await this.setDisplayPower(false, "点亮时间已到，已自动熄回物理屏").catch(() => {});
        return;
      }

      const cfg = this.guardOptions.getScrcpyConfig?.();
      const intervalMs = Math.max(1_000, (cfg?.screenGuardInterval ?? 5) * 1_000);
      if (now - this.lastPowerCheckAt < intervalMs) {
        return;
      }
      this.lastPowerCheckAt = now;

      if (cfg?.screenGuard === false || (this.manualOnUntil > 0 && now < this.manualOnUntil)) {
        return;
      }

      const powerState = await this.guardOptions.readPowerState?.(this.deviceId).catch(() => null);
      if (!powerState || !powerState.rawOk || !this.client?.running) {
        return;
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
            note: `锁屏页自动解锁冷却中（${leftSec}s 后重试）`,
          };
          this.broadcastScreenState();
          return;
        }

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
          note: "检测到锁屏/休眠，看护已自动唤醒并熄回物理屏",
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
          note: "检测到物理屏被点亮，看护已重新熄灭",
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

  addSubscriber(ws: WebSocket): void {
    const sub: SubscriberState = {
      ws,
      alive: true,
      needKeyFrame: true,
    };
    this.subscribers.add(sub);
    this.onViewerCountChange?.(this.deviceId, this.subscribers.size);

    ws.on("pong", () => {
      sub.alive = true;
    });

    ws.on("message", (raw, isBinary) => {
      sub.alive = true;
      if (isBinary) {
        return;
      }
      const text = typeof raw === "string" ? raw : Buffer.from(raw as Buffer).toString("utf8");
      void this.handleControlMessage(sub, text);
    });

    ws.on("close", () => {
      this.subscribers.delete(sub);
      this.onViewerCountChange?.(this.deviceId, this.subscribers.size);
    });

    // 先告知当前已知尺寸与连接状态，立即发送物理屏看护状态，并补发缓存 SPS/PPS config 帧
    this.sendText(sub.ws, {
      type: "hello",
      deviceId: this.deviceId,
      width: this.width,
      height: this.height,
      running: this.isRunning,
    });
    this.sendText(sub.ws, {
      type: "screen_state",
      ...this.getScreenSummary(),
    });

    if (this.lastConfigFrame) {
      sub.ws.send(this.lastConfigFrame, { binary: true });
    }
    if (this.client?.running) {
      void this.client.resetVideo().catch(() => {});
    } else {
      void this.ensureStarted().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[scrcpy:${this.deviceId}] 启动失败: ${message}`);
        this.sendText(sub.ws, {
          type: "control_error",
          message,
        });
      });
    }
  }

  async ensureStarted(): Promise<void> {
    if (this.client?.running) {
      return;
    }
    if (this.startPromise) {
      return await this.startPromise;
    }

    this.startPromise = (async () => {
      const client = this.clientFactory(this.deviceId, {
        onVideo: (packet) => this.broadcastVideo(packet),
        onDeviceMessage: (msg) => this.broadcastDeviceMessage(msg),
        onError: (err) => {
          console.error(`[scrcpy:${this.deviceId}] 流异常: ${err.message}`);
          if (this.client === client && !this.restarting) {
            this.client = undefined;
            this.lastConfigFrame = undefined;
            this.stopGuardLoop();
            this.guardOptions.onStreamError?.(this.deviceId, err.message);
            this.broadcastText({
              type: "stream_error",
              message: err.message,
            });
          }
        },
      });
      this.client = client;
      this.firstFrameHandled = false;
      this.lastFrameAt = Date.now();
      try {
        await client.start();
        this.startGuardLoop();
        this.guardOptions.onStreamReady?.(this.deviceId);
        this.broadcastText({ type: "stream_ready", deviceId: this.deviceId });
      } catch (error) {
        this.client = undefined;
        this.lastConfigFrame = undefined;
        this.stopGuardLoop();
        const message = error instanceof Error ? error.message : String(error);
        this.guardOptions.onStreamError?.(this.deviceId, message);
        throw error;
      } finally {
        this.startPromise = undefined;
      }
    })();

    return await this.startPromise;
  }

  async stop(): Promise<void> {
    this.stopGuardLoop();
    const client = this.client;
    this.client = undefined;
    this.lastConfigFrame = undefined;
    this.firstFrameHandled = false;
    this.manualOnUntil = 0;
    if (client) {
      await client.stop().catch(() => {});
    }
    if (!this.restarting) {
      this.broadcastText({ type: "stream_stopped", deviceId: this.deviceId });
    }
  }

  /** 热更新画质或断开锁屏配置时重连投屏流，保留当前浏览器订阅者不断开 WS。 */
  async restart(): Promise<void> {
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
      sub.ws.ping();
    }
    if (removed > 0) {
      // 不能依赖 terminate() 触发的 close 事件：socket 已销毁时不会再触发，
      // 投屏策略会因此拿不到最新观看数而延迟释放设备流。
      this.onViewerCountChange?.(this.deviceId, this.subscribers.size);
    }
  }

  private broadcastVideo(packet: VideoPacket): void {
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

    const framed = Buffer.allocUnsafe(1 + packet.payload.byteLength);
    framed.writeUInt8(frameType, 0);
    framed.set(packet.payload, 1);

    this.lastFrameAt = Date.now();
    if (packet.config) {
      this.lastConfigFrame = framed;
    } else if (!this.firstFrameHandled && this.client) {
      this.firstFrameHandled = true;
      const activeClient = this.client;
      void this.handleFirstFrame(activeClient).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[scrcpy:${this.deviceId}] 首帧处理异常: ${msg}`);
      });
    }

    for (const sub of this.subscribers) {
      if (sub.ws.readyState !== 1) {
        continue;
      }
      if (frameType === FRAME_TYPE_CONFIG) {
        sub.ws.send(framed, { binary: true });
        continue;
      }
      // 慢客户端背压保护：丢弃积压 delta 帧，等待下一个关键帧恢复
      if (sub.ws.bufferedAmount > MAX_SUBSCRIBER_BUFFERED_BYTES) {
        sub.needKeyFrame = true;
        continue;
      }
      if (sub.needKeyFrame) {
        if (frameType !== FRAME_TYPE_KEY) {
          continue;
        }
        sub.needKeyFrame = false;
      }
      sub.ws.send(framed, { binary: true });
    }
  }

  private async handleFirstFrame(client: StreamableScrcpyClient): Promise<void> {
    if (this.client !== client) {
      return;
    }
    const cfg = this.guardOptions.getScrcpyConfig?.();
    if (cfg?.autoUnlock !== false && this.guardOptions.unlockKeyguard) {
      await this.guardOptions.unlockKeyguard(this.deviceId).catch(() => undefined);
    }
    if (this.client === client && cfg?.turnScreenOffOnConnect !== false) {
      await this.setDisplayPower(false, "连接成功，已自动熄灭物理屏（--turn-screen-off）").catch(
        () => undefined,
      );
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
      this.broadcastText({
        type: "ack_clipboard",
        sequence: msg.sequence?.toString() ?? "0",
      });
    }
  }

  private broadcastText(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const sub of this.subscribers) {
      if (sub.ws.readyState === 1) {
        sub.ws.send(raw);
      }
    }
  }

  private sendText(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  private async handleControlMessage(sub: SubscriberState, rawText: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      this.sendText(sub.ws, { type: "control_error", message: "控制指令不是合法 JSON" });
      return;
    }

    const client = this.client;
    if (!client) {
      this.sendText(sub.ws, { type: "control_error", message: "Scrcpy 会话尚未连接" });
      return;
    }

    try {
      const type = String(msg.type ?? "");
      switch (type) {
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
            this.sendText(sub.ws, { type: "control_error", message: "touch 指令参数无效" });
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
            this.sendText(sub.ws, { type: "control_error", message: "scroll 指令参数无效" });
            return;
          }
          await client.injectScroll(x, y, hscroll, vscroll);
          break;
        }
        case "key": {
          const action = Number(msg.action ?? 0);
          const keycode = Number(msg.keycode ?? 0);
          if (!Number.isFinite(action) || !Number.isFinite(keycode)) {
            this.sendText(sub.ws, { type: "control_error", message: "key 指令参数无效" });
            return;
          }
          await client.injectKeycode(action, keycode);
          break;
        }
        case "back":
          await client.pressBack();
          break;
        case "home":
          await client.pressHome();
          break;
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
          if (now - this.lastClientResetAt >= RESET_VIDEO_COOLDOWN_MS) {
            this.lastClientResetAt = now;
            await client.resetVideo();
          }
          break;
        }
        case "clipboard:set": {
          if (this.guardOptions.getScrcpyConfig?.().clipboardSync === false) {
            break;
          }
          const seq = await client.setClipboard(String(msg.text ?? ""), {
            paste: Boolean(msg.paste),
          });
          this.sendText(sub.ws, { type: "clipboard_sent", sequence: seq.toString() });
          break;
        }
        case "clipboard:get":
          if (this.guardOptions.getScrcpyConfig?.().clipboardSync === false) {
            break;
          }
          await client.getClipboard();
          break;
        default:
          this.sendText(sub.ws, { type: "control_error", message: `未知指令: ${type}` });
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
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly channels = new Map<string, DeviceStreamChannel>();
  private readonly pingTimer: NodeJS.Timeout;

  constructor(
    private readonly clientFactory: ScrcpyClientFactory,
    private readonly onViewerCountChange?: (deviceId: string, count: number) => void,
    private readonly onFirstFrame?: (
      deviceId: string,
      client: StreamableScrcpyClient,
    ) => Promise<void> | void,
    private readonly guardOptions: ScrcpyGuardOptions = {},
  ) {
    this.pingTimer = setInterval(() => {
      for (const ch of this.channels.values()) {
        ch.heartbeat();
      }
    }, PING_INTERVAL_MS);
  }

  static createDefaultFactory(
    resolveTarget: (deviceId: string) =>
      | string
      | {
          transportAddr: string;
          maxSize?: number;
          maxFps?: number;
          videoBitRate?: number;
          iFrameInterval?: number;
          powerOffOnClose?: boolean;
        },
  ): ScrcpyClientFactory {
    return (deviceId, callbacks) => {
      const target = resolveTarget(deviceId);
      const opts =
        typeof target === "string"
          ? { deviceId, transportAddr: target }
          : {
              deviceId,
              transportAddr: target.transportAddr,
              maxSize: target.maxSize,
              maxFps: target.maxFps,
              videoBitRate: target.videoBitRate,
              iFrameInterval: target.iFrameInterval,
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

  async setDeviceDisplayPower(deviceId: string, on: boolean): Promise<ScrcpyScreenStateSummary> {
    const ch = this.channels.get(deviceId);
    if (!ch || !ch.isRunning) {
      throw new Error("Scrcpy 会话尚未连接，请先打开实时画面或连接设备");
    }
    return await ch.setDisplayPower(on);
  }

  async ensureDeviceStream(deviceId: string): Promise<void> {
    await this.getOrCreateChannel(deviceId).ensureStarted();
  }

  async restartDeviceStream(deviceId: string): Promise<void> {
    const ch = this.channels.get(deviceId);
    if (ch) {
      await ch.restart();
    }
  }

  async stopDeviceStream(deviceId: string): Promise<void> {
    const ch = this.channels.get(deviceId);
    if (ch) {
      await ch.stop();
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

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const channel = this.getOrCreateChannel(deviceId);
      channel.addSubscriber(ws);
    });
    return true;
  }

  async close(): Promise<void> {
    clearInterval(this.pingTimer);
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
    }
    return ch;
  }
}
