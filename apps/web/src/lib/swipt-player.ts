import { api, getStoredToken } from "./api/client.js";
import { translate } from "./i18n/index.js";

export interface SwiptViewerHandle {
  stop: () => void;
  tap: (x: number, y: number) => Promise<void>;
  swipe: (x1: number, y1: number, x2: number, y2: number, duration?: number) => Promise<void>;
  back: () => Promise<void>;
  inputText: (text: string) => Promise<void>;
}

/** 启动 iOS Swipt 周期性帧拉取 / MJPEG 实时流并返回触控句柄 */
export function startSwiptViewer(
  deviceId: string,
  img: HTMLImageElement,
  options: {
    /** swipt: iOS 原生帧；screenshot: Android 在无 WebCodecs 时的截图轮询降级 */
    mode?: "swipt" | "screenshot";
    /** realtime: 使用 /swipt/stream MJPEG 实时流；poll: 定时抓取单帧 */
    streamMode?: "poll" | "realtime";
    intervalMs?: number;
    onFrame?: (width: number, height: number) => void;
    onError?: (err: string) => void;
  } = {},
): SwiptViewerHandle {
  let disposed = false;
  let timer: number | undefined;
  let objectUrl: string | undefined;
  const intervalMs = Math.max(150, options.intervalMs ?? 350);
  const mode = options.mode ?? "swipt";
  const streamMode = mode === "swipt" ? (options.streamMode ?? "poll") : "poll";
  const frameUrl =
    mode === "screenshot"
      ? `/api/devices/${encodeURIComponent(deviceId)}/screenshot`
      : `/api/devices/${encodeURIComponent(deviceId)}/swipt/frame`;
  const send = (payload: Record<string, unknown>) =>
    mode === "screenshot" ? api.deviceInput(deviceId, payload) : api.swiptInput(deviceId, payload);

  if (streamMode === "realtime") {
    const q = new URLSearchParams({ intervalMs: String(Math.max(120, intervalMs)) });
    const token = getStoredToken();
    if (token) q.set("token", token);
    img.onload = () => {
      options.onFrame?.(img.naturalWidth || 390, img.naturalHeight || 844);
    };
    img.onerror = () => {
      if (!disposed) {
        options.onError?.(translate("devices.player.mjpegError"));
      }
    };
    img.src = `/api/devices/${encodeURIComponent(deviceId)}/swipt/stream?${q.toString()}`;
    return {
      stop() {
        disposed = true;
        img.src = "";
      },
      async tap(x: number, y: number) {
        await send({ kind: "tap", x: Math.round(x), y: Math.round(y) });
      },
      async swipe(x1: number, y1: number, x2: number, y2: number, duration = 0.3) {
        await send({
          kind: "swipe",
          x1: Math.round(x1),
          y1: Math.round(y1),
          x2: Math.round(x2),
          y2: Math.round(y2),
          duration,
        });
      },
      async back() {
        await send({ kind: "back" });
      },
      async inputText(text: string) {
        await send({ kind: "text", text });
      },
    };
  }

  const poll = async () => {
    if (disposed) return;
    try {
      const headers: Record<string, string> = {};
      const token = getStoredToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${frameUrl}?t=${Date.now()}`, { headers });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (disposed) return;
      const nextUrl = URL.createObjectURL(blob);
      img.onload = () => {
        options.onFrame?.(img.naturalWidth || 390, img.naturalHeight || 844);
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
        }
        objectUrl = nextUrl;
      };
      img.src = nextUrl;
    } catch (err) {
      if (!disposed) {
        options.onError?.(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!disposed) {
        timer = window.setTimeout(poll, intervalMs);
      }
    }
  };

  void poll();

  return {
    stop() {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    },
    async tap(x: number, y: number) {
      await send({ kind: "tap", x: Math.round(x), y: Math.round(y) });
    },
    async swipe(x1: number, y1: number, x2: number, y2: number, duration = 0.3) {
      await send({
        kind: "swipe",
        x1: Math.round(x1),
        y1: Math.round(y1),
        x2: Math.round(x2),
        y2: Math.round(y2),
        duration,
      });
    },
    async back() {
      await send({ kind: "back" });
    },
    async inputText(text: string) {
      await send({ kind: "text", text });
    },
  };
}
