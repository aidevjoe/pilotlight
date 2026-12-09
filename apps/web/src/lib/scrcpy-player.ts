import type { ScrcpyScreenSummary } from "./api/types.js";

export interface ScrcpyPlayerCallbacks {
  onStatus: (
    status: "connecting" | "connected" | "disconnected" | "unsupported" | "error",
    detail?: string,
  ) => void;
  onSize: (width: number, height: number) => void;
  onClipboard: (text: string) => void;
  onClipboardAck?: () => void;
  onScreenState?: (state: ScrcpyScreenSummary) => void;
  onFps: (fps: number) => void;
}

const FRAME_CONFIG = 0;
const FRAME_KEY = 1;
const FALLBACK_AVC_CODEC = "avc1.640020";

/**
 * 从 Annex-B SPS (NAL type 7) 中提取真实的 avc1.PPCCLL 字符串；
 * Chrome / Safari 对写死 avc1.64002a 会按错误 profile/level 拒解导致黑屏。
 */
export function extractAvcCodecFromConfig(config: Uint8Array): string {
  if (config.byteLength < 7) {
    return FALLBACK_AVC_CODEC;
  }
  for (let i = 0; i + 5 < config.byteLength; i++) {
    let nalStart = -1;
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1) {
      nalStart = i + 3;
    } else if (
      i + 3 < config.byteLength &&
      config[i] === 0 &&
      config[i + 1] === 0 &&
      config[i + 2] === 0 &&
      config[i + 3] === 1
    ) {
      nalStart = i + 4;
    }
    const header = nalStart >= 0 ? config[nalStart] : undefined;
    if (header !== undefined && (header & 0x1f) === 7 && nalStart + 3 < config.byteLength) {
      const p1 = config[nalStart + 1];
      const p2 = config[nalStart + 2];
      const p3 = config[nalStart + 3];
      if (p1 !== undefined && p2 !== undefined && p3 !== undefined) {
        return `avc1.${[p1, p2, p3].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      }
    }
  }
  return FALLBACK_AVC_CODEC;
}

export const SCRCPY_ACTION_DOWN = 0;
export const SCRCPY_ACTION_UP = 1;
export const SCRCPY_ACTION_MOVE = 2;
export const SCRCPY_ACTION_CANCEL = 3;

export class ScrcpyWebCodecsPlayer {
  private ws?: WebSocket;
  private decoder?: VideoDecoder;
  private configBytes?: Uint8Array;
  private codec = FALLBACK_AVC_CODEC;
  private needKeyFrame = true;
  private width = 1080;
  private height = 2400;
  private timestampUs = 0;
  private framesInSec = 0;
  private fpsTimer?: number;
  private reconnectTimer?: number;
  private reconnectAttempts = 0;
  private disposed = false;

  constructor(
    private readonly deviceId: string,
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: ScrcpyPlayerCallbacks,
  ) {}

  start(): void {
    if (typeof VideoDecoder === "undefined") {
      this.callbacks.onStatus("unsupported", "当前浏览器不支持 WebCodecs VideoDecoder");
      return;
    }
    this.disposed = false;
    this.connectSocket();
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
      this.reconnectAttempts > 0 ? `第 ${this.reconnectAttempts} 次重连中...` : undefined,
    );
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(
      `${proto}//${window.location.host}/ws/scrcpy/${encodeURIComponent(this.deviceId)}`,
    );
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
      this.callbacks.onStatus("error", "WebSocket 连接异常");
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
    this.callbacks.onStatus("disconnected", `${Math.round(delayMs / 1000)}s 后自动重连`);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      this.resetDecoder();
      this.connectSocket();
    }, delayMs);
  }

  stop(): void {
    this.disposed = true;
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.fpsTimer !== undefined) {
      clearInterval(this.fpsTimer);
      this.fpsTimer = undefined;
    }
    this.ws?.close();
    this.ws = undefined;
    if (this.decoder && this.decoder.state !== "closed") {
      this.decoder.close();
    }
    this.decoder = undefined;
  }

  sendCommand(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  pressBack(): void {
    this.sendCommand({ type: "back" });
  }

  pressHome(): void {
    this.sendCommand({ type: "home" });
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
  }

  /**
   * 绑定画布的完整鼠标与触控交互：
   * - 左键/触屏：ACTION_DOWN / MOVE / UP / CANCEL
   * - 右键（contextmenu）：返回键
   * - 滚轮按压（中键 auxclick）：Home 键回桌面
   * - 滚轮滑动（wheel）：scrcpy 滚轮注入
   */
  bindCanvasEvents(canvas: HTMLCanvasElement): () => void {
    const activePointers = new Map<number, { x: number; y: number }>();

    const toDevicePoint = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return { x: 0, y: 0 };
      }
      return {
        x: Math.max(
          0,
          Math.min(this.width, Math.round(((clientX - rect.left) / rect.width) * this.width)),
        ),
        y: Math.max(
          0,
          Math.min(this.height, Math.round(((clientY - rect.top) / rect.height) * this.height)),
        ),
      };
    };

    const onPointerDown = (e: PointerEvent) => {
      // 只响应鼠标左键（0）或非鼠标触控，避免右键/中键触发多余触控点
      if (e.pointerType === "mouse" && e.button !== 0) {
        if (e.button === 1) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const pt = toDevicePoint(e.clientX, e.clientY);
      activePointers.set(e.pointerId, pt);
      this.sendTouch(SCRCPY_ACTION_DOWN, e.clientX, e.clientY, e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!activePointers.has(e.pointerId)) {
        return;
      }
      const pt = toDevicePoint(e.clientX, e.clientY);
      activePointers.set(e.pointerId, pt);
      this.sendTouch(SCRCPY_ACTION_MOVE, e.clientX, e.clientY, e.pointerId);
    };

    const finishPointer = (e: PointerEvent, action: number) => {
      if (!activePointers.has(e.pointerId)) {
        return;
      }
      activePointers.delete(e.pointerId);
      if (canvas.hasPointerCapture(e.pointerId)) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      this.sendTouch(action, e.clientX, e.clientY, e.pointerId);
    };

    const onPointerUp = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_UP);
    const onPointerCancel = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_CANCEL);
    const onLostCapture = (e: PointerEvent) => finishPointer(e, SCRCPY_ACTION_CANCEL);

    const onMouseDown = (e: MouseEvent) => {
      // 阻止浏览器点击中键时弹出方向滚轮标记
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
      this.sendScroll(e.clientX, e.clientY, e.deltaX, e.deltaY);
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

    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("lostpointercapture", onLostCapture);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("auxclick", onAuxClick);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("wheel", onWheel);
    };
  }

  sendTouch(action: number, clientX: number, clientY: number, pointerId = 1): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const x = Math.max(
      0,
      Math.min(this.width, Math.round(((clientX - rect.left) / rect.width) * this.width)),
    );
    const y = Math.max(
      0,
      Math.min(this.height, Math.round(((clientY - rect.top) / rect.height) * this.height)),
    );
    this.sendCommand({ type: "touch", action, pointerId, x, y });
  }

  sendScroll(clientX: number, clientY: number, deltaX: number, deltaY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const x = Math.max(
      0,
      Math.min(this.width, Math.round(((clientX - rect.left) / rect.width) * this.width)),
    );
    const y = Math.max(
      0,
      Math.min(this.height, Math.round(((clientY - rect.top) / rect.height) * this.height)),
    );
    const hscroll = Math.max(-16, Math.min(16, -deltaX / 30));
    const vscroll = Math.max(-16, Math.min(16, -deltaY / 30));
    this.sendCommand({ type: "scroll", x, y, hscroll, vscroll });
  }

  private handleTextMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as {
        type: string;
        width?: number;
        height?: number;
        text?: string;
        message?: string;
      };
      if ((msg.type === "hello" || msg.type === "video_size") && msg.width && msg.height) {
        this.width = msg.width;
        this.height = msg.height;
        this.canvas.width = msg.width;
        this.canvas.height = msg.height;
        this.callbacks.onSize(msg.width, msg.height);
      } else if (msg.type === "stream_ready") {
        this.callbacks.onStatus("connected", "视频流已就绪");
      } else if (msg.type === "stream_stopped") {
        this.callbacks.onStatus("disconnected", "视频流已停止");
      } else if (msg.type === "clipboard" && msg.text !== undefined) {
        this.callbacks.onClipboard(msg.text);
      } else if (msg.type === "ack_clipboard" || msg.type === "clipboard_sent") {
        this.callbacks.onClipboardAck?.();
      } else if (msg.type === "screen_state") {
        this.callbacks.onScreenState?.(msg as unknown as ScrcpyScreenSummary);
      } else if (msg.type === "control_error" || msg.type === "stream_error") {
        this.callbacks.onStatus("error", msg.message);
      }
    } catch {
      // Ignore malformed control ack
    }
  }

  private resetDecoder(): void {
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

  private ensureDecoder(): void {
    if (this.decoder && this.decoder.state === "configured") {
      return;
    }
    const ctx = this.canvas.getContext("2d");
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.decoder !== decoder) {
          frame.close();
          return;
        }
        if (
          this.canvas.width !== frame.displayWidth ||
          this.canvas.height !== frame.displayHeight
        ) {
          this.canvas.width = frame.displayWidth;
          this.canvas.height = frame.displayHeight;
          this.width = frame.displayWidth;
          this.height = frame.displayHeight;
          this.callbacks.onSize(frame.displayWidth, frame.displayHeight);
        }
        ctx?.drawImage(frame, 0, 0);
        frame.close();
        this.framesInSec += 1;
      },
      error: (err) => {
        if (this.decoder !== decoder) {
          return;
        }
        this.resetDecoder();
        this.resetVideo();
        this.callbacks.onStatus("error", err.message);
      },
    });
    // scrcpy 输出标准 Annex-B 码流；必须嵌套 avc: { format: "annexb" }，否则浏览器默认按 AVCC 解码导致黑屏报错
    decoder.configure({
      codec: this.codec || FALLBACK_AVC_CODEC,
      avc: { format: "annexb" },
      optimizeForLatency: true,
    } as VideoDecoderConfig);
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
      this.codec = extractAvcCodecFromConfig(this.configBytes);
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
    if (!this.decoder || this.decoder.state !== "configured") {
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

    this.timestampUs += 33_333;
    this.decoder.decode(
      new EncodedVideoChunk({
        type: isKey ? "key" : "delta",
        timestamp: this.timestampUs,
        data: chunkData,
      }),
    );
  }
}
