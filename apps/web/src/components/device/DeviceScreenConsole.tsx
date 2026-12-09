import type { AppConfig, DevicePlatform } from "@pilot/contracts";
import {
  AlertTriangle,
  Bell,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Expand,
  Hand,
  Home,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sun,
  Undo2,
  Unlock,
} from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { IosSwiptStatePayload, ScrcpyScreenSummary } from "../../lib/api/types.js";
import { Button, EmptyState } from "../ui/index.js";
import {
  DeviceScreenPlayer,
  type DeviceScreenPlayerHandle,
  HAS_WEBCODECS,
} from "./DeviceScreenPlayer.js";
import { ScreenToolsModal } from "./ScreenToolsModal.js";

export interface DeviceScreenConsoleHandle {
  openTools: () => void;
  enterFullscreen: () => void;
}

export interface DeviceScreenConsoleProps {
  deviceId: string;
  platform: DevicePlatform;
  /** 外部是否允许当前画面处于拉流激活态（如工作台在监视舱打开时暂让出连接）。 */
  active: boolean;
  variant: "workbench" | "dock";
  iosCastMode: AppConfig["iosCast"]["mode"];
  iosAutoUnlock: boolean;
  clipboardSyncEnabled?: boolean;
  holdScrcpy?: boolean;
  hasActiveRun?: boolean;
  stageClassName?: string;
  maxHeight?: string | number;
  onStatusChange?: (status: string) => void;
  onScreenSummaryChange?: (summary: ScrcpyScreenSummary | null) => void;
  onIosPowerChange?: (state: IosSwiptStatePayload | null) => void;
  onOcrTest?: (deviceId: string) => void;
  onOpenSettings?: () => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

function parseStreamStatus(raw: string): { label: string; errorDetail: string | null } {
  const clean = raw.trim();
  if (!clean) return { label: "未连接", errorDetail: null };
  const lower = clean.toLowerCase();
  if (lower.startsWith("connected")) return { label: "已连接", errorDetail: null };
  if (lower.startsWith("connecting")) return { label: "连接中", errorDetail: null };
  if (lower.startsWith("disconnected")) return { label: "已断开", errorDetail: null };
  if (lower.startsWith("unsupported")) {
    return {
      label: "浏览器不支持",
      errorDetail: clean.replace(/^unsupported\s*[:：]?\s*/i, "").trim() || null,
    };
  }
  if (lower.startsWith("error")) {
    return {
      label: "连接异常",
      errorDetail: clean.replace(/^error\s*[:：]?\s*/i, "").trim() || "无法连接到设备画面",
    };
  }
  if (clean.startsWith("异常:") || clean.startsWith("异常：")) {
    return {
      label: "连接异常",
      errorDetail: clean.replace(/^异常[:：]\s*/, "").trim() || "无法连接到设备画面",
    };
  }
  return { label: clean, errorDetail: null };
}

/**
 * 共享的设备实时投屏与操控台组件。
 * 同时承载「设备工作台」与「实时运行监视舱」，确保两者具备一致的触控交互、
 * iOS/Android 单按钮锁屏状态切换、抓拍与流模式切换能力。
 */
const FULLSCREEN_STRETCH_STORAGE_KEY = "pilotlight.screen.fullscreenStretch";

function loadFullscreenStretch(): boolean {
  try {
    return window.localStorage.getItem(FULLSCREEN_STRETCH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export const DeviceScreenConsole = forwardRef<DeviceScreenConsoleHandle, DeviceScreenConsoleProps>(
  function DeviceScreenConsole(
    {
      deviceId,
      platform,
      active,
      variant,
      iosCastMode,
      iosAutoUnlock,
      clipboardSyncEnabled = true,
      holdScrcpy = false,
      hasActiveRun = false,
      stageClassName,
      maxHeight,
      onStatusChange,
      onScreenSummaryChange,
      onIosPowerChange,
      onOpenSettings,
      onNotify,
    },
    ref,
  ) {
    const playerRef = useRef<DeviceScreenPlayerHandle | null>(null);
    const consoleRef = useRef<HTMLDivElement | null>(null);
    const fsToolbarRef = useRef<HTMLDivElement | null>(null);
    const dragStateRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
    } | null>(null);
    const suppressClickRef = useRef(false);

    const [paused, setPaused] = useState(false);
    const [interactiveEnabled, setInteractiveEnabled] = useState(true);
    const [fullscreen, setFullscreen] = useState(false);
    const [fsToolbarCollapsed, setFsToolbarCollapsed] = useState(true);
    const [fsToolbarPos, setFsToolbarPos] = useState<{
      x: number;
      y: number;
      anchor: "left" | "right";
    } | null>(null);
    const [fsStretch, setFsStretch] = useState<boolean>(loadFullscreenStretch);
    const [fps, setFps] = useState(0);
    const [screenSize, setScreenSize] = useState({ width: 1080, height: 2400 });
    const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
    const [iosPower, setIosPower] = useState<IosSwiptStatePayload | null>(null);
    const [powerPending, setPowerPending] = useState(false);
    const [streamError, setStreamError] = useState<string | null>(null);
    const [reconnectNonce, setReconnectNonce] = useState(0);
    const [toolsOpen, setToolsOpen] = useState(false);
    const [iosStreamMode, setIosStreamMode] = useState<"poll" | "realtime">(() =>
      iosCastMode === "realtime" ? "realtime" : "poll",
    );

    const onStatusChangeRef = useRef(onStatusChange);
    const onScreenSummaryChangeRef = useRef(onScreenSummaryChange);
    const onIosPowerChangeRef = useRef(onIosPowerChange);
    onStatusChangeRef.current = onStatusChange;
    onScreenSummaryChangeRef.current = onScreenSummaryChange;
    onIosPowerChangeRef.current = onIosPowerChange;

    const iosCastDisabled = platform === "ios" && iosCastMode === "off";

    useEffect(() => {
      if (iosCastMode === "realtime") {
        setIosStreamMode("realtime");
      } else if (iosCastMode === "poll") {
        setIosStreamMode("poll");
      }
    }, [iosCastMode]);

    useEffect(() => {
      if (!deviceId) return;
      setScreenSummary(null);
      setIosPower(null);
      setFps(0);
      setPaused(false);
      setStreamError(null);
      onScreenSummaryChangeRef.current?.(null);
      onIosPowerChangeRef.current?.(null);
      if (iosCastDisabled) {
        onStatusChangeRef.current?.("iOS 投屏已关闭");
      }
    }, [deviceId, iosCastDisabled]);

    const handleStreamStatus = useCallback((rawStatus: string) => {
      const parsed = parseStreamStatus(rawStatus);
      setStreamError(parsed.errorDetail);
      onStatusChangeRef.current?.(parsed.label);
    }, []);

    const handleReconnect = useCallback(() => {
      setStreamError(null);
      setPaused(false);
      setReconnectNonce((n) => n + 1);
    }, []);

    const handleScreenSummary = useCallback((summary: ScrcpyScreenSummary | null) => {
      setScreenSummary(summary);
      onScreenSummaryChangeRef.current?.(summary);
    }, []);

    // 定期拉取 iOS 真实锁屏/亮屏状态，供单一电源按钮实时切换展示
    const refreshIosPower = useCallback(
      async (force = false) => {
        if (platform !== "ios" || !deviceId) return;
        try {
          const next = await api.getSwiptState(deviceId, force);
          setIosPower(next);
          onIosPowerChangeRef.current?.(next);
        } catch {
          // 忽略短暂连接抖动
        }
      },
      [deviceId, platform],
    );

    useEffect(() => {
      if (platform !== "ios" || !deviceId || !active || paused) return;
      void refreshIosPower(false);
      const timer = window.setInterval(() => {
        void refreshIosPower(false);
      }, 4_000);
      return () => window.clearInterval(timer);
    }, [active, deviceId, paused, platform, refreshIosPower]);

    const isAndroidScreenOff = screenSummary?.screenOn === false;
    const isIosLocked = iosPower
      ? !iosPower.isAwake || iosPower.locked || iosPower.manualLocked
      : false;

    const handleToggleIosPower = async () => {
      if (!deviceId || powerPending) return;
      setPowerPending(true);
      try {
        if (isIosLocked) {
          const res = await api.swiptUnlock(deviceId);
          const next: IosSwiptStatePayload = {
            supported: true,
            deviceId,
            screenOn: res.unlocked,
            locked: !res.unlocked,
            isAwake: res.unlocked,
            manualLocked: false,
            updatedAt: Date.now(),
          };
          setIosPower(next);
          onIosPowerChangeRef.current?.(next);
          onNotify?.(
            res.unlocked ? (res.wasLocked ? "已解锁 iPhone" : "当前已解锁") : "解锁未成功",
            {
              tone: res.unlocked ? "success" : "info",
              detail:
                res.error ??
                (!res.unlocked ? "请确认已在 Swipt App 中开启「自动解锁」" : undefined),
            },
          );
        } else {
          const res = await api.swiptLock(deviceId);
          setIosPower({
            supported: true,
            deviceId,
            screenOn: false,
            locked: true,
            isAwake: false,
            manualLocked: true,
            updatedAt: Date.now(),
          });
          onIosPowerChangeRef.current?.({
            supported: true,
            deviceId,
            screenOn: false,
            locked: true,
            isAwake: false,
            manualLocked: true,
            updatedAt: Date.now(),
          });
          onNotify?.(res.locked ? "已锁屏 iPhone（空闲期间不再自动唤醒）" : "当前已处于锁屏状态", {
            tone: "info",
          });
        }
        await refreshIosPower(true);
      } catch (err) {
        onNotify?.(isIosLocked ? "解锁失败" : "锁屏失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setPowerPending(false);
      }
    };

    if (iosCastDisabled) {
      return (
        <EmptyState
          title="iOS 投屏已关闭"
          detail={
            variant === "dock"
              ? "可在设置中开启 iOS 投屏；左侧日志仍会实时更新。"
              : "你当前在设置中关闭了 iOS 投屏显示（不影响自动化脚本运行）。"
          }
          action={
            onOpenSettings ? (
              <Button variant="primary" onClick={onOpenSettings}>
                前往设置开启
              </Button>
            ) : undefined
          }
        />
      );
    }

    const toggleFsStretch = useCallback(() => {
      setFsStretch((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(FULLSCREEN_STRETCH_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Ignore storage errors
        }
        onNotify?.(next ? "已开启全屏自动拉伸铺满" : "已恢复全屏原始比例", { tone: "info" });
        return next;
      });
    }, [onNotify]);

    const clampToolbarPos = useCallback(
      (
        left: number,
        top: number,
        w: number,
        h: number,
      ): { x: number; y: number; anchor: "left" | "right" } => {
        const margin = 8;
        const maxLeft = Math.max(margin, window.innerWidth - w - margin);
        const maxTop = Math.max(margin, window.innerHeight - h - margin);
        const clampedLeft = Math.max(margin, Math.min(maxLeft, left));
        const clampedTop = Math.max(margin, Math.min(maxTop, top));
        const anchor: "left" | "right" =
          clampedLeft + w / 2 >= window.innerWidth / 2 ? "right" : "left";
        return {
          x:
            anchor === "right"
              ? Math.max(margin, window.innerWidth - (clampedLeft + w))
              : clampedLeft,
          y: clampedTop,
          anchor,
        };
      },
      [],
    );

    const clampAnchoredPos = useCallback(
      (pos: { x: number; y: number; anchor: "left" | "right" }, w: number, h: number) => {
        const margin = 8;
        const maxX = Math.max(margin, window.innerWidth - w - margin);
        const maxY = Math.max(margin, window.innerHeight - h - margin);
        return {
          x: Math.max(margin, Math.min(maxX, pos.x)),
          y: Math.max(margin, Math.min(maxY, pos.y)),
          anchor: pos.anchor,
        };
      },
      [],
    );

    const enterFullscreen = useCallback(async () => {
      setFsToolbarCollapsed(true);
      setFullscreen(true);
      const isStandalone =
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true ||
        window.matchMedia?.("(display-mode: standalone)").matches === true;
      // 主屏幕独立模式下跳过 requestFullscreen，避免 iOS 状态栏或底部安全区异常重现
      if (isStandalone) return;
      const el = consoleRef.current;
      if (el && typeof el.requestFullscreen === "function" && !document.fullscreenElement) {
        try {
          await el.requestFullscreen({ navigationUI: "hide" });
        } catch {
          // iOS Safari 等环境不支持元素级 Fullscreen API，自动使用视口全屏覆盖层
        }
      }
    }, []);

    const exitFullscreen = useCallback(async () => {
      setFullscreen(false);
      if (
        document.fullscreenElement === consoleRef.current &&
        typeof document.exitFullscreen === "function"
      ) {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore
        }
      }
    }, []);

    // 同步原生 Fullscreen API 退出（例如安卓系统返回或按 Esc）
    useEffect(() => {
      if (!fullscreen) return;
      const onFullscreenChange = () => {
        if (!document.fullscreenElement && consoleRef.current?.requestFullscreen) {
          setFullscreen(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          void exitFullscreen();
        }
      };
      document.addEventListener("fullscreenchange", onFullscreenChange);
      window.addEventListener("keydown", onKeyDown);
      return () => {
        document.removeEventListener("fullscreenchange", onFullscreenChange);
        window.removeEventListener("keydown", onKeyDown);
      };
    }, [fullscreen, exitFullscreen]);

    // 全屏时通过拦截 touchmove / touchstart / wheel / gesture 锁定本机滚动与系统手势；
    // 注意不给 html/body 设 overflow:hidden，避免 iOS 主屏幕独立模式（black-translucent）把 fixed 容器裁掉底部状态栏高度产生黑边，也避免退出全屏时滚动条跳回顶部
    useEffect(() => {
      if (!fullscreen) return;
      const savedScrollX = window.scrollX;
      const savedScrollY = window.scrollY;
      const html = document.documentElement;
      const body = document.body;
      const prevHtmlOverscroll = html.style.overscrollBehavior;
      const prevBodyOverscroll = body.style.overscrollBehavior;

      html.style.overscrollBehavior = "none";
      body.style.overscrollBehavior = "none";

      const container = consoleRef.current;
      const blockHostGesture = (e: Event) => {
        if (e.target instanceof Element && e.target.closest(".pl-fs-toolbar")) {
          return;
        }
        if (e.cancelable) {
          e.preventDefault();
        }
      };

      if (container) {
        container.addEventListener("touchstart", blockHostGesture, { passive: false });
        container.addEventListener("touchmove", blockHostGesture, { passive: false });
        container.addEventListener("gesturestart", blockHostGesture, { passive: false });
        container.addEventListener("gesturechange", blockHostGesture, { passive: false });
        container.addEventListener("wheel", blockHostGesture, { passive: false });
      }
      document.addEventListener("touchmove", blockHostGesture, { passive: false });

      return () => {
        html.style.overscrollBehavior = prevHtmlOverscroll;
        body.style.overscrollBehavior = prevBodyOverscroll;
        if (container) {
          container.removeEventListener("touchstart", blockHostGesture);
          container.removeEventListener("touchmove", blockHostGesture);
          container.removeEventListener("gesturestart", blockHostGesture);
          container.removeEventListener("gesturechange", blockHostGesture);
          container.removeEventListener("wheel", blockHostGesture);
        }
        document.removeEventListener("touchmove", blockHostGesture);
        if (window.scrollX !== savedScrollX || window.scrollY !== savedScrollY) {
          window.scrollTo(savedScrollX, savedScrollY);
        }
      };
    }, [fullscreen]);

    // 拖动工具条全局监听（区分拖动与点击）
    useEffect(() => {
      if (!fullscreen) return;
      const onPointerMove = (e: PointerEvent) => {
        const drag = dragStateRef.current;
        const el = fsToolbarRef.current;
        if (!drag || drag.pointerId !== e.pointerId || !el) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) > 6) {
          drag.moved = true;
        }
        if (drag.moved) {
          const rect = el.getBoundingClientRect();
          setFsToolbarPos(
            clampToolbarPos(drag.origX + dx, drag.origY + dy, rect.width, rect.height),
          );
        }
      };
      const finishDrag = (e: PointerEvent) => {
        const drag = dragStateRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (drag.moved) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
        }
        dragStateRef.current = null;
      };
      const onResize = () => {
        const el = fsToolbarRef.current;
        if (!el) return;
        setFsToolbarPos((prev) => {
          if (!prev) return prev;
          const rect = el.getBoundingClientRect();
          return clampAnchoredPos(prev, rect.width, rect.height);
        });
      };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishDrag);
      window.addEventListener("pointercancel", finishDrag);
      window.addEventListener("resize", onResize);
      return () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
        window.removeEventListener("resize", onResize);
        dragStateRef.current = null;
      };
    }, [fullscreen, clampToolbarPos, clampAnchoredPos]);

    const toggleFsToolbarCollapsed = useCallback(() => {
      setFsToolbarCollapsed((v) => !v);
      window.requestAnimationFrame(() => {
        const el = fsToolbarRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        setFsToolbarPos((prev) => (prev ? clampAnchoredPos(prev, rect.width, rect.height) : prev));
      });
    }, [clampAnchoredPos]);

    useImperativeHandle(
      ref,
      () => ({
        openTools: () => setToolsOpen(true),
        enterFullscreen: () => {
          void enterFullscreen();
        },
      }),
      [enterFullscreen],
    );

    return (
      <div
        ref={consoleRef}
        className="pl-screen-console"
        data-fullscreen={fullscreen ? "true" : undefined}
        data-stretch={fullscreen && fsStretch ? "true" : undefined}
      >
        {!paused ? (
          <DeviceScreenPlayer
            key={`${deviceId}:${reconnectNonce}`}
            ref={playerRef}
            deviceId={deviceId}
            platform={platform}
            active={active}
            interactive={interactiveEnabled}
            holdScrcpy={holdScrcpy}
            clipboardSync={clipboardSyncEnabled}
            iosStreamMode={iosStreamMode}
            iosAutoUnlock={iosAutoUnlock}
            stageClassName={stageClassName}
            maxHeight={fullscreen ? undefined : maxHeight}
            onStatusChange={handleStreamStatus}
            onFpsChange={setFps}
            onSizeChange={setScreenSize}
            onScreenSummaryChange={handleScreenSummary}
            onNotify={onNotify}
          />
        ) : (
          <EmptyState
            title="画面已暂停"
            detail="点击下方恢复连接即可继续查看并操作手机屏幕。"
            action={
              <Button variant="primary" onClick={() => setPaused(false)}>
                <Play size={13} /> 恢复画面
              </Button>
            }
          />
        )}

        {fullscreen && (
          <div
            ref={fsToolbarRef}
            className="pl-fs-toolbar"
            role="toolbar"
            aria-label="全屏投屏控制栏"
            style={
              fsToolbarPos
                ? fsToolbarPos.anchor === "right"
                  ? { right: fsToolbarPos.x, top: fsToolbarPos.y, left: "auto", bottom: "auto" }
                  : { left: fsToolbarPos.x, top: fsToolbarPos.y, right: "auto", bottom: "auto" }
                : undefined
            }
            onPointerDown={(e) => {
              if (e.pointerType === "mouse" && e.button !== 0) return;
              const el = fsToolbarRef.current;
              if (!el) return;
              const rect = el.getBoundingClientRect();
              dragStateRef.current = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                origX: rect.left,
                origY: rect.top,
                moved: false,
              };
            }}
            onClickCapture={(e) => {
              if (suppressClickRef.current) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
          >
            <button
              type="button"
              className="pl-fs-btn pl-fs-btn-icon"
              title={fsToolbarCollapsed ? "展开控制栏" : "收起控制栏"}
              aria-label={fsToolbarCollapsed ? "展开控制栏" : "收起控制栏"}
              onClick={toggleFsToolbarCollapsed}
            >
              {fsToolbarCollapsed ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
            </button>
            {!fsToolbarCollapsed && (
              <>
                <button
                  type="button"
                  className="pl-fs-btn pl-fs-btn-icon"
                  title="远端返回"
                  aria-label="远端返回"
                  onClick={() => playerRef.current?.pressBack()}
                >
                  <Undo2 size={15} />
                </button>
                {platform === "android" && HAS_WEBCODECS && (
                  <>
                    <button
                      type="button"
                      className="pl-fs-btn pl-fs-btn-icon"
                      title="远端 Home"
                      aria-label="远端 Home"
                      onClick={() => playerRef.current?.pressHome()}
                    >
                      <Home size={15} />
                    </button>
                    <button
                      type="button"
                      className="pl-fs-btn pl-fs-btn-icon"
                      title="最近任务"
                      aria-label="最近任务"
                      onClick={() => playerRef.current?.pressAppSwitch()}
                    >
                      <Layers size={15} />
                    </button>
                    <button
                      type="button"
                      className="pl-fs-btn pl-fs-btn-icon"
                      title="下拉通知栏"
                      aria-label="下拉通知栏"
                      onClick={() => playerRef.current?.expandNotifications()}
                    >
                      <Bell size={15} />
                    </button>
                  </>
                )}
                {platform === "android" && (
                  <button
                    type="button"
                    className="pl-fs-btn pl-fs-btn-icon"
                    title={isAndroidScreenOff ? "点亮物理屏" : "熄灭物理屏"}
                    aria-label={isAndroidScreenOff ? "点亮物理屏" : "熄灭物理屏"}
                    onClick={() => void playerRef.current?.togglePhysicalScreen(isAndroidScreenOff)}
                  >
                    {isAndroidScreenOff ? <Sun size={15} /> : <Moon size={15} />}
                  </button>
                )}
                {platform === "ios" && (
                  <button
                    type="button"
                    className="pl-fs-btn pl-fs-btn-icon"
                    disabled={powerPending}
                    title={isIosLocked ? "解锁 iPhone" : "锁屏 iPhone"}
                    aria-label={isIosLocked ? "解锁 iPhone" : "锁屏 iPhone"}
                    onClick={() => void handleToggleIosPower()}
                  >
                    {isIosLocked ? <Unlock size={15} /> : <Lock size={15} />}
                  </button>
                )}
                <button
                  type="button"
                  className="pl-fs-btn pl-fs-btn-icon"
                  data-active={fsStretch ? "true" : undefined}
                  title={
                    fsStretch ? "自动拉伸铺满（点击恢复原始比例）" : "原始比例（点击自动拉伸铺满）"
                  }
                  aria-label={fsStretch ? "关闭自动拉伸铺满" : "开启自动拉伸铺满"}
                  onClick={toggleFsStretch}
                >
                  <Expand size={15} />
                </button>
                <button
                  type="button"
                  className="pl-fs-btn pl-fs-btn-icon"
                  data-active={!interactiveEnabled ? "true" : undefined}
                  title={interactiveEnabled ? "操控中（点击切换防误触）" : "防误触（点击恢复操控）"}
                  aria-label={interactiveEnabled ? "切换为防误触" : "恢复触控操控"}
                  onClick={() => setInteractiveEnabled((v) => !v)}
                >
                  {interactiveEnabled ? <Hand size={15} /> : <ShieldAlert size={15} />}
                </button>
              </>
            )}
            <button
              type="button"
              className="pl-fs-btn pl-fs-btn-icon"
              title="退出全屏"
              aria-label="退出全屏"
              onClick={() => void exitFullscreen()}
            >
              <Minimize2 size={15} />
            </button>
          </div>
        )}

        {!paused && streamError && (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 10,
              padding: "8px 10px",
              borderRadius: 8,
              background: "rgba(239, 68, 68, 0.12)",
              border: "1px solid rgba(239, 68, 68, 0.35)",
              fontSize: 12,
            }}
          >
            <div
              style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: 1 }}
            >
              <AlertTriangle
                size={14}
                style={{ color: "var(--status-danger)", flexShrink: 0, marginTop: 2 }}
              />
              <div style={{ minWidth: 0, wordBreak: "break-word" }}>
                <div style={{ fontWeight: 600, marginBottom: 2 }}>画面连接异常</div>
                <div className="muted" style={{ lineHeight: 1.45 }}>
                  {streamError}
                </div>
              </div>
            </div>
            <Button size="sm" onClick={handleReconnect} style={{ flexShrink: 0 }}>
              <RefreshCw size={12} /> 重试
            </Button>
          </div>
        )}

        {/* 触控与物理键控制条 */}
        <div className="pl-console-bar">
          {/* 唯一满宽设备物理导航键组 */}
          <div className="pl-console-group">
            <button
              type="button"
              className="pl-console-seg-btn"
              title="返回上一页"
              onClick={() => playerRef.current?.pressBack()}
            >
              <Undo2 size={13} />
              <span>返回</span>
            </button>
            {platform === "android" && HAS_WEBCODECS && (
              <button
                type="button"
                className="pl-console-seg-btn"
                title="返回桌面"
                onClick={() => playerRef.current?.pressHome()}
              >
                <Home size={13} />
                <span>Home</span>
              </button>
            )}
            {platform === "android" && (
              <button
                type="button"
                className="pl-console-seg-btn"
                title={isAndroidScreenOff ? "临时点亮物理屏" : "熄灭物理屏（投屏保持）"}
                onClick={() => void playerRef.current?.togglePhysicalScreen(isAndroidScreenOff)}
              >
                {isAndroidScreenOff ? <Sun size={13} /> : <Moon size={13} />}
                <span>{isAndroidScreenOff ? "亮屏" : "熄屏"}</span>
              </button>
            )}
            {platform === "ios" && (
              <>
                <button
                  type="button"
                  className="pl-console-seg-btn"
                  disabled={powerPending}
                  onClick={() => void handleToggleIosPower()}
                >
                  {isIosLocked ? <Unlock size={13} /> : <Lock size={13} />}
                  <span>{isIosLocked ? "解锁" : "锁屏"}</span>
                </button>
                <button
                  type="button"
                  className="pl-console-seg-btn"
                  onClick={() =>
                    setIosStreamMode((prev) => (prev === "poll" ? "realtime" : "poll"))
                  }
                >
                  <span>{iosStreamMode === "poll" ? "轮询" : "实时流"}</span>
                </button>
              </>
            )}
          </div>

          {/* 底部极简状态 + 操控开关 + 暂停 */}
          <div className="pl-console-meta">
            <span className="pl-console-telemetry mono tabular">
              <span>
                {screenSize.width}×{screenSize.height}
              </span>
              {fps > 0 && (
                <>
                  <span className="pl-console-dot" aria-hidden="true" />
                  <span>{fps} FPS</span>
                </>
              )}
            </span>
            <div className="pl-console-meta-actions">
              <button
                type="button"
                className="pl-console-mini-toggle"
                data-state={
                  !interactiveEnabled ? "locked" : hasActiveRun ? "active-run" : "interactive"
                }
                title={
                  interactiveEnabled
                    ? "当前允许直接点击/滑动手机画面，点击可切换为仅观察模式"
                    : "当前已锁定画面防误触，点击可恢复直接操控"
                }
                onClick={() => setInteractiveEnabled((v) => !v)}
              >
                <span className="pl-console-mini-dot" aria-hidden="true" />
                <span>{interactiveEnabled ? "操控中" : "防误触"}</span>
              </button>
              {variant === "dock" && (
                <>
                  <button
                    type="button"
                    className="pl-console-mini-icon"
                    title="打开画面工具：元素拾取、图标切图与保存原图"
                    aria-label="画面工具"
                    onClick={() => setToolsOpen(true)}
                  >
                    <Crosshair size={13} />
                  </button>
                  {!paused && (
                    <button
                      type="button"
                      className="pl-console-mini-icon"
                      title="全屏投屏"
                      aria-label="全屏投屏"
                      onClick={() => void enterFullscreen()}
                    >
                      <Maximize2 size={13} />
                    </button>
                  )}
                </>
              )}
              {variant === "workbench" && (
                <button
                  type="button"
                  className="pl-console-pause"
                  title={paused ? "恢复投屏画面" : "暂停投屏画面"}
                  aria-label={paused ? "连接画面" : "暂停画面"}
                  onClick={() => setPaused((v) => !v)}
                >
                  {paused ? (
                    <>
                      <Play size={12} /> 恢复
                    </>
                  ) : (
                    <>
                      <Pause size={12} /> 暂停
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
        <ScreenToolsModal
          deviceId={deviceId}
          open={toolsOpen}
          onClose={() => setToolsOpen(false)}
          onNotify={onNotify}
        />
      </div>
    );
  },
);
