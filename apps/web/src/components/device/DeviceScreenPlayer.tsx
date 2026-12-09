import type { DeviceActionEvent, DevicePlatform } from "@pilot/contracts";
import { Camera, Moon, Sun } from "lucide-react";
import {
  type CSSProperties,
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, getStoredToken } from "../../lib/api/client.js";
import type {
  DeviceInspectPayload,
  DeviceTemplateMatchPayload,
  RecordedUserGesture,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { ScrcpyWebCodecsPlayer } from "../../lib/scrcpy-player.js";
import { useShowScriptOverlay } from "../../lib/store.js";
import { type SwiptViewerHandle, startSwiptViewer } from "../../lib/swipt-player.js";
import { Button } from "../ui/index.js";
import { buildMatcherSnippet, buildVisionSnippet } from "./ScreenToolsModal.js";
import type { TemplateCropCapture } from "./TemplatePickerPanel.js";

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

function formatScriptPillLabel(evt: DeviceActionEvent, t: TranslateFn): string {
  if (evt.label?.trim()) {
    return evt.label.trim();
  }
  switch (evt.kind) {
    case "back":
      return t("devices.player.pillBack");
    case "home":
      return t("devices.player.pillHome");
    case "key":
      return t("devices.player.pillKey");
    case "input_text":
      return t("devices.player.pillInputText");
    case "start_app":
      return t("devices.player.pillStartApp");
    default:
      return t("devices.player.pillDefault");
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
  inspectOverlay?: DeviceInspectPayload | null;
  cropMode?: boolean;
  onCropCapture?: (capture: TemplateCropCapture) => void;
  templateMatchOverlay?: DeviceTemplateMatchPayload | null;
  onInspectPick?: (info: { label: string; snippet: string }) => void;
  onUserGesture?: (gesture: RecordedUserGesture) => void;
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
      inspectOverlay = null,
      cropMode = false,
      onCropCapture,
      templateMatchOverlay = null,
      onInspectPick,
      onUserGesture,
      onStatusChange,
      onFpsChange,
      onSizeChange,
      onClipboardReceive,
      onScreenSummaryChange,
      onNotify,
    },
    ref,
  ) {
    const { t } = useI18n();
    const stageRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const scrcpyRef = useRef<ScrcpyWebCodecsPlayer | null>(null);
    const swiptRef = useRef<SwiptViewerHandle | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number; ts: number } | null>(null);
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
    const [hoveredXray, setHoveredXray] = useState<{
      key: string;
      label: string;
      source: "ui" | "ocr" | "vision";
      center: { x: number; y: number };
      normCenter: { nx: string; ny: string };
      resourceId?: string;
      score?: number;
    } | null>(null);
    const xraySvgRef = useRef<SVGSVGElement | null>(null);
    const xrayDragRef = useRef<{
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      moved: boolean;
    } | null>(null);
    const suppressXrayClickRef = useRef(false);
    const [xrayDragLine, setXrayDragLine] = useState<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    } | null>(null);
    const cropOverlayRef = useRef<HTMLDivElement | null>(null);
    const cropDragRef = useRef<{
      startX: number;
      startY: number;
      curX: number;
      curY: number;
    } | null>(null);
    const [cropRect, setCropRect] = useState<{
      left: number;
      top: number;
      width: number;
      height: number;
    } | null>(null);

    const captureCropRegion = useCallback(
      (
        rect: { left: number; top: number; width: number; height: number },
        boxW: number,
        boxH: number,
      ) => {
        if (!onCropCapture || boxW <= 0 || boxH <= 0) return;
        const rx1 = Math.max(0, Math.min(1, rect.left / boxW));
        const ry1 = Math.max(0, Math.min(1, rect.top / boxH));
        const rx2 = Math.max(rx1, Math.min(1, (rect.left + rect.width) / boxW));
        const ry2 = Math.max(ry1, Math.min(1, (rect.top + rect.height) / boxH));

        const srcCanvas = canvasRef.current;
        const srcImg = imgRef.current;
        let srcEl: HTMLCanvasElement | HTMLImageElement | null = null;
        let srcW = 0;
        let srcH = 0;
        if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
          srcEl = srcCanvas;
          srcW = srcCanvas.width;
          srcH = srcCanvas.height;
        } else if (srcImg && srcImg.naturalWidth > 0 && srcImg.naturalHeight > 0) {
          srcEl = srcImg;
          srcW = srcImg.naturalWidth;
          srcH = srcImg.naturalHeight;
        }
        if (!srcEl || srcW <= 0 || srcH <= 0) {
          onNotify?.(t("devices.player.notReadyToast"), { tone: "info" });
          return;
        }

        const sx = Math.min(Math.max(0, srcW - 1), Math.max(0, Math.floor(rx1 * srcW)));
        const sy = Math.min(Math.max(0, srcH - 1), Math.max(0, Math.floor(ry1 * srcH)));
        const sw = Math.max(1, Math.min(srcW - sx, Math.ceil((rx2 - rx1) * srcW)));
        const sh = Math.max(1, Math.min(srcH - sy, Math.ceil((ry2 - ry1) * srcH)));

        const out = document.createElement("canvas");
        out.width = sw;
        out.height = sh;
        const ctx2d = out.getContext("2d");
        if (!ctx2d) return;
        ctx2d.drawImage(srcEl, sx, sy, sw, sh, 0, 0, sw, sh);
        const dataUrl = out.toDataURL("image/png");
        onCropCapture({
          dataUrl,
          width: sw,
          height: sh,
          region: [
            Number(rx1.toFixed(4)),
            Number(ry1.toFixed(4)),
            Number(rx2.toFixed(4)),
            Number(ry2.toFixed(4)),
          ],
        });
      },
      [onCropCapture, onNotify, t],
    );

    useEffect(() => {
      if (!cropMode) {
        cropDragRef.current = null;
        setCropRect(null);
      }
    }, [cropMode]);

    const sortedXrayNodes = useMemo(() => {
      if (!inspectOverlay) return [];
      return [...inspectOverlay.nodes].sort((a, b) => {
        const areaA =
          Math.max(0, a.bounds[2] - a.bounds[0]) * Math.max(0, a.bounds[3] - a.bounds[1]);
        const areaB =
          Math.max(0, b.bounds[2] - b.bounds[0]) * Math.max(0, b.bounds[3] - b.bounds[1]);
        return areaB - areaA;
      });
    }, [inspectOverlay]);

    useEffect(() => {
      setHoveredXray(null);
      setXrayDragLine(null);
      xrayDragRef.current = null;
      if (!inspectOverlay) {
        return;
      }
    }, [inspectOverlay]);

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

    // 将可变回调与选项保存在 ref 中，避免切换「操控中/防误触」或父组件重渲染时断开重连视频流
    const latestRef = useRef({
      t,
      interactive,
      clipboardSync,
      onUserGesture,
      onStatusChange,
      onFpsChange,
      onClipboardReceive,
      onNotify,
      triggerRipple,
      updateSize,
      updateSummary,
    });
    latestRef.current = {
      t,
      interactive,
      clipboardSync,
      onUserGesture,
      onStatusChange,
      onFpsChange,
      onClipboardReceive,
      onNotify,
      triggerRipple,
      updateSize,
      updateSummary,
    };

    // 监听脚本操作事件（经由 SSE -> window CustomEvent 派发，不触发全局 Store 重渲染）
    useEffect(() => {
      const clearAll = () => {
        for (const timerId of scriptTimersRef.current) {
          window.clearTimeout(timerId);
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

        const text = formatScriptPillLabel(evt, latestRef.current.t);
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
          iosStreamMode === "realtime"
            ? latestRef.current.t("devices.player.iosRealtime")
            : latestRef.current.t("devices.player.iosPoll"),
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
          onError: (msg) =>
            latestRef.current.onStatusChange?.(
              latestRef.current.t("devices.player.errorPrefix", { msg }),
            ),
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
        latestRef.current.onStatusChange?.(latestRef.current.t("devices.player.noWebCodecs"));
        const img = imgRef.current;
        if (!img) return;
        const handle = startSwiptViewer(deviceId, img, {
          mode: "screenshot",
          intervalMs: iosPollIntervalMs,
          onFrame: (w, h) => latestRef.current.updateSize(w, h),
          onError: (msg) =>
            latestRef.current.onStatusChange?.(
              latestRef.current.t("devices.player.errorPrefix", { msg }),
            ),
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
      latestRef.current.onStatusChange?.(latestRef.current.t("devices.player.connectingAndroid"));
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
                latestRef.current.onNotify?.(
                  latestRef.current.t("devices.player.clipboardSynced"),
                  {
                    tone: "info",
                    detail: text.slice(0, 40),
                  },
                ),
              )
              .catch(() => {});
          }
        },
        onClipboardAck: () => {
          latestRef.current.onNotify?.(latestRef.current.t("devices.player.clipboardPasted"), {
            tone: "success",
          });
        },
        onScreenState: (st) => latestRef.current.updateSummary(st),
        onTouchFeedback: (nx, ny) => latestRef.current.triggerRipple(nx, ny),
        onUserGesture: (g) => latestRef.current.onUserGesture?.(g),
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
          onNotify?.(on ? t("devices.player.screenOnToast") : t("devices.player.screenOffToast"), {
            tone: "success",
            detail: next.note || undefined,
          });
        } catch (err) {
          onNotify?.(t("devices.player.screenToggleFailed"), {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      },
      [deviceId, onNotify, t, updateSummary],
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
          onNotify?.(t("devices.player.captureCopied"), { tone: "success" });
          return;
        }
        const objUrl = URL.createObjectURL(rawBlob);
        window.open(objUrl, "_blank", "noopener,noreferrer");
        onNotify?.(t("devices.player.captureOpened"), { tone: "info" });
      } catch (err) {
        onNotify?.(t("devices.player.captureFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }, [deviceId, onNotify, t]);

    useImperativeHandle(
      ref,
      () => ({
        pressBack: () => {
          if (platform === "ios" || !HAS_WEBCODECS) {
            void swiptRef.current?.back();
            latestRef.current.onUserGesture?.({ kind: "back", ts: Date.now() });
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

    const getImgContentClientRect = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      const nw = screenSizeRef.current.width;
      const nh = screenSizeRef.current.height;
      if (rect.width <= 0 || rect.height <= 0 || nw <= 0 || nh <= 0) {
        return rect;
      }
      const fit = typeof window !== "undefined" ? window.getComputedStyle(el).objectFit : "contain";
      if (fit === "fill") return rect;
      const targetRatio = rect.width / rect.height;
      const mediaRatio = nw / nh;
      if (Math.abs(mediaRatio - targetRatio) < 0.005) return rect;
      if (mediaRatio > targetRatio) {
        const renderH = rect.width / mediaRatio;
        return {
          left: rect.left,
          top: rect.top + (rect.height - renderH) / 2,
          width: rect.width,
          height: renderH,
        };
      }
      const renderW = rect.height * mediaRatio;
      return {
        left: rect.left + (rect.width - renderW) / 2,
        top: rect.top,
        width: renderW,
        height: rect.height,
      };
    };

    const mapPointerCoords = (
      el: HTMLElement,
      clientX: number,
      clientY: number,
    ): { x: number; y: number; nx: number; ny: number } => {
      const rect = getImgContentClientRect(el);
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      return {
        x: Math.round(rx * screenSize.width),
        y: Math.round(ry * screenSize.height),
        nx: rx,
        ny: ry,
      };
    };

    const mapXrayPointer = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
      const svg = xraySvgRef.current;
      if (!svg || !inspectOverlay) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      return {
        x: Math.round(rx * inspectOverlay.width),
        y: Math.round(ry * inspectOverlay.height),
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
              alt={t("devices.player.screenAlt")}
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
                const mapped = mapPointerCoords(e.currentTarget, e.clientX, e.clientY);
                triggerRipple(mapped.nx, mapped.ny);
                pointerDownRef.current = { x: e.clientX, y: e.clientY, ts: Date.now() };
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
                const w = Math.max(1, screenSize.width);
                const h = Math.max(1, screenSize.height);
                const now = Date.now();
                if (Math.hypot(p2.x - p1.x, p2.y - p1.y) > 18) {
                  void swiptRef.current.swipe(p1.x, p1.y, p2.x, p2.y);
                  latestRef.current.onUserGesture?.({
                    kind: "swipe",
                    nx: p1.x / w,
                    ny: p1.y / h,
                    nx2: p2.x / w,
                    ny2: p2.y / h,
                    durationMs: Math.max(120, Math.min(2500, now - start.ts)),
                    ts: now,
                  });
                } else {
                  void swiptRef.current.tap(p2.x, p2.y);
                  latestRef.current.onUserGesture?.({
                    kind: "tap",
                    nx: p2.x / w,
                    ny: p2.y / h,
                    ts: now,
                  });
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
              aria-label={t("devices.player.screenAlt")}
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
                    const firstPt = event.points[0];
                    const lastPt = event.points[event.points.length - 1];
                    if (!firstPt || !lastPt) return null;
                    const [sx, sy] = firstPt;
                    const [ex, ey] = lastPt;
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
                  const pts: Array<[number, number]> = event.points.map(([px, py]) => [
                    px * overlayBox.width,
                    py * overlayBox.height,
                  ]);
                  const first = pts[0];
                  const prev = pts[pts.length - 2];
                  const last = pts[pts.length - 1];
                  if (!first || !prev || !last) return null;
                  const d = pts
                    .map(
                      ([x, y], idx) => `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`,
                    )
                    .join(" ");
                  const [sx, sy] = first;
                  const [pPrevX, pPrevY] = prev;
                  const [ex, ey] = last;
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
          {inspectOverlay && overlayBox && (
            <>
              <svg
                ref={xraySvgRef}
                className="pl-xray-overlay"
                style={{
                  left: overlayBox.left,
                  top: overlayBox.top,
                  width: overlayBox.width,
                  height: overlayBox.height,
                  touchAction: "none",
                }}
                viewBox={`0 0 ${inspectOverlay.width} ${inspectOverlay.height}`}
                aria-label={t("devices.player.xrayAria")}
                onMouseLeave={() => setHoveredXray(null)}
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return;
                  const pt = mapXrayPointer(e);
                  xrayDragRef.current = {
                    startX: pt.x,
                    startY: pt.y,
                    curX: pt.x,
                    curY: pt.y,
                    moved: false,
                  };
                }}
                onPointerMove={(e) => {
                  const drag = xrayDragRef.current;
                  if (!drag) return;
                  const pt = mapXrayPointer(e);
                  drag.curX = pt.x;
                  drag.curY = pt.y;
                  const threshold = Math.max(24, inspectOverlay.width * 0.025);
                  if (
                    !drag.moved &&
                    Math.hypot(pt.x - drag.startX, pt.y - drag.startY) >= threshold
                  ) {
                    drag.moved = true;
                  }
                  if (drag.moved) {
                    setXrayDragLine({
                      x1: drag.startX,
                      y1: drag.startY,
                      x2: pt.x,
                      y2: pt.y,
                    });
                  }
                }}
                onPointerUp={(e) => {
                  const drag = xrayDragRef.current;
                  xrayDragRef.current = null;
                  setXrayDragLine(null);
                  if (!drag || !drag.moved) return;
                  const pt = mapXrayPointer(e);
                  suppressXrayClickRef.current = true;
                  window.setTimeout(() => {
                    suppressXrayClickRef.current = false;
                  }, 0);
                  onInspectPick?.({
                    label: t("devices.player.swipePathLabel"),
                    snippet: `await ctx.device.swipe(${drag.startX}, ${drag.startY}, ${pt.x}, ${pt.y}, 0.4);`,
                  });
                }}
                onPointerCancel={() => {
                  xrayDragRef.current = null;
                  setXrayDragLine(null);
                }}
              >
                <title>{t("devices.player.xrayAria")}</title>
                {sortedXrayNodes.map((n, idx) => {
                  const key = `n-${idx}`;
                  const [l, top, r, b] = n.bounds;
                  const w = Math.max(4, r - l);
                  const h = Math.max(4, b - top);
                  const isHovered = hoveredXray?.key === key;
                  const strokeColor = n.source === "ocr" ? "#f59e0b" : "#3b82f6";
                  const fillColor =
                    n.source === "ocr"
                      ? isHovered
                        ? "rgba(245, 158, 11, 0.28)"
                        : "rgba(245, 158, 11, 0.08)"
                      : isHovered
                        ? "rgba(59, 130, 246, 0.26)"
                        : "rgba(59, 130, 246, 0.06)";
                  const label =
                    n.text ||
                    n.contentDesc ||
                    n.resourceId ||
                    n.className ||
                    t("devices.player.nodeFallback");
                  const strokeW = Math.max(
                    1.5,
                    (inspectOverlay.width / 360) * (isHovered ? 2.4 : 1.3),
                  );
                  const pickNode = () =>
                    onInspectPick?.({
                      label,
                      snippet: buildMatcherSnippet(
                        n,
                        inspectOverlay.width,
                        inspectOverlay.height,
                        "click",
                      ),
                    });
                  return (
                    <rect
                      key={key}
                      x={l}
                      y={top}
                      width={w}
                      height={h}
                      fill={fillColor}
                      stroke={strokeColor}
                      strokeWidth={strokeW}
                      strokeOpacity={isHovered ? 1 : 0.72}
                      style={{ cursor: "pointer" }}
                      tabIndex={0}
                      onMouseEnter={() =>
                        setHoveredXray({
                          key,
                          label,
                          source: n.source,
                          center: n.center,
                          normCenter: {
                            nx: (n.center.x / Math.max(1, inspectOverlay.width)).toFixed(3),
                            ny: (n.center.y / Math.max(1, inspectOverlay.height)).toFixed(3),
                          },
                          resourceId: n.resourceId,
                          score: n.score,
                        })
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (suppressXrayClickRef.current) return;
                        pickNode();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          pickNode();
                        }
                      }}
                    />
                  );
                })}
                {(inspectOverlay.visionIcons ?? []).map((v, idx) => {
                  const key = `v-${idx}`;
                  const [l, top, r, b] = v.bounds;
                  const w = Math.max(4, r - l);
                  const h = Math.max(4, b - top);
                  const isHovered = hoveredXray?.key === key;
                  const label =
                    v.label || t("devices.player.visionIconFallback", { index: idx + 1 });
                  const strokeW = Math.max(
                    1.8,
                    (inspectOverlay.width / 360) * (isHovered ? 2.6 : 1.5),
                  );
                  const pickVision = () =>
                    onInspectPick?.({
                      label,
                      snippet: buildVisionSnippet(v, inspectOverlay.width, inspectOverlay.height),
                    });
                  return (
                    <rect
                      key={key}
                      x={l}
                      y={top}
                      width={w}
                      height={h}
                      fill={isHovered ? "rgba(168, 85, 247, 0.3)" : "rgba(168, 85, 247, 0.1)"}
                      stroke="#a855f7"
                      strokeWidth={strokeW}
                      strokeDasharray={
                        isHovered
                          ? undefined
                          : `${6 * (inspectOverlay.width / 360)} ${3 * (inspectOverlay.width / 360)}`
                      }
                      style={{ cursor: "pointer" }}
                      tabIndex={0}
                      onMouseEnter={() =>
                        setHoveredXray({
                          key,
                          label,
                          source: "vision",
                          center: v.center,
                          normCenter: {
                            nx: (v.center.x / Math.max(1, inspectOverlay.width)).toFixed(3),
                            ny: (v.center.y / Math.max(1, inspectOverlay.height)).toFixed(3),
                          },
                          score: v.score,
                        })
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (suppressXrayClickRef.current) return;
                        pickVision();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          pickVision();
                        }
                      }}
                    />
                  );
                })}
                {xrayDragLine &&
                  (() => {
                    const unit = Math.max(1, inspectOverlay.width / 360);
                    return (
                      <g pointerEvents="none">
                        <line
                          x1={xrayDragLine.x1}
                          y1={xrayDragLine.y1}
                          x2={xrayDragLine.x2}
                          y2={xrayDragLine.y2}
                          stroke="#10b981"
                          strokeWidth={2.8 * unit}
                          strokeDasharray={`${6 * unit} ${4 * unit}`}
                          strokeLinecap="round"
                        />
                        <circle
                          cx={xrayDragLine.x1}
                          cy={xrayDragLine.y1}
                          r={5 * unit}
                          fill="#10b981"
                          stroke="#ffffff"
                          strokeWidth={1.6 * unit}
                        />
                        <path
                          d={buildChevronPath(
                            xrayDragLine.x1,
                            xrayDragLine.y1,
                            xrayDragLine.x2,
                            xrayDragLine.y2,
                            10 * unit,
                          )}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={2.4 * unit}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </g>
                    );
                  })()}
              </svg>
              {hoveredXray && !xrayDragLine && (
                <div
                  className="pl-xray-tooltip-wrap"
                  style={{
                    left: overlayBox.left,
                    top: overlayBox.top,
                    width: overlayBox.width,
                    height: overlayBox.height,
                  }}
                  aria-hidden="true"
                >
                  <div className="pl-xray-tooltip">
                    <span className="pl-xray-tag" data-source={hoveredXray.source}>
                      {hoveredXray.source === "vision"
                        ? t("devices.player.tagVision")
                        : hoveredXray.source === "ocr"
                          ? "OCR"
                          : "UI"}
                      {hoveredXray.score !== undefined && hoveredXray.score > 0
                        ? ` ${Math.round(hoveredXray.score * 100)}%`
                        : ""}
                    </span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {hoveredXray.label}
                      {hoveredXray.resourceId && hoveredXray.resourceId !== hoveredXray.label
                        ? ` · ${hoveredXray.resourceId.split("/").pop()}`
                        : ""}
                    </span>
                    <span className="mono tabular" style={{ opacity: 0.78, flexShrink: 0 }}>
                      ({hoveredXray.center.x},{hoveredXray.center.y}) · ({hoveredXray.normCenter.nx}
                      ,{hoveredXray.normCenter.ny})
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
          {templateMatchOverlay && overlayBox && templateMatchOverlay.hits.length > 0 && (
            <svg
              className="pl-template-match-overlay"
              style={{
                left: overlayBox.left,
                top: overlayBox.top,
                width: overlayBox.width,
                height: overlayBox.height,
              }}
              viewBox={`0 0 ${templateMatchOverlay.width} ${templateMatchOverlay.height}`}
              aria-hidden="true"
            >
              {templateMatchOverlay.hits.map((hit, idx) => {
                const [l, top, r, b] = hit.bounds;
                const w = Math.max(4, r - l);
                const h = Math.max(4, b - top);
                const unit = Math.max(1, templateMatchOverlay.width / 360);
                const labelText = `#${idx + 1} ${(hit.score * 100).toFixed(1)}%`;
                const badgeH = 16 * unit;
                const badgeW = Math.max(54 * unit, labelText.length * 7.2 * unit);
                const badgeY = top > badgeH + 4 * unit ? top - badgeH - 2 * unit : b + 2 * unit;
                return (
                  <g key={`${l}-${top}-${r}-${b}-${hit.score.toFixed(4)}`}>
                    <rect
                      x={l}
                      y={top}
                      width={w}
                      height={h}
                      fill="rgba(16, 185, 129, 0.16)"
                      stroke="#10b981"
                      strokeWidth={2.4 * unit}
                      strokeDasharray={`${5 * unit} ${3 * unit}`}
                    />
                    <circle
                      cx={hit.center.x}
                      cy={hit.center.y}
                      r={3.5 * unit}
                      fill="#10b981"
                      stroke="#ffffff"
                      strokeWidth={1.2 * unit}
                    />
                    <rect
                      x={l}
                      y={badgeY}
                      width={badgeW}
                      height={badgeH}
                      rx={3 * unit}
                      fill="rgba(15, 23, 42, 0.88)"
                      stroke="#10b981"
                      strokeWidth={1 * unit}
                    />
                    <text
                      x={l + 5 * unit}
                      y={badgeY + badgeH * 0.72}
                      fill="#34d399"
                      fontSize={10 * unit}
                      fontWeight={700}
                      fontFamily="monospace"
                    >
                      {labelText}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
          {cropMode && overlayBox && (
            <div
              ref={cropOverlayRef}
              className="pl-crop-overlay"
              style={{
                left: overlayBox.left,
                top: overlayBox.top,
                width: overlayBox.width,
                height: overlayBox.height,
              }}
              aria-label={t("devices.player.cropOverlayAria")}
              onPointerDown={(e) => {
                if (e.pointerType === "mouse" && e.button !== 0) return;
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                const rect = e.currentTarget.getBoundingClientRect();
                const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
                cropDragRef.current = { startX: x, startY: y, curX: x, curY: y };
                setCropRect({ left: x, top: y, width: 0, height: 0 });
              }}
              onPointerMove={(e) => {
                const drag = cropDragRef.current;
                if (!drag) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
                drag.curX = x;
                drag.curY = y;
                setCropRect({
                  left: Math.min(drag.startX, x),
                  top: Math.min(drag.startY, y),
                  width: Math.abs(x - drag.startX),
                  height: Math.abs(y - drag.startY),
                });
              }}
              onPointerUp={(e) => {
                const drag = cropDragRef.current;
                cropDragRef.current = null;
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                }
                if (!drag) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
                const finalRect = {
                  left: Math.min(drag.startX, x),
                  top: Math.min(drag.startY, y),
                  width: Math.abs(x - drag.startX),
                  height: Math.abs(y - drag.startY),
                };
                if (finalRect.width >= 8 && finalRect.height >= 8) {
                  setCropRect(finalRect);
                  captureCropRegion(finalRect, rect.width, rect.height);
                } else {
                  setCropRect(null);
                }
              }}
              onPointerCancel={() => {
                cropDragRef.current = null;
                setCropRect(null);
              }}
            >
              {cropRect && cropRect.width > 2 && cropRect.height > 2 && (
                <div
                  className="pl-crop-selection"
                  style={{
                    left: cropRect.left,
                    top: cropRect.top,
                    width: cropRect.width,
                    height: cropRect.height,
                  }}
                />
              )}
            </div>
          )}
        </div>

        {compactToolbar && (
          <div className="pl-row" style={{ flexWrap: "wrap" }}>
            {isAndroid && HAS_WEBCODECS && (
              <>
                <Button size="sm" onClick={() => scrcpyRef.current?.pressBack()}>
                  {t("devices.player.btnBack")}
                </Button>
                <Button size="sm" onClick={() => scrcpyRef.current?.pressHome()}>
                  {t("devices.player.btnHome")}
                </Button>
              </>
            )}
            {isAndroid && (
              <Button size="sm" onClick={() => void togglePhysicalScreen(isScreenOff)}>
                {isScreenOff ? <Sun size={13} /> : <Moon size={13} />}
                {isScreenOff ? t("devices.player.btnScreenOn") : t("devices.player.btnScreenOff")}
              </Button>
            )}
            <Button size="sm" onClick={() => void captureScreenshot()}>
              <Camera size={13} /> {t("devices.player.btnCapture")}
            </Button>
          </div>
        )}
      </>
    );
  },
);
