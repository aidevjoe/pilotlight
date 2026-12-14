import {
  extractAvcCodecFromConfig,
  extractHevcCodecFromConfig,
  FALLBACK_AVC_CODEC,
  FALLBACK_HEVC_CODEC,
  FRAME_CONFIG,
  FRAME_KEY,
} from "./scrcpy-codec.js";

const MAX_DECODE_QUEUE_SIZE = 3;
const QUEUE_RESET_COOLDOWN_MS = 2_500;
const VISIBILITY_STALL_MS = 2_000;

type WorkerInMessage =
  | { type: "init"; wsUrl: string; canvas: OffscreenCanvas }
  | { type: "send_json"; payload: Record<string, unknown> }
  | { type: "send_bin"; data: ArrayBuffer }
  | { type: "foreground" }
  | { type: "stop" };

class ScrcpyWorkerEngine {
  private ws?: WebSocket;
  private decoder?: VideoDecoder;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;
  private pendingFrame?: VideoFrame;
  private renderRafId?: number;
  private configBytes?: Uint8Array;
  private videoCodec: "h264" | "h265" = "h264";
  private avcCodec = FALLBACK_AVC_CODEC;
  private hevcCodec = FALLBACK_HEVC_CODEC;
  private hevcFallbackRequested = false;
  private decodedFramesForCodec = 0;
  private needKeyFrame = true;
  private timestampUs = 0;
  private framesInSec = 0;
  private hasRenderedFrame = false;
  private lastFrameAt = 0;
  private lastQueueResetAt = 0;
  private fpsTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private disposed = false;

  constructor(
    private readonly wsUrl: string,
    private readonly canvas: OffscreenCanvas,
  ) {
    this.ctx =
      this.canvas.getContext("2d", { alpha: false, desynchronized: true }) ??
      this.canvas.getContext("2d");
  }

  start(): void {
    if (typeof VideoDecoder === "undefined") {
      self.postMessage({
        type: "status",
        status: "unsupported",
        detailCode: "unsupported_worker_webcodecs",
      });
      return;
    }
    this.disposed = false;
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
    this.ws?.close();
    this.ws = undefined;
    if (this.decoder && this.decoder.state !== "closed") {
      try {
        this.decoder.close();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.decoder = undefined;
  }

  handleForeground(): void {
    if (this.disposed) {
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

  private connectSocket(): void {
    if (this.disposed) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    self.postMessage({
      type: "status",
      status: "connecting",
      ...(this.reconnectAttempts > 0
        ? { detailCode: "reconnecting_attempt", detailValue: this.reconnectAttempts }
        : {}),
    });
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    if (this.fpsTimer === undefined) {
      this.fpsTimer = setInterval(() => {
        self.postMessage({ type: "fps", fps: this.framesInSec });
        this.framesInSec = 0;
      }, 1000);
    }

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      self.postMessage({ type: "status", status: "connected" });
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
      self.postMessage({ type: "status", status: "error", detailCode: "ws_error" });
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
    self.postMessage({
      type: "status",
      status: "disconnected",
      detailCode: "reconnect_in_sec",
      detailValue: Math.round(delayMs / 1000),
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.resetDecoder();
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
    if (this.pendingFrame) {
      this.pendingFrame.close();
      this.pendingFrame = undefined;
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
        // Ignore cleanup errors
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
    const draw = () => {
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
          self.postMessage({
            type: "size",
            width: latest.displayWidth,
            height: latest.displayHeight,
          });
        }
        this.ctx?.drawImage(latest, 0, 0);
        if (!this.hasRenderedFrame) {
          this.hasRenderedFrame = true;
          self.postMessage({ type: "frame" });
        }
      } finally {
        latest.close();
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
          this.sendJson({ type: "fallback_h264" });
          self.postMessage({
            type: "status",
            status: "connecting",
            detailCode: "hevc_fallback_decode",
          });
          return;
        }
        this.sendJson({ type: "reset_video" });
        self.postMessage({ type: "status", status: "error", detail: err.message });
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
            this.sendJson({ type: "fallback_h264" });
            self.postMessage({
              type: "status",
              status: "connecting",
              detailCode: "hevc_fallback_config",
            });
            return;
          }
          throw cfgErr;
        }
      }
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
        this.canvas.width = msg.width;
        this.canvas.height = msg.height;
        self.postMessage({ type: "size", width: msg.width, height: msg.height });
      } else if (msg.type === "stream_ready") {
        self.postMessage({ type: "status", status: "connected", detailCode: "stream_ready" });
      } else if (msg.type === "stream_stopped") {
        self.postMessage({ type: "status", status: "disconnected", detailCode: "stream_stopped" });
      } else if (msg.type === "clipboard" && msg.text !== undefined) {
        self.postMessage({ type: "clipboard", text: msg.text });
      } else if (msg.type === "ack_clipboard" || msg.type === "clipboard_sent") {
        self.postMessage({ type: "clipboard_ack" });
      } else if (msg.type === "screen_state") {
        self.postMessage({ type: "screen_state", state: msg });
      } else if (msg.type === "control_notice" && msg.code) {
        self.postMessage({ type: "control_notice", code: msg.code, message: msg.message });
      } else if (msg.type === "control_error" || msg.type === "stream_error") {
        self.postMessage({ type: "status", status: "error", detail: msg.message });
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

    if (frameType === FRAME_CONFIG) {
      this.configBytes = new Uint8Array(payload);
      if (this.videoCodec === "h265") {
        this.hevcCodec = extractHevcCodecFromConfig(this.configBytes);
      } else {
        this.avcCodec = extractAvcCodecFromConfig(this.configBytes);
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

let engine: ScrcpyWorkerEngine | undefined;

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (msg.type === "init") {
    engine?.stop();
    engine = new ScrcpyWorkerEngine(msg.wsUrl, msg.canvas);
    engine.start();
  } else if (msg.type === "send_json") {
    engine?.sendJson(msg.payload);
  } else if (msg.type === "send_bin") {
    engine?.sendBinary(msg.data);
  } else if (msg.type === "foreground") {
    engine?.handleForeground();
  } else if (msg.type === "stop") {
    engine?.stop();
    engine = undefined;
  }
};
