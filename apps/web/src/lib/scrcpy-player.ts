import type { RecordedUserGesture, ScrcpyScreenSummary } from "./api/types.js";
import { translate } from "./i18n/index.js";
import { ScrcpyAudioPlayer } from "./scrcpy-audio.js";
import {
  detectHevcDecoderSupport,
  encodeScrollBinary,
  encodeTouchBinary,
  extractAvcCodecFromConfig,
  extractHevcCodecFromConfig,
} from "./scrcpy-codec.js";
import {
  ScrcpyDecodeSession,
  type ScrcpyEngineOutEvent,
  type ScrcpyStatusDetailCode,
  type ScrcpyStatusPhase,
  type ScrcpyTelemetry,
} from "./scrcpy-engine.js";
import { ScrcpyMp4Recorder } from "./scrcpy-mp4-recorder.js";

export type { ScrcpyStatusDetailCode, ScrcpyStatusPhase, ScrcpyTelemetry };
export { extractAvcCodecFromConfig, extractHevcCodecFromConfig };

export interface ScrcpyStatusEvent {
  status: ScrcpyStatusPhase;
  detail?: string;
  detailCode?: ScrcpyStatusDetailCode;
  detailValue?: number;
  attempt?: number;
}

export interface ScrcpyPlayerCallbacks {
  onStatus: (status: ScrcpyStatusPhase, detail?: string) => void;
  onStatusEvent?: (event: ScrcpyStatusEvent) => void;
  onControlError?: (message: string) => void;
  onSize: (width: number, height: number) => void;
  onFrame?: () => void;
  onClipboard: (text: string) => void;
  onClipboardAck?: (source?: "clipboard" | "ime") => void;
  onControlNotice?: (code: string, message?: string) => void;
  onScreenState?: (state: ScrcpyScreenSummary) => void;
  onAudioState?: (available: boolean) => void;
  onTouchFeedback?: (nx: number, ny: number) => void;
  onUserGesture?: (gesture: RecordedUserGesture) => void;
  onFps: (fps: number) => void;
  onTelemetry?: (telemetry: ScrcpyTelemetry) => void;
}

const MAX_CLIPBOARD_TEXT_BYTES = (1 << 18) - 14;
const WORKER_STOP_ACK_TIMEOUT_MS = 50;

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

/**
 * 触控诊断开关：在浏览器控制台执行 `localStorage.setItem("pilot:touch-debug", "1")` 后刷新页面开启，
 * 会以 `[pilot-touch]` 前缀输出起手坐标、吸附、pointercancel 与页面打断事件，便于复现偶发的手势失效。
 */
function touchDebug(event: string, detail?: Record<string, unknown>): void {
  try {
    if (typeof localStorage === "undefined" || localStorage.getItem("pilot:touch-debug") !== "1") {
      return;
    }
    console.debug(`[pilot-touch] ${event}`, detail ?? {});
  } catch {
    // Ignore storage access errors
  }
}

/** 触屏起手距边缘不超过该比例时，DOWN 吸附到真实屏幕边缘（对齐 Android 边缘手势热区） */
const TOUCH_EDGE_SNAP_RATIO = 0.05;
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

function formatStatusDetail(
  detailCode?: ScrcpyStatusDetailCode,
  detailValue?: number,
  detail?: string,
  attempt?: number,
): string | undefined {
  switch (detailCode) {
    case "unsupported_worker_webcodecs":
      return translate("devices.player.unsupportedWorkerWebCodecs");
    case "reconnecting_attempt":
      return translate("devices.player.reconnectingAttempt", {
        count: detailValue ?? attempt ?? 1,
      });
    case "server_reconnecting":
      return translate("devices.player.serverReconnecting", {
        sec: detailValue ?? 2,
        count: attempt ?? 1,
      });
    case "reconnect_exhausted":
      return translate("devices.player.reconnectExhausted");
    case "policy_off":
      return translate("devices.player.policyOff");
    case "virtual_display_unsupported":
      return translate("devices.player.virtualDisplayUnsupported");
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
    case "hw_fallback_software":
      return translate("devices.player.hwFallbackSoftware");
    default:
      return detail;
  }
}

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
  private localSession?: ScrcpyDecodeSession;
  private hevcSupported = false;
  private width = 1080;
  private height = 2400;
  private disposed = false;
  private unbindLifecycle?: () => void;
  private audioPlayer?: ScrcpyAudioPlayer;
  private audioEnabled = false;
  private mp4Recorder: ScrcpyMp4Recorder | null = null;
  private maxRenderFps: number | null = null;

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

  private emitStatus(
    status: ScrcpyStatusPhase,
    detail?: string,
    detailCode?: ScrcpyStatusDetailCode,
    detailValue?: number,
    attempt?: number,
  ): void {
    this.callbacks.onStatus(status, detail);
    this.callbacks.onStatusEvent?.({ status, detail, detailCode, detailValue, attempt });
  }

  private handleEngineEvent(msg: ScrcpyEngineOutEvent): void {
    if (this.disposed) {
      return;
    }
    if (msg.type === "status") {
      const formatted = formatStatusDetail(
        msg.detailCode,
        msg.detailValue,
        msg.detail,
        msg.attempt,
      );
      this.emitStatus(msg.status, formatted, msg.detailCode, msg.detailValue, msg.attempt);
    } else if (msg.type === "control_error") {
      this.callbacks.onControlError?.(msg.message);
    } else if (msg.type === "size") {
      this.width = msg.width;
      this.height = msg.height;
      this.callbacks.onSize(msg.width, msg.height);
    } else if (msg.type === "frame") {
      this.callbacks.onFrame?.();
    } else if (msg.type === "fps") {
      this.callbacks.onFps(msg.fps);
    } else if (msg.type === "telemetry") {
      this.callbacks.onTelemetry?.(msg.telemetry);
    } else if (msg.type === "clipboard") {
      this.callbacks.onClipboard(msg.text);
    } else if (msg.type === "clipboard_ack") {
      this.callbacks.onClipboardAck?.(msg.source);
    } else if (msg.type === "control_notice") {
      this.callbacks.onControlNotice?.(msg.code, msg.message);
    } else if (msg.type === "screen_state") {
      this.callbacks.onScreenState?.(msg.state);
    } else if (msg.type === "audio_state") {
      this.callbacks.onAudioState?.(msg.available);
      if (msg.available && this.audioEnabled) {
        this.sendCommand({ type: "audio", enabled: true });
      }
    } else if (msg.type === "audio_packet") {
      if (this.audioEnabled) {
        this.audioPlayer?.feed(msg.isConfig, msg.payload);
      }
      this.mp4Recorder?.addAudioFrame(msg.isConfig, msg.tsMs, msg.payload);
    } else if (msg.type === "record_video") {
      this.mp4Recorder?.addVideoFrame(msg);
    }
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
      worker.onmessage = (event: MessageEvent<ScrcpyEngineOutEvent>) => {
        this.handleEngineEvent(event.data);
      };
      worker.onerror = (err) => {
        if (!this.disposed) {
          this.emitStatus("error", err.message || translate("devices.player.workerError"));
        }
      };
      worker.postMessage({ type: "init", wsUrl: this.buildWsUrl(), canvas: offscreen }, [
        offscreen,
      ]);
      if (this.maxRenderFps !== null) {
        worker.postMessage({ type: "render_fps_cap", fps: this.maxRenderFps });
      }
      this.worker = worker;
      return true;
    } catch {
      return false;
    }
  }

  start(): void {
    if (typeof VideoDecoder === "undefined") {
      this.emitStatus("unsupported", translate("devices.player.unsupportedWebCodecs"));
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
        // 已 transferControlToOffscreen 的画布不可回退到主线程 getContext("2d")，显式报错防止假连接黑屏
        if (transferredCanvases.has(this.canvas)) {
          this.emitStatus("error", translate("devices.player.workerError"));
          return;
        }
        // 降级到主线程 WebCodecs 渲染，与 Worker 共享同一套 ScrcpyDecodeSession 状态机
        const session = new ScrcpyDecodeSession(
          this.buildWsUrl(),
          this.canvas,
          (evt) => this.handleEngineEvent(evt),
          "unsupported_worker_webcodecs",
        );
        this.localSession = session;
        if (this.maxRenderFps !== null) {
          session.setMaxRenderFps(this.maxRenderFps);
        }
        session.start();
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
      this.localSession?.handleForeground();
    };
    document.addEventListener("visibilitychange", handleForeground);
    window.addEventListener("pageshow", handleForeground);
    this.unbindLifecycle = () => {
      document.removeEventListener("visibilitychange", handleForeground);
      window.removeEventListener("pageshow", handleForeground);
    };
  }

  stop(): void {
    this.disposed = true;
    this.audioEnabled = false;
    this.audioPlayer?.stop();
    this.audioPlayer = undefined;
    this.mp4Recorder = null;
    this.unbindLifecycle?.();
    this.unbindLifecycle = undefined;
    if (this.worker) {
      const worker = this.worker;
      this.worker = undefined;
      let terminated = false;
      const finish = () => {
        if (terminated) return;
        terminated = true;
        clearTimeout(killTimer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
      };
      const killTimer = setTimeout(finish, WORKER_STOP_ACK_TIMEOUT_MS);
      worker.onmessage = (event: MessageEvent<ScrcpyEngineOutEvent>) => {
        if (event.data?.type === "stopped") {
          finish();
        }
      };
      worker.onerror = finish;
      try {
        worker.postMessage({ type: "stop" });
      } catch {
        finish();
      }
    }
    if (this.localSession) {
      this.localSession.stop();
      this.localSession = undefined;
    }
  }

  sendCommand(payload: Record<string, unknown>): void {
    if (this.worker) {
      this.worker.postMessage({ type: "send_json", payload });
      return;
    }
    this.localSession?.sendJson(payload);
  }

  private sendBinaryControl(data: ArrayBuffer): void {
    if (this.worker) {
      this.worker.postMessage({ type: "send_bin", data }, [data]);
      return;
    }
    this.localSession?.sendBinary(data);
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

  /** 动态设置前端画布上屏帧率上限（仅节流 drawImage，不影响 H.264/H.265 解码参考链）；传 null 恢复满帧率。 */
  setMaxRenderFps(fps: number | null): void {
    this.maxRenderFps = fps;
    if (this.worker) {
      this.worker.postMessage({ type: "render_fps_cap", fps });
      return;
    }
    this.localSession?.setMaxRenderFps(fps);
  }

  /** 开启/关闭投屏实时音频播放（需在用户点击手势中调用以激活 AudioContext）。 */
  setAudioEnabled(enabled: boolean): boolean {
    if (enabled) {
      if (!ScrcpyAudioPlayer.isSupported()) {
        return false;
      }
      if (!this.audioPlayer) {
        this.audioPlayer = new ScrcpyAudioPlayer();
      }
      if (!this.audioPlayer.start()) {
        return false;
      }
      this.audioEnabled = true;
      this.sendCommand({ type: "audio", enabled: true });
      return true;
    }
    this.audioEnabled = false;
    this.audioPlayer?.stop();
    this.sendCommand({ type: "audio", enabled: false });
    return true;
  }

  /** 开始前端零转码 MP4 录屏；若已开启声音则自动附带 Opus 音轨。 */
  startRecording(): boolean {
    if (this.disposed || this.mp4Recorder) {
      return false;
    }
    this.mp4Recorder = new ScrcpyMp4Recorder({ includeAudio: this.audioEnabled });
    if (this.worker) {
      this.worker.postMessage({ type: "record_tap", enabled: true });
    } else {
      this.localSession?.setRecordTap(true);
    }
    return true;
  }

  /** 结束录屏并封装返回 `.mp4` Blob；尚未收到有效关键帧时返回 null。 */
  stopRecording(): Blob | null {
    if (this.worker) {
      this.worker.postMessage({ type: "record_tap", enabled: false });
    } else {
      this.localSession?.setRecordTap(false);
    }
    const rec = this.mp4Recorder;
    this.mp4Recorder = null;
    return rec?.finish() ?? null;
  }

  sendClipboard(text: string, paste = true, source: "clipboard" | "ime" = "clipboard"): void {
    const byteLen =
      typeof TextEncoder !== "undefined" ? new TextEncoder().encode(text).byteLength : text.length;
    if (byteLen > MAX_CLIPBOARD_TEXT_BYTES) {
      this.callbacks.onControlError?.(translate("devices.player.clipboardTooLarge"));
      return;
    }
    this.sendCommand({ type: "clipboard:set", text, paste, source });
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
    allowOutside = true,
    edgeTolerancePx = 0,
    cachedBox?: { left: number; top: number; width: number; height: number },
  ): { x: number; y: number; nx: number; ny: number } | null {
    const box = cachedBox ?? this.getContentRect(canvas);
    if (box.width <= 0 || box.height <= 0) {
      return null;
    }
    // 起手落在 object-fit: contain 黑边区域时拒绝映射，但触屏允许极小边缘容差以防全屏亚像素偏移吞掉边缘侧滑
    if (
      !allowOutside &&
      (clientX < box.left - edgeTolerancePx ||
        clientX > box.left + box.width + edgeTolerancePx ||
        clientY < box.top - edgeTolerancePx ||
        clientY > box.top + box.height + edgeTolerancePx)
    ) {
      return null;
    }
    const rawNx = (clientX - box.left) / box.width;
    const rawNy = (clientY - box.top) / box.height;
    const nx = Math.max(0, Math.min(1, rawNx));
    const ny = Math.max(0, Math.min(1, rawNy));
    const maxX = Math.max(0, this.width - 1);
    const maxY = Math.max(0, this.height - 1);
    return {
      x: Math.min(maxX, Math.round(nx * this.width)),
      y: Math.min(maxY, Math.round(ny * this.height)),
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
      {
        x: number;
        y: number;
        startNx: number;
        startNy: number;
        downAt: number;
        directMovesLeft: number;
        lastMoveSentAt: number;
      }
    >();
    const pendingMoves = new Map<number, { x: number; y: number }>();
    let moveRafId: number | undefined;
    // 拖拽期间缓存画布内容矩形，避免高频 pointermove 反复触发 getBoundingClientRect() 布局读取
    let cachedDragRect: {
      left: number;
      top: number;
      width: number;
      height: number;
      devW: number;
      devH: number;
    } | null = null;
    const getDragRect = () => {
      if (
        cachedDragRect &&
        cachedDragRect.devW === this.width &&
        cachedDragRect.devH === this.height
      ) {
        return cachedDragRect;
      }
      const box = this.getContentRect(canvas);
      cachedDragRect = { ...box, devW: this.width, devH: this.height };
      return cachedDragRect;
    };

    let wheelPendingX = 0;
    let wheelPendingY = 0;
    let wheelLastClientX = 0;
    let wheelLastClientY = 0;
    let wheelLastSentAt = 0;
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
      const now = performance.now();
      for (const [pointerId, pt] of pendingMoves) {
        const tracked = activePointers.get(pointerId);
        if (tracked) {
          tracked.lastMoveSentAt = now;
        }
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
      wheelLastSentAt = performance.now();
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
      const edgeTolerancePx = e.pointerType === "touch" ? 8 : 0;
      // 每次起手刷新内容矩形缓存，确保窗口缩放或侧栏折叠后坐标依然精确
      cachedDragRect = null;
      const dragBox = getDragRect();
      const mapped = this.mapClientToDevice(
        canvas,
        e.clientX,
        e.clientY,
        false,
        edgeTolerancePx,
        dragBox,
      );
      if (!mapped) {
        cachedDragRect = null;
        if (canvas.hasPointerCapture?.(e.pointerId)) {
          try {
            canvas.releasePointerCapture(e.pointerId);
          } catch {
            // Ignore
          }
        }
        return;
      }
      // 贴近左右或底边起手（Android 全面屏侧滑返回 / 底栏上滑热区）时，前 3 次 MOVE 直发不走 rAF 合并，防止快速短滑丢轨迹
      const isEdgeStart = mapped.nx <= 0.08 || mapped.nx >= 0.92 || mapped.ny >= 0.92;
      // iOS 对屏幕边缘有系统手势保护，快速贴边起手时 pointerdown 的坐标常已向内偏移，落在 Android 边缘手势热区（约 24dp）之外。
      // 触屏起手落在边缘带内时，将 DOWN 吸附到真实屏幕边缘；后续 MOVE 仍使用真实坐标。
      touchDebug("down", {
        id: e.pointerId,
        type: e.pointerType,
        nx: Number(mapped.nx.toFixed(3)),
        ny: Number(mapped.ny.toFixed(3)),
        x: mapped.x,
        y: mapped.y,
        active: activePointers.size,
      });
      if (e.pointerType === "touch") {
        if (mapped.nx <= TOUCH_EDGE_SNAP_RATIO) {
          mapped.x = 0;
        } else if (mapped.nx >= 1 - TOUCH_EDGE_SNAP_RATIO) {
          mapped.x = Math.max(0, this.width - 1);
        }
        if (mapped.ny >= 1 - TOUCH_EDGE_SNAP_RATIO) {
          mapped.y = Math.max(0, this.height - 1);
        }
      }
      activePointers.set(e.pointerId, {
        x: mapped.x,
        y: mapped.y,
        startNx: mapped.nx,
        startNy: mapped.ny,
        downAt: Date.now(),
        directMovesLeft: isEdgeStart ? 3 : 0,
        lastMoveSentAt: 0,
      });
      this.callbacks.onTouchFeedback?.(mapped.nx, mapped.ny);
      this.sendTouchPoint(SCRCPY_ACTION_DOWN, mapped.x, mapped.y, e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      const prev = activePointers.get(e.pointerId);
      if (!prev) {
        return;
      }
      const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY, true, 0, getDragRect());
      if (!mapped) {
        return;
      }
      if (prev.x === mapped.x && prev.y === mapped.y) {
        return;
      }
      prev.x = mapped.x;
      prev.y = mapped.y;
      const now = performance.now();
      // 前沿直发：起手首帧 MOVE 或距上次发送已满一帧（>=14ms）时立即发出，省去 0~16ms 的 rAF 等待；同帧内后续高频事件再走 rAF 合并
      if (
        prev.directMovesLeft > 0 ||
        prev.lastMoveSentAt === 0 ||
        now - prev.lastMoveSentAt >= 14
      ) {
        if (prev.directMovesLeft > 0) {
          prev.directMovesLeft -= 1;
        }
        prev.lastMoveSentAt = now;
        pendingMoves.delete(e.pointerId);
        this.sendTouchPoint(SCRCPY_ACTION_MOVE, mapped.x, mapped.y, e.pointerId);
        return;
      }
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
      const dragBox = getDragRect();
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        cachedDragRect = null;
      }
      if (canvas.hasPointerCapture?.(e.pointerId)) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY, true, 0, dragBox);
      const x = mapped?.x ?? tracked.x;
      const y = mapped?.y ?? tracked.y;
      touchDebug(action === SCRCPY_ACTION_CANCEL ? "cancel" : "up", {
        id: e.pointerId,
        type: e.pointerType,
        event: e.type,
        x,
        y,
        heldMs: Date.now() - tracked.downAt,
      });
      // 抬起位置与最后一次已发送的移动位置不同（rAF 合并或 pointerup 坐标略有偏差）时，先补发终点 MOVE，
      // 避免快速短滑（如边缘侧滑）丢失最后一段位移而达不到手势触发阈值
      if (action === SCRCPY_ACTION_UP && (x !== tracked.x || y !== tracked.y)) {
        this.sendTouchPoint(SCRCPY_ACTION_MOVE, x, y, e.pointerId);
      }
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
        const mapped = this.mapClientToDevice(canvas, e.clientX, e.clientY, false);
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
      const nowWheel = performance.now();
      if (wheelRafId === undefined && nowWheel - wheelLastSentAt >= 14) {
        flushWheel();
      } else if (wheelRafId === undefined) {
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
        this.sendClipboard(text, true, "ime");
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
        this.sendClipboard(text, true, "ime");
      }
    };

    // 交互态画布自身阻断浏览器默认触摸手势（如跨页后激活的侧滑返回历史页），不影响 PointerEvents 派发
    const onTouchStart = (e: TouchEvent) => {
      if (e.cancelable) {
        e.preventDefault();
      }
    };

    // 页面被打断（切后台、控制中心、锁屏、退出全屏等）时浏览器可能既不发 pointerup 也不发 pointercancel，
    // 手机端会残留一根「悬空手指」，使后续系统手势（侧滑返回等）异常，因此主动取消所有未结束的触控
    const cancelAllPointers = (evt?: Event) => {
      if (activePointers.size > 0) {
        touchDebug("cancel-all", { reason: evt?.type ?? "unbind", count: activePointers.size });
      }
      if (moveRafId !== undefined) {
        cancelAnimationFrame(moveRafId);
        moveRafId = undefined;
      }
      pendingMoves.clear();
      for (const [pointerId, pt] of activePointers) {
        this.sendTouchPoint(SCRCPY_ACTION_CANCEL, pt.x, pt.y, pointerId);
        try {
          if (canvas.hasPointerCapture?.(pointerId)) {
            canvas.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore
        }
      }
      activePointers.clear();
      cachedDragRect = null;
    };
    const onVisibilityChange = (evt: Event) => {
      if (document.visibilityState === "hidden") {
        cancelAllPointers(evt);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", cancelAllPointers);
    window.addEventListener("blur", cancelAllPointers);
    document.addEventListener("fullscreenchange", cancelAllPointers);

    canvas.addEventListener("touchstart", onTouchStart, { passive: false });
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
      // 卸载前主动取消尚未抬起的触控指针，防止手机端残留幽灵按下态
      cancelAllPointers();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", cancelAllPointers);
      window.removeEventListener("blur", cancelAllPointers);
      document.removeEventListener("fullscreenchange", cancelAllPointers);
      endPinch(SCRCPY_ACTION_CANCEL);
      canvas.removeEventListener("touchstart", onTouchStart);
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
    // scrcpy-server 仅在收到 ACTION_UP 时才从其内部指针表移除该指针，CANCEL 不会移除。
    // 若只发 CANCEL，手机端会残留幽灵指针，之后每次新触摸都被当成多指，系统侧滑手势再也无法触发。
    // 因此 CANCEL 之后紧跟一个 UP 用于清理（此时系统已取消该手势，UP 不会再被派发成点击/返回）。
    if (action === SCRCPY_ACTION_CANCEL) {
      this.sendBinaryControl(encodeTouchBinary(SCRCPY_ACTION_UP, pointerId, x, y));
    }
  }

  sendTouch(action: number, clientX: number, clientY: number, pointerId = 1): void {
    const mapped = this.mapClientToDevice(this.canvas, clientX, clientY);
    if (!mapped) {
      return;
    }
    this.sendTouchPoint(action, mapped.x, mapped.y, pointerId);
  }

  sendScroll(clientX: number, clientY: number, deltaX: number, deltaY: number): void {
    const mapped = this.mapClientToDevice(this.canvas, clientX, clientY, false);
    if (!mapped) {
      return;
    }
    const hscroll = Math.max(-16, Math.min(16, -deltaX / 24));
    const vscroll = Math.max(-16, Math.min(16, -deltaY / 24));
    this.sendBinaryControl(encodeScrollBinary(mapped.x, mapped.y, hscroll, vscroll));
  }
}
