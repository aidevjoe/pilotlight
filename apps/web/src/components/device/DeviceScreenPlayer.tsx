import type { DeviceActionEvent, DevicePlatform } from "@pilot/contracts";
import { Camera, Moon, Sun } from "lucide-react";
import {
  type CSSProperties,
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { api, getStoredToken } from "../../lib/api/client.js";
import type { ScrcpyScreenSummary } from "../../lib/api/types.js";
import { ScrcpyWebCodecsPlayer } from "../../lib/scrcpy-player.js";
import { useShowScriptOverlay } from "../../lib/store.js";
import { type SwiptViewerHandle, startSwiptViewer } from "../../lib/swipt-player.js";
import { Button } from "../ui/index.js";

export const HAS_WEBCODECS = typeof VideoDecoder !== "undefined";

interface VideoBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ScriptGestureItem {
  id: number;
  event: DeviceActionEvent;
  ttlMs: number;
}

function computeVideoBox(
  stage: HTMLDivElement,
  target: HTMLElement,
  naturalWidth: number,
  naturalHeight: number,
): VideoBox | null {
  const stageRect = stage.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) return null;

  let offsetX = 0;
  let offsetY = 0;
  let width = targetRect.width;
  let height = targetRect.height;

  const objectFit =
    typeof window !== "undefined" ? window.getComputedStyle(target).objectFit : "contain";
  if (objectFit !== "fill" && naturalWidth > 0 && naturalHeight > 0) {
    const targetRatio = targetRect.width / targetRect.height;
    const mediaRatio = naturalWidth / naturalHeight;
    if (mediaRatio > targetRatio) {
      width = targetRect.width;
      height = targetRect.width / mediaRatio;
      offsetY = (targetRect.height - height) / 2;
    } else {
      height = targetRect.height;
      width = targetRect.height * mediaRatio;
      offsetX = (targetRect.width - width) / 2;
    }
  }

  return {
    left: targetRect.left - stageRect.left + offsetX,
    top: targetRect.top - stageRect.top + offsetY,
    width,
    height,
  };
}

function buildChevronPath(x1: number, y1: number, x2: number, y2: number, size = 8): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

function formatScriptPillLabel(evt: DeviceActionEvent): string {
  if (evt.label?.trim()) {
    return evt.label.trim();
  }
  switch (evt.kind) {
    case "back":
      return "返回";
    case "home":
      return "主页";
    case "key":
      return "按键";
    case "input_text":
      return "输入文本";
    case "start_app":
      return "启动应用";
    default:
      return "脚本操作";
  }
}

export async function blobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png" || typeof createImageBitmap !== "function") {
    return blob;
  }
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return blob;
    ctx.drawImage(bmp, 0, 0);
    return await new Promise<Blob>((resolve) => {
      canvas.toBlob((out) => resolve(out ?? blob), "image/png");
    });
  } finally {
    bmp.close();
  }
}

export interface DeviceScreenPlayerHandle {
  pressBack: () => void;
  pressHome: () => void;
  pressAppSwitch: () => void;
  pressVolumeUp: () => void;
  pressVolumeDown: () => void;
  expandNotifications: () => void;
  rotateDevice: () => void;
  sendClipboard: (text: string, paste?: boolean) => void;
  togglePhysicalScreen: (on: boolean) => Promise<void>;
  captureScreenshot: () => Promise<void>;
}

export interface DeviceScreenPlayerProps {
  deviceId: string;
  platform: DevicePlatform;
  active: boolean;
  interactive?: boolean;
  holdScrcpy?: boolean;
  clipboardSync?: boolean;
  iosStreamMode?: "poll" | "realtime";
  iosPollIntervalMs?: number;
  iosAutoUnlock?: boolean;
  stageClassName?: string;
  maxHeight?: number | string;
  compactToolbar?: boolean;
  onStatusChange?: (status: string) => void;
  onFpsChange?: (fps: number) => void;
  onSizeChange?: (size: { width: number; height: number }) => void;
  onClipboardReceive?: (text: string) => void;
  onScreenSummaryChange?: (summary: ScrcpyScreenSummary | null) => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

export const DeviceScreenPlayer = forwardRef<DeviceScreenPlayerHandle, DeviceScreenPlayerProps>(
  function DeviceScreenPlayer(
    {
      deviceId,
      platform,
      active,
      interactive = true,
      holdScrcpy = false,
      clipboardSync = false,
      iosStreamMode = "poll",
      iosPollIntervalMs,
      iosAutoUnlock = true,
      stageClassName = "pl-screen-stage",
      maxHeight,
      compactToolbar = false,
      onStatusChange,
      onFpsChange,
      onSizeChange,
      onClipboardReceive,
      onScreenSummaryChange,
      onNotify,
    },
    ref,
  ) {
    const stageRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const scrcpyRef = useRef<ScrcpyWebCodecsPlayer | null>(null);
    const swiptRef = useRef<SwiptViewerHandle | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
    const rippleSeqRef = useRef(0);
    const scriptActionSeqRef = useRef(0);
    const scriptTimersRef = useRef<Set<number>>(new Set());
    const screenSizeRef = useRef({ width: 1080, height: 2400 });

    const showScriptOverlay = useShowScriptOverlay();
    const svgIdPrefix = useId().replace(/:/g, "");

    const [screenSize, setScreenSize] = useState({ width: 1080, height: 2400 });
    const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
    const [ripples, setRipples] = useState<Array<{ id: number; x: number; y: number }>>([]);
    const [overlayBox, setOverlayBox] = useState<VideoBox | null>(null);
    const [scriptGestures, setScriptGestures] = useState<ScriptGestureItem[]>([]);
    const [scriptPill, setScriptPill] = useState<{ id: number; text: string } | null>(null);
    const [activePlayer, setActivePlayer] = useState<ScrcpyWebCodecsPlayer | null>(null);

    screenSizeRef.current = screenSize;

    const refreshOverlayBox = useCallback(() => {
      const stage = stageRef.current;
      const target = canvasRef.current ?? imgRef.current;
      if (!stage || !target) {
        setOverlayBox(null);
        return;
      }
      const next = computeVideoBox(
        stage,
        target,
        screenSizeRef.current.width,
        screenSizeRef.current.height,
      );
      setOverlayBox((prev) => {
        if (
          prev &&
          next &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    }, []);

    const triggerRipple = useCallback((nx: number, ny: number) => {
      const stage = stageRef.current;
      const target = canvasRef.current ?? imgRef.current;
      if (!stage || !target) return;
      const box = computeVideoBox(
        stage,
        target,
        screenSizeRef.current.width,
        screenSizeRef.current.height,
      );
      if (!box) return;
      const x = box.left + nx * box.width;
      const y = box.top + ny * box.height;
      const id = ++rippleSeqRef.current;
      setRipples((prev) => [...prev.slice(-3), { id, x, y }]);
      window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 360);
    }, []);

    const updateSummary = useCallback(
      (next: ScrcpyScreenSummary | null) => {
        setScreenSummary(next);
        onScreenSummaryChange?.(next);
      },
      [onScreenSummaryChange],
    );

    const updateSize = useCallback(
      (w: number, h: number) => {
        const next = { width: w, height: h };
        screenSizeRef.current = next;
        setScreenSize(next);
        onSizeChange?.(next);
      },
      [onSizeChange],
    );

    // 同步 SVG 叠加层位置与实际视频内容区域（自动扣除 object-fit: contain 黑边）
    useEffect(() => {
      if (!active || !deviceId) {
        setOverlayBox(null);
        return;
      }
      const stage = stageRef.current;
      const target = platform === "ios" || !HAS_WEBCODECS ? imgRef.current : canvasRef.current;
      if (!stage || !target) {
        setOverlayBox(null);
        return;
      }
      const syncBox = () => {
        const next = computeVideoBox(stage, target, screenSize.width, screenSize.height);
        setOverlayBox((prev) => {
          if (
            prev &&
            next &&
            Math.abs(prev.left - next.left) < 0.5 &&
            Math.abs(prev.top - next.top) < 0.5 &&
            Math.abs(prev.width - next.width) < 0.5 &&
            Math.abs(prev.height - next.height) < 0.5
          ) {
            return prev;
          }
          return next;
        });
      };
      syncBox();
      if (typeof ResizeObserver === "undefined") {
        return;
      }
      const ro = new ResizeObserver(syncBox);
      ro.observe(stage);
      ro.observe(target);
      return () => ro.disconnect();
    }, [active, deviceId, platform, screenSize.width, screenSize.height]);

    // 监听脚本操作事件（经由 SSE -> window CustomEvent 派发，不触发全局 Store 重渲染）
    useEffect(() => {
      const clearAll = () => {
        for (const t of scriptTimersRef.current) {
          window.clearTimeout(t);
        }
        scriptTimersRef.current.clear();
        setScriptGestures([]);
        setScriptPill(null);
      };

      if (!active || !deviceId || !showScriptOverlay) {
        clearAll();
        return;
      }

      const scheduleTimer = (fn: () => void, ms: number) => {
        const id = window.setTimeout(() => {
          scriptTimersRef.current.delete(id);
          fn();
        }, ms);
        scriptTimersRef.current.add(id);
      };

      const onAction = (rawEvent: Event) => {
        if (document.visibilityState === "hidden") return;
        const evt = (rawEvent as CustomEvent<DeviceActionEvent>).detail;
        if (!evt || evt.deviceId !== deviceId) return;

        refreshOverlayBox();
        const id = ++scriptActionSeqRef.current;

        if (evt.kind === "click" || evt.kind === "swipe" || evt.kind === "swipe_points") {
          const ttlMs =
            evt.kind === "click"
              ? 850
              : Math.max(750, Math.min(2400, (evt.durationMs ?? 450) + 550));
          setScriptGestures((prev) => [...prev.slice(-7), { id, event: evt, ttlMs }]);
          scheduleTimer(() => {
            setScriptGestures((prev) => prev.filter((item) => item.id !== id));
          }, ttlMs);
          return;
        }

        const text = formatScriptPillLabel(evt);
        setScriptPill({ id, text });
        scheduleTimer(() => {
          setScriptPill((prev) => (prev?.id === id ? null : prev));
        }, 1400);
      };

      window.addEventListener("pilot:device-action", onAction);
      return () => {
        window.removeEventListener("pilot:device-action", onAction);
        clearAll();
      };
    }, [active, deviceId, showScriptOverlay, refreshOverlayBox]);

    // 将可变回调与选项保存在 ref 中，避免切换「操控中/防误触」或父组件重渲染时断开重连视频流
    const latestRef = useRef({
      interactive,
      clipboardSync,
      onStatusChange,
      onFpsChange,
      onClipboardReceive,
      onNotify,
      triggerRipple,
      updateSize,
      updateSummary,
    });
    latestRef.current = {
      interactive,
      clipboardSync,
      onStatusChange,
      onFpsChange,
      onClipboardReceive,
      onNotify,
      triggerRipple,
      updateSize,
      updateSummary,
    };

    useEffect(() => {
      if (!active || !deviceId) {
        scrcpyRef.current?.stop();
        scrcpyRef.current = null;
        setActivePlayer(null);
        swiptRef.current?.stop();
        swiptRef.current = null;
        latestRef.current.updateSummary(null);
        return;
      }

      if (platform === "ios") {
        setActivePlayer(null);
        latestRef.current.onStatusChange?.(
          iosStreamMode === "realtime" ? "MJPEG 实时流中" : "轮询投屏中",
        );
        const img = imgRef.current;
        if (!img) {
          return;
        }
        const handle = startSwiptViewer(deviceId, img, {
          mode: "swipt",
          streamMode: iosStreamMode,
          intervalMs: iosPollIntervalMs,
          onFrame: (w, h) => {
            latestRef.current.updateSize(w, h);
            if (!latestRef.current.interactive) {
              latestRef.current.onStatusChange?.(`${w}×${h}`);
            }
          },
          onError: (msg) => latestRef.current.onStatusChange?.(`异常: ${msg}`),
        });
        swiptRef.current = handle;
        return () => {
          handle.stop();
          swiptRef.current = null;
        };
      }

      const fetchInitialScreenState = () => {
        void api
          .getScreenState(deviceId)
          .then((st) =>
            latestRef.current.updateSummary({
              screenOn: st.screenOn ?? null,
              awake: st.isAwake ?? st.awake ?? null,
              locked: st.isKeyguardShowing ?? st.locked ?? null,
              known: Boolean(st.known || st.rawOk),
              guardEnabled: st.guardEnabled ?? true,
              manualOnUntil: st.manualOnUntil ?? 0,
              note: st.note ?? "",
              recoveries: st.recoveries ?? 0,
            }),
          )
          .catch(() => {
            // 忽略初始屏幕状态查询失败
          });
      };

      if (!HAS_WEBCODECS) {
        setActivePlayer(null);
        // WebCodecs 仅在安全上下文（https / localhost）可用；经 http://局域网IP 访问时降级为截图轮询
        latestRef.current.onStatusChange?.("截图轮询模式（非 HTTPS，无 WebCodecs）");
        const img = imgRef.current;
        if (!img) return;
        const handle = startSwiptViewer(deviceId, img, {
          mode: "screenshot",
          intervalMs: iosPollIntervalMs,
          onFrame: (w, h) => latestRef.current.updateSize(w, h),
          onError: (msg) => latestRef.current.onStatusChange?.(`异常: ${msg}`),
        });
        swiptRef.current = handle;
        fetchInitialScreenState();
        return () => {
          handle.stop();
          swiptRef.current = null;
        };
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      if (holdScrcpy) {
        void api.holdScrcpy(deviceId, 300).catch(() => {});
      }
      latestRef.current.onStatusChange?.("连接 Android 实时流…");
      const player = new ScrcpyWebCodecsPlayer(deviceId, canvas, {
        onStatus: (st, detail) =>
          latestRef.current.onStatusChange?.(detail ? `${st}: ${detail}` : st),
        onSize: (w, h) => latestRef.current.updateSize(w, h),
        onClipboard: (text) => {
          if (!latestRef.current.clipboardSync || !text) return;
          latestRef.current.onClipboardReceive?.(text);
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(text)
              .then(() =>
                latestRef.current.onNotify?.("已同步手机剪贴板", {
                  tone: "info",
                  detail: text.slice(0, 40),
                }),
              )
              .catch(() => {});
          }
        },
        onClipboardAck: () => {
          latestRef.current.onNotify?.("已粘贴到手机剪贴板", { tone: "success" });
        },
        onScreenState: (st) => latestRef.current.updateSummary(st),
        onTouchFeedback: (nx, ny) => latestRef.current.triggerRipple(nx, ny),
        onFps: (val) => latestRef.current.onFpsChange?.(val),
      });
      scrcpyRef.current = player;
      setActivePlayer(player);
      player.start();
      fetchInitialScreenState();

      return () => {
        player.stop();
        scrcpyRef.current = null;
        setActivePlayer(null);
        if (holdScrcpy) {
          void api.releaseScrcpy(deviceId).catch(() => {});
        }
      };
    }, [active, deviceId, platform, holdScrcpy, iosStreamMode, iosPollIntervalMs]);

    // 独立绑定画布交互事件：切换「操控中 / 防误触」时无需断开重建视频流与 Worker
    useEffect(() => {
      if (!active || platform !== "android" || !HAS_WEBCODECS || !interactive || !activePlayer) {
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      return activePlayer.bindCanvasEvents(canvas);
    }, [active, platform, interactive, activePlayer]);

    useEffect(() => {
      if (!active || platform !== "android" || !HAS_WEBCODECS || !clipboardSync) {
        return;
      }
      const onPaste = (e: ClipboardEvent) => {
        const tag = (document.activeElement?.tagName ?? "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        const text = e.clipboardData?.getData("text");
        if (!text) return;
        e.preventDefault();
        scrcpyRef.current?.sendClipboard(text, true);
      };
      window.addEventListener("paste", onPaste);
      return () => window.removeEventListener("paste", onPaste);
    }, [active, platform, clipboardSync]);

    const togglePhysicalScreen = useCallback(
      async (on: boolean) => {
        try {
          const next = await api.setScrcpyScreenPower(deviceId, on);
          updateSummary(next);
          onNotify?.(on ? "物理屏已临时点亮" : "物理屏已熄灭（投屏继续）", {
            tone: "success",
            detail: next.note || undefined,
          });
        } catch (err) {
          onNotify?.("切换物理屏失败", {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      },
      [deviceId, onNotify, updateSummary],
    );

    const captureScreenshot = useCallback(async () => {
      const url = api.screenshotUrl(deviceId);
      try {
        const headers: Record<string, string> = {};
        const token = getStoredToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(url, { headers });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const rawBlob = await res.blob();
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard?.write &&
          typeof ClipboardItem !== "undefined"
        ) {
          const pngBlob = await blobToPngBlob(rawBlob);
          await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
          onNotify?.("已抓拍原图并写入系统剪贴板", { tone: "success" });
          return;
        }
        const objUrl = URL.createObjectURL(rawBlob);
        window.open(objUrl, "_blank", "noopener,noreferrer");
        onNotify?.("已打开原图（当前环境不支持自动写入图片剪贴板）", { tone: "info" });
      } catch (err) {
        onNotify?.("抓拍失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }, [deviceId, onNotify]);

    useImperativeHandle(
      ref,
      () => ({
        pressBack: () => {
          if (platform === "ios" || !HAS_WEBCODECS) {
            void swiptRef.current?.back();
          } else {
            scrcpyRef.current?.pressBack();
          }
        },
        pressHome: () => {
          scrcpyRef.current?.pressHome();
        },
        pressAppSwitch: () => {
          scrcpyRef.current?.pressAppSwitch();
        },
        pressVolumeUp: () => {
          scrcpyRef.current?.pressVolumeUp();
        },
        pressVolumeDown: () => {
          scrcpyRef.current?.pressVolumeDown();
        },
        expandNotifications: () => {
          scrcpyRef.current?.expandNotifications();
        },
        rotateDevice: () => {
          scrcpyRef.current?.rotateDevice();
        },
        sendClipboard: (text: string, paste = true) => {
          scrcpyRef.current?.sendClipboard(text, paste);
        },
        togglePhysicalScreen,
        captureScreenshot,
      }),
      [platform, togglePhysicalScreen, captureScreenshot],
    );

    const mapPointerCoords = (
      el: HTMLElement,
      clientX: number,
      clientY: number,
    ): { x: number; y: number } => {
      const rect = el.getBoundingClientRect();
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      return {
        x: Math.round(rx * screenSize.width),
        y: Math.round(ry * screenSize.height),
      };
    };

    const isScreenOff = screenSummary?.screenOn === false;
    const isAndroid = platform === "android";

    return (
      <>
        <div
          ref={stageRef}
          className={stageClassName}
          style={maxHeight !== undefined ? { maxHeight } : undefined}
        >
          {platform === "ios" || !HAS_WEBCODECS ? (
            <img
              ref={imgRef}
              alt="设备实时屏幕"
              className="pl-screen-img"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (!interactive) return;
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore unsupported pointer capture
                }
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                  triggerRipple(
                    Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
                    Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
                  );
                }
                pointerDownRef.current = { x: e.clientX, y: e.clientY };
              }}
              onPointerUp={(e) => {
                if (!interactive) return;
                const start = pointerDownRef.current;
                const img = imgRef.current;
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // Ignore
                  }
                }
                if (!start || !img || !swiptRef.current) return;
                const p1 = mapPointerCoords(img, start.x, start.y);
                const p2 = mapPointerCoords(img, e.clientX, e.clientY);
                if (Math.hypot(p2.x - p1.x, p2.y - p1.y) > 18) {
                  void swiptRef.current.swipe(p1.x, p1.y, p2.x, p2.y);
                } else {
                  void swiptRef.current.tap(p2.x, p2.y);
                }
                pointerDownRef.current = null;
              }}
              onPointerCancel={(e) => {
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // Ignore
                  }
                }
                pointerDownRef.current = null;
              }}
            />
          ) : (
            <canvas
              key={deviceId}
              ref={canvasRef}
              className="pl-screen-canvas"
              width={360}
              height={760}
              tabIndex={interactive ? 0 : -1}
              aria-label="设备实时屏幕"
            />
          )}
          {ripples.map((r) => (
            <span
              key={r.id}
              className="pl-touch-ripple"
              style={{ left: r.x, top: r.y }}
              aria-hidden="true"
            />
          ))}
          {showScriptOverlay && overlayBox && scriptGestures.length > 0 && (
            <svg
              className="pl-action-overlay"
              style={{
                left: overlayBox.left,
                top: overlayBox.top,
                width: overlayBox.width,
                height: overlayBox.height,
              }}
              viewBox={`0 0 ${overlayBox.width} ${overlayBox.height}`}
              aria-hidden="true"
            >
              <defs>
                <filter id={`${svgIdPrefix}-shadow`} x="-35%" y="-35%" width="170%" height="170%">
                  <feDropShadow
                    dx="0"
                    dy="1"
                    stdDeviation="2.5"
                    floodColor="#0f172a"
                    floodOpacity="0.42"
                  />
                </filter>
                <radialGradient id={`${svgIdPrefix}-orb`} cx="35%" cy="35%" r="65%">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
                  <stop offset="58%" stopColor="#bae6fd" stopOpacity="0.96" />
                  <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.92" />
                </radialGradient>
                {scriptGestures.map(({ id, event }) => {
                  if (
                    event.kind === "swipe" &&
                    event.nx !== undefined &&
                    event.ny !== undefined &&
                    event.nx2 !== undefined &&
                    event.ny2 !== undefined
                  ) {
                    return (
                      <linearGradient
                        key={id}
                        id={`${svgIdPrefix}-grad-${id}`}
                        gradientUnits="userSpaceOnUse"
                        x1={event.nx * overlayBox.width}
                        y1={event.ny * overlayBox.height}
                        x2={event.nx2 * overlayBox.width}
                        y2={event.ny2 * overlayBox.height}
                      >
                        <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.08" />
                        <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.7" />
                        <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.98" />
                      </linearGradient>
                    );
                  }
                  if (event.kind === "swipe_points" && event.points && event.points.length >= 2) {
                    const [sx, sy] = event.points[0];
                    const [ex, ey] = event.points[event.points.length - 1];
                    return (
                      <linearGradient
                        key={id}
                        id={`${svgIdPrefix}-grad-${id}`}
                        gradientUnits="userSpaceOnUse"
                        x1={sx * overlayBox.width}
                        y1={sy * overlayBox.height}
                        x2={ex * overlayBox.width}
                        y2={ey * overlayBox.height}
                      >
                        <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.08" />
                        <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.7" />
                        <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.98" />
                      </linearGradient>
                    );
                  }
                  return null;
                })}
              </defs>
              {scriptGestures.map(({ id, event, ttlMs }) => {
                if (event.kind === "click" && event.nx !== undefined && event.ny !== undefined) {
                  const cx = event.nx * overlayBox.width;
                  const cy = event.ny * overlayBox.height;
                  return (
                    <g key={id} filter={`url(#${svgIdPrefix}-shadow)`}>
                      <circle className="pl-script-tap-wave" cx={cx} cy={cy} r={11} />
                      <circle className="pl-script-tap-halo" cx={cx} cy={cy} r={13.5} />
                      <circle
                        className="pl-script-tap-core"
                        cx={cx}
                        cy={cy}
                        r={5.2}
                        fill={`url(#${svgIdPrefix}-orb)`}
                      />
                    </g>
                  );
                }

                if (
                  event.kind === "swipe" &&
                  event.nx !== undefined &&
                  event.ny !== undefined &&
                  event.nx2 !== undefined &&
                  event.ny2 !== undefined
                ) {
                  const x1 = event.nx * overlayBox.width;
                  const y1 = event.ny * overlayBox.height;
                  const x2 = event.nx2 * overlayBox.width;
                  const y2 = event.ny2 * overlayBox.height;
                  const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
                  const glideMs = Math.max(180, Math.round(ttlMs * 0.44));
                  const style = { "--pl-swipe-ttl": `${ttlMs}ms` } as CSSProperties;
                  return (
                    <g key={id} style={style} filter={`url(#${svgIdPrefix}-shadow)`}>
                      <path className="pl-script-swipe-glow" d={d} pathLength={100} />
                      <path
                        className="pl-script-swipe-path"
                        d={d}
                        pathLength={100}
                        stroke={`url(#${svgIdPrefix}-grad-${id})`}
                      />
                      <circle className="pl-script-swipe-start" cx={x1} cy={y1} r={3.5} />
                      {Math.hypot(x2 - x1, y2 - y1) > 8 && (
                        <path
                          className="pl-script-swipe-chevron"
                          d={buildChevronPath(x1, y1, x2, y2, 8)}
                        />
                      )}
                      <g className="pl-script-swipe-orb">
                        <circle
                          cx={0}
                          cy={0}
                          r={9.5}
                          fill="rgba(56, 189, 248, 0.24)"
                          stroke="rgba(255, 255, 255, 0.65)"
                          strokeWidth={1}
                        />
                        <circle cx={0} cy={0} r={4.2} fill={`url(#${svgIdPrefix}-orb)`} />
                        <animateMotion
                          dur={`${glideMs}ms`}
                          fill="freeze"
                          path={d}
                          keyPoints="0;1"
                          keyTimes="0;1"
                          calcMode="spline"
                          keySplines="0.22 1 0.36 1"
                        />
                      </g>
                    </g>
                  );
                }

                if (event.kind === "swipe_points" && event.points && event.points.length >= 2) {
                  const pts = event.points.map(([px, py]) => [
                    px * overlayBox.width,
                    py * overlayBox.height,
                  ]);
                  const d = pts
                    .map(
                      ([x, y], idx) => `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`,
                    )
                    .join(" ");
                  const [sx, sy] = pts[0];
                  const [pPrevX, pPrevY] = pts[pts.length - 2];
                  const [ex, ey] = pts[pts.length - 1];
                  const glideMs = Math.max(180, Math.round(ttlMs * 0.44));
                  const style = { "--pl-swipe-ttl": `${ttlMs}ms` } as CSSProperties;
                  return (
                    <g key={id} style={style} filter={`url(#${svgIdPrefix}-shadow)`}>
                      <path className="pl-script-swipe-glow" d={d} pathLength={100} />
                      <path
                        className="pl-script-swipe-path"
                        d={d}
                        pathLength={100}
                        stroke={`url(#${svgIdPrefix}-grad-${id})`}
                      />
                      <circle className="pl-script-swipe-start" cx={sx} cy={sy} r={3.5} />
                      {Math.hypot(ex - pPrevX, ey - pPrevY) > 8 && (
                        <path
                          className="pl-script-swipe-chevron"
                          d={buildChevronPath(pPrevX, pPrevY, ex, ey, 8)}
                        />
                      )}
                      <g className="pl-script-swipe-orb">
                        <circle
                          cx={0}
                          cy={0}
                          r={9.5}
                          fill="rgba(56, 189, 248, 0.24)"
                          stroke="rgba(255, 255, 255, 0.65)"
                          strokeWidth={1}
                        />
                        <circle cx={0} cy={0} r={4.2} fill={`url(#${svgIdPrefix}-orb)`} />
                        <animateMotion
                          dur={`${glideMs}ms`}
                          fill="freeze"
                          path={d}
                          keyPoints="0;1"
                          keyTimes="0;1"
                          calcMode="spline"
                          keySplines="0.22 1 0.36 1"
                        />
                      </g>
                    </g>
                  );
                }

                return null;
              })}
            </svg>
          )}
          {showScriptOverlay && overlayBox && scriptPill && (
            <div
              className="pl-script-action-pill-wrap"
              style={{
                left: overlayBox.left,
                top: overlayBox.top,
                width: overlayBox.width,
                height: overlayBox.height,
              }}
              aria-hidden="true"
            >
              <span key={scriptPill.id} className="pl-script-action-pill">
                <span className="pl-script-action-pill-dot" />
                <span>{scriptPill.text}</span>
              </span>
            </div>
          )}
        </div>

        {compactToolbar && (
          <div className="pl-row" style={{ flexWrap: "wrap" }}>
            {isAndroid && HAS_WEBCODECS && (
              <>
                <Button size="sm" onClick={() => scrcpyRef.current?.pressBack()}>
                  返回
                </Button>
                <Button size="sm" onClick={() => scrcpyRef.current?.pressHome()}>
                  主页
                </Button>
              </>
            )}
            {isAndroid && (
              <Button size="sm" onClick={() => void togglePhysicalScreen(isScreenOff)}>
                {isScreenOff ? <Sun size={13} /> : <Moon size={13} />}
                {isScreenOff ? "点亮物理屏" : "熄灭物理屏"}
              </Button>
            )}
            <Button size="sm" onClick={() => void captureScreenshot()}>
              <Camera size={13} /> 抓拍原图
            </Button>
          </div>
        )}
      </>
    );
  },
);
