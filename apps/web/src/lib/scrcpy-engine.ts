import type { ScrcpyScreenSummary } from "./api/types.js";
import {
  extractAvcCodecFromConfig,
  extractHevcCodecFromConfig,
  FALLBACK_AVC_CODEC,
  FALLBACK_HEVC_CODEC,
  FRAME_AUDIO_CONFIG,
  FRAME_AUDIO_DATA,
  FRAME_CONFIG,
  FRAME_KEY,
} from "./scrcpy-codec.js";

const MAX_RENDER_QUEUE = 2;
const STEADY_MAX_DECODE_QUEUE_SIZE = 6;
const CATCHUP_MAX_DECODE_QUEUE_SIZE = 12;
const KEYFRAME_CATCHUP_GRACE_MS = 400;
const QUEUE_RESET_COOLDOWN_MS = 3_000;
const VISIBILITY_STALL_MS = 2_000;

const HW_ACCEL_CHAIN = ["prefer-hardware", "no-preference", "prefer-software"] as const;
export type ScrcpyHwAccelMode = (typeof HW_ACCEL_CHAIN)[number];

export type ScrcpyStatusPhase =
  "connecting" | "connected" | "reconnecting" | "disconnected" | "unsupported" | "error";

export type ScrcpyStatusDetailCode =
  | "unsupported_worker_webcodecs"
  | "reconnecting_attempt"
  | "server_reconnecting"
  | "reconnect_exhausted"
  | "policy_off"
  | "virtual_display_unsupported"
  | "ws_error"
  | "reconnect_in_sec"
  | "stream_ready"
  | "stream_stopped"
  | "hevc_fallback_decode"
  | "hevc_fallback_config"
  | "hw_fallback_software";

export interface ScrcpyTelemetry {
  codec: "h264" | "h265";
  hwAccel: ScrcpyHwAccelMode;
  renderedFps: number;
  decodedFps: number;
  decodeLatencyMs: number;
  decodeQueueSize: number;
  droppedQueue: number;
  droppedRender: number;
  /** 近 1 秒 rAF 绘制回调平均间隔（ms），用于判断渲染节拍是否达到屏幕刷新率 */
  renderIntervalMs: number;
  /** 近 1 秒 rAF 绘制回调最大间隔（ms） */
  renderIntervalMaxMs: number;
  /** 近 1 秒 drawImage 平均耗时（ms） */
  drawCostMs: number;
  decoderResets: number;
}

export type ScrcpyEngineOutEvent =
  | {
      type: "status";
      status: ScrcpyStatusPhase;
      detail?: string;
      detailCode?: ScrcpyStatusDetailCode;
      detailValue?: number;
      attempt?: number;
    }
  | { type: "control_error"; message: string }
  | { type: "size"; width: number; height: number }
  | { type: "frame" }
  | { type: "fps"; fps: number }
  | { type: "telemetry"; telemetry: ScrcpyTelemetry }
  | { type: "clipboard"; text: string }
  | { type: "clipboard_ack"; source: "clipboard" | "ime" }
  | { type: "control_notice"; code: string; message?: string }
  | { type: "screen_state"; state: ScrcpyScreenSummary }
  | { type: "audio_state"; available: boolean }
  | { type: "audio_packet"; isConfig: boolean; tsMs: number; payload: Uint8Array }
  | {
      type: "record_video";
      codec: "h264" | "h265";
      width: number;
      height: number;
      frameType: 0 | 1 | 2;
      tsMs: number;
      payload: Uint8Array;
    }
  | { type: "stopped" };

type Canvas2DTarget = OffscreenCanvas | HTMLCanvasElement;
type Canvas2DContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function nowHighResMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function bytesEqual(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * 零 DOM / 零 i18n 依赖的单一 Scrcpy 传输与 WebCodecs 解码渲染内核。
 * Worker（OffscreenCanvas）与主线程回退（HTMLCanvasElement）完全共用同一状态机，消除双实现漂移。
 */
export class ScrcpyDecodeSession {
  private ws?: WebSocket;
  private decoder?: VideoDecoder;
  private ctx: Canvas2DContext | null = null;
  private pendingFrames: VideoFrame[] = [];
  private renderRafId?: number;
  private drawThrottleTimer?: ReturnType<typeof setTimeout>;
  private maxRenderFps: number | null = null;
  private configBytes?: Uint8Array;
  private videoCodec: "h264" | "h265" = "h264";
  private avcCodec = FALLBACK_AVC_CODEC;
  private hevcCodec = FALLBACK_HEVC_CODEC;
  private hwAccelIndex = 0;
  private hevcFallbackRequested = false;
  private decodedFramesForCodec = 0;
  private needKeyFrame = true;
  private lastTimestampUs = 0;
  private lastKeyFrameAt = 0;
  private decodedFramesInSec = 0;
  private renderedFramesInSec = 0;
  private droppedQueueTotal = 0;
  private droppedRenderTotal = 0;
  private lastDrawAt = -1;
  private drawIntervalSum = 0;
  private drawIntervalMax = 0;
  private drawCostSum = 0;
  private drawCount = 0;
  private decoderResetsTotal = 0;
  private recordTapEnabled = false;
  private decodeLatencyEwmaMs = 0;
  private hasRenderedFrame = false;
  private lastFrameAt = 0;
  private lastQueueResetAt = 0;
  private fpsTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private nonRetryableClose = false;
  private disposed = false;

  constructor(
    private readonly wsUrl: string,
    private readonly canvas: Canvas2DTarget,
    private readonly emit: (event: ScrcpyEngineOutEvent) => void,
    private readonly unsupportedDetailCode: ScrcpyStatusDetailCode = "unsupported_worker_webcodecs",
  ) {
    this.ctx = this.acquireContext();
  }

  private acquireContext(): Canvas2DContext | null {
    return (
      (this.canvas.getContext("2d", {
        alpha: false,
        desynchronized: true,
      }) as Canvas2DContext | null) ?? (this.canvas.getContext("2d") as Canvas2DContext | null)
    );
  }

  start(): void {
    if (typeof VideoDecoder === "undefined") {
      this.emit({
        type: "status",
        status: "unsupported",
        detailCode: this.unsupportedDetailCode,
      });
      return;
    }
    this.disposed = false;
    this.nonRetryableClose = false;
    this.connectSocket();
  }

  stop(): void {
    this.disposed = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.fpsTimer !== undefined) {
      clearInterval(this.fpsTimer);
      this.fpsTimer = undefined;
    }
    this.clearPendingFrame();
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
    this.closeDecoderSafely();
    this.emit({ type: "stopped" });
  }

  setRecordTap(enabled: boolean): void {
    this.recordTapEnabled = enabled;
    if (enabled && this.configBytes) {
      this.emit({
        type: "record_video",
        codec: this.videoCodec,
        width: this.canvas.width,
        height: this.canvas.height,
        frameType: 0,
        tsMs: Date.now(),
        payload: new Uint8Array(this.configBytes),
      });
      // 主动请求关键帧，让前端零转码录屏在百毫秒内对齐首帧开录
      this.sendJson({ type: "reset_video" });
    }
  }

  setMaxRenderFps(fps: number | null): void {
    const normalized =
      typeof fps === "number" && Number.isFinite(fps) && fps > 0
        ? Math.max(1, Math.min(60, Math.round(fps)))
        : null;
    if (this.maxRenderFps === normalized) {
      return;
    }
    this.maxRenderFps = normalized;
    if (normalized === null && this.drawThrottleTimer !== undefined) {
      clearTimeout(this.drawThrottleTimer);
      this.drawThrottleTimer = undefined;
      if (this.pendingFrames.length > 0 && this.renderRafId === undefined) {
        this.requestDraw();
      }
    }
  }

  handleForeground(): void {
    if (this.disposed || this.nonRetryableClose) {
      return;
    }
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      this.reconnectAttempts = 0;
      this.resetSessionState();
      this.connectSocket();
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      const stalled = this.lastFrameAt > 0 && Date.now() - this.lastFrameAt > VISIBILITY_STALL_MS;
      if (!this.decoder || this.decoder.state === "closed" || stalled) {
        this.resetDecoder();
        this.sendJson({ type: "reset_video" });
      }
    }
  }

  sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  sendBinary(data: ArrayBuffer): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  private closeDecoderSafely(): void {
    const decoder = this.decoder;
    this.decoder = undefined;
    if (!decoder) {
      return;
    }
    try {
      if (decoder.state !== "closed") {
        decoder.close();
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  private resetDecoder(): void {
    this.clearPendingFrame();
    if (this.decoder) {
      this.decoderResetsTotal += 1;
      this.closeDecoderSafely();
    }
    this.needKeyFrame = true;
  }

  private resetSessionState(): void {
    this.resetDecoder();
    this.configBytes = undefined;
    this.hasRenderedFrame = false;
    this.lastDrawAt = -1;
    this.lastFrameAt = 0;
    this.lastKeyFrameAt = 0;
    this.decodedFramesForCodec = 0;
    this.decodeLatencyEwmaMs = 0;
    this.hevcFallbackRequested = false;
    this.hwAccelIndex = 0;
  }

  private connectSocket(): void {
    if (this.disposed) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    this.emit({
      type: "status",
      status: this.reconnectAttempts > 0 ? "reconnecting" : "connecting",
      ...(this.reconnectAttempts > 0
        ? {
            detailCode: "reconnecting_attempt",
            detailValue: this.reconnectAttempts,
            attempt: this.reconnectAttempts,
          }
        : {}),
    });

    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    if (this.fpsTimer === undefined) {
      this.fpsTimer = setInterval(() => {
        const renderedFps = this.renderedFramesInSec;
        const decodedFps = this.decodedFramesInSec;
        this.renderedFramesInSec = 0;
        this.decodedFramesInSec = 0;
        const drawN = this.drawCount;
        const intervalAvg = drawN > 1 ? this.drawIntervalSum / (drawN - 1) : 0;
        const costAvg = drawN > 0 ? this.drawCostSum / drawN : 0;
        const intervalMax = this.drawIntervalMax;
        this.drawCount = 0;
        this.drawIntervalSum = 0;
        this.drawIntervalMax = 0;
        this.drawCostSum = 0;
        this.emit({ type: "fps", fps: renderedFps });
        this.emit({
          type: "telemetry",
          telemetry: {
            codec: this.videoCodec,
            hwAccel: HW_ACCEL_CHAIN[this.hwAccelIndex] ?? "prefer-hardware",
            renderedFps,
            decodedFps,
            decodeLatencyMs: Math.round(this.decodeLatencyEwmaMs * 10) / 10,
            decodeQueueSize: this.decoder?.decodeQueueSize ?? 0,
            droppedQueue: this.droppedQueueTotal,
            droppedRender: this.droppedRenderTotal,
            renderIntervalMs: Math.round(intervalAvg * 10) / 10,
            renderIntervalMaxMs: Math.round(intervalMax * 10) / 10,
            drawCostMs: Math.round(costAvg * 100) / 100,
            decoderResets: this.decoderResetsTotal,
          },
        });
      }, 1000);
    }

    ws.onopen = () => {
      if (this.ws !== ws || this.disposed) {
        return;
      }
      this.reconnectAttempts = 0;
      // 保持 connecting 直到服务端确认 stream_ready 或真实首帧上屏，避免设备离线时假亮绿点
      this.emit({ type: "status", status: "connecting" });
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || this.disposed) {
        return;
      }
      if (typeof event.data === "string") {
        this.handleTextMessage(event.data);
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        this.handleBinaryFrame(new Uint8Array(event.data));
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws || this.disposed) {
        return;
      }
      this.emit({ type: "status", status: "error", detailCode: "ws_error" });
    };

    ws.onclose = (event) => {
      if (this.ws === ws) {
        this.ws = undefined;
      }
      if (this.disposed) {
        return;
      }
      // 4000..4099 为服务端明确业务拒连码（如 policy_off / virtual_display_unsupported），停止无意义的自动重连循环
      if (event.code >= 4000 && event.code <= 4099) {
        this.nonRetryableClose = true;
        this.resetSessionState();
        if (event.code === 4004) {
          this.emit({
            type: "status",
            status: "error",
            detailCode: "virtual_display_unsupported",
          });
        } else {
          this.emit({
            type: "status",
            status: "disconnected",
            detailCode: event.code === 4003 ? "policy_off" : "stream_stopped",
          });
        }
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.nonRetryableClose || this.reconnectTimer !== undefined) {
      return;
    }
    // 断线后立即释放旧解码器与挂起 VideoFrame，避免 1s-8s 重连退避期间持续占用硬解资源
    this.resetDecoder();
    this.reconnectAttempts += 1;
    const delayMs = Math.min(8000, 1000 * 2 ** (this.reconnectAttempts - 1));
    const sec = Math.max(1, Math.round(delayMs / 1000));
    this.emit({
      type: "status",
      status: "reconnecting",
      detailCode: "reconnect_in_sec",
      detailValue: sec,
      attempt: this.reconnectAttempts,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.resetSessionState();
      this.connectSocket();
    }, delayMs);
  }

  private clearPendingFrame(): void {
    if (this.renderRafId !== undefined) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.renderRafId);
      } else {
        clearTimeout(this.renderRafId);
      }
      this.renderRafId = undefined;
    }
    if (this.drawThrottleTimer !== undefined) {
      clearTimeout(this.drawThrottleTimer);
      this.drawThrottleTimer = undefined;
    }
    for (const f of this.pendingFrames) {
      f.close();
    }
    this.pendingFrames = [];
  }

  private scheduleRender(frame: VideoFrame): void {
    // 允许最多 MAX_RENDER_QUEUE 帧排队；开启绘制帧率上限时仅保留最新一帧，及时释放中间帧显存
    this.pendingFrames.push(frame);
    const maxQueue = this.maxRenderFps !== null ? 1 : MAX_RENDER_QUEUE;
    while (this.pendingFrames.length > maxQueue) {
      this.pendingFrames.shift()?.close();
      this.droppedRenderTotal += 1;
    }
    if (this.renderRafId !== undefined || this.drawThrottleTimer !== undefined) {
      return;
    }
    this.requestDraw();
  }

  private requestDraw(): void {
    if (this.hasRenderedFrame && this.maxRenderFps !== null && this.lastDrawAt >= 0) {
      const minIntervalMs = 1000 / this.maxRenderFps;
      const elapsed = nowHighResMs() - this.lastDrawAt;
      if (elapsed < minIntervalMs) {
        this.drawThrottleTimer = setTimeout(
          () => {
            this.drawThrottleTimer = undefined;
            if (!this.disposed && this.pendingFrames.length > 0 && this.renderRafId === undefined) {
              this.requestDraw();
            }
          },
          Math.max(1, Math.ceil(minIntervalMs - elapsed)),
        );
        return;
      }
    }
    const draw = () => {
      this.renderRafId = undefined;
      const latest = this.pendingFrames.shift();
      if (!latest) {
        return;
      }
      try {
        // 仅在真正绘制前按帧尺寸调整 canvas，彻底消除 hello/video_size 提前清空画布造成的旋转闪黑
        if (
          this.canvas.width !== latest.displayWidth ||
          this.canvas.height !== latest.displayHeight
        ) {
          this.canvas.width = latest.displayWidth;
          this.canvas.height = latest.displayHeight;
          this.emit({
            type: "size",
            width: latest.displayWidth,
            height: latest.displayHeight,
          });
        }
        const drawStart = nowHighResMs();
        if (this.lastDrawAt >= 0) {
          const interval = drawStart - this.lastDrawAt;
          // 超过 500ms 视为画面静止/后台节流，不计入节拍统计
          if (interval < 500) {
            this.drawIntervalSum += interval;
            this.drawIntervalMax = Math.max(this.drawIntervalMax, interval);
          }
        }
        this.lastDrawAt = drawStart;
        this.ctx?.drawImage(latest, 0, 0);
        this.drawCostSum += nowHighResMs() - drawStart;
        this.drawCount += 1;
        this.renderedFramesInSec += 1;
        if (!this.hasRenderedFrame) {
          this.hasRenderedFrame = true;
          this.emit({ type: "status", status: "connected", detailCode: "stream_ready" });
          this.emit({ type: "frame" });
        }
      } finally {
        latest.close();
        if (this.pendingFrames.length > 0 && this.renderRafId === undefined) {
          this.requestDraw();
        }
      }
    };
    if (typeof requestAnimationFrame === "function") {
      this.renderRafId = requestAnimationFrame(draw);
    } else {
      this.renderRafId = setTimeout(draw, 0) as unknown as number;
    }
  }

  private ensureDecoder(): void {
    if (this.decoder && this.decoder.state === "configured") {
      return;
    }
    if (!this.ctx) {
      this.ctx = this.acquireContext();
    }
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.decoder !== decoder || this.disposed) {
          frame.close();
          return;
        }
        this.lastFrameAt = Date.now();
        this.decodedFramesInSec += 1;
        this.decodedFramesForCodec += 1;
        const decodeMs = Math.max(0, nowHighResMs() - frame.timestamp / 1000);
        this.decodeLatencyEwmaMs =
          this.decodeLatencyEwmaMs === 0
            ? decodeMs
            : this.decodeLatencyEwmaMs * 0.8 + decodeMs * 0.2;
        this.scheduleRender(frame);
      },
      error: (err) => {
        if (this.decoder !== decoder) {
          return;
        }
        this.resetDecoder();
        // 异步硬解降级链：先在当前编解码器内从 prefer-hardware -> no-preference -> prefer-software 逐级降级
        if (this.decodedFramesForCodec === 0 && this.hwAccelIndex + 1 < HW_ACCEL_CHAIN.length) {
          this.hwAccelIndex += 1;
          this.sendJson({ type: "reset_video", reason: "decoder_fallback" });
          this.emit({
            type: "status",
            status: "connecting",
            detailCode: "hw_fallback_software",
          });
          return;
        }
        if (
          this.videoCodec === "h265" &&
          this.decodedFramesForCodec === 0 &&
          !this.hevcFallbackRequested
        ) {
          this.hevcFallbackRequested = true;
          this.hwAccelIndex = 0;
          this.sendJson({ type: "fallback_h264" });
          this.emit({
            type: "status",
            status: "connecting",
            detailCode: "hevc_fallback_decode",
          });
          return;
        }
        this.sendJson({ type: "reset_video" });
        this.emit({ type: "status", status: "error", detail: err.message });
      },
    });

    const isHevc = this.videoCodec === "h265";
    const codecStr = isHevc
      ? this.hevcCodec || FALLBACK_HEVC_CODEC
      : this.avcCodec || FALLBACK_AVC_CODEC;
    const baseConfig: Record<string, unknown> = {
      codec: codecStr,
      optimizeForLatency: true,
      ...(isHevc ? { hevc: { format: "annexb" } } : { avc: { format: "annexb" } }),
    };

    let configured = false;
    let lastErr: unknown;
    for (let idx = this.hwAccelIndex; idx < HW_ACCEL_CHAIN.length; idx++) {
      const accel = HW_ACCEL_CHAIN[idx];
      try {
        decoder.configure({
          ...baseConfig,
          hardwareAcceleration: accel,
        } as unknown as VideoDecoderConfig);
        this.hwAccelIndex = idx;
        configured = true;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!configured) {
      try {
        decoder.configure({
          codec: codecStr,
          optimizeForLatency: true,
        } as VideoDecoderConfig);
        configured = true;
      } catch (cfgErr) {
        lastErr = cfgErr;
      }
    }

    if (!configured) {
      try {
        decoder.close();
      } catch {
        // Ignore
      }
      if (isHevc && !this.hevcFallbackRequested) {
        this.hevcFallbackRequested = true;
        this.hwAccelIndex = 0;
        this.sendJson({ type: "fallback_h264" });
        this.emit({
          type: "status",
          status: "connecting",
          detailCode: "hevc_fallback_config",
        });
        return;
      }
      this.emit({
        type: "status",
        status: "error",
        detail: lastErr instanceof Error ? lastErr.message : String(lastErr),
      });
      return;
    }

    this.decoder = decoder;
  }

  private handleTextMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as {
        type: string;
        width?: number;
        height?: number;
        codec?: "h264" | "h265";
        audioAvailable?: boolean;
        available?: boolean;
        text?: string;
        code?: string;
        message?: string;
        attempt?: number;
        retryInSec?: number;
        source?: "clipboard" | "ime";
      };
      if (msg.type === "hello" && typeof msg.audioAvailable === "boolean") {
        this.emit({ type: "audio_state", available: msg.audioAvailable });
      }
      if (msg.codec === "h264" || msg.codec === "h265") {
        if (this.videoCodec !== msg.codec) {
          this.videoCodec = msg.codec;
          this.decodedFramesForCodec = 0;
          this.hwAccelIndex = 0;
          if (msg.codec === "h264") {
            this.hevcFallbackRequested = false;
          }
          this.resetDecoder();
        }
      }
      if ((msg.type === "hello" || msg.type === "video_size") && msg.width && msg.height) {
        // 立即同步逻辑宽高给坐标映射，但不在此处改写 canvas 像素尺寸以避免清空现有画面闪黑
        this.emit({ type: "size", width: msg.width, height: msg.height });
      } else if (msg.type === "stream_ready") {
        this.emit({ type: "status", status: "connected", detailCode: "stream_ready" });
      } else if (msg.type === "stream_stopped") {
        this.resetSessionState();
        this.emit({ type: "status", status: "disconnected", detailCode: "stream_stopped" });
      } else if (msg.type === "stream_reconnecting") {
        this.emit({
          type: "status",
          status: "reconnecting",
          detailCode: "server_reconnecting",
          detailValue: msg.retryInSec ?? 2,
          attempt: msg.attempt ?? 1,
        });
      } else if (msg.type === "clipboard" && msg.text !== undefined) {
        this.emit({ type: "clipboard", text: msg.text });
      } else if (msg.type === "ack_clipboard") {
        // 仅以设备端真实 ack_clipboard 触发一次确认，消除 clipboard_sent + ack_clipboard 双重 Toast 轰炸
        this.emit({
          type: "clipboard_ack",
          source: msg.source === "ime" ? "ime" : "clipboard",
        });
      } else if (msg.type === "screen_state") {
        this.emit({ type: "screen_state", state: msg as unknown as ScrcpyScreenSummary });
      } else if (msg.type === "audio_state") {
        this.emit({ type: "audio_state", available: Boolean(msg.available) });
      } else if (msg.type === "control_notice" && msg.code) {
        this.emit({ type: "control_notice", code: msg.code, message: msg.message });
      } else if (msg.type === "control_error") {
        // 控制指令错误单独通知（弹 Toast），不污染整条正常视频流的连接状态
        if (msg.message) {
          this.emit({ type: "control_error", message: msg.message });
        }
      } else if (msg.type === "stream_error") {
        if (msg.code === "policy_off") {
          this.nonRetryableClose = true;
          this.emit({ type: "status", status: "disconnected", detailCode: "policy_off" });
        } else if (msg.code === "virtual_display_unsupported") {
          this.nonRetryableClose = true;
          this.emit({
            type: "status",
            status: "error",
            detailCode: "virtual_display_unsupported",
          });
        } else if (msg.code === "reconnect_exhausted") {
          this.emit({ type: "status", status: "error", detailCode: "reconnect_exhausted" });
        } else {
          this.emit({ type: "status", status: "error", detail: msg.message });
        }
      }
    } catch {
      // Ignore malformed control ack
    }
  }

  private handleBinaryFrame(frame: Uint8Array): void {
    if (frame.byteLength < 2) {
      return;
    }
    const frameType = frame[0];
    const payload = frame.subarray(1);

    if (frameType === FRAME_AUDIO_CONFIG || frameType === FRAME_AUDIO_DATA) {
      this.emit({
        type: "audio_packet",
        isConfig: frameType === FRAME_AUDIO_CONFIG,
        tsMs: Date.now(),
        payload: new Uint8Array(payload),
      });
      return;
    }

    if (frameType === FRAME_CONFIG) {
      const unchanged = bytesEqual(this.configBytes, payload);
      this.configBytes = new Uint8Array(payload);
      if (this.recordTapEnabled) {
        this.emit({
          type: "record_video",
          codec: this.videoCodec,
          width: this.canvas.width,
          height: this.canvas.height,
          frameType: 0,
          tsMs: Date.now(),
          payload: new Uint8Array(this.configBytes),
        });
      }
      if (this.videoCodec === "h265") {
        this.hevcCodec = extractHevcCodecFromConfig(this.configBytes);
      } else {
        this.avcCodec = extractAvcCodecFromConfig(this.configBytes);
      }
      // 相同 SPS/PPS 重复下发（如 reset_video 触发的刷新）直接复用已配置解码器，避免无谓重建闪顿
      if (unchanged && this.decoder?.state === "configured") {
        return;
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
    if (this.recordTapEnabled) {
      this.emit({
        type: "record_video",
        codec: this.videoCodec,
        width: this.canvas.width,
        height: this.canvas.height,
        frameType: isKey ? 1 : 2,
        tsMs: Date.now(),
        payload: new Uint8Array(payload),
      });
    }
    if (this.needKeyFrame && !isKey) {
      return;
    }

    this.ensureDecoder();
    if (this.decoder?.state !== "configured") {
      return;
    }

    const now = Date.now();
    const inCatchupWindow =
      this.lastKeyFrameAt > 0 && now - this.lastKeyFrameAt < KEYFRAME_CATCHUP_GRACE_MS;
    const queueLimit = inCatchupWindow
      ? CATCHUP_MAX_DECODE_QUEUE_SIZE
      : STEADY_MAX_DECODE_QUEUE_SIZE;
    if (!isKey && this.decoder.decodeQueueSize > queueLimit) {
      this.droppedQueueTotal += 1;
      this.needKeyFrame = true;
      if (now - this.lastQueueResetAt >= QUEUE_RESET_COOLDOWN_MS) {
        this.lastQueueResetAt = now;
        this.sendJson({ type: "reset_video" });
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
      this.lastKeyFrameAt = now;
    }

    const nextTsUs = Math.max(this.lastTimestampUs + 1, Math.round(nowHighResMs() * 1000));
    this.lastTimestampUs = nextTsUs;
    this.decoder.decode(
      new EncodedVideoChunk({
        type: isKey ? "key" : "delta",
        timestamp: nextTsUs,
        data: chunkData,
      }),
    );
  }
}
