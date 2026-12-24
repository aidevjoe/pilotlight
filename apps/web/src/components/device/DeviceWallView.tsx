import type { AppConfig, DeviceActionEvent, HumanInterventionEvent } from "@pilot/contracts";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpDown,
  CheckCircle2,
  CheckSquare,
  Clock,
  ExternalLink,
  Hand,
  Home,
  Layers,
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Undo2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem } from "../../lib/api/types.js";
import { subscribeDeviceAction } from "../../lib/device-action-bus.js";
import { formatCountdown } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatActiveRunLabel } from "../../lib/labels.js";
import { computeMediaContentClientRect, ScrcpyWebCodecsPlayer } from "../../lib/scrcpy-player.js";
import { isPageHidden, LiveText } from "../../lib/timers.js";
import { Badge, Button, Card, EmptyState, SegmentedControl, Select } from "../ui/index.js";
import { DeviceBatteryIcon, useDeviceBattery } from "./DeviceBatteryIcon.js";
import { DeviceScreenConsole } from "./DeviceScreenConsole.js";

export interface DeviceWallViewProps {
  devices: FleetDeviceItem[];
  activeRuns: ActiveRunItem[];
  activeInterventions: HumanInterventionEvent[];
  syncTargetIds: string[];
  appConfig?: AppConfig | null;
  onToggleSyncTarget: (deviceId: string) => void;
  onOpenDevice: (device: FleetDeviceItem) => void;
  onOpenCastingSettings?: () => void;
  onInterventionResolved?: () => Promise<void> | void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "warn" | "danger"; detail?: string },
  ) => void;
}

type WallSizeMode = "auto" | "lg" | "md" | "sm";
type WallEffectiveSize = "lg" | "md" | "sm" | "xs";
type WallStatusFilter = "all" | "running" | "intervention" | "idle" | "offline";
type WallRefreshMode = "live" | 1000 | 1500 | 3000;

const INTERVAL_STORAGE_KEY = "pl.wall.intervalMs";
const SIZE_STORAGE_KEY = "pl.wall.sizeMode";
const SMART_SORT_STORAGE_KEY = "pl.wall.smartSort";
const VALID_INTERVALS = new Set([1000, 1500, 3000]);
const VALID_SIZES = new Set<WallSizeMode>(["auto", "lg", "md", "sm"]);
const OFFLINE_RETRY_MS = 15000;
const SLEEP_POLL_INTERVAL_MS = 20000;
const MAX_WALL_LIVE_STREAMS = 6;

interface WallGestureItem {
  id: number;
  event: DeviceActionEvent;
}

interface WallVideoBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function supportsWebCodecsLive(): boolean {
  return typeof window !== "undefined" && typeof VideoDecoder !== "undefined";
}

function readStoredRefreshMode(): WallRefreshMode {
  try {
    const rawStr = window.localStorage.getItem(INTERVAL_STORAGE_KEY);
    if (rawStr === "live" && supportsWebCodecsLive()) return "live";
    const raw = Number(rawStr);
    if (VALID_INTERVALS.has(raw)) return raw as 1000 | 1500 | 3000;
  } catch {
    // ignore storage errors
  }
  return 1500;
}

function readStoredSizeMode(): WallSizeMode {
  try {
    const raw = window.localStorage.getItem(SIZE_STORAGE_KEY) as WallSizeMode | null;
    if (raw && VALID_SIZES.has(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

function readStoredSmartSort(): boolean {
  try {
    const raw = window.localStorage.getItem(SMART_SORT_STORAGE_KEY);
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

function resolveEffectiveSize(mode: WallSizeMode, count: number): WallEffectiveSize {
  if (mode !== "auto") return mode;
  if (count <= 2) return "lg";
  if (count <= 4) return "md";
  if (count <= 8) return "sm";
  return "xs";
}

function resolveThumbProfile(size: WallEffectiveSize): { maxWidth: number; quality: number } {
  if (size === "lg") return { maxWidth: 480, quality: 72 };
  if (size === "md") return { maxWidth: 380, quality: 70 };
  if (size === "sm") return { maxWidth: 320, quality: 68 };
  return { maxWidth: 260, quality: 65 };
}

function resolveWallRenderFpsCap(size: WallEffectiveSize, controlling: boolean): number | null {
  if (controlling) return null;
  if (size === "lg") return 30;
  if (size === "md") return 20;
  return 15;
}

function computeWallImageBox(
  container: HTMLElement,
  media: HTMLElement,
  naturalWidth: number,
  naturalHeight: number,
): WallVideoBox | null {
  const content = computeMediaContentClientRect(media, naturalWidth, naturalHeight);
  if (content.width <= 0 || content.height <= 0) return null;
  const cRect = container.getBoundingClientRect();
  return {
    left: content.left - cRect.left,
    top: content.top - cRect.top,
    width: content.width,
    height: content.height,
  };
}

function buildWallArrow(x1: number, y1: number, x2: number, y2: number, size = 6): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

function DeviceWallTile({
  device,
  activeRun,
  intervention,
  synced,
  intervalMs,
  liveEligible,
  effectiveSize,
  paused,
  controlling,
  clipboardSyncEnabled,
  onInViewChange,
  onToggleSync,
  onToggleControl,
  onExitControl,
  onMakeMaster,
  onOpen,
  onInterventionResolved,
  onNotify,
}: {
  device: FleetDeviceItem;
  activeRun?: ActiveRunItem;
  intervention?: HumanInterventionEvent;
  synced: boolean;
  intervalMs: number;
  liveEligible: boolean;
  effectiveSize: WallEffectiveSize;
  paused: boolean;
  controlling: boolean;
  clipboardSyncEnabled: boolean;
  onInViewChange?: (deviceId: string, visible: boolean) => void;
  onToggleSync: () => void;
  onToggleControl?: () => void;
  onExitControl?: () => void;
  onMakeMaster?: () => void;
  onOpen: () => void;
  onInterventionResolved?: () => Promise<void> | void;
  onNotify?: DeviceWallViewProps["onNotify"];
}) {
  const { t } = useI18n();
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [overlayBox, setOverlayBox] = useState<WallVideoBox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFrameAt, setLastFrameAt] = useState<number | null>(null);
  const [staleSeconds, setStaleSeconds] = useState<number | null>(null);
  const [inView, setInView] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [liveFallback, setLiveFallback] = useState(false);
  const [liveReady, setLiveReady] = useState(false);
  const [liveFps, setLiveFps] = useState(0);
  const [activePlayer, setActivePlayer] = useState<ScrcpyWebCodecsPlayer | null>(null);
  const [ripples, setRipples] = useState<Array<{ id: number; x: number; y: number }>>([]);
  const [interventionBusy, setInterventionBusy] = useState(false);
  const [isSleeping, setIsSleeping] = useState(false);
  const [gestures, setGestures] = useState<WallGestureItem[]>([]);
  const tileRef = useRef<HTMLDivElement | null>(null);
  const prevUrlRef = useRef<string | null>(null);
  const etagRef = useRef<string | null>(null);
  const screenStageRef = useRef<HTMLDivElement | null>(null);
  const imgElRef = useRef<HTMLImageElement | null>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const playerRef = useRef<ScrcpyWebCodecsPlayer | null>(null);
  const imgSizeRef = useRef<{ w: number; h: number } | null>(null);
  const onNotifyRef = useRef(onNotify);
  const onExitControlRef = useRef(onExitControl);
  const fetchNowRef = useRef<(() => void) | null>(null);
  const seqRef = useRef(0);
  const rippleSeqRef = useRef(0);
  const rippleTimersRef = useRef<Set<number>>(new Set());

  imgSizeRef.current = imgSize;
  onNotifyRef.current = onNotify;
  onExitControlRef.current = onExitControl;

  const runningLabel = formatActiveRunLabel(activeRun, device.lease?.ownerLabel);
  const isDisabled = !device.enabled;
  const isConnError = device.connectionStatus === "error";
  const isOffline = isConnError || isDisabled;
  const battery = useDeviceBattery(
    device.deviceId,
    device.platform === "android" && inView && !isOffline && !paused,
  );
  const isBusy = Boolean(runningLabel);
  const cannotAddSync = !synced && (isOffline || isBusy);
  const useLiveStream = liveEligible && inView && !paused && !isOffline && !liveFallback;
  const canControl = !onMakeMaster && useLiveStream && liveReady;
  const isControlling = controlling && canControl;
  const shouldPollSleep =
    inView && !isOffline && !isBusy && !paused && !useLiveStream && !device.scrcpyRunning;
  const { maxWidth: thumbMaxWidth, quality: thumbQuality } = resolveThumbProfile(effectiveSize);
  const isBoosted = !isOffline && (isBusy || synced || hovered);
  const smartIntervalMs = isConnError
    ? Math.max(intervalMs, OFFLINE_RETRY_MS)
    : isBoosted
      ? intervalMs >= 3000
        ? hovered
          ? 1500
          : intervalMs
        : Math.max(500, Math.round(intervalMs / 2))
      : intervalMs;
  const syncBtnTitle = synced
    ? t("devices.wall.syncActiveTitle")
    : isOffline
      ? t("devices.wall.syncDisabledOffline")
      : isBusy
        ? t("devices.wall.syncDisabledBusy")
        : t("devices.wall.syncInactiveTitle");

  // 同步缩略图 / 实时画布 SVG 叠加层位置，精确扣除 object-fit: contain 留黑边
  useEffect(() => {
    const container = screenStageRef.current;
    const media = useLiveStream && liveReady ? canvasElRef.current : imgElRef.current;
    if (!container || !media || !imgSize) {
      setOverlayBox(null);
      return;
    }
    const sync = () => {
      const next = computeWallImageBox(container, media, imgSize.w, imgSize.h);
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
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(container);
    ro.observe(media);
    return () => ro.disconnect();
  }, [imgSize, liveReady, useLiveStream]);

  // Reset live fallback when live mode is toggled back on or device changes
  useEffect(() => {
    if (!liveEligible) {
      setLiveFallback(false);
    }
  }, [liveEligible]);

  // Android 实时预览流（复用 ScrcpyWebCodecsPlayer Worker + OffscreenCanvas 硬解）
  useEffect(() => {
    if (!useLiveStream) {
      playerRef.current = null;
      setActivePlayer(null);
      setLiveReady(false);
      setLiveFps(0);
      return;
    }
    const canvas = canvasElRef.current;
    if (!canvas) return;

    let disposed = false;
    setLiveReady(false);
    setLiveFps(0);

    const player = new ScrcpyWebCodecsPlayer(device.deviceId, canvas, {
      onStatus: (status, detail) => {
        if (disposed) return;
        if (status === "unsupported") {
          setLiveFallback(true);
          return;
        }
        if (status === "disconnected" || status === "reconnecting" || status === "error") {
          setLiveReady(false);
          setLiveFps(0);
          onExitControlRef.current?.();
          if (status === "error" && detail) {
            setError(detail);
          }
        }
      },
      onControlError: (message) => {
        if (disposed) return;
        onNotifyRef.current?.(message, { tone: "danger" });
      },
      onSize: (width, height) => {
        if (disposed || width <= 0 || height <= 0) return;
        setImgSize((prev) =>
          prev && prev.w === width && prev.h === height ? prev : { w: width, h: height },
        );
      },
      onFrame: () => {
        if (disposed) return;
        setLiveReady(true);
        setError(null);
        setStaleSeconds(null);
        setLastFrameAt(Date.now());
      },
      onTouchFeedback: (nx, ny) => {
        if (disposed) return;
        const container = screenStageRef.current;
        const canvasEl = canvasElRef.current;
        const size = imgSizeRef.current;
        if (!container || !canvasEl || !size) return;
        const box = computeWallImageBox(container, canvasEl, size.w, size.h);
        if (!box) return;
        const id = ++rippleSeqRef.current;
        const x = box.left + nx * box.width;
        const y = box.top + ny * box.height;
        setRipples((prev) => [...prev.slice(-4), { id, x, y }]);
        const timerId = window.setTimeout(() => {
          rippleTimersRef.current.delete(timerId);
          setRipples((prev) => prev.filter((item) => item.id !== id));
        }, 360);
        rippleTimersRef.current.add(timerId);
      },
      onClipboard: () => {},
      onFps: (fps) => {
        if (disposed) return;
        setLiveFps(fps);
      },
    });
    playerRef.current = player;
    setActivePlayer(player);
    player.start();

    return () => {
      disposed = true;
      player.stop();
      playerRef.current = null;
      setActivePlayer(null);
    };
  }, [device.deviceId, useLiveStream]);

  // 原地操控：仅在显式开启时绑定画布输入事件，切换开关时不断开视频流与 Worker
  useEffect(() => {
    if (!isControlling || !activePlayer) {
      return;
    }
    const canvas = canvasElRef.current;
    if (!canvas) {
      return;
    }
    return activePlayer.bindCanvasEvents(canvas, { keyTarget: imeInputRef.current });
  }, [activePlayer, isControlling]);

  // 监控墙非操控态按卡片尺寸动态节流上屏帧率，开启操控后立即恢复满帧率
  useEffect(() => {
    if (!activePlayer) return;
    activePlayer.setMaxRenderFps(resolveWallRenderFpsCap(effectiveSize, isControlling));
  }, [activePlayer, effectiveSize, isControlling]);

  // 原地操控期间支持桌面端粘贴同步到手机剪贴板
  useEffect(() => {
    if (!isControlling || !clipboardSyncEnabled || !activePlayer) {
      return;
    }
    const onPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement;
      const isImeProxy = Boolean(imeInputRef.current && activeEl === imeInputRef.current);
      const tag = (activeEl?.tagName ?? "").toUpperCase();
      if (!isImeProxy && (tag === "INPUT" || tag === "TEXTAREA")) return;
      const text = e.clipboardData?.getData("text");
      if (!text) return;
      e.preventDefault();
      activePlayer.sendClipboard(text, true);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [activePlayer, clipboardSyncEnabled, isControlling]);

  // 实时流降级或不可用时自动退出原地操控
  useEffect(() => {
    if (controlling && (!useLiveStream || liveFallback)) {
      onExitControlRef.current?.();
    }
  }, [controlling, liveFallback, useLiveStream]);

  // 卸载时清理触控涟漪定时器
  useEffect(() => {
    return () => {
      for (const timerId of rippleTimersRef.current) {
        window.clearTimeout(timerId);
      }
      rippleTimersRef.current.clear();
    };
  }, []);

  const handleResolveIntervention = useCallback(
    async (action: "continue" | "abort") => {
      if (!intervention || interventionBusy) return;
      setInterventionBusy(true);
      try {
        await api.resumeHumanIntervention(intervention.runId, action);
        if (action === "continue") {
          onExitControlRef.current?.();
        }
        onNotifyRef.current?.(
          action === "continue"
            ? t("devices.console.interventionResumed")
            : t("devices.console.interventionAborted"),
          {
            tone: action === "continue" ? "success" : "info",
          },
        );
        await onInterventionResolved?.();
      } catch (err) {
        onNotifyRef.current?.(t("devices.console.actionFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setInterventionBusy(false);
      }
    },
    [intervention, interventionBusy, onInterventionResolved, t],
  );

  // IntersectionObserver：滚出可视区自动暂停拉帧并向监控墙汇报可见态，动态让出直播槽位
  useEffect(() => {
    const el = tileRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      onInViewChange?.(device.deviceId, true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInView(entry.isIntersecting);
          onInViewChange?.(device.deviceId, entry.isIntersecting);
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      onInViewChange?.(device.deviceId, false);
    };
  }, [device.deviceId, onInViewChange]);

  // 缩略图尺寸变化或设备切换时清空 ETag，确保拉取新分辨率
  useEffect(() => {
    void device.deviceId;
    void thumbMaxWidth;
    void thumbQuality;
    etagRef.current = null;
  }, [device.deviceId, thumbMaxWidth, thumbQuality]);

  // 自适应低帧率轮询缩略图（页面隐藏、屏外、暂停、已停用或实时流运行中时暂停；支持 ETag 304 去重与异常退避）
  useEffect(() => {
    if (isDisabled || paused || !inView || useLiveStream) {
      return;
    }

    let cancelled = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;

    const fetchFrame = async () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void fetchFrame(), smartIntervalMs);
        return;
      }
      controller?.abort();
      controller = new AbortController();
      let failed = false;
      try {
        const url = api.screenshotUrl(device.deviceId, {
          maxWidth: thumbMaxWidth,
          quality: thumbQuality,
        });
        const headers: Record<string, string> = {};
        if (etagRef.current) {
          headers["If-None-Match"] = etagRef.current;
        }
        const res = await fetch(url, {
          credentials: "same-origin",
          cache: "no-store",
          headers,
          signal: controller.signal,
        });
        if (res.status === 304) {
          if (!cancelled) {
            setLastFrameAt(Date.now());
            setStaleSeconds(null);
            setError(null);
          }
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const nextEtag = res.headers?.get?.("etag") ?? null;
        if (nextEtag) {
          etagRef.current = nextEtag;
        }
        const blob = await res.blob();
        if (cancelled) return;
        const nextUrl = URL.createObjectURL(blob);
        if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = nextUrl;
        setImgUrl(nextUrl);
        setLastFrameAt(Date.now());
        setStaleSeconds(null);
        setError(null);
      } catch (err) {
        failed = true;
        if (!cancelled && !(err instanceof DOMException && err.name === "AbortError")) {
          setError(err instanceof Error ? err.message : t("devices.wall.loadFailed"));
        }
      } finally {
        if (!cancelled) {
          const nextDelay = failed ? Math.max(smartIntervalMs, OFFLINE_RETRY_MS) : smartIntervalMs;
          timer = window.setTimeout(() => void fetchFrame(), nextDelay);
        }
      }
    };

    fetchNowRef.current = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      etagRef.current = null;
      setError(null);
      void fetchFrame();
    };

    void fetchFrame();
    return () => {
      cancelled = true;
      fetchNowRef.current = null;
      controller?.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    device.deviceId,
    inView,
    isDisabled,
    paused,
    smartIntervalMs,
    t,
    thumbMaxWidth,
    thumbQuality,
    useLiveStream,
  ]);

  // Unmount cleanup for blob URL
  useEffect(() => {
    return () => {
      if (prevUrlRef.current) {
        URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = null;
      }
    };
  }, []);

  // 轻量检测空闲设备的休眠状态（仅非运行/非离线/非实时流时每 20s 轮询一次，忽略物理熄屏但系统唤醒的状态）
  useEffect(() => {
    if (!shouldPollSleep) {
      setIsSleeping(false);
      return;
    }
    let cancelled = false;
    const checkSleep = async () => {
      if (cancelled || document.visibilityState === "hidden") return;
      try {
        if (device.platform === "android") {
          const res = await api.getScreenState(device.deviceId);
          if (cancelled) return;
          setIsSleeping(
            Boolean(
              res.supported &&
                (res.isAwake === false || (res.isAwake === undefined && res.awake === false)),
            ),
          );
        } else if (device.platform === "ios") {
          const res = await api.getSwiptState(device.deviceId);
          if (cancelled) return;
          setIsSleeping(Boolean(res.supported && (res.isAwake === false || res.locked === true)));
        }
      } catch {
        // Ignore transient power-state probe errors
      }
    };
    void checkSleep();
    const timerId = window.setInterval(() => {
      if (!isPageHidden()) void checkSleep();
    }, SLEEP_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [device.deviceId, device.platform, shouldPollSleep]);

  // Track frame freshness to warn on stale frames when polling fails silently
  useEffect(() => {
    if (paused || isDisabled || useLiveStream || lastFrameAt === null) {
      setStaleSeconds(null);
      return;
    }
    const staleThresholdMs = Math.max(intervalMs * 3, 8000);
    const check = () => {
      const ageMs = Date.now() - lastFrameAt;
      if (ageMs >= staleThresholdMs) {
        setStaleSeconds(Math.floor(ageMs / 1000));
      } else {
        setStaleSeconds(null);
      }
    };
    check();
    const id = window.setInterval(() => {
      if (!isPageHidden()) check();
    }, 2000);
    return () => window.clearInterval(id);
  }, [intervalMs, isDisabled, lastFrameAt, paused, useLiveStream]);

  // 叠加当前设备的实时脚本手势
  useEffect(() => {
    const timers = new Set<number>();
    const unsubscribe = subscribeDeviceAction((evt) => {
      if (document.visibilityState === "hidden") return;
      if (!evt || evt.deviceId !== device.deviceId) return;
      if (evt.kind !== "click" && evt.kind !== "swipe" && evt.kind !== "swipe_points") return;
      const id = ++seqRef.current;
      setGestures((prev) => [...prev.slice(-4), { id, event: evt }]);
      const timerId = window.setTimeout(() => {
        timers.delete(timerId);
        setGestures((prev) => prev.filter((item) => item.id !== id));
      }, 950);
      timers.add(timerId);
    });
    return () => {
      unsubscribe();
      for (const timerId of timers) window.clearTimeout(timerId);
      timers.clear();
    };
  }, [device.deviceId]);

  return (
    <div
      ref={tileRef}
      className="pl-wall-tile"
      data-intervention={intervention ? "true" : undefined}
      data-synced={synced ? "true" : undefined}
      data-controlling={isControlling ? "true" : undefined}
      data-offline={isOffline ? "true" : undefined}
    >
      <div className="pl-wall-tile-head">
        <div className="pl-wall-tile-identity">
          <strong className="pl-device-name pl-text-sm" title={device.name}>
            {device.name}
          </strong>
          {battery?.level !== null && battery?.level !== undefined && (
            <DeviceBatteryIcon level={battery.level} charging={battery.charging} />
          )}
        </div>
        <div className="pl-row pl-gap-1 pl-shrink-0">
          {canControl && onToggleControl && (
            <Button
              variant="ghost"
              size="sm"
              className="pl-wall-control-btn"
              data-active={isControlling ? "true" : undefined}
              aria-pressed={isControlling}
              aria-label={
                isControlling
                  ? t("devices.wall.controlExitTitle")
                  : t("devices.wall.controlEnterTitle")
              }
              title={
                isControlling
                  ? t("devices.wall.controlExitTitle")
                  : t("devices.wall.controlEnterTitle")
              }
              onClick={onToggleControl}
            >
              <Hand size={12} />
              <span>
                {isControlling ? t("devices.wall.controllingBtn") : t("devices.wall.controlBtn")}
              </span>
            </Button>
          )}
          {onMakeMaster && (
            <Button
              variant="ghost"
              size="sm"
              className="pl-wall-sync-btn"
              title={t("devices.wall.makeMasterTitle")}
              onClick={onMakeMaster}
            >
              <ArrowLeftRight size={12} />
              <span>{t("devices.wall.makeMasterBtn")}</span>
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="pl-wall-sync-btn"
            data-active={synced ? "true" : undefined}
            aria-pressed={synced}
            disabled={cannotAddSync}
            title={syncBtnTitle}
            onClick={onToggleSync}
          >
            {onMakeMaster ? (
              <X size={12} />
            ) : synced ? (
              <CheckSquare size={13} />
            ) : (
              <Square size={13} />
            )}
            <span>
              {onMakeMaster ? t("devices.wall.removeSyncBtn") : t("devices.wall.syncBtn")}
            </span>
          </Button>
        </div>
      </div>

      <div className="pl-wall-screen-wrap">
        <div
          ref={screenStageRef}
          className="pl-wall-screen-stage"
          data-controlling={isControlling ? "true" : undefined}
        >
          {useLiveStream && (
            <canvas
              key={device.deviceId}
              ref={canvasElRef}
              className="pl-wall-canvas"
              data-ready={liveReady ? "true" : undefined}
              data-controlling={isControlling ? "true" : undefined}
              tabIndex={isControlling ? 0 : -1}
              aria-label={t("devices.wall.previewAlt", { name: device.name })}
            />
          )}

          {isControlling && (
            <input
              ref={imeInputRef}
              type="text"
              className="pl-ime-proxy"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              tabIndex={-1}
              aria-hidden="true"
            />
          )}

          {(!useLiveStream || !liveReady) &&
            (imgUrl ? (
              <img
                ref={imgElRef}
                src={imgUrl}
                alt={t("devices.wall.previewAlt", { name: device.name })}
                className="pl-wall-img"
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    setImgSize((prev) =>
                      prev && prev.w === naturalWidth && prev.h === naturalHeight
                        ? prev
                        : { w: naturalWidth, h: naturalHeight },
                    );
                  }
                }}
              />
            ) : (
              <div className="pl-wall-placeholder">
                <span>
                  {isDisabled
                    ? t("devices.wall.disabledPreview")
                    : error
                      ? t("devices.wall.unavailable", { error })
                      : paused
                        ? t("devices.wall.pausedPreview")
                        : t("devices.wall.loadingPreview")}
                </span>
              </div>
            ))}

          {ripples.map((ripple) => (
            <span
              key={ripple.id}
              className="pl-touch-ripple"
              style={{ left: ripple.x, top: ripple.y }}
              aria-hidden="true"
            />
          ))}

          {gestures.length > 0 && overlayBox && (
            <svg
              className="pl-wall-gesture-svg"
              style={{
                left: overlayBox.left,
                top: overlayBox.top,
                width: overlayBox.width,
                height: overlayBox.height,
              }}
              viewBox={`0 0 ${overlayBox.width} ${overlayBox.height}`}
              aria-hidden="true"
            >
              {gestures.map(({ id, event }) => {
                if (event.kind === "click" && event.nx !== undefined && event.ny !== undefined) {
                  const cx = event.nx * overlayBox.width;
                  const cy = event.ny * overlayBox.height;
                  return (
                    <g key={id}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={7}
                        fill="rgba(56, 189, 248, 0.32)"
                        stroke="#38bdf8"
                        strokeWidth={1.6}
                      />
                      <circle cx={cx} cy={cy} r={2.6} fill="#ffffff" />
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
                  return (
                    <g key={id}>
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke="#38bdf8"
                        strokeWidth={2.2}
                        strokeLinecap="round"
                      />
                      <circle cx={x1} cy={y1} r={2.4} fill="#38bdf8" />
                      {Math.hypot(x2 - x1, y2 - y1) > 6 && (
                        <path
                          d={buildWallArrow(x1, y1, x2, y2, 6)}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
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
                  return (
                    <g key={id}>
                      <path
                        d={d}
                        fill="none"
                        stroke="#38bdf8"
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle cx={first[0]} cy={first[1]} r={2.4} fill="#38bdf8" />
                      {Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 6 && (
                        <path
                          d={buildWallArrow(prev[0], prev[1], last[0], last[1], 6)}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                    </g>
                  );
                }
                return null;
              })}
            </svg>
          )}

          {intervention && (
            <div className="pl-wall-alert-badge">
              <AlertTriangle size={12} />
              <span>{t("devices.wall.pendingHuman")}</span>
              <span className="pl-wall-alert-countdown">
                <LiveText render={(now) => formatCountdown(intervention.expiresAt - now)} />
              </span>
            </div>
          )}

          {paused && imgUrl && (
            <div className="pl-wall-stale-badge">
              <Pause size={10} />
              <span>{t("devices.wall.pausedBadge")}</span>
            </div>
          )}

          {useLiveStream && liveReady && (
            <div
              className="pl-wall-live-badge"
              data-controlling={isControlling ? "true" : undefined}
            >
              <span className="pl-wall-live-dot" aria-hidden="true" />
              <span>
                {isControlling
                  ? liveFps > 0
                    ? `${t("devices.wall.controllingBadge")} · ${liveFps} FPS`
                    : t("devices.wall.controllingBadge")
                  : liveFps > 0
                    ? `LIVE · ${liveFps} FPS`
                    : "LIVE"}
              </span>
            </div>
          )}

          {!paused && !useLiveStream && staleSeconds !== null && imgUrl && (
            <div className="pl-wall-stale-badge" data-warn="true">
              <Clock size={10} />
              <span>{t("devices.wall.staleSeconds", { seconds: staleSeconds })}</span>
            </div>
          )}

          {isSleeping && !intervention && !error && (
            <div className="pl-wall-sleep-overlay" aria-hidden="true">
              <span className="pl-wall-sleep-icon">
                <Moon size={16} />
              </span>
              <span className="pl-wall-sleep-title">{t("devices.wall.sleepingTitle")}</span>
              <span className="pl-wall-sleep-hint">{t("devices.wall.sleepingHint")}</span>
            </div>
          )}

          {!isControlling && (
            <button
              type="button"
              className="pl-wall-screen-hit"
              onClick={onOpen}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              title={t("devices.wall.openTitle", { name: device.name })}
              aria-label={t("devices.wall.openTitle", { name: device.name })}
            >
              {!(isSleeping && !intervention && !error) && (
                <div className="pl-wall-hover-hint">
                  <ExternalLink size={12} /> {t("devices.wall.enterConsole")}
                </div>
              )}
            </button>
          )}
        </div>

        {!imgUrl && !isDisabled && (error || isConnError) && !paused && (
          <Button
            variant="ghost"
            size="sm"
            className="pl-wall-retry-pill"
            onClick={() => fetchNowRef.current?.()}
          >
            <RefreshCw size={11} /> {t("devices.wall.retryNow")}
          </Button>
        )}
      </div>

      {isControlling && (
        <div
          className="pl-wall-control-bar"
          role="toolbar"
          aria-label={t("devices.wall.controlBarAria", { name: device.name })}
        >
          <div className="pl-wall-control-bar-group">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              title={t("devices.wall.controlBack")}
              aria-label={t("devices.wall.controlBack")}
              onClick={() => playerRef.current?.pressBack()}
            >
              <Undo2 size={13} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              title={t("devices.wall.controlHome")}
              aria-label={t("devices.wall.controlHome")}
              onClick={() => playerRef.current?.pressHome()}
            >
              <Home size={13} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              title={t("devices.wall.controlRecent")}
              aria-label={t("devices.wall.controlRecent")}
              onClick={() => playerRef.current?.pressAppSwitch()}
            >
              <Layers size={13} />
            </Button>
          </div>
          <div className="pl-wall-control-bar-group">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              title={t("devices.wall.controlOpenConsole")}
              aria-label={t("devices.wall.controlOpenConsole")}
              onClick={onOpen}
            >
              <ExternalLink size={12} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              title={t("devices.wall.controlExit")}
              aria-label={t("devices.wall.controlExit")}
              onClick={() => onExitControl?.()}
            >
              <X size={13} />
            </Button>
          </div>
        </div>
      )}

      {intervention ? (
        <div
          className="pl-wall-intervention-bar"
          role="alert"
          aria-label={t("devices.wall.interventionBarAria", { name: device.name })}
        >
          <span
            className="pl-wall-intervention-msg"
            title={intervention.message || intervention.title || t("devices.wall.pendingHuman")}
          >
            {intervention.title || intervention.message || t("devices.wall.pendingHuman")}
          </span>
          <div className="pl-wall-intervention-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={interventionBusy}
              title={t("devices.console.humanContinue")}
              onClick={() => void handleResolveIntervention("continue")}
            >
              <CheckCircle2 size={12} />
              <span>{t("devices.wall.interventionContinue")}</span>
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={interventionBusy}
              title={t("devices.console.humanAbort")}
              onClick={() => void handleResolveIntervention("abort")}
            >
              <XCircle size={12} />
              <span>{t("devices.wall.interventionAbort")}</span>
            </Button>
          </div>
        </div>
      ) : (
        !isControlling && (
          <div className="pl-wall-tile-foot">
            {runningLabel ? (
              <Badge tone="amber" dot pulse>
                <span className="pl-wall-run-label" title={runningLabel}>
                  {runningLabel}
                </span>
              </Badge>
            ) : isDisabled ? (
              <Badge tone="neutral" dot>
                {t("devices.wall.disabled")}
              </Badge>
            ) : isConnError ? (
              <Badge tone="danger" dot>
                {t("devices.wall.connError")}
              </Badge>
            ) : (
              <Badge tone="success" dot>
                {t("devices.wall.idle")}
              </Badge>
            )}
          </div>
        )
      )}
    </div>
  );
}

export function DeviceWallView({
  devices,
  activeRuns,
  activeInterventions,
  syncTargetIds,
  appConfig,
  onToggleSyncTarget,
  onOpenDevice,
  onOpenCastingSettings,
  onInterventionResolved,
  onNotify,
}: DeviceWallViewProps) {
  const { t } = useI18n();
  const [refreshMode, setRefreshMode] = useState<WallRefreshMode>(readStoredRefreshMode);
  const [sizeMode, setSizeMode] = useState<WallSizeMode>(readStoredSizeMode);
  const [smartSort, setSmartSort] = useState<boolean>(readStoredSmartSort);
  const [paused, setPaused] = useState(false);
  const [statusFilter, setStatusFilter] = useState<WallStatusFilter>("all");
  const [syncSplitActive, setSyncSplitActive] = useState(false);
  const [masterDeviceId, setMasterDeviceId] = useState<string | null>(null);
  const [syncPaused, setSyncPaused] = useState(false);
  const [mobileOptionsOpen, setMobileOptionsOpen] = useState(false);
  const [inViewMap, setInViewMap] = useState<Record<string, boolean>>({});
  const [controlledDeviceId, setControlledDeviceId] = useState<string | null>(null);

  const handleTileInViewChange = useCallback((deviceId: string, visible: boolean) => {
    setInViewMap((prev) => {
      if (prev[deviceId] === visible) return prev;
      return { ...prev, [deviceId]: visible };
    });
  }, []);

  const canUseLive = supportsWebCodecsLive();
  const hasAndroidDevice = useMemo(() => devices.some((d) => d.platform === "android"), [devices]);
  const intervalMs = refreshMode === "live" ? 1500 : refreshMode;

  const handleSetRefreshMode = (next: WallRefreshMode) => {
    setRefreshMode(next);
    setPaused(false);
    try {
      window.localStorage.setItem(INTERVAL_STORAGE_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleSetSizeMode = (next: WallSizeMode) => {
    setSizeMode(next);
    try {
      window.localStorage.setItem(SIZE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const handleToggleSmartSort = () => {
    setSmartSort((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SMART_SORT_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const enriched = useMemo(() => {
    return devices.map((dev, index) => {
      const activeRun = activeRuns.find(
        (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
      );
      const intervention = activeInterventions.find(
        (item) => item.deviceId === dev.deviceId && item.status === "waiting",
      );
      const isDisabled = !dev.enabled;
      const isConnError = dev.connectionStatus === "error";
      const isOffline = isDisabled || isConnError;
      const isRunning = Boolean(activeRun || dev.lease?.ownerLabel);
      const isIdle = !isOffline && !isRunning;

      // Priority for smart sort: intervention > running > connError > idle > disabled
      let priority = 1;
      if (intervention) priority = 4;
      else if (isRunning) priority = 3;
      else if (isConnError) priority = 2;
      else if (isDisabled) priority = 0;

      return {
        dev,
        index,
        activeRun,
        intervention,
        isOffline,
        isRunning,
        isIdle,
        priority,
      };
    });
  }, [devices, activeRuns, activeInterventions]);

  const counts = useMemo(() => {
    let running = 0;
    let intervention = 0;
    let idle = 0;
    let offline = 0;
    for (const item of enriched) {
      if (item.intervention) intervention += 1;
      if (item.isRunning) running += 1;
      else if (item.isOffline) offline += 1;
      else idle += 1;
    }
    return { all: enriched.length, running, intervention, idle, offline };
  }, [enriched]);

  const syncedDevices = useMemo(() => {
    const out: FleetDeviceItem[] = [];
    for (const id of syncTargetIds) {
      const match = devices.find((d) => d.deviceId === id);
      if (match) out.push(match);
    }
    return out;
  }, [devices, syncTargetIds]);

  const masterDevice = useMemo(() => {
    if (syncedDevices.length === 0) return null;
    if (masterDeviceId) {
      const found = syncedDevices.find((d) => d.deviceId === masterDeviceId);
      if (found) return found;
    }
    return syncedDevices[0] ?? null;
  }, [masterDeviceId, syncedDevices]);

  const slaveItems = useMemo(() => {
    if (!masterDevice) return [];
    const slaveSet = new Set(
      syncedDevices.filter((d) => d.deviceId !== masterDevice.deviceId).map((d) => d.deviceId),
    );
    return enriched.filter((it) => slaveSet.has(it.dev.deviceId));
  }, [enriched, masterDevice, syncedDevices]);

  // Auto-exit split sync mode if fewer than 2 synced devices remain
  useEffect(() => {
    if (syncSplitActive && syncedDevices.length < 2) {
      setSyncSplitActive(false);
      setSyncPaused(false);
    }
  }, [syncSplitActive, syncedDevices.length]);

  const isSplitSyncMode = syncSplitActive && Boolean(masterDevice) && slaveItems.length > 0;

  const visibleItems = useMemo(() => {
    const filtered = enriched.filter((it) => {
      if (statusFilter === "all") return true;
      if (statusFilter === "intervention") return Boolean(it.intervention);
      if (statusFilter === "running") return it.isRunning;
      if (statusFilter === "idle") return it.isIdle;
      if (statusFilter === "offline") return it.isOffline;
      return true;
    });
    if (!smartSort) return filtered;
    return [...filtered].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.index - b.index;
    });
  }, [enriched, statusFilter, smartSort]);

  const effectiveSize = resolveEffectiveSize(
    sizeMode,
    isSplitSyncMode ? slaveItems.length : visibleItems.length,
  );

  // 按视口可见性动态分配最多 MAX_WALL_LIVE_STREAMS 路直播槽位（滚出视口的设备自动让出配额）
  const scrcpyDisabled = appConfig?.scrcpy?.mode === "off";
  const liveEligibleIds = useMemo(() => {
    const ids = new Set<string>();
    if (refreshMode !== "live" || !canUseLive || scrcpyDisabled) return ids;
    const pool = isSplitSyncMode ? slaveItems : visibleItems;
    const maxSlots = isSplitSyncMode ? MAX_WALL_LIVE_STREAMS - 1 : MAX_WALL_LIVE_STREAMS;
    const candidates = pool.filter((item) => item.dev.platform === "android" && !item.isOffline);
    // 优先分配给当前在视口内的设备（未上报时默认视为可见，避免首屏等待 observer）
    for (const item of candidates) {
      if (ids.size >= maxSlots) break;
      if (inViewMap[item.dev.deviceId] !== false) {
        ids.add(item.dev.deviceId);
      }
    }
    return ids;
  }, [
    canUseLive,
    inViewMap,
    isSplitSyncMode,
    refreshMode,
    scrcpyDisabled,
    slaveItems,
    visibleItems,
  ]);

  const masterActiveRun = useMemo(() => {
    if (!masterDevice) return undefined;
    return activeRuns.find(
      (r) => r.targetKind === "device" && r.targetId === masterDevice.deviceId,
    );
  }, [activeRuns, masterDevice]);

  const masterBattery = useDeviceBattery(
    isSplitSyncMode &&
      masterDevice?.platform === "android" &&
      masterDevice.enabled &&
      masterDevice.connectionStatus !== "error"
      ? masterDevice.deviceId
      : null,
    isSplitSyncMode,
  );

  const clipboardSyncEnabled = appConfig?.scrcpy?.clipboardSync !== false;

  // 模式切换、暂停、进入群控或目标失去实时流槽位时自动退出原地操控
  useEffect(() => {
    if (!controlledDeviceId) return;
    if (
      refreshMode !== "live" ||
      paused ||
      isSplitSyncMode ||
      !liveEligibleIds.has(controlledDeviceId)
    ) {
      setControlledDeviceId(null);
    }
  }, [controlledDeviceId, isSplitSyncMode, liveEligibleIds, paused, refreshMode]);

  // 焦点不在受控画布上时按 Esc 退出原地操控（画布聚焦时 Esc 按 scrcpy 约定发返回键）
  useEffect(() => {
    if (!controlledDeviceId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        setControlledDeviceId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controlledDeviceId]);

  const handleToggleTileControl = useCallback(
    (dev: FleetDeviceItem, isRunning: boolean, hasIntervention: boolean) => {
      const isExiting = controlledDeviceId === dev.deviceId;
      setControlledDeviceId(isExiting ? null : dev.deviceId);
      if (!isExiting && isRunning && !hasIntervention) {
        onNotify?.(t("devices.wall.controlBusyToast", { name: dev.name }), {
          tone: "warn",
          detail: t("devices.wall.controlBusyDetail"),
        });
      }
    },
    [controlledDeviceId, onNotify, t],
  );

  if (devices.length === 0) {
    return (
      <EmptyState title={t("devices.wall.emptyTitle")} detail={t("devices.wall.emptyDetail")} />
    );
  }

  return (
    <div className="pl-wall-container">
      <div className="pl-wall-toolbar">
        <div className="pl-wall-toolbar-group">
          {isSplitSyncMode && masterDevice ? (
            <>
              <Badge tone="info" dot>
                <Radio size={11} />{" "}
                {t("devices.wall.splitSyncHeader", {
                  master: masterDevice.name,
                  slaves: slaveItems.length,
                })}
              </Badge>
              <Button
                size="sm"
                variant={syncPaused ? "primary" : "default"}
                onClick={() => setSyncPaused((p) => !p)}
                aria-pressed={syncPaused}
              >
                {syncPaused ? <Play size={12} /> : <Pause size={12} />}
                {syncPaused ? t("devices.wall.resumeSyncBtn") : t("devices.wall.pauseSyncBtn")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSyncSplitActive(false);
                  setSyncPaused(false);
                }}
              >
                <X size={12} /> {t("devices.wall.exitSyncMode")}
              </Button>
            </>
          ) : (
            <>
              {devices.length >= 2 ? (
                <SegmentedControl<WallStatusFilter>
                  ariaLabel={t("devices.wall.filterAria")}
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: "all", label: t("devices.wall.filterAll", { count: counts.all }) },
                    ...(counts.intervention > 0
                      ? [
                          {
                            value: "intervention" as const,
                            label: t("devices.wall.filterIntervention", {
                              count: counts.intervention,
                            }),
                          },
                        ]
                      : []),
                    {
                      value: "running",
                      label: t("devices.wall.filterRunning", { count: counts.running }),
                    },
                    { value: "idle", label: t("devices.wall.filterIdle", { count: counts.idle }) },
                    ...(counts.offline > 0
                      ? [
                          {
                            value: "offline" as const,
                            label: t("devices.wall.filterOffline", { count: counts.offline }),
                          },
                        ]
                      : []),
                  ]}
                />
              ) : (
                <span className="muted pl-text-sm">
                  {t("devices.wall.summary", { count: devices.length })}
                </span>
              )}

              {syncedDevices.length >= 2 && masterDevice && (
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => {
                    setMasterDeviceId(masterDevice.deviceId);
                    setSyncPaused(false);
                    setSyncSplitActive(true);
                  }}
                >
                  <Radio size={12} /> {t("devices.wall.startSyncBtn")}
                </Button>
              )}
            </>
          )}
        </div>

        <div className="pl-wall-mobile-bar">
          <Button
            size="sm"
            variant={mobileOptionsOpen ? "accent-soft" : "default"}
            className="pl-wall-mobile-options-btn"
            aria-expanded={mobileOptionsOpen}
            aria-label={t("devices.wall.displayOptionsAria")}
            onClick={() => setMobileOptionsOpen((v) => !v)}
          >
            <SlidersHorizontal size={14} />
            <span>{t("devices.wall.displayOptions")}</span>
          </Button>
          <Button
            size="sm"
            iconOnly
            variant={paused ? "accent-soft" : "default"}
            onClick={() => setPaused((p) => !p)}
            title={paused ? t("devices.wall.resumeRefresh") : t("devices.wall.pauseRefresh")}
            aria-label={paused ? t("devices.wall.resumeRefresh") : t("devices.wall.pauseRefresh")}
            aria-pressed={paused}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </Button>
        </div>

        <div
          className="pl-wall-toolbar-group pl-wall-toolbar-right"
          data-mobile-open={mobileOptionsOpen ? "true" : undefined}
        >
          <Select
            className="pl-wall-select"
            title={t("devices.wall.sizeAria")}
            aria-label={t("devices.wall.sizeAria")}
            value={sizeMode}
            onChange={(e) => handleSetSizeMode(e.target.value as WallSizeMode)}
          >
            <option value="auto">{t("devices.wall.sizeAuto")}</option>
            <option value="lg">{t("devices.wall.sizeLg")}</option>
            <option value="md">{t("devices.wall.sizeMd")}</option>
            <option value="sm">{t("devices.wall.sizeSm")}</option>
          </Select>

          <Select
            className="pl-wall-select"
            title={t("devices.wall.refreshRate")}
            aria-label={t("devices.wall.refreshRate")}
            value={String(refreshMode)}
            onChange={(e) => {
              const v = e.target.value;
              handleSetRefreshMode(v === "live" ? "live" : (Number(v) as 1000 | 1500 | 3000));
            }}
          >
            {canUseLive && hasAndroidDevice && (
              <option value="live">{t("devices.wall.liveRate")}</option>
            )}
            <option value="1000">{t("devices.wall.rate1Fps")}</option>
            <option value="1500">{t("devices.wall.rate07Fps")}</option>
            <option value="3000">{t("devices.wall.ecoRate")}</option>
          </Select>

          <Button
            size="sm"
            iconOnly
            variant={smartSort ? "accent-soft" : "default"}
            onClick={handleToggleSmartSort}
            title={t("devices.wall.smartSortTitle")}
            aria-label={t("devices.wall.smartSort")}
            aria-pressed={smartSort}
          >
            <ArrowUpDown size={14} />
          </Button>

          <Button
            size="sm"
            iconOnly
            className="pl-wall-desktop-pause-btn"
            variant={paused ? "accent-soft" : "default"}
            onClick={() => setPaused((p) => !p)}
            title={paused ? t("devices.wall.resumeRefresh") : t("devices.wall.pauseRefresh")}
            aria-label={paused ? t("devices.wall.resumeRefresh") : t("devices.wall.pauseRefresh")}
            aria-pressed={paused}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </Button>
        </div>
      </div>

      {isSplitSyncMode && masterDevice ? (
        <div className="pl-wall-sync-split">
          <Card className="pl-wall-master-pane">
            <div className="pl-wall-master-head">
              <div className="pl-row pl-gap-1-5 pl-min-w-0">
                <Badge tone="amber">{t("devices.wall.masterBadge")}</Badge>
                <strong className="pl-device-name" title={masterDevice.name}>
                  {masterDevice.name}
                </strong>
                {masterBattery?.level !== null && masterBattery?.level !== undefined && (
                  <DeviceBatteryIcon
                    level={masterBattery.level}
                    charging={masterBattery.charging}
                  />
                )}
              </div>
              {syncPaused && <Badge tone="warn">{t("devices.wall.syncPausedBadge")}</Badge>}
            </div>

            <DeviceScreenConsole
              key={masterDevice.deviceId}
              deviceId={masterDevice.deviceId}
              platform={masterDevice.platform}
              active
              variant="workbench"
              scrcpyMode={appConfig?.scrcpy?.mode}
              iosCastMode={appConfig?.iosCast?.mode ?? "poll"}
              iosAutoUnlock={appConfig?.iosCast?.autoUnlock !== false}
              clipboardSyncEnabled={clipboardSyncEnabled}
              holdScrcpy
              hasActiveRun={Boolean(masterActiveRun)}
              syncTargetIds={syncPaused ? [] : slaveItems.map((it) => it.dev.deviceId)}
              onOpenSettings={onOpenCastingSettings}
              onNotify={onNotify}
            />
          </Card>

          <div className="pl-wall-slaves-pane">
            <div className="pl-wall-slaves-head">
              <span className="muted pl-text-sm">
                {t("devices.wall.slavesHeading", { count: slaveItems.length })}
              </span>
            </div>

            <div
              className="pl-wall-grid pl-wall-slaves-grid"
              data-size={effectiveSize}
              data-count={slaveItems.length <= 2 ? "few" : undefined}
            >
              {slaveItems.map(({ dev, activeRun, intervention }) => (
                <DeviceWallTile
                  key={dev.deviceId}
                  device={dev}
                  activeRun={activeRun}
                  intervention={intervention}
                  synced
                  intervalMs={intervalMs}
                  liveEligible={liveEligibleIds.has(dev.deviceId)}
                  effectiveSize={effectiveSize}
                  paused={paused}
                  controlling={false}
                  clipboardSyncEnabled={clipboardSyncEnabled}
                  onInViewChange={handleTileInViewChange}
                  onToggleSync={() => onToggleSyncTarget(dev.deviceId)}
                  onMakeMaster={() => setMasterDeviceId(dev.deviceId)}
                  onOpen={() => onOpenDevice(dev)}
                  onInterventionResolved={onInterventionResolved}
                  onNotify={onNotify}
                />
              ))}
            </div>
          </div>
        </div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title={t("devices.wall.filterEmptyTitle")}
          detail={t("devices.wall.filterEmptyDetail")}
          action={
            <Button onClick={() => setStatusFilter("all")}>{t("devices.wall.resetFilter")}</Button>
          }
        />
      ) : (
        <div
          className="pl-wall-grid"
          data-size={effectiveSize}
          data-count={visibleItems.length <= 2 ? "few" : undefined}
        >
          {visibleItems.map(({ dev, activeRun, intervention, isRunning }) => (
            <DeviceWallTile
              key={dev.deviceId}
              device={dev}
              activeRun={activeRun}
              intervention={intervention}
              synced={syncTargetIds.includes(dev.deviceId)}
              intervalMs={intervalMs}
              liveEligible={liveEligibleIds.has(dev.deviceId)}
              effectiveSize={effectiveSize}
              paused={paused}
              controlling={controlledDeviceId === dev.deviceId}
              clipboardSyncEnabled={clipboardSyncEnabled}
              onInViewChange={handleTileInViewChange}
              onToggleSync={() => onToggleSyncTarget(dev.deviceId)}
              onToggleControl={() => handleToggleTileControl(dev, isRunning, Boolean(intervention))}
              onExitControl={() =>
                setControlledDeviceId((prev) => (prev === dev.deviceId ? null : prev))
              }
              onOpen={() => onOpenDevice(dev)}
              onInterventionResolved={onInterventionResolved}
              onNotify={onNotify}
            />
          ))}
        </div>
      )}
    </div>
  );
}
