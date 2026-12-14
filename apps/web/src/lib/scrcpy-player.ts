import type { RecordedUserGesture, ScrcpyScreenSummary } from "./api/types.js";
import { translate } from "./i18n/index.js";
import {
  detectHevcDecoderSupport,
  encodeScrollBinary,
  encodeTouchBinary,
  extractAvcCodecFromConfig,
  extractHevcCodecFromConfig,
  FALLBACK_AVC_CODEC,
  FALLBACK_HEVC_CODEC,
  FRAME_CONFIG,
  FRAME_KEY,
} from "./scrcpy-codec.js";

export { extractAvcCodecFromConfig, extractHevcCodecFromConfig };

export interface ScrcpyPlayerCallbacks {
  onStatus: (
    status: "connecting" | "connected" | "disconnected" | "unsupported" | "error",
    detail?: string,
  ) => void;
  onSize: (width: number, height: number) => void;
  onFrame?: () => void;
  onClipboard: (text: string) => void;
  onClipboardAck?: () => void;
  onControlNotice?: (code: string, message?: string) => void;
  onScreenState?: (state: ScrcpyScreenSummary) => void;
  onTouchFeedback?: (nx: number, ny: number) => void;
  onUserGesture?: (gesture: RecordedUserGesture) => void;
  onFps: (fps: number) => void;
}

const MAX_DECODE_QUEUE_SIZE = 3;
const QUEUE_RESET_COOLDOWN_MS = 2_500;
const VISIBILITY_STALL_MS = 2_000;

/**
 * 记录已经调用过 transferControlToOffscreen() 的画布，防止同一 DOM 节点重复转移抛 InvalidStateError。
 */
const transferredCanvases = new WeakSet<HTMLCanvasElement>();

const ANDROID_KEY_MAP: Record<string, number> = {
  Backspace: 67,
  Enter: 66,
  Tab: 61,
  " ": 62,
  Delete: 112,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
  "-": 69,
  "=": 70,
  "[": 71,
  "]": 72,
  "\\": 73,
  ";": 74,
  "'": 75,
  "/": 76,
  ",": 55,
  ".": 56,
  "`": 68,
};

const MAC_CMD_TO_CTRL_KEYS: Record<string, number> = {
  a: 29, // KEYCODE_A
  c: 31, // KEYCODE_C
  x: 52, // KEYCODE_X
  y: 53, // KEYCODE_Y
  z: 54, // KEYCODE_Z
};

export function mapDomKeyToAndroidKeycode(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
): { keycode: number; metastate: number } | null {
  // macOS Cmd+A/C/X/Z/Y -> Android Ctrl+A/C/X/Z/Y（Cmd+V 留给原生 paste 走剪贴板粘贴）
  if (e.metaKey && !e.ctrlKey && !e.altKey) {
    const cmdKeycode = MAC_CMD_TO_CTRL_KEYS[e.key.toLowerCase()];
    if (cmdKeycode !== undefined) {
      const metastate = 0x1000 | (e.shiftKey ? 0x01 : 0);
      return { keycode: cmdKeycode, metastate };
    }
    return null;
  }

  const mapped = ANDROID_KEY_MAP[e.key];
  let metastate = 0;
  if (e.shiftKey) metastate |= 0x01; // META_SHIFT_ON
  if (e.altKey) metastate |= 0x02; // META_ALT_ON
  if (e.ctrlKey) metastate |= 0x1000; // META_CTRL_ON

  if (mapped !== undefined) {
    return { keycode: mapped, metastate };
  }
  if (e.key.length === 1) {
    const code = e.key.charCodeAt(0);
    // 0-9 -> KEYCODE_0 (7) .. KEYCODE_9 (16)
    if (code >= 48 && code <= 57) {
      return { keycode: 7 + (code - 48), metastate };
    }
    // A-Z / a-z -> KEYCODE_A (29) .. KEYCODE_Z (54)
    const upper = e.key.toUpperCase().charCodeAt(0);
    if (upper >= 65 && upper <= 90) {
      const shiftMeta = code >= 65 && code <= 90 ? metastate | 0x01 : metastate;
      return { keycode: 29 + (upper - 65), metastate: shiftMeta };
    }
  }
  return null;
}

const PINCH_POINTER_A = 0x5001;
const PINCH_POINTER_B = 0x5002;
const PINCH_END_IDLE_MS = 180;

/** 根据捏合中心与半径计算屏幕安全边界内的双指对称触控坐标。 */
export function computePinchPoints(
  centerX: number,
  centerY: number,
  radius: number,
  screenWidth: number,
  screenHeight: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const maxX = Math.max(1, screenWidth - 1);
  const maxY = Math.max(1, screenHeight - 1);
  const safeRadius = Math.max(8, Math.min(radius, Math.floor(maxX / 2) - 4));
  const cx = Math.max(safeRadius + 2, Math.min(maxX - safeRadius - 2, Math.round(centerX)));
  const cy = Math.max(2, Math.min(maxY - 2, Math.round(centerY)));
  return {
    x1: Math.max(0, Math.min(maxX, Math.round(cx - safeRadius))),
    y1: cy,
    x2: Math.max(0, Math.min(maxX, Math.round(cx + safeRadius))),
    y2: cy,
  };
}

export const SCRCPY_ACTION_DOWN = 0;
export const SCRCPY_ACTION_UP = 1;
export const SCRCPY_ACTION_MOVE = 2;
export const SCRCPY_ACTION_CANCEL = 3;

type WorkerStatusDetailCode =
  | "unsupported_worker_webcodecs"
  | "reconnecting_attempt"
  | "ws_error"
  | "reconnect_in_sec"
  | "stream_ready"
  | "stream_stopped"
  | "hevc_fallback_decode"
  | "hevc_fallback_config";

function formatWorkerStatusDetail(
  detailCode?: WorkerStatusDetailCode,
  detailValue?: number,
  detail?: string,
): string | undefined {
  switch (detailCode) {
    case "unsupported_worker_webcodecs":
      return translate("devices.player.unsupportedWorkerWebCodecs");
    case "reconnecting_attempt":
      return translate("devices.player.reconnectingAttempt", { count: detailValue ?? 1 });
    case "ws_error":
      return translate("devices.player.wsError");
    case "reconnect_in_sec":
      return translate("devices.player.reconnectInSec", { sec: detailValue ?? 1 });
    case "stream_ready":
      return translate("devices.player.streamReady");
    case "stream_stopped":
      return translate("devices.player.streamStopped");
    case "hevc_fallback_decode":
      return translate("devices.player.hevcFallbackDecode");
    case "hevc_fallback_config":
      return translate("devices.player.hevcFallbackConfig");
    default:
      return detail;
  }
}

type WorkerOutMessage =
  | {
      type: "status";
      status: "connecting" | "connected" | "disconnected" | "unsupported" | "error";
      detail?: string;
      detailCode?: WorkerStatusDetailCode;
      detailValue?: number;
    }
  | { type: "size"; width: number; height: number }
  | { type: "frame" }
  | { type: "fps"; fps: number }
  | { type: "clipboard"; text: string }
  | { type: "clipboard_ack" }
  | { type: "control_notice"; code: string; message?: string }
  | { type: "screen_state"; state: ScrcpyScreenSummary };

function parseCssPx(value: string | undefined): number {
  const n = Number.parseFloat(value ?? "");
  return Number.isFinite(n) ? n : 0;
}

/**
 * 计算视频/图片内容在元素内的真实渲染矩形（视口坐标），
 * 自动扣除 CSS border/padding 与 object-fit: contain 留黑边，避免点击坐标与叠加层偏移。
 */
export function computeMediaContentClientRect(
  el: HTMLElement,
  mediaWidth: number,
  mediaHeight: number,
): { left: number; top: number; width: number; height: number } {
  const rect = el.getBoundingClientRect();
  const style = typeof window !== "undefined" ? window.getComputedStyle(el) : null;
  const insetLeft =
    (el.clientLeft || parseCssPx(style?.borderLeftWidth)) + parseCssPx(style?.paddingLeft);
  const insetRight = parseCssPx(style?.borderRightWidth) + parseCssPx(style?.paddingRight);
  const insetTop =
    (el.clientTop || parseCssPx(style?.borderTopWidth)) + parseCssPx(style?.paddingTop);
  const insetBottom = parseCssPx(style?.borderBottomWidth) + parseCssPx(style?.paddingBottom);
  const innerWidth = Math.max(0, rect.width - insetLeft - insetRight);
  const innerHeight = Math.max(0, rect.height - insetTop - insetBottom);
  const baseLeft = rect.left + insetLeft;
  const baseTop = rect.top + insetTop;

  if (innerWidth <= 0 || innerHeight <= 0 || mediaWidth <= 0 || mediaHeight <= 0) {
    return { left: baseLeft, top: baseTop, width: innerWidth, height: innerHeight };
  }
  const fit = style?.objectFit || "contain";
  if (fit === "fill") {
    return { left: baseLeft, top: baseTop, width: innerWidth, height: innerHeight };
  }
  const mediaRatio = mediaWidth / mediaHeight;
  const boxRatio = innerWidth / innerHeight;
  if (Math.abs(mediaRatio - boxRatio) < 0.005) {
    return { left: baseLeft, top: baseTop, width: innerWidth, height: innerHeight };
  }
  if (boxRatio > mediaRatio) {
    const renderW = innerHeight * mediaRatio;
    return {
      left: baseLeft + (innerWidth - renderW) / 2,
      top: baseTop,
      width: renderW,
      height: innerHeight,
    };
  }
  const renderH = innerWidth / mediaRatio;
  return {
    left: baseLeft,
    top: baseTop + (innerHeight - renderH) / 2,
    width: innerWidth,
    height: renderH,
  };
}

export class ScrcpyWebCodecsPlayer {
  private worker?: Worker;
  private ws?: WebSocket;
  private decoder?: VideoDecoder;
  private ctx: CanvasRenderingContext2D | null = null;
  private pendingFrame?: VideoFrame;
  private renderRafId?: number;
  private configBytes?: Uint8Array;
  private videoCodec: "h264" | "h265" = "h264";
  private codec = FALLBACK_AVC_CODEC;
  private hevcCodec = FALLBACK_HEVC_CODEC;
  private hevcSupported = false;
  private hevcFallbackRequested = false;
  private decodedFramesForCodec = 0;
  private needKeyFrame = true;
  private width = 1080;
  private height = 2400;
  private timestampUs = 0;
  private framesInSec = 0;
  private hasRenderedFrame = false;
  private lastFrameAt = 0;
  private lastQueueResetAt = 0;
  private fpsTimer?: number;
  private reconnectTimer?: number;
  private reconnectAttempts = 0;
  private disposed = false;
  private unbindLifecycle?: () => void;

  constructor(
    private readonly deviceId: string,
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: ScrcpyPlayerCallbacks,
  ) {}

  private buildWsUrl(): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const hevcFlag = this.hevcSupported ? "1" : "0";
    return `${proto}//${window.location.host}/ws/scrcpy/${encodeURIComponent(this.deviceId)}?hevc=${hevcFlag}`;
  }

  private tryStartWorker(): boolean {
    if (
      typeof Worker === "undefined" ||
      typeof OffscreenCanvas === "undefined" ||
      typeof this.canvas.transferControlToOffscreen !== "function" ||
      transferredCanvases.has(this.canvas)
    ) {
      return false;
    }
    try {
      const worker = new Worker(new URL("./scrcpy-worker.ts", import.meta.url), {
        type: "module",
      });
      const offscreen = this.canvas.transferControlToOffscreen();
      transferredCanvases.add(this.canvas);
      worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
        if (this.disposed) {
          return;
        }
        const msg = event.data;
        if (msg.type === "status") {
          this.callbacks.onStatus(
            msg.status,
            formatWorkerStatusDetail(msg.detailCode, msg.detailValue, msg.detail),
          );
        } else if (msg.type === "size") {
          this.width = msg.width;
          this.height = msg.height;
          this.callbacks.onSize(msg.width, msg.height);
        } else if (msg.type === "frame") {
          if (!this.hasRenderedFrame) {
            this.hasRenderedFrame = true;
            this.callbacks.onFrame?.();
          }
        } else if (msg.type === "fps") {
          this.callbacks.onFps(msg.fps);
        } else if (msg.type === "clipboard") {
          this.callbacks.onClipboard(msg.text);
        } else if (msg.type === "clipboard_ack") {
          this.callbacks.onClipboardAck?.();
        } else if (msg.type === "control_notice") {
          this.callbacks.onControlNotice?.(msg.code, msg.message);
        } else if (msg.type === "screen_state") {
          this.callbacks.onScreenState?.(msg.state);
        }
      };
      worker.onerror = (err) => {
        if (!this.disposed) {
          this.callbacks.onStatus("error", err.message || translate("devices.player.workerError"));
        }
      };
      worker.postMessage({ type: "init", wsUrl: this.buildWsUrl(), canvas: offscreen }, [
        offscreen,
      ]);
      this.worker = worker;
      return true;
    } catch {
      return false;
    }
  }

  start(): void {
    if (typeof VideoDecoder === "undefined") {
      this.callbacks.onStatus("unsupported", translate("devices.player.unsupportedWebCodecs"));
      return;
    }
    this.disposed = false;
    this.bindLifecycleListeners();
    void detectHevcDecoderSupport()
      .catch(() => false)
      .then((supported) => {
        if (this.disposed) {
          return;
        }
        this.hevcSupported = supported;
        if (this.tryStartWorker()) {
          return;
        }
        // 降级到主线程 WebCodecs 渲染（如测试环境或不支持 OffscreenCanvas 的浏览器）
        try {
          this.ctx =
            this.canvas.getContext("2d", { alpha: false, desynchronized: true }) ??
            this.canvas.getContext("2d");
        } catch {
          this.ctx = null;
        }
        this.connectSocket();
      });
  }

  private bindLifecycleListeners(): void {
    if (this.unbindLifecycle || typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const handleForeground = () => {
      if (this.disposed || document.visibilityState === "hidden") {
        return;
      }
      if (this.worker) {
        this.worker.postMessage({ type: "foreground" });
        return;
      }
      const ws = this.ws;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        this.reconnectAttempts = 0;
        this.resetDecoder();
        this.connectSocket();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        const stalled = this.lastFrameAt > 0 && Date.now() - this.lastFrameAt > VISIBILITY_STALL_MS;
        if (!this.decoder || this.decoder.state === "closed" || stalled) {
          this.resetDecoder();
          this.resetVideo();
        }
      }
    };
    document.addEventListener("visibilitychange", handleForeground);
    window.addEventListener("pageshow", handleForeground);
    this.unbindLifecycle = () => {
      document.removeEventListener("visibilitychange", handleForeground);
      window.removeEventListener("pageshow", handleForeground);
    };
  }

  private connectSocket(): void {
    if (this.disposed) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    this.callbacks.onStatus(
      "connecting",
      this.reconnectAttempts > 0
        ? translate("devices.player.reconnectingAttempt", { count: this.reconnectAttempts })
        : undefined,
    );
    const ws = new WebSocket(this.buildWsUrl());
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    if (this.fpsTimer === undefined) {
      this.fpsTimer = window.setInterval(() => {
        this.callbacks.onFps(this.framesInSec);
        this.framesInSec = 0;
      }, 1000);
    }

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.callbacks.onStatus("connected");
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.handleTextMessage(event.data);
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        this.handleBinaryFrame(new Uint8Array(event.data));
      }
    };

    ws.onerror = () => {
      this.callbacks.onStatus("error", translate("devices.player.wsError"));
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = undefined;
      }
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined) {
      return;
    }
    this.reconnectAttempts += 1;
    const delayMs = Math.min(8000, 1000 * 2 ** (this.reconnectAttempts - 1));
    this.callbacks.onStatus(
      "disconnected",
      translate("devices.player.reconnectInSec", { sec: Math.round(delayMs / 1000) }),
    );
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      this.resetDecoder();
      this.connectSocket();
    }, delayMs);
  }

  stop(): void {
    this.disposed = true;
    this.unbindLifecycle?.();
    this.unbindLifecycle = undefined;
    if (this.worker) {
      try {
        this.worker.postMessage({ type: "stop" });
      } catch {
        // Ignore postMessage failure on shutdown
      }
      this.worker.terminate();
      this.worker = undefined;
    }
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.fpsTimer !== undefined) {
      clearInterval(this.fpsTimer);
      this.fpsTimer = undefined;
    }
    this.clearPendingFrame();
    this.ws?.close();
    this.ws = undefined;
    if (this.decoder && this.decoder.state !== "closed") {
      this.decoder.close();
    }
    this.decoder = undefined;
  }

  private clearPendingFrame(): void {
    if (this.renderRafId !== undefined) {
      cancelAnimationFrame(this.renderRafId);
      this.renderRafId = undefined;
    }
    if (this.pendingFrame) {
      this.pendingFrame.close();
      this.pendingFrame = undefined;
    }
  }

  sendCommand(payload: Record<string, unknown>): void {
    if (this.worker) {
      this.worker.postMessage({ type: "send_json", payload });
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private sendBinaryControl(data: ArrayBuffer): void {
    if (this.worker) {
      this.worker.postMessage({ type: "send_bin", data }, [data]);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  pressBack(): void {
    this.sendCommand({ type: "back" });
    this.callbacks.onUserGesture?.({ kind: "back", ts: Date.now() });
  }

  pressHome(): void {
    this.sendCommand({ type: "home" });
    this.callbacks.onUserGesture?.({ kind: "home", ts: Date.now() });
  }

  pressAppSwitch(): void {
    this.sendCommand({ type: "app_switch" });
  }

  pressVolumeUp(): void {
    this.sendCommand({ type: "volume_up" });
  }

  pressVolumeDown(): void {
    this.sendCommand({ type: "volume_down" });
  }

  expandNotifications(): void {
    this.sendCommand({ type: "expand_notifications" });
  }

  collapsePanels(): void {
    this.sendCommand({ type: "collapse_panels" });
  }

  rotateDevice(): void {
    this.sendCommand({ type: "rotate" });
  }

  pressWakeup(): void {
    this.sendCommand({ type: "wakeup" });
  }

  unlock(): void {
    this.sendCommand({ type: "unlock" });
  }

  setDisplayPower(on: boolean): void {
    this.sendCommand({ type: "power", on });
  }

  resetVideo(): void {
    this.sendCommand({ type: "reset_video" });
  }

  sendClipboard(text: string, paste = true): void {
    this.sendCommand({ type: "clipboard:set", text, paste });
    if (paste && text) {
      this.callbacks.onUserGesture?.({ kind: "input_text", text, ts: Date.now() });
    }
  }

  sendKey(action: number, keycode: number, metastate = 0): void {
    this.sendCommand(
      metastate ? { type: "key", action, keycode, metastate } : { type: "key", action, keycode },
    );
  }

  /**
   * 计算视频内容在 canvas 元素内的真实渲染区域，自动扣除边框与 object-fit: contain 黑边。
   */
  private getContentRect(canvas: HTMLCanvasElement): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    return computeMediaContentClientRect(canvas, this.width, this.height);
  }

  private mapClientToDevice(
    canvas: HTMLCanvasElement,
    clientX: number,
    clientY: number,
  ): { x: number; y: number; nx: number; ny: number } | null {
    const box = this.getContentRect(canvas);
    if (box.width <= 0 || box.height <= 0) {
      return null;
    }
    const nx = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
    const ny = Math.max(0, Math.min(1, (clientY - box.top) / box.height));
    return {
      x: Math.round(nx * this.width),
      y: Math.round(ny * this.height),
      nx,
      ny,
    };
  }

  /**
   * 绑定画布的完整鼠标、触控与桌面键盘交互：
   * - 左键/触屏：ACTION_DOWN / MOVE（rAF 合并）/ UP / CANCEL + 二进制帧直发 + 本地触控反馈
   * - 右键（contextmenu）：返回键
   * - 滚轮按压（中键 auxclick）：Home 键回桌面
   * - 滚轮/触控板滑动（wheel）：rAF 累加合并后发送 9 字节二进制滚轮帧
   * - Ctrl+滚轮 / 触控板双指捏合（wheel + ctrlKey）：双指对称触控帧模拟原生缩放
   * - 聚焦画布时的桌面键盘直输、macOS Cmd 快捷键与中文 IME 直打
   */
  bindCanvasEvents(
    canvas: HTMLCanvasElement,
    options?: { keyTarget?: HTMLInputElement | null },
  ): () => void {
    const keyTarget = options?.keyTarget ?? null;
    const activePointers = new Map<
      number,
      { x: number; y: number; startNx: number; startNy: number; downAt: number }
    >();
    const pendingMoves = new Map<number, { x: number; y: number }>();
    let moveRafId: number | undefined;

    let wheelPendingX = 0;
    let wheelPendingY = 0;
    let wheelLastClientX = 0;
    let wheelLastClientY = 0;
    let wheelRafId: number | undefined;

    let wheelGestureAccumX = 0;
    let wheelGestureAccumY = 0;
    let wheelGestureClientX = 0;
    let wheelGestureClientY = 0;
    let wheelGestureTimer: number | undefined;

    let pinchState: {
      cx: number;
      cy: number;
      radius: number;
      minRadius: number;
      maxRadius: number;
      dirty: boolean;
    } | null = null;
    let pinchRafId: number | undefined;
    let pinchEndTimer: number | undefined;
    let isImeComposing = false;

    const flushMoves = () => {
      moveRafId = undefined;
      for (const [pointerId, pt] of pendingMoves) {
        this.sendTouchPoint(SCRCPY_ACTION_MOVE, pt.x, pt.y, pointerId);
      }
      pendingMoves.clear();
    };

    const flushWheel = () => {
      wheelRafId = undefined;
      const dx = wheelPendingX;
      const dy = wheelPendingY;
      wheelPendingX = 0;
      wheelPendingY = 0;
      if (dx === 0 && dy === 0) {
        return;
      }
      this.sendScroll(wheelLastClientX, wheelLastClientY, dx, dy);
    };

    const flushWheelGesture = () => {
      wheelGestureTimer = undefined;
      const dx = wheelGestureAccumX;
      const dy = wheelGestureAccumY;
      wheelGestureAccumX = 0;
      wheelGestureAccumY = 0;
      if (!this.callbacks.onUserGesture || Math.hypot(dx, dy) < 24) {
        return;
      }
      const mapped = this.mapClientToDevice(canvas, wheelGestureClientX, wheelGestureClientY);
      if (!mapped) {
        return;
      }
      const clampNorm = (v: number) => Math.max(0.08, Math.min(0.92, v));
      const shiftX = Math.max(-0.45, Math.min(0.45, -dx / Math.max(360, this.width * 0.8)));
      const shiftY = Math.max(-0.45, Math.min(0.45, -dy / Math.max(600, this.height * 0.6)));
      const nx = clampNorm(mapped.nx);
      const ny = clampNorm(mapped.ny);
      const nx2 = clampNorm(nx + shiftX);
      const ny2 = clampNorm(ny + shiftY);
      if (Math.hypot(nx2 - nx, ny2 - ny) < 0.02) {
        return;
      }
      this.callbacks.onUserGesture({
        kind: "swipe",
        nx,
        ny,
        nx2,
        ny2,
        durationMs: 260,
        ts: Date.now(),
      });
    };

    const flushPinch = () => {
      pinchRafId = undefined;
      if (!pinchState?.dirty) {
        return;
      }
      pinchState.dirty = false;
      const pts = computePinchPoints(
        pinchState.cx,
        pinchState.cy,
        pinchState.radius,
        this.width,
        this.height,
      );
      this.sendTouchPoint(SCRCPY_ACTION_MOVE, pts.x1, pts.y1, PINCH_POINTER_A);
      this.sendTouchPoint(SCRCPY_ACTION_MOVE, pts.x2, pts.y2, PINCH_POINTER_B);
    };

    const endPinch = (action: number) => {
      if (pinchEndTimer !== undefined) {
        window.clearTimeout(pinchEndTimer);
        pinchEndTimer = undefined;
      }
      if (pinchRafId !== undefined) {
        cancelAnimationFrame(pinchRafId);
        pinchRafId = undefined;
      }
      if (!pinchState) {
        return;
      }
      const pts = computePinchPoints(
        pinchState.cx,
        pinchState.cy,
        pinchState.radius,
        this.width,
        this.height,
      );
      pinchState = null;
      this.sendTouchPoint(action, pts.x1, pts.y1, PINCH_POINTER_A);
      this.sendTouchPoint(action, pts.x2, pts.y2, PINCH_POINTER_B);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) {
        if (e.button === 1) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      if (e.pointerType === "mouse") {
        try {
          (keyTarget ?? canvas).focus({ preventScroll: true });
        } catch {
          // Ignore focus errors
        }
      }
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore unsupported pointer capture
      }
      const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY);
      if (!mapped) {
        return;
      }
      activePointers.set(e.pointerId, {
        x: mapped.x,
        y: mapped.y,
        startNx: mapped.nx,
        startNy: mapped.ny,
        downAt: Date.now(),
      });
      this.callbacks.onTouchFeedback?.(mapped.nx, mapped.ny);
      this.sendTouchPoint(SCRCPY_ACTION_DOWN, mapped.x, mapped.y, e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      const prev = activePointers.get(e.pointerId);
      if (!prev) {
        return;
      }
      const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY);
      if (!mapped) {
        return;
      }
      if (prev.x === mapped.x && prev.y === mapped.y) {
        return;
      }
      prev.x = mapped.x;
      prev.y = mapped.y;
      pendingMoves.set(e.pointerId, { x: mapped.x, y: mapped.y });
      if (moveRafId === undefined) {
        moveRafId = requestAnimationFrame(flushMoves);
      }
    };

    const finishPointer = (e: PointerEvent, action: number) => {
      const tracked = activePointers.get(e.pointerId);
      if (!tracked) {
        return;
      }
      const pending = pendingMoves.get(e.pointerId);
      if (pending) {
        pendingMoves.delete(e.pointerId);
        this.sendTouchPoint(SCRCPY_ACTION_MOVE, pending.x, pending.y, e.pointerId);
      }
      activePointers.delete(e.pointerId);
      if (canvas.hasPointerCapture(e.pointerId)) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY);
      const x = mapped?.x ?? tracked.x;
      const y = mapped?.y ?? tracked.y;
      this.sendTouchPoint(action, x, y, e.pointerId);
      if (action === SCRCPY_ACTION_UP && this.callbacks.onUserGesture) {
        const endNx = mapped?.nx ?? tracked.startNx;
        const endNy = mapped?.ny ?? tracked.startNy;
        const dist = Math.hypot(endNx - tracked.startNx, endNy - tracked.startNy);
        const now = Date.now();
        if (dist > 0.018) {
          this.callbacks.onUserGesture({
            kind: "swipe",
            nx: tracked.startNx,
            ny: tracked.startNy,
            nx2: endNx,
            ny2: endNy,
            durationMs: Math.max(80, Math.min(2500, now - tracked.downAt)),
            ts: now,
          });
        } else {
          this.callbacks.onUserGesture({
            kind: "tap",
            nx: endNx,
            ny: endNy,
            ts: now,
          });
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_UP);
    const onPointerCancel = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_CANCEL);
    const onLostCapture = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_CANCEL);

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
      }
    };

    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        this.pressHome();
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      this.pressBack();
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? 120 : 1;
      const scaledX = e.deltaX * scale;
      const scaledY = e.deltaY * scale;

      // Ctrl + 滚轮 或 macOS 触控板双指捏合：用双指对称触控帧模拟原生 Pinch-to-Zoom
      if (e.ctrlKey && this.width > 0 && this.height > 0) {
        const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY);
        if (!mapped) {
          return;
        }
        const shortSide = Math.min(this.width, this.height);
        const minRadius = Math.max(16, Math.round(shortSide * 0.04));
        const maxRadius = Math.max(minRadius + 24, Math.floor(this.width * 0.44));
        const initRadius = Math.max(
          minRadius + 16,
          Math.min(maxRadius - 16, Math.round(shortSide * 0.18)),
        );

        if (!pinchState) {
          pinchState = {
            cx: mapped.x,
            cy: mapped.y,
            radius: initRadius,
            minRadius,
            maxRadius,
            dirty: false,
          };
          const startPts = computePinchPoints(
            pinchState.cx,
            pinchState.cy,
            pinchState.radius,
            this.width,
            this.height,
          );
          this.sendTouchPoint(SCRCPY_ACTION_DOWN, startPts.x1, startPts.y1, PINCH_POINTER_A);
          this.sendTouchPoint(SCRCPY_ACTION_DOWN, startPts.x2, startPts.y2, PINCH_POINTER_B);
        }

        const stepPx = -scaledY * Math.max(0.8, shortSide / 420);
        const nextRadius = Math.max(
          pinchState.minRadius,
          Math.min(pinchState.maxRadius, pinchState.radius + stepPx),
        );
        if (Math.abs(nextRadius - pinchState.radius) >= 0.5) {
          pinchState.radius = nextRadius;
          pinchState.dirty = true;
          if (pinchRafId === undefined) {
            pinchRafId = requestAnimationFrame(flushPinch);
          }
        }
        if (pinchEndTimer !== undefined) {
          window.clearTimeout(pinchEndTimer);
        }
        pinchEndTimer = window.setTimeout(() => endPinch(SCRCPY_ACTION_UP), PINCH_END_IDLE_MS);
        return;
      }

      wheelPendingX += scaledX;
      wheelPendingY += scaledY;
      wheelLastClientX = e.clientX;
      wheelLastClientY = e.clientY;
      if (wheelRafId === undefined) {
        wheelRafId = requestAnimationFrame(flushWheel);
      }
      if (this.callbacks.onUserGesture) {
        wheelGestureAccumX += scaledX;
        wheelGestureAccumY += scaledY;
        wheelGestureClientX = e.clientX;
        wheelGestureClientY = e.clientY;
        if (wheelGestureTimer !== undefined) {
          window.clearTimeout(wheelGestureTimer);
        }
        wheelGestureTimer = window.setTimeout(flushWheelGesture, 180);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || isImeComposing || e.key === "Process" || e.keyCode === 229) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.pressBack();
        return;
      }
      const mapped = mapDomKeyToAndroidKeycode(e);
      if (!mapped) {
        return;
      }
      e.preventDefault();
      this.sendKey(0, mapped.keycode, mapped.metastate);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        isImeComposing ||
        e.key === "Process" ||
        e.keyCode === 229 ||
        e.key === "Escape"
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        return;
      }
      const mapped = mapDomKeyToAndroidKeycode(e);
      if (!mapped) {
        return;
      }
      e.preventDefault();
      this.sendKey(1, mapped.keycode, mapped.metastate);
    };

    const onCompositionStart = () => {
      isImeComposing = true;
    };

    const onCompositionEnd = (e: CompositionEvent) => {
      isImeComposing = false;
      const text = e.data || keyTarget?.value || "";
      if (keyTarget) {
        keyTarget.value = "";
      }
      if (text) {
        this.sendClipboard(text, true);
      }
    };

    const onImeInput = (e: Event) => {
      if (isImeComposing || !keyTarget) {
        return;
      }
      const inputEvent = e as InputEvent;
      if (inputEvent.isComposing || inputEvent.inputType === "insertCompositionText") {
        return;
      }
      const text = keyTarget.value;
      keyTarget.value = "";
      if (text) {
        this.sendClipboard(text, true);
      }
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerCancel);
    canvas.addEventListener("lostpointercapture", onLostCapture);
    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("auxclick", onAuxClick);
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("keyup", onKeyUp);
    if (keyTarget) {
      keyTarget.addEventListener("keydown", onKeyDown);
      keyTarget.addEventListener("keyup", onKeyUp);
      keyTarget.addEventListener("compositionstart", onCompositionStart);
      keyTarget.addEventListener("compositionend", onCompositionEnd);
      keyTarget.addEventListener("input", onImeInput);
    }

    return () => {
      if (moveRafId !== undefined) {
        cancelAnimationFrame(moveRafId);
      }
      if (wheelRafId !== undefined) {
        cancelAnimationFrame(wheelRafId);
      }
      if (wheelGestureTimer !== undefined) {
        window.clearTimeout(wheelGestureTimer);
      }
      endPinch(SCRCPY_ACTION_CANCEL);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onLostCapture);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("auxclick", onAuxClick);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("keyup", onKeyUp);
      if (keyTarget) {
        keyTarget.removeEventListener("keydown", onKeyDown);
        keyTarget.removeEventListener("keyup", onKeyUp);
        keyTarget.removeEventListener("compositionstart", onCompositionStart);
        keyTarget.removeEventListener("compositionend", onCompositionEnd);
        keyTarget.removeEventListener("input", onImeInput);
        keyTarget.value = "";
      }
    };
  }

  private sendTouchPoint(action: number, x: number, y: number, pointerId = 1): void {
    this.sendBinaryControl(encodeTouchBinary(action, pointerId, x, y));
  }

  sendTouch(action: number, clientX: number, clientY: number, pointerId = 1): void {
    const mapped = this.mapClientToDevice(this.canvas, clientX, clientY);
    if (!mapped) {
      return;
    }
    this.sendTouchPoint(action, mapped.x, mapped.y, pointerId);
  }

  sendScroll(clientX: number, clientY: number, deltaX: number, deltaY: number): void {
    const mapped = this.mapClientToDevice(this.canvas, clientX, clientY);
    if (!mapped) {
      return;
    }
    const hscroll = Math.max(-16, Math.min(16, -deltaX / 24));
    const vscroll = Math.max(-16, Math.min(16, -deltaY / 24));
    this.sendBinaryControl(encodeScrollBinary(mapped.x, mapped.y, hscroll, vscroll));
  }

  private handleTextMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as {
        type: string;
        width?: number;
        height?: number;
        codec?: "h264" | "h265";
        text?: string;
        code?: string;
        message?: string;
      };
      if (msg.codec === "h264" || msg.codec === "h265") {
        if (this.videoCodec !== msg.codec) {
          this.videoCodec = msg.codec;
          this.decodedFramesForCodec = 0;
          if (msg.codec === "h264") {
            this.hevcFallbackRequested = false;
          }
          this.resetDecoder();
        }
      }
      if ((msg.type === "hello" || msg.type === "video_size") && msg.width && msg.height) {
        this.width = msg.width;
        this.height = msg.height;
        this.canvas.width = msg.width;
        this.canvas.height = msg.height;
        this.callbacks.onSize(msg.width, msg.height);
      } else if (msg.type === "stream_ready") {
        this.callbacks.onStatus("connected", translate("devices.player.streamReady"));
      } else if (msg.type === "stream_stopped") {
        this.callbacks.onStatus("disconnected", translate("devices.player.streamStopped"));
      } else if (msg.type === "clipboard" && msg.text !== undefined) {
        this.callbacks.onClipboard(msg.text);
      } else if (msg.type === "ack_clipboard" || msg.type === "clipboard_sent") {
        this.callbacks.onClipboardAck?.();
      } else if (msg.type === "screen_state") {
        this.callbacks.onScreenState?.(msg as unknown as ScrcpyScreenSummary);
      } else if (msg.type === "control_notice" && msg.code) {
        this.callbacks.onControlNotice?.(msg.code, msg.message);
      } else if (msg.type === "control_error" || msg.type === "stream_error") {
        this.callbacks.onStatus("error", msg.message);
      }
    } catch {
      // Ignore malformed control ack
    }
  }

  private resetDecoder(): void {
    this.clearPendingFrame();
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // Ignore decoder cleanup errors
      }
      this.decoder = undefined;
    }
    this.needKeyFrame = true;
  }

  private scheduleRender(frame: VideoFrame): void {
    if (this.pendingFrame) {
      this.pendingFrame.close();
    }
    this.pendingFrame = frame;
    if (this.renderRafId !== undefined) {
      return;
    }
    this.renderRafId = requestAnimationFrame(() => {
      this.renderRafId = undefined;
      const latest = this.pendingFrame;
      this.pendingFrame = undefined;
      if (!latest) {
        return;
      }
      try {
        if (
          this.canvas.width !== latest.displayWidth ||
          this.canvas.height !== latest.displayHeight
        ) {
          this.canvas.width = latest.displayWidth;
          this.canvas.height = latest.displayHeight;
          this.width = latest.displayWidth;
          this.height = latest.displayHeight;
          this.callbacks.onSize(latest.displayWidth, latest.displayHeight);
        }
        this.ctx?.drawImage(latest, 0, 0);
        if (!this.hasRenderedFrame) {
          this.hasRenderedFrame = true;
          this.callbacks.onFrame?.();
        }
      } finally {
        latest.close();
      }
    });
  }

  private ensureDecoder(): void {
    if (this.decoder && this.decoder.state === "configured") {
      return;
    }
    if (!this.ctx) {
      this.ctx =
        this.canvas.getContext("2d", { alpha: false, desynchronized: true }) ??
        this.canvas.getContext("2d");
    }
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.decoder !== decoder || this.disposed) {
          frame.close();
          return;
        }
        this.lastFrameAt = Date.now();
        this.framesInSec += 1;
        this.decodedFramesForCodec += 1;
        this.scheduleRender(frame);
      },
      error: (err) => {
        if (this.decoder !== decoder) {
          return;
        }
        this.resetDecoder();
        if (
          this.videoCodec === "h265" &&
          this.decodedFramesForCodec === 0 &&
          !this.hevcFallbackRequested
        ) {
          this.hevcFallbackRequested = true;
          this.sendCommand({ type: "fallback_h264" });
          this.callbacks.onStatus("connecting", translate("devices.player.hevcFallbackDecode"));
          return;
        }
        this.resetVideo();
        this.callbacks.onStatus("error", err.message);
      },
    });
    const isHevc = this.videoCodec === "h265";
    const codecStr = isHevc
      ? this.hevcCodec || FALLBACK_HEVC_CODEC
      : this.codec || FALLBACK_AVC_CODEC;
    const baseConfig: Record<string, unknown> = {
      codec: codecStr,
      optimizeForLatency: true,
      ...(isHevc ? { hevc: { format: "annexb" } } : { avc: { format: "annexb" } }),
    };
    try {
      decoder.configure({
        ...baseConfig,
        hardwareAcceleration: "prefer-hardware",
      } as unknown as VideoDecoderConfig);
    } catch {
      try {
        decoder.configure(baseConfig as unknown as VideoDecoderConfig);
      } catch {
        try {
          decoder.configure({
            codec: codecStr,
            optimizeForLatency: true,
          } as VideoDecoderConfig);
        } catch (cfgErr) {
          if (isHevc && !this.hevcFallbackRequested) {
            this.hevcFallbackRequested = true;
            decoder.close();
            this.sendCommand({ type: "fallback_h264" });
            this.callbacks.onStatus("connecting", translate("devices.player.hevcFallbackConfig"));
            return;
          }
          throw cfgErr;
        }
      }
    }
    this.decoder = decoder;
  }

  private handleBinaryFrame(frame: Uint8Array): void {
    if (frame.byteLength < 2) {
      return;
    }
    const frameType = frame[0];
    const payload = frame.subarray(1);

    if (frameType === FRAME_CONFIG) {
      this.configBytes = new Uint8Array(payload);
      if (this.videoCodec === "h265") {
        this.hevcCodec = extractHevcCodecFromConfig(this.configBytes);
      } else {
        this.codec = extractAvcCodecFromConfig(this.configBytes);
      }
      if (this.decoder) {
        this.resetDecoder();
      } else {
        this.needKeyFrame = true;
      }
      return;
    }

    if (!this.configBytes) {
      return;
    }

    const isKey = frameType === FRAME_KEY;
    if (this.needKeyFrame && !isKey) {
      return;
    }

    this.ensureDecoder();
    if (this.decoder?.state !== "configured") {
      return;
    }

    if (!isKey && this.decoder.decodeQueueSize > MAX_DECODE_QUEUE_SIZE) {
      this.needKeyFrame = true;
      const now = Date.now();
      if (now - this.lastQueueResetAt >= QUEUE_RESET_COOLDOWN_MS) {
        this.lastQueueResetAt = now;
        this.resetVideo();
      }
      return;
    }

    let chunkData = payload;
    if (isKey) {
      const merged = new Uint8Array(this.configBytes.byteLength + payload.byteLength);
      merged.set(this.configBytes, 0);
      merged.set(payload, this.configBytes.byteLength);
      chunkData = merged;
      this.needKeyFrame = false;
    }

    this.timestampUs += 16_667;
    this.decoder.decode(
      new EncodedVideoChunk({
        type: isKey ? "key" : "delta",
        timestamp: this.timestampUs,
        data: chunkData,
      }),
    );
  }
}
