import {
  type DecodedReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_KEY,
} from "@pilot/contracts";
import { extractAvcCodecFromConfig, extractHevcCodecFromConfig } from "./scrcpy-codec.js";

export type ReplayPlaybackSpeed = 0.5 | 1 | 2;

export interface ScrcpyClipPlayerCallbacks {
  onTimeUpdate?: (timeMs: number, frameIndex: number) => void;
  onPlayStateChange?: (playing: boolean) => void;
  onError?: (message: string) => void;
}

interface IndexedClipFrame {
  type: "key" | "delta";
  offsetMs: number;
  configPayload: Uint8Array;
  payload: Uint8Array;
  /** 当前帧所属 GOP 的起始关键帧下标 */
  keyIndex: number;
}

const HW_ACCEL_MODES = ["prefer-hardware", "no-preference", "prefer-software"] as const;

/**
 * 基于 WebCodecs VideoDecoder 的 `.plclip` 离线环形回放播放器：
 * - 零转码直接解码服务端导出的 H.264 / H.265 裸流片段
 * - 支持倍速播放、进度条精准拖动（按 GOP 关键帧回溯解码并仅绘制目标帧）与逐帧步进
 */
export class ScrcpyClipPlayer {
  readonly durationMs: number;
  readonly frameCount: number;
  readonly startTsMs: number;
  readonly endTsMs: number;

  private readonly codec: "h264" | "h265";
  private readonly frames: IndexedClipFrame[] = [];
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly callbacks: ScrcpyClipPlayerCallbacks;

  private decoder?: VideoDecoder;
  private configuredConfig?: Uint8Array;
  private hwAccelIndex = 0;
  private playing = false;
  private speed: ReplayPlaybackSpeed = 1;
  private currentTimeMs = 0;
  private currentFrameIndex = -1;
  private lastDecodedIndex = -1;
  private targetDrawTimestampUs: number | null = null;
  private rafId?: number;
  private lastRafMs = 0;
  private disposed = false;

  constructor(
    clip: DecodedReplayClip,
    canvas: HTMLCanvasElement,
    callbacks: ScrcpyClipPlayerCallbacks = {},
  ) {
    this.codec = clip.meta.codec;
    this.durationMs = clip.meta.durationMs;
    this.startTsMs = clip.meta.startTsMs;
    this.endTsMs = clip.meta.endTsMs;
    this.canvas = canvas;
    this.ctx =
      canvas.getContext("2d", { alpha: false, desynchronized: true }) ?? canvas.getContext("2d");
    this.callbacks = callbacks;

    let activeConfig: Uint8Array | undefined;
    let lastKeyIndex = -1;
    for (const f of clip.frames) {
      if (f.frameType === REPLAY_CLIP_FRAME_CONFIG) {
        activeConfig = f.payload;
        continue;
      }
      if (!activeConfig) {
        continue;
      }
      const isKey = f.frameType === REPLAY_CLIP_FRAME_KEY;
      if (isKey) {
        lastKeyIndex = this.frames.length;
      }
      if (lastKeyIndex < 0) {
        continue;
      }
      this.frames.push({
        type: isKey ? "key" : "delta",
        offsetMs: f.offsetMs,
        configPayload: activeConfig,
        payload: f.payload,
        keyIndex: lastKeyIndex,
      });
    }
    this.frameCount = this.frames.length;
    if (clip.meta.width > 0 && clip.meta.height > 0) {
      this.canvas.width = clip.meta.width;
      this.canvas.height = clip.meta.height;
    }
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get timeMs(): number {
    return this.currentTimeMs;
  }

  get frameIndex(): number {
    return Math.max(0, this.currentFrameIndex);
  }

  setSpeed(speed: ReplayPlaybackSpeed): void {
    this.speed = speed;
  }

  play(): void {
    if (this.disposed || this.frames.length === 0) {
      return;
    }
    if (this.currentTimeMs >= this.durationMs && this.durationMs > 0) {
      this.seekTo(0);
    }
    if (this.playing) {
      return;
    }
    this.playing = true;
    this.lastRafMs = performance.now();
    this.callbacks.onPlayStateChange?.(true);
    this.scheduleTick();
  }

  pause(): void {
    if (!this.playing) {
      return;
    }
    this.playing = false;
    if (this.rafId !== undefined) {
      cancelAnimationFrame(this.rafId);
      this.rafId = undefined;
    }
    this.callbacks.onPlayStateChange?.(false);
  }

  toggle(): void {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  stepFrame(delta: 1 | -1): void {
    if (this.disposed || this.frames.length === 0) {
      return;
    }
    this.pause();
    const base = Math.max(0, this.currentFrameIndex);
    const nextIdx = Math.max(0, Math.min(this.frames.length - 1, base + delta));
    const frame = this.frames[nextIdx];
    if (!frame) {
      return;
    }
    this.renderIndex(nextIdx);
    this.currentTimeMs = frame.offsetMs;
    this.currentFrameIndex = nextIdx;
    this.callbacks.onTimeUpdate?.(this.currentTimeMs, nextIdx);
  }

  seekTo(targetMs: number): void {
    if (this.disposed || this.frames.length === 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(this.durationMs, targetMs));
    const idx = this.findFrameIndexAt(clamped);
    this.currentTimeMs = clamped;
    this.currentFrameIndex = idx;
    this.renderIndex(idx);
    this.callbacks.onTimeUpdate?.(clamped, idx);
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    this.closeDecoder();
  }

  private scheduleTick(): void {
    if (!this.playing || this.disposed) {
      return;
    }
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = undefined;
      if (!this.playing || this.disposed) {
        return;
      }
      const dt = Math.min(100, Math.max(0, now - this.lastRafMs));
      this.lastRafMs = now;
      const nextTime = this.currentTimeMs + dt * this.speed;
      if (nextTime >= this.durationMs) {
        const lastIdx = this.frames.length - 1;
        this.currentTimeMs = this.durationMs;
        this.currentFrameIndex = lastIdx;
        this.renderIndex(lastIdx);
        this.callbacks.onTimeUpdate?.(this.currentTimeMs, lastIdx);
        this.pause();
        return;
      }
      this.currentTimeMs = nextTime;
      const idx = this.findFrameIndexAt(nextTime);
      if (idx !== this.currentFrameIndex) {
        this.currentFrameIndex = idx;
        this.renderIndex(idx);
      }
      this.callbacks.onTimeUpdate?.(this.currentTimeMs, Math.max(0, this.currentFrameIndex));
      this.scheduleTick();
    });
  }

  private findFrameIndexAt(timeMs: number): number {
    let lo = 0;
    let hi = this.frames.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const f = this.frames[mid];
      if (f && f.offsetMs <= timeMs) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  private renderIndex(targetIdx: number): void {
    const targetFrame = this.frames[targetIdx];
    if (!targetFrame) {
      return;
    }
    if (typeof VideoDecoder === "undefined") {
      this.callbacks.onError?.("WebCodecs VideoDecoder is not supported in this browser");
      return;
    }

    const canAdvanceIncrementally =
      this.decoder?.state === "configured" &&
      this.lastDecodedIndex >= 0 &&
      targetIdx > this.lastDecodedIndex &&
      targetIdx - this.lastDecodedIndex <= 12 &&
      this.frames[this.lastDecodedIndex]?.keyIndex === targetFrame.keyIndex;

    const startIdx = canAdvanceIncrementally ? this.lastDecodedIndex + 1 : targetFrame.keyIndex;
    if (!canAdvanceIncrementally) {
      this.resetAndConfigure(targetFrame.configPayload);
    }

    // 仅绘制目标帧，中间追帧解码出的过渡帧直接关闭，避免拖动进度条时画面闪烁
    this.targetDrawTimestampUs = targetIdx * 1000;
    for (let i = startIdx; i <= targetIdx; i++) {
      const frame = this.frames[i];
      if (!frame) continue;
      if (frame.configPayload !== this.configuredConfig) {
        this.resetAndConfigure(frame.configPayload);
      }
      if (this.decoder?.state !== "configured") {
        return;
      }
      let data = frame.payload;
      if (frame.type === "key") {
        const merged = new Uint8Array(frame.configPayload.byteLength + frame.payload.byteLength);
        merged.set(frame.configPayload, 0);
        merged.set(frame.payload, frame.configPayload.byteLength);
        data = merged;
      }
      try {
        this.decoder.decode(
          new EncodedVideoChunk({
            type: frame.type,
            timestamp: i * 1000,
            data,
          }),
        );
      } catch (err) {
        this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    this.lastDecodedIndex = targetIdx;
  }

  private resetAndConfigure(configPayload: Uint8Array): void {
    this.closeDecoder();
    const codecStr =
      this.codec === "h265"
        ? extractHevcCodecFromConfig(configPayload)
        : extractAvcCodecFromConfig(configPayload);
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.disposed) {
          frame.close();
          return;
        }
        try {
          if (this.targetDrawTimestampUs !== null && frame.timestamp < this.targetDrawTimestampUs) {
            return;
          }
          if (
            this.canvas.width !== frame.displayWidth ||
            this.canvas.height !== frame.displayHeight
          ) {
            this.canvas.width = frame.displayWidth;
            this.canvas.height = frame.displayHeight;
          }
          this.ctx?.drawImage(frame, 0, 0);
        } finally {
          frame.close();
        }
      },
      error: (err) => {
        if (this.disposed) {
          return;
        }
        if (this.hwAccelIndex + 1 < HW_ACCEL_MODES.length) {
          this.hwAccelIndex += 1;
          this.closeDecoder();
          if (this.currentFrameIndex >= 0) {
            this.renderIndex(this.currentFrameIndex);
          }
          return;
        }
        this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
      },
    });

    const accel = HW_ACCEL_MODES[this.hwAccelIndex] ?? "prefer-hardware";
    let configured = false;
    for (let i = this.hwAccelIndex; i < HW_ACCEL_MODES.length; i++) {
      const mode = HW_ACCEL_MODES[i] ?? accel;
      try {
        decoder.configure({
          codec: codecStr,
          optimizeForLatency: true,
          hardwareAcceleration: mode,
        } as VideoDecoderConfig);
        this.hwAccelIndex = i;
        configured = true;
        break;
      } catch {
        // 尝试下一档硬件加速策略
      }
    }
    if (!configured) {
      decoder.close();
      this.callbacks.onError?.(`Failed to configure VideoDecoder for ${codecStr}`);
      return;
    }
    this.decoder = decoder;
    this.configuredConfig = configPayload;
  }

  private closeDecoder(): void {
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // Ignore close errors
      }
      this.decoder = undefined;
    }
    this.configuredConfig = undefined;
    this.lastDecodedIndex = -1;
  }
}
