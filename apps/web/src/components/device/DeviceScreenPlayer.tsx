import type { DevicePlatform } from "@pilot/contracts";
import { Camera, Moon, Sun } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { api, getStoredToken } from "../../lib/api/client.js";
import type { ScrcpyScreenSummary } from "../../lib/api/types.js";
import { ScrcpyWebCodecsPlayer } from "../../lib/scrcpy-player.js";
import { type SwiptViewerHandle, startSwiptViewer } from "../../lib/swipt-player.js";
import { Button } from "../ui/index.js";

export const HAS_WEBCODECS = typeof VideoDecoder !== "undefined";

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
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const scrcpyRef = useRef<ScrcpyWebCodecsPlayer | null>(null);
    const swiptRef = useRef<SwiptViewerHandle | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number } | null>(null);

    const [screenSize, setScreenSize] = useState({ width: 1080, height: 2400 });
    const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);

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
        setScreenSize(next);
        onSizeChange?.(next);
      },
      [onSizeChange],
    );

    useEffect(() => {
      if (!active || !deviceId) {
        scrcpyRef.current?.stop();
        scrcpyRef.current = null;
        swiptRef.current?.stop();
        swiptRef.current = null;
        updateSummary(null);
        return;
      }

      if (platform === "ios") {
        onStatusChange?.(iosStreamMode === "realtime" ? "MJPEG 实时流中" : "轮询投屏中");
        const img = imgRef.current;
        if (!img) {
          return;
        }
        const handle = startSwiptViewer(deviceId, img, {
          mode: "swipt",
          streamMode: iosStreamMode,
          intervalMs: iosPollIntervalMs,
          onFrame: (w, h) => {
            updateSize(w, h);
            if (!interactive) {
              onStatusChange?.(`${w}×${h}`);
            }
          },
          onError: (msg) => onStatusChange?.(`异常: ${msg}`),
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
            updateSummary({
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
        // WebCodecs 仅在安全上下文（https / localhost）可用；经 http://局域网IP 访问时降级为截图轮询
        onStatusChange?.("截图轮询模式（非 HTTPS，无 WebCodecs）");
        const img = imgRef.current;
        if (!img) return;
        const handle = startSwiptViewer(deviceId, img, {
          mode: "screenshot",
          intervalMs: iosPollIntervalMs,
          onFrame: (w, h) => updateSize(w, h),
          onError: (msg) => onStatusChange?.(`异常: ${msg}`),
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
      onStatusChange?.("连接 Android 实时流…");
      const player = new ScrcpyWebCodecsPlayer(deviceId, canvas, {
        onStatus: (st, detail) => onStatusChange?.(detail ? `${st}: ${detail}` : st),
        onSize: (w, h) => updateSize(w, h),
        onClipboard: (text) => {
          if (!clipboardSync || !text) return;
          onClipboardReceive?.(text);
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(text)
              .then(() =>
                onNotify?.("已同步手机剪贴板", { tone: "info", detail: text.slice(0, 40) }),
              )
              .catch(() => {});
          }
        },
        onClipboardAck: () => {
          onNotify?.("已粘贴到手机剪贴板", { tone: "success" });
        },
        onScreenState: (st) => updateSummary(st),
        onFps: (val) => onFpsChange?.(val),
      });
      scrcpyRef.current = player;
      const unbind = interactive ? player.bindCanvasEvents(canvas) : () => {};
      player.start();
      fetchInitialScreenState();

      return () => {
        unbind();
        player.stop();
        scrcpyRef.current = null;
        if (holdScrcpy) {
          void api.releaseScrcpy(deviceId).catch(() => {});
        }
      };
    }, [
      active,
      deviceId,
      platform,
      interactive,
      holdScrcpy,
      clipboardSync,
      iosStreamMode,
      iosPollIntervalMs,
      onStatusChange,
      onFpsChange,
      onClipboardReceive,
      onNotify,
      updateSize,
      updateSummary,
    ]);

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
        <div className={stageClassName} style={maxHeight !== undefined ? { maxHeight } : undefined}>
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
            <canvas ref={canvasRef} className="pl-screen-canvas" width={360} height={760} />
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
