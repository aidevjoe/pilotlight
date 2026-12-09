import type { AppConfig, DevicePlatform } from "@pilot/contracts";
import {
  AlertTriangle,
  Crosshair,
  Hand,
  Lock,
  Moon,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sun,
  Unlock,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { IosSwiptStatePayload, ScrcpyScreenSummary } from "../../lib/api/types.js";
import { Button, EmptyState } from "../ui/index.js";
import {
  DeviceScreenPlayer,
  type DeviceScreenPlayerHandle,
  HAS_WEBCODECS,
} from "./DeviceScreenPlayer.js";
import { ScreenToolsModal } from "./ScreenToolsModal.js";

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
export function DeviceScreenConsole({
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
}: DeviceScreenConsoleProps) {
  const playerRef = useRef<DeviceScreenPlayerHandle | null>(null);

  const [paused, setPaused] = useState(false);
  const [interactiveEnabled, setInteractiveEnabled] = useState(true);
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
        onNotify?.(res.unlocked ? (res.wasLocked ? "已解锁 iPhone" : "当前已解锁") : "解锁未成功", {
          tone: res.unlocked ? "success" : "info",
          detail:
            res.error ?? (!res.unlocked ? "请确认已在 Swipt App 中开启「自动解锁」" : undefined),
        });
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

  return (
    <div className="pl-screen-console">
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
          maxHeight={maxHeight}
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
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: 1 }}>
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
        <div className="pl-console-actions">
          <Button size="sm" onClick={() => playerRef.current?.pressBack()}>
            返回
          </Button>
          {platform === "android" && HAS_WEBCODECS && (
            <Button size="sm" onClick={() => playerRef.current?.pressHome()}>
              Home
            </Button>
          )}
          {platform === "android" && (
            <Button
              size="sm"
              onClick={() => void playerRef.current?.togglePhysicalScreen(isAndroidScreenOff)}
            >
              {isAndroidScreenOff ? <Sun size={12} /> : <Moon size={12} />}
              {isAndroidScreenOff ? "亮屏" : "熄屏"}
            </Button>
          )}
          {platform === "ios" && (
            <>
              <Button size="sm" disabled={powerPending} onClick={() => void handleToggleIosPower()}>
                {isIosLocked ? <Unlock size={12} /> : <Lock size={12} />}
                {isIosLocked ? "解锁" : "锁屏"}
              </Button>
              <Button
                size="sm"
                onClick={() => setIosStreamMode((prev) => (prev === "poll" ? "realtime" : "poll"))}
              >
                {iosStreamMode === "poll" ? "模式：轮询" : "模式：实时流"}
              </Button>
            </>
          )}
          <Button
            size="sm"
            title="打开画面工具：元素拾取（UI + OCR）、图标切图（透明 Mask）与保存原图"
            onClick={() => setToolsOpen(true)}
          >
            <Crosshair size={12} /> 画面工具
          </Button>
          <Button
            size="sm"
            variant={interactiveEnabled && hasActiveRun ? "primary" : undefined}
            title={
              interactiveEnabled
                ? "当前允许直接点击/滑动手机画面，点击可切换为仅观察模式"
                : "当前已锁定画面防误触，点击可恢复直接操控"
            }
            onClick={() => setInteractiveEnabled((v) => !v)}
          >
            {interactiveEnabled ? <Hand size={12} /> : <ShieldAlert size={12} />}
            {interactiveEnabled ? "操控中" : "防误触"}
          </Button>
        </div>

        <div className="pl-console-meta">
          <span className="muted mono" style={{ fontSize: 11.5 }}>
            {screenSize.width}×{screenSize.height}
            {fps > 0 ? ` · ${fps} FPS` : ""}
          </span>
          {variant === "workbench" && (
            <Button
              size="sm"
              variant="ghost"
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
            </Button>
          )}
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
}
