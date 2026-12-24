import {
  type AppConfig,
  type DevicePlatform,
  type DeviceScrcpyOverride,
  detectScrcpyQualityPreset,
  extractDeviceScrcpyOverride,
  isVirtualDisplayHiddenForDevice,
  SCRCPY_QUALITY_PRESETS,
  type ScrcpyQualityPresetKey,
} from "@pilot/contracts";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Crop,
  Crosshair,
  Expand,
  Hand,
  Home,
  Layers,
  ListChecks,
  Lock,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  ScanSearch,
  Settings2,
  ShieldAlert,
  Square,
  Sun,
  Undo2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from "lucide-react";
import {
  type DragEvent,
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../../lib/api/client.js";
import type {
  DeviceInspectPayload,
  IosSwiptStatePayload,
  RecordedUserGesture,
  ScrcpyScreenSummary,
  ScriptAssetItem,
} from "../../lib/api/types.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import type { ScrcpyStatusDetailCode } from "../../lib/scrcpy-engine.js";
import type { ScrcpyStatusEvent, ScrcpyTelemetry } from "../../lib/scrcpy-player.js";
import { pickBestNodeAtPoint } from "../../lib/smart-selector.js";
import { useAppStore } from "../../lib/store.js";
import { isPageHidden, LiveText } from "../../lib/timers.js";
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  FormErrorBanner,
  Popover,
  PopoverMenuDivider,
  PopoverMenuItem,
  PopoverMenuLabel,
} from "../ui/index.js";
import {
  DeviceScreenPlayer,
  type DeviceScreenPlayerHandle,
  HAS_WEBCODECS,
} from "./DeviceScreenPlayer.js";
import type { ScreenToolsMode } from "./ScreenToolsModal.js";
import type { RecordedStep } from "./ScriptRecorderPanel.js";

const DeviceLogcatPanel = lazy(() =>
  import("./DeviceLogcatPanel.js").then((m) => ({ default: m.DeviceLogcatPanel })),
);
const DeviceProbeDrawer = lazy(() =>
  import("./DeviceProbeDrawer.js").then((m) => ({ default: m.DeviceProbeDrawer })),
);
const ScreenToolsModal = lazy(() =>
  import("./ScreenToolsModal.js").then((m) => ({ default: m.ScreenToolsModal })),
);
const ScriptRecorderPanel = lazy(() =>
  import("./ScriptRecorderPanel.js").then((m) => ({ default: m.ScriptRecorderPanel })),
);

export interface ConsoleToolboxState {
  recording: boolean;
  recorderOpen: boolean;
  probeOpen: boolean;
  xrayActive: boolean;
  xrayLoading: boolean;
  logcatOpen: boolean;
  videoRecording: boolean;
  videoElapsedSec: number;
}

export interface DeviceScreenConsoleHandle {
  openTools: (mode?: ScreenToolsMode) => void;
  toggleRecorder: () => void;
  openRecorderDrawer: () => void;
  toggleProbe: () => void;
  toggleXray: () => void;
  toggleLogcat: () => void;
  toggleVideoRecord: () => void;
  enterFullscreen: () => void;
  togglePause: () => void;
}

export interface DeviceScreenConsoleProps {
  deviceId: string;
  platform: DevicePlatform;
  /** 外部是否允许当前画面处于拉流激活态（如工作台在监视舱打开时暂让出连接）。 */
  active: boolean;
  variant: "workbench" | "dock";
  scrcpyMode?: AppConfig["scrcpy"]["mode"];
  iosCastMode: AppConfig["iosCast"]["mode"];
  iosAutoUnlock: boolean;
  clipboardSyncEnabled?: boolean;
  holdScrcpy?: boolean;
  hasActiveRun?: boolean;
  /** 初始触控状态（移动端监视舱运行中可默认锁定防误触，人工接管时仍自动解锁）。 */
  defaultInteractive?: boolean;
  /** 由外层容器统一渲染人工接管横幅时隐藏内嵌横幅，避免移动端重复展示。 */
  suppressInterventionBanner?: boolean;
  /** 一控多群控同步目标设备 ID 列表（不包含当前主控机）。 */
  syncTargetIds?: string[];
  stageClassName?: string;
  maxHeight?: string | number;
  onStatusChange?: (status: string) => void;
  onPausedChange?: (paused: boolean) => void;
  onToolboxStateChange?: (state: ConsoleToolboxState) => void;
  onSizeChange?: (size: { width: number; height: number }) => void;
  onTelemetryChange?: (telemetry: ScrcpyTelemetry | null) => void;
  onScreenSummaryChange?: (summary: ScrcpyScreenSummary | null) => void;
  onIosPowerChange?: (state: IosSwiptStatePayload | null) => void;
  onOcrTest?: (deviceId: string) => void;
  onOpenSettings?: () => void;
  onUserGesture?: (gesture: RecordedUserGesture) => void;
  onScriptCreated?: (scriptId: string) => void;
  defaultScriptId?: string;
  onInsertCode?: (snippet: string, label?: string) => void;
  onAssetsChanged?: (scriptId: string, assets: ScriptAssetItem[]) => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "warn" | "danger"; detail?: string },
  ) => void;
}

function parseStreamStatus(
  raw: string,
  t: TranslateFn,
): {
  label: string;
  detail: string;
  errorDetail: string | null;
  disconnected: boolean;
} {
  const clean = raw.trim();
  if (!clean) {
    const fallback = t("devices.stream.notConnected");
    return { label: fallback, detail: fallback, errorDetail: null, disconnected: false };
  }
  const lower = clean.toLowerCase();
  if (lower.startsWith("connected")) {
    const label = t("monitor.statusConnected");
    const detail = clean.replace(/^connected\s*[:：]?\s*/i, "").trim() || label;
    return { label, detail, errorDetail: null, disconnected: false };
  }
  if (lower.startsWith("reconnecting")) {
    const label = t("devices.stream.reconnecting");
    const detail = clean.replace(/^reconnecting\s*[:：]?\s*/i, "").trim() || label;
    return { label, detail, errorDetail: null, disconnected: true };
  }
  if (lower.startsWith("connecting")) {
    const label = t("devices.stream.connecting");
    const detail = clean.replace(/^connecting\s*[:：]?\s*/i, "").trim() || label;
    return { label, detail, errorDetail: null, disconnected: false };
  }
  if (lower.startsWith("disconnected")) {
    const label = t("devices.stream.disconnected");
    const detail = clean.replace(/^disconnected\s*[:：]?\s*/i, "").trim() || label;
    return { label, detail, errorDetail: null, disconnected: true };
  }
  if (lower.startsWith("unsupported")) {
    const detail = clean.replace(/^unsupported\s*[:：]?\s*/i, "").trim() || null;
    const label = t("devices.stream.unsupported");
    return {
      label,
      detail: detail || label,
      errorDetail: detail,
      disconnected: false,
    };
  }
  if (lower.startsWith("error")) {
    const detail =
      clean.replace(/^error\s*[:：]?\s*/i, "").trim() || t("devices.stream.errorFallback");
    return {
      label: t("devices.stream.error"),
      detail,
      errorDetail: detail,
      disconnected: false,
    };
  }
  if (clean.startsWith("异常:") || clean.startsWith("异常：")) {
    const detail = clean.replace(/^异常[:：]\s*/, "").trim() || t("devices.stream.errorFallback");
    return {
      label: t("devices.stream.error"),
      detail,
      errorDetail: detail,
      disconnected: false,
    };
  }
  return { label: clean, detail: clean, errorDetail: null, disconnected: false };
}

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}:${String(rem).padStart(2, "0")}` : `${rem}s`;
}

/**
 * 共享的设备实时投屏与操控台组件。
 * 同时承载「设备控台」「脚本编辑器分屏调试」与「实时运行监视舱」，
 * 所有调试辅助工具均以模态弹窗、右侧抽屉或无挤压浮层呈现，确保设备投屏区域高度稳定不偏移。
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
      scrcpyMode,
      iosCastMode,
      iosAutoUnlock,
      clipboardSyncEnabled = true,
      holdScrcpy = false,
      hasActiveRun = false,
      defaultInteractive = true,
      suppressInterventionBanner = false,
      syncTargetIds = [],
      stageClassName,
      maxHeight,
      onStatusChange,
      onPausedChange,
      onToolboxStateChange,
      onSizeChange,
      onTelemetryChange,
      onScreenSummaryChange,
      onIosPowerChange,
      onOpenSettings,
      onUserGesture,
      onScriptCreated,
      defaultScriptId,
      onInsertCode,
      onAssetsChanged,
      onNotify,
    },
    ref,
  ) {
    const { t } = useI18n();
    const { activeInterventions, refreshStatus, refreshDevices, devices, activeRuns } =
      useAppStore();
    const playerRef = useRef<DeviceScreenPlayerHandle | null>(null);
    const broadcastQueueRef = useRef<Promise<void>>(Promise.resolve());
    const broadcastPendingCountRef = useRef(0);
    const unmountedRef = useRef(false);
    const lastSyncErrorToastRef = useRef(0);
    const consoleRef = useRef<HTMLDivElement | null>(null);
    const fsToolbarRef = useRef<HTMLDivElement | null>(null);
    const dragDepthRef = useRef(0);
    const recordStepSeqRef = useRef(0);
    const lastRecordedTsRef = useRef(0);
    const recordInspectCacheRef = useRef<{ deviceId: string; data: DeviceInspectPayload } | null>(
      null,
    );
    const recordInspectTimerRef = useRef<number | null>(null);
    const dragStateRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
    } | null>(null);
    const suppressClickRef = useRef(false);
    const userTouchedInteractiveRef = useRef(false);

    const [paused, setPaused] = useState(false);
    const [interactiveEnabled, setInteractiveEnabled] = useState(defaultInteractive);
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
    const [streamErrorCode, setStreamErrorCode] = useState<ScrcpyStatusDetailCode | null>(null);
    const [streamStatusDetail, setStreamStatusDetail] = useState("");
    const [streamDisconnected, setStreamDisconnected] = useState(false);
    const [hasFrame, setHasFrame] = useState(false);
    const [reconnectNonce, setReconnectNonce] = useState(0);
    const [toolsOpen, setToolsOpen] = useState(false);
    const [toolsInitialMode, setToolsInitialMode] = useState<ScreenToolsMode>("elements");
    const [xrayData, setXrayData] = useState<DeviceInspectPayload | null>(null);
    const [xrayLoading, setXrayLoading] = useState(false);
    const [iosStreamMode, setIosStreamMode] = useState<"poll" | "realtime">(() =>
      iosCastMode === "realtime" ? "realtime" : "poll",
    );

    // 手操录制状态（浮层状态胶囊 + 右侧抽屉查看/保存）
    const [recorderDrawerOpen, setRecorderDrawerOpen] = useState(false);
    const [recording, setRecording] = useState(false);
    const [smartLookup, setSmartLookup] = useState(true);
    const [recordedSteps, setRecordedSteps] = useState<RecordedStep[]>([]);

    // 人机协作接管状态
    const [interventionBusy, setInterventionBusy] = useState(false);

    // 拖拽传文件 / 安装 APK + 前台探针 & DeepLink 抽屉 + Logcat 回退抽屉
    const [draggingFile, setDraggingFile] = useState(false);
    const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
    const [probeOpen, setProbeOpen] = useState(false);
    const [logcatOpen, setLogcatOpen] = useState(false);
    const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
    const [qualitySaving, setQualitySaving] = useState(false);
    const qualityMenuRef = useRef<HTMLDivElement | null>(null);

    const onStatusChangeRef = useRef(onStatusChange);
    const onPausedChangeRef = useRef(onPausedChange);
    const onSizeChangeRef = useRef(onSizeChange);
    const onTelemetryChangeRef = useRef(onTelemetryChange);
    const onScreenSummaryChangeRef = useRef(onScreenSummaryChange);
    const onIosPowerChangeRef = useRef(onIosPowerChange);
    onStatusChangeRef.current = onStatusChange;
    onPausedChangeRef.current = onPausedChange;
    onSizeChangeRef.current = onSizeChange;
    onTelemetryChangeRef.current = onTelemetryChange;
    onScreenSummaryChangeRef.current = onScreenSummaryChange;
    onIosPowerChangeRef.current = onIosPowerChange;

    const currentDevice = useMemo(
      () => devices.find((d) => d.deviceId === deviceId) ?? null,
      [devices, deviceId],
    );
    const deviceScrcpyOverride = useMemo(
      () => extractDeviceScrcpyOverride(currentDevice?.metadata),
      [currentDevice?.metadata],
    );
    const activeQualityPreset = useMemo<"inherit" | ScrcpyQualityPresetKey | "custom">(() => {
      if (!deviceScrcpyOverride) return "inherit";
      if (deviceScrcpyOverride.preset && deviceScrcpyOverride.preset !== "custom") {
        return deviceScrcpyOverride.preset;
      }
      if (
        deviceScrcpyOverride.maxSize !== undefined &&
        deviceScrcpyOverride.maxFps !== undefined &&
        deviceScrcpyOverride.videoBitRate !== undefined &&
        deviceScrcpyOverride.iFrameInterval !== undefined
      ) {
        return detectScrcpyQualityPreset({
          maxSize: deviceScrcpyOverride.maxSize,
          maxFps: deviceScrcpyOverride.maxFps,
          videoBitRate: deviceScrcpyOverride.videoBitRate,
          iFrameInterval: deviceScrcpyOverride.iFrameInterval,
        });
      }
      return "custom";
    }, [deviceScrcpyOverride]);

    const handleScreenSizeChange = useCallback((next: { width: number; height: number }) => {
      setScreenSize(next);
      onSizeChangeRef.current?.(next);
    }, []);

    const activeDisplayMode = deviceScrcpyOverride?.newDisplay ?? "";
    const virtualDisplayHidden = useMemo(
      () => isVirtualDisplayHiddenForDevice(currentDevice?.metadata),
      [currentDevice?.metadata],
    );

    const handleReconnect = useCallback(() => {
      setStreamError(null);
      setStreamErrorCode(null);
      setStreamStatusDetail("");
      setStreamDisconnected(false);
      setHasFrame(false);
      setPaused(false);
      setReconnectNonce((n) => n + 1);
    }, []);

    const handleApplyDeviceQuality = useCallback(
      async (preset: "inherit" | ScrcpyQualityPresetKey) => {
        if (qualitySaving || platform !== "android") return;
        setQualityMenuOpen(false);
        setQualitySaving(true);
        try {
          const carried: Partial<DeviceScrcpyOverride> = {
            ...(deviceScrcpyOverride?.videoCodec
              ? { videoCodec: deviceScrcpyOverride.videoCodec }
              : {}),
            ...(deviceScrcpyOverride?.newDisplay
              ? { newDisplay: deviceScrcpyOverride.newDisplay }
              : {}),
          };
          const nextOverride: DeviceScrcpyOverride | null =
            preset === "inherit"
              ? Object.keys(carried).length > 0
                ? carried
                : null
              : {
                  preset,
                  ...SCRCPY_QUALITY_PRESETS[preset],
                  ...carried,
                };
          await api.updateDevice(deviceId, { scrcpyOverride: nextOverride });
          await refreshDevices();
          onNotify?.(t("devices.console.qualityUpdatedToast"), {
            tone: "success",
            detail:
              preset === "inherit"
                ? t("devices.console.qualityInherit")
                : `${SCRCPY_QUALITY_PRESETS[preset].maxSize}p · ${SCRCPY_QUALITY_PRESETS[preset].maxFps}fps`,
          });
        } catch (err) {
          onNotify?.(t("devices.console.qualityUpdateFailed"), {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        } finally {
          setQualitySaving(false);
        }
      },
      [
        deviceId,
        deviceScrcpyOverride?.newDisplay,
        deviceScrcpyOverride?.videoCodec,
        onNotify,
        platform,
        qualitySaving,
        refreshDevices,
        t,
      ],
    );

    const handleApplyDisplayMode = useCallback(
      async (mode: "" | "1080x1920/320" | "1920x1080/240") => {
        if (qualitySaving || platform !== "android") return;
        setQualityMenuOpen(false);
        setQualitySaving(true);
        try {
          const base: DeviceScrcpyOverride = { ...(deviceScrcpyOverride ?? {}) };
          if (mode) {
            base.newDisplay = mode;
          } else {
            delete base.newDisplay;
          }
          const nextOverride = Object.keys(base).length > 0 ? base : null;
          await api.updateDevice(deviceId, { scrcpyOverride: nextOverride });
          await refreshDevices();
          if (
            mode === "" &&
            (streamErrorCode === "virtual_display_unsupported" ||
              Boolean(streamError) ||
              streamDisconnected)
          ) {
            handleReconnect();
          }
          onNotify?.(t("devices.console.displayUpdatedToast"), {
            tone: "success",
            detail:
              mode === ""
                ? t("devices.console.displayMain")
                : mode === "1080x1920/320"
                  ? t("devices.console.displayVirtualPortrait")
                  : t("devices.console.displayVirtualLandscape"),
          });
        } catch (err) {
          onNotify?.(t("devices.console.qualityUpdateFailed"), {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        } finally {
          setQualitySaving(false);
        }
      },
      [
        deviceId,
        deviceScrcpyOverride,
        handleReconnect,
        onNotify,
        platform,
        qualitySaving,
        refreshDevices,
        streamDisconnected,
        streamError,
        streamErrorCode,
        t,
      ],
    );

    const virtualDisplayErrorAction = useMemo(
      () =>
        streamErrorCode === "virtual_display_unsupported" && platform === "android"
          ? {
              label: t("devices.console.switchToMainDisplay"),
              onClick: () => void handleApplyDisplayMode(""),
              disabled: qualitySaving,
            }
          : null,
      [handleApplyDisplayMode, platform, qualitySaving, streamErrorCode, t],
    );

    const iosCastDisabled = platform === "ios" && iosCastMode === "off";
    const androidCastDisabled = platform === "android" && scrcpyMode === "off";

    const deviceIntervention = useMemo(
      () =>
        activeInterventions.find(
          (item) => item.deviceId === deviceId && item.status === "waiting",
        ) ?? null,
      [activeInterventions, deviceId],
    );

    // 当该设备进入「等待人工处理」状态时，自动解锁触控并关闭透视层，方便立即手动接管
    useEffect(() => {
      if (!deviceIntervention) return;
      setInteractiveEnabled(true);
      setXrayData(null);
    }, [deviceIntervention]);

    // 未经用户手动切换且非人工接管态时，跟随宿主传入的默认触控策略
    useEffect(() => {
      if (deviceIntervention || userTouchedInteractiveRef.current) return;
      setInteractiveEnabled(defaultInteractive);
    }, [defaultInteractive, deviceIntervention]);

    const handleResolveIntervention = useCallback(
      async (action: "continue" | "abort") => {
        if (!deviceIntervention || interventionBusy) return;
        setInterventionBusy(true);
        try {
          await api.resumeHumanIntervention(deviceIntervention.runId, action);
          onNotify?.(
            action === "continue"
              ? t("devices.console.interventionResumed")
              : t("devices.console.interventionAborted"),
            {
              tone: action === "continue" ? "success" : "info",
            },
          );
          await refreshStatus();
        } catch (err) {
          onNotify?.(t("devices.console.actionFailed"), {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        } finally {
          setInterventionBusy(false);
        }
      },
      [deviceIntervention, interventionBusy, onNotify, refreshStatus, t],
    );

    useEffect(() => {
      if (iosCastMode === "realtime") {
        setIosStreamMode("realtime");
      } else if (iosCastMode === "poll") {
        setIosStreamMode("poll");
      }
    }, [iosCastMode]);

    useEffect(() => {
      if (!deviceId) return;
      userTouchedInteractiveRef.current = false;
      setScreenSummary(null);
      setIosPower(null);
      setFps(0);
      setPaused(false);
      setStreamError(null);
      setStreamErrorCode(null);
      setStreamStatusDetail("");
      setStreamDisconnected(false);
      setHasFrame(false);
      setXrayData(null);
      setProbeOpen(false);
      setLogcatOpen(false);
      setQualityMenuOpen(false);
      setRecording(false);
      setRecorderDrawerOpen(false);
      setRecordedSteps([]);
      lastRecordedTsRef.current = 0;
      recordInspectCacheRef.current = null;
      if (recordInspectTimerRef.current !== null) {
        window.clearTimeout(recordInspectTimerRef.current);
        recordInspectTimerRef.current = null;
      }
      onIosPowerChangeRef.current?.(null);
      if (iosCastDisabled) {
        onStatusChangeRef.current?.(t("devices.console.iosCastOff"));
      } else if (androidCastDisabled) {
        onStatusChangeRef.current?.(t("devices.console.androidCastOff"));
      }
    }, [deviceId, iosCastDisabled, androidCastDisabled, t]);

    useEffect(() => {
      onPausedChangeRef.current?.(paused);
      if (paused) {
        setHasFrame(false);
      }
    }, [paused]);

    useEffect(() => {
      if (paused || fullscreen) {
        setXrayData(null);
      }
    }, [paused, fullscreen]);

    const refreshXray = useCallback(async () => {
      if (!deviceId) return;
      setXrayLoading(true);
      try {
        const res = await api.inspectDevice(deviceId, {
          source: "full",
          includeScreenshot: false,
        });
        setXrayData(res);
      } catch (err) {
        onNotify?.(t("devices.console.xrayFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setXrayLoading(false);
      }
    }, [deviceId, onNotify, t]);

    const handleToggleXray = useCallback(() => {
      if (xrayData) {
        setXrayData(null);
        return;
      }
      void refreshXray();
    }, [xrayData, refreshXray]);

    const handleXrayPick = useCallback(
      (info: { label: string; snippet: string }) => {
        void navigator.clipboard?.writeText(info.snippet);
        if (onInsertCode) {
          onInsertCode(info.snippet, info.label);
        } else {
          onNotify?.(t("devices.console.xrayCopied", { label: info.label }), {
            tone: "success",
            detail: info.snippet,
          });
        }
      },
      [onInsertCode, onNotify, t],
    );

    useEffect(() => {
      unmountedRef.current = false;
      return () => {
        unmountedRef.current = true;
        if (
          consoleRef.current &&
          document.fullscreenElement === consoleRef.current &&
          typeof document.exitFullscreen === "function"
        ) {
          void document.exitFullscreen().catch(() => {});
        }
      };
    }, []);

    // 统一处理用户在投屏画面的真实操作：驱动手操录制与一控多群控广播
    const rawSyncTargets = useMemo(
      () => syncTargetIds.filter((id) => id && id !== deviceId),
      [syncTargetIds, deviceId],
    );
    const deviceMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d])), [devices]);
    const busyDeviceIds = useMemo(() => {
      const busy = new Set<string>();
      for (const d of devices) {
        if (d.lease) busy.add(d.deviceId);
      }
      for (const r of activeRuns) {
        if (r.targetKind === "device") busy.add(r.targetId);
      }
      return busy;
    }, [devices, activeRuns]);
    const effectiveSyncTargets = useMemo(
      () =>
        rawSyncTargets.filter((id) => {
          const dev = deviceMap.get(id);
          if (!dev) return true;
          if (!dev.enabled || dev.connectionStatus === "error") return false;
          if (busyDeviceIds.has(id)) return false;
          return true;
        }),
      [rawSyncTargets, deviceMap, busyDeviceIds],
    );
    const skippedSyncCount = rawSyncTargets.length - effectiveSyncTargets.length;

    const notifySyncWarning = useCallback(
      (detail: string) => {
        const now = Date.now();
        if (now - lastSyncErrorToastRef.current < 5_000) return;
        lastSyncErrorToastRef.current = now;
        onNotify?.(t("devices.console.syncBroadcastWarn"), { tone: "warn", detail });
      },
      [onNotify, t],
    );

    const refreshRecordInspectCache = useCallback(() => {
      if (!deviceId) return;
      const targetId = deviceId;
      void api
        .inspectDevice(targetId, { source: "auto", includeScreenshot: false })
        .then((res) => {
          recordInspectCacheRef.current = { deviceId: targetId, data: res };
        })
        .catch(() => {
          // 后台预采集失败不打断录制
        });
    }, [deviceId]);

    useEffect(() => {
      if (!recording || !smartLookup || !deviceId) {
        if (recordInspectTimerRef.current !== null) {
          window.clearTimeout(recordInspectTimerRef.current);
          recordInspectTimerRef.current = null;
        }
        return;
      }
      refreshRecordInspectCache();
      return () => {
        if (recordInspectTimerRef.current !== null) {
          window.clearTimeout(recordInspectTimerRef.current);
          recordInspectTimerRef.current = null;
        }
      };
    }, [recording, smartLookup, deviceId, refreshRecordInspectCache]);

    const handleUserGesture = useCallback(
      (gesture: RecordedUserGesture) => {
        onUserGesture?.(gesture);

        // 一控多归一化手势串行队列广播（保序 + 队列限流 + 节流告警反馈）
        if (effectiveSyncTargets.length > 0 && broadcastPendingCountRef.current < 12) {
          const { ts: _ts, ...payloadGesture } = gesture;
          const targetsSnapshot = effectiveSyncTargets;
          broadcastPendingCountRef.current += 1;
          broadcastQueueRef.current = broadcastQueueRef.current
            .then(async () => {
              if (unmountedRef.current) return;
              try {
                const res = await api.broadcastDeviceGesture({
                  targetDeviceIds: targetsSnapshot,
                  gesture: payloadGesture,
                });
                if (unmountedRef.current) return;
                const failures = (res?.results ?? []).filter((r) => !r.ok);
                if (failures.length > 0) {
                  const detail = failures
                    .map((r) => {
                      const name = deviceMap.get(r.deviceId)?.name ?? r.deviceId;
                      const reason =
                        r.skipped === "busy"
                          ? t("devices.console.syncReasonBusy")
                          : r.skipped === "offline"
                            ? t("devices.console.syncReasonOffline")
                            : r.skipped === "disabled"
                              ? t("devices.console.syncReasonDisabled")
                              : r.error || "failed";
                      return `${name}: ${reason}`;
                    })
                    .join(" · ");
                  notifySyncWarning(detail);
                }
              } catch (err) {
                if (!unmountedRef.current) {
                  notifySyncWarning(err instanceof Error ? err.message : String(err));
                }
              }
            })
            .finally(() => {
              broadcastPendingCountRef.current = Math.max(0, broadcastPendingCountRef.current - 1);
            });
        }

        // 手操录制
        if (recording) {
          const now = gesture.ts || Date.now();
          const prevTs = lastRecordedTsRef.current;
          const delayMs = prevTs > 0 ? Math.max(0, now - prevTs) : 0;
          lastRecordedTsRef.current = now;
          const stepId = ++recordStepSeqRef.current;
          const shouldLookup =
            smartLookup &&
            gesture.kind === "tap" &&
            gesture.nx !== undefined &&
            gesture.ny !== undefined;

          const cached =
            shouldLookup && recordInspectCacheRef.current?.deviceId === deviceId
              ? recordInspectCacheRef.current.data
              : null;

          if (cached && gesture.nx !== undefined && gesture.ny !== undefined) {
            const picked = pickBestNodeAtPoint(cached, gesture.nx, gesture.ny);
            setRecordedSteps((prev) => [
              ...prev,
              {
                id: stepId,
                gesture,
                delayMs,
                resolving: false,
                matchedText: picked?.bestText,
                matchedSource: picked?.bestSource,
                selector: picked?.candidate,
              },
            ]);
          } else {
            setRecordedSteps((prev) => [
              ...prev,
              {
                id: stepId,
                gesture,
                delayMs,
                resolving: shouldLookup,
              },
            ]);

            if (shouldLookup && gesture.nx !== undefined && gesture.ny !== undefined) {
              const tapNx = gesture.nx;
              const tapNy = gesture.ny;
              void api
                .inspectDevice(deviceId, { source: "auto", includeScreenshot: false })
                .then((res) => {
                  const picked = pickBestNodeAtPoint(res, tapNx, tapNy);
                  setRecordedSteps((prev) =>
                    prev.map((s) =>
                      s.id === stepId
                        ? {
                            ...s,
                            resolving: false,
                            matchedText: picked?.bestText,
                            matchedSource: picked?.bestSource,
                            selector: picked?.candidate,
                          }
                        : s,
                    ),
                  );
                })
                .catch(() => {
                  setRecordedSteps((prev) =>
                    prev.map((s) => (s.id === stepId ? { ...s, resolving: false } : s)),
                  );
                });
            }
          }

          if (smartLookup) {
            if (recordInspectTimerRef.current !== null) {
              window.clearTimeout(recordInspectTimerRef.current);
            }
            recordInspectTimerRef.current = window.setTimeout(() => {
              recordInspectTimerRef.current = null;
              refreshRecordInspectCache();
            }, 550);
          }
        }
      },
      [
        deviceId,
        deviceMap,
        effectiveSyncTargets,
        notifySyncWarning,
        onUserGesture,
        recording,
        refreshRecordInspectCache,
        smartLookup,
        t,
      ],
    );

    const handleToggleRecorder = useCallback(() => {
      if (!recording) {
        setRecording(true);
        setRecorderDrawerOpen(false);
        setInteractiveEnabled(true);
        setXrayData(null);
        lastRecordedTsRef.current = 0;
        onNotify?.(t("devices.console.recStarted"), {
          tone: "info",
          detail: t("devices.console.recStartedDetail"),
        });
      } else {
        setRecording(false);
        setRecorderDrawerOpen(true);
        onNotify?.(t("devices.console.recStopped"), { tone: "info" });
      }
    }, [recording, onNotify, t]);

    const handleToggleProbe = useCallback(() => {
      setProbeOpen((prev) => !prev);
    }, []);

    const handleToggleLogcat = useCallback(() => {
      setLogcatOpen((v) => !v);
    }, []);

    // 拖拽直装 APK / 推送文件
    const handleDragEnter = useCallback(
      (e: DragEvent<HTMLDivElement>) => {
        if (platform !== "android" || !e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDraggingFile(true);
      },
      [platform],
    );

    const handleDragOver = useCallback(
      (e: DragEvent<HTMLDivElement>) => {
        if (platform !== "android" || !e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      [platform],
    );

    const handleDragLeave = useCallback(
      (e: DragEvent<HTMLDivElement>) => {
        if (platform !== "android") return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setDraggingFile(false);
        }
      },
      [platform],
    );

    const handleDrop = useCallback(
      async (e: DragEvent<HTMLDivElement>) => {
        if (platform !== "android") return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setDraggingFile(false);
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length === 0) return;

        for (const file of files) {
          setUploadingFileName(file.name);
          try {
            const res = await api.uploadDeviceFile(deviceId, file);
            onNotify?.(
              res.action === "install_apk"
                ? t("devices.console.apkInstalled")
                : t("devices.console.filePushed"),
              {
                tone: "success",
                detail: res.message,
              },
            );
          } catch (err) {
            onNotify?.(t("devices.console.fileFailed", { name: file.name }), {
              tone: "danger",
              detail: err instanceof Error ? err.message : String(err),
            });
          } finally {
            setUploadingFileName(null);
          }
        }
      },
      [deviceId, onNotify, platform, t],
    );

    const handleStreamStatus = useCallback(
      (rawStatus: string) => {
        const parsed = parseStreamStatus(rawStatus, t);
        setStreamError(parsed.errorDetail);
        setStreamErrorCode(null);
        setStreamStatusDetail(parsed.detail);
        setStreamDisconnected(parsed.disconnected);
        onStatusChangeRef.current?.(parsed.label);
      },
      [t],
    );

    // 直接消费 Scrcpy 结构化状态事件，避免靠本地化字符串前缀反推连接状态
    const handleStreamStatusEvent = useCallback(
      (evt: ScrcpyStatusEvent) => {
        if (evt.status === "connected") {
          const label = t("monitor.statusConnected");
          setStreamError(null);
          setStreamErrorCode(null);
          setStreamStatusDetail(evt.detail || label);
          setStreamDisconnected(false);
          onStatusChangeRef.current?.(label);
        } else if (evt.status === "reconnecting") {
          const label = t("devices.stream.reconnecting");
          setStreamError(null);
          setStreamErrorCode(null);
          setStreamStatusDetail(evt.detail || label);
          setStreamDisconnected(true);
          onStatusChangeRef.current?.(label);
        } else if (evt.status === "connecting") {
          const label = t("devices.stream.connecting");
          setStreamError(null);
          setStreamErrorCode(null);
          setStreamStatusDetail(evt.detail || label);
          setStreamDisconnected(false);
          onStatusChangeRef.current?.(label);
        } else if (evt.status === "disconnected") {
          const label = t("devices.stream.disconnected");
          setStreamError(null);
          setStreamErrorCode(null);
          setStreamStatusDetail(evt.detail || label);
          setStreamDisconnected(true);
          onStatusChangeRef.current?.(label);
        } else if (evt.status === "unsupported") {
          const label = t("devices.stream.unsupported");
          const detail = evt.detail || null;
          setStreamError(detail);
          setStreamErrorCode(evt.detailCode ?? null);
          setStreamStatusDetail(detail || label);
          setStreamDisconnected(false);
          onStatusChangeRef.current?.(label);
        } else {
          const detail = evt.detail || t("devices.stream.errorFallback");
          setStreamError(detail);
          setStreamErrorCode(evt.detailCode ?? null);
          setStreamStatusDetail(detail);
          setStreamDisconnected(false);
          onStatusChangeRef.current?.(t("devices.stream.error"));
        }
      },
      [t],
    );

    const handleScreenSummary = useCallback((summary: ScrcpyScreenSummary | null) => {
      setScreenSummary(summary);
      onScreenSummaryChangeRef.current?.(summary);
    }, []);

    const handleTelemetryChange = useCallback((telemetry: ScrcpyTelemetry | null) => {
      onTelemetryChangeRef.current?.(telemetry);
    }, []);

    const [audioAvailable, setAudioAvailable] = useState(false);
    const [audioEnabled, setAudioEnabled] = useState(false);
    const [mp4Recording, setMp4Recording] = useState(false);
    const [mp4ElapsedSec, setMp4ElapsedSec] = useState(0);

    useEffect(() => {
      if (!audioAvailable) {
        setAudioEnabled(false);
      }
    }, [audioAvailable]);

    useEffect(() => {
      if (!mp4Recording) {
        setMp4ElapsedSec(0);
        return;
      }
      const startedAt = Date.now();
      const timer = window.setInterval(() => {
        setMp4ElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 500);
      return () => window.clearInterval(timer);
    }, [mp4Recording]);

    // 切换设备时重置本地音频与录屏状态
    useEffect(() => {
      void deviceId;
      setAudioAvailable(false);
      setAudioEnabled(false);
      setMp4Recording(false);
    }, [deviceId]);

    const handleToggleAudio = useCallback(() => {
      const next = !audioEnabled;
      const ok = playerRef.current?.setAudioEnabled(next) ?? false;
      if (ok) {
        setAudioEnabled(next);
      } else if (next) {
        onNotify?.(t("devices.console.audioUnsupported"), { tone: "danger" });
      }
    }, [audioEnabled, onNotify, t]);

    const handleToggleMp4Record = useCallback(() => {
      if (!mp4Recording) {
        const started = playerRef.current?.startRecording() ?? false;
        if (started) {
          setMp4Recording(true);
        }
        return;
      }
      const blob = playerRef.current?.stopRecording() ?? null;
      setMp4Recording(false);
      if (!blob) {
        onNotify?.(t("devices.console.mp4RecordEmpty"), { tone: "info" });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safeId = deviceId.replace(/[^a-zA-Z0-9._-]/g, "_");
      a.href = url;
      a.download = `scrcpy-${safeId}-${Date.now()}.mp4`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      onNotify?.(t("devices.console.mp4RecordSaved"), {
        tone: "success",
        detail: `${(blob.size / (1024 * 1024)).toFixed(2)} MB`,
      });
    }, [deviceId, mp4Recording, onNotify, t]);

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
        if (isPageHidden()) return;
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
            res.unlocked
              ? res.wasLocked
                ? t("devices.console.iosUnlocked")
                : t("devices.console.iosAlreadyUnlocked")
              : t("devices.console.iosUnlockFailed"),
            {
              tone: res.unlocked ? "success" : "info",
              detail: res.error ?? (!res.unlocked ? t("devices.console.iosUnlockHint") : undefined),
            },
          );
        } else {
          const res = await api.swiptLock(deviceId);
          const lockedState: IosSwiptStatePayload = {
            supported: true,
            deviceId,
            screenOn: false,
            locked: true,
            isAwake: false,
            manualLocked: true,
            updatedAt: Date.now(),
          };
          setIosPower(lockedState);
          onIosPowerChangeRef.current?.(lockedState);
          onNotify?.(
            res.locked ? t("devices.console.iosLocked") : t("devices.console.iosAlreadyLocked"),
            {
              tone: "info",
            },
          );
        }
        await refreshIosPower(true);
      } catch (err) {
        onNotify?.(
          isIosLocked ? t("devices.console.iosUnlockErr") : t("devices.console.iosLockErr"),
          {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          },
        );
      } finally {
        setPowerPending(false);
      }
    };

    const toggleFsStretch = useCallback(() => {
      setFsStretch((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(FULLSCREEN_STRETCH_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Ignore storage errors
        }
        onNotify?.(next ? t("devices.console.fsStretchOn") : t("devices.console.fsStretchOff"), {
          tone: "info",
        });
        return next;
      });
    }, [onNotify, t]);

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

    useEffect(() => {
      if (!fullscreen) return;
      const onFullscreenChange = () => {
        if (!document.fullscreenElement && consoleRef.current?.requestFullscreen) {
          setFullscreen(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          // 捕获阶段优先拦截 Esc 仅退出全屏，避免冒泡到画布同时向手机发送远端返回键
          e.preventDefault();
          e.stopPropagation();
          void exitFullscreen();
        }
      };
      document.addEventListener("fullscreenchange", onFullscreenChange);
      window.addEventListener("keydown", onKeyDown, true);
      return () => {
        document.removeEventListener("fullscreenchange", onFullscreenChange);
        window.removeEventListener("keydown", onKeyDown, true);
      };
    }, [fullscreen, exitFullscreen]);

    useEffect(() => {
      if (!fullscreen) return;
      const savedScrollX = window.scrollX;
      const savedScrollY = window.scrollY;
      const html = document.documentElement;
      const body = document.body;
      const prevHtmlOverscroll = html.style.overscrollBehavior;
      const prevBodyOverscroll = body.style.overscrollBehavior;
      const prevHtmlTouchAction = html.style.touchAction;
      const prevBodyTouchAction = body.style.touchAction;
      const prevHtmlOverflow = html.style.overflow;
      const prevBodyOverflow = body.style.overflow;

      html.classList.add("pl-screen-fullscreen");
      html.style.overscrollBehavior = "none";
      body.style.overscrollBehavior = "none";
      html.style.touchAction = "none";
      body.style.touchAction = "none";
      html.style.overflow = "hidden";
      body.style.overflow = "hidden";

      const container = consoleRef.current;
      const blockHostGesture = (e: Event) => {
        if (
          e.target instanceof Element &&
          e.target.closest(
            ".pl-fs-toolbar, .pl-human-banner, .pl-stage-float-pill, button, a, input, [role='alert']",
          )
        ) {
          return;
        }
        if (e.cancelable) {
          e.preventDefault();
        }
      };

      // 捕获阶段同时拦截 document 的 touchstart / touchmove：防止跨页跳转产生浏览器历史栈后，
      // 移动端浏览器在全屏边缘抢占侧滑返回手势并向画布发出 pointercancel
      document.addEventListener("touchstart", blockHostGesture, { passive: false, capture: true });
      document.addEventListener("touchmove", blockHostGesture, { passive: false, capture: true });
      if (container) {
        container.addEventListener("gesturestart", blockHostGesture, { passive: false });
        container.addEventListener("gesturechange", blockHostGesture, { passive: false });
        container.addEventListener("wheel", blockHostGesture, { passive: false });
      }

      return () => {
        html.classList.remove("pl-screen-fullscreen");
        html.style.overscrollBehavior = prevHtmlOverscroll;
        body.style.overscrollBehavior = prevBodyOverscroll;
        html.style.touchAction = prevHtmlTouchAction;
        body.style.touchAction = prevBodyTouchAction;
        html.style.overflow = prevHtmlOverflow;
        body.style.overflow = prevBodyOverflow;
        document.removeEventListener("touchstart", blockHostGesture, true);
        document.removeEventListener("touchmove", blockHostGesture, true);
        if (container) {
          container.removeEventListener("gesturestart", blockHostGesture);
          container.removeEventListener("gesturechange", blockHostGesture);
          container.removeEventListener("wheel", blockHostGesture);
        }
        if (window.scrollX !== savedScrollX || window.scrollY !== savedScrollY) {
          window.scrollTo(savedScrollX, savedScrollY);
        }
      };
    }, [fullscreen]);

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

    useEffect(() => {
      onToolboxStateChange?.({
        recording,
        recorderOpen: recorderDrawerOpen,
        probeOpen,
        xrayActive: Boolean(xrayData),
        xrayLoading,
        logcatOpen,
        videoRecording: mp4Recording,
        videoElapsedSec: mp4ElapsedSec,
      });
    }, [
      onToolboxStateChange,
      recording,
      recorderDrawerOpen,
      probeOpen,
      xrayData,
      xrayLoading,
      logcatOpen,
      mp4Recording,
      mp4ElapsedSec,
    ]);

    const openToolsWithMode = useCallback((initial: ScreenToolsMode = "elements") => {
      setToolsInitialMode(initial);
      setToolsOpen(true);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        openTools: openToolsWithMode,
        toggleRecorder: () => handleToggleRecorder(),
        openRecorderDrawer: () => setRecorderDrawerOpen(true),
        toggleProbe: () => handleToggleProbe(),
        toggleXray: () => handleToggleXray(),
        toggleLogcat: () => handleToggleLogcat(),
        toggleVideoRecord: () => handleToggleMp4Record(),
        enterFullscreen: () => {
          void enterFullscreen();
        },
        togglePause: () => setPaused((v) => !v),
      }),
      [
        openToolsWithMode,
        enterFullscreen,
        handleToggleRecorder,
        handleToggleProbe,
        handleToggleXray,
        handleToggleLogcat,
        handleToggleMp4Record,
      ],
    );

    if (iosCastDisabled) {
      return (
        <EmptyState
          title={t("devices.console.iosCastOff")}
          detail={
            variant === "dock"
              ? t("devices.console.iosCastOffDockDetail")
              : t("devices.console.iosCastOffWorkbenchDetail")
          }
          action={
            onOpenSettings ? (
              <Button variant="primary" onClick={onOpenSettings}>
                {t("devices.console.openSettings")}
              </Button>
            ) : undefined
          }
        />
      );
    }

    if (androidCastDisabled) {
      return (
        <EmptyState
          title={t("devices.console.androidCastOff")}
          detail={t("devices.console.androidCastOffDetail")}
          action={
            onOpenSettings ? (
              <Button variant="primary" onClick={onOpenSettings}>
                {t("devices.console.openSettings")}
              </Button>
            ) : undefined
          }
        />
      );
    }

    const isLandscape = hasFrame && screenSize.width > screenSize.height;

    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: 容器仅承接 APK/文件拖放区域事件
      <div
        ref={consoleRef}
        className="pl-screen-console"
        data-orientation={isLandscape ? "landscape" : "portrait"}
        data-fullscreen={fullscreen ? "true" : undefined}
        data-stretch={fullscreen && fsStretch ? "true" : undefined}
        data-dragging={draggingFile ? "true" : undefined}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
      >
        {/* 人机协作接管顶部横幅 */}
        {deviceIntervention && !suppressInterventionBanner && (
          <div className="pl-human-banner" role="alert" aria-live="assertive">
            <div className="pl-human-banner-head">
              <div className="pl-row pl-gap-1-5 pl-min-w-0">
                <Hand size={15} style={{ color: "var(--status-warn)", flexShrink: 0 }} />
                <strong>
                  {deviceIntervention.title || t("devices.console.humanTitleFallback")}
                </strong>
                <Badge tone="warn" dot pulse>
                  <LiveText
                    render={(now) =>
                      t("devices.console.humanRemaining", {
                        time: formatCountdown(deviceIntervention.expiresAt - now),
                      })
                    }
                  />
                </Badge>
              </div>
              <span className="muted pl-text-2xs">{t("devices.console.humanUnlocked")}</span>
            </div>
            <div className="pl-human-banner-msg">{deviceIntervention.message}</div>
            <div className="pl-row pl-gap-1-5 pl-flex-wrap">
              <Button
                size="sm"
                variant="primary"
                disabled={interventionBusy}
                onClick={() => void handleResolveIntervention("continue")}
              >
                <CheckCircle2 size={13} /> {t("devices.console.humanContinue")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={interventionBusy}
                onClick={() => void handleResolveIntervention("abort")}
              >
                <XCircle size={13} /> {t("devices.console.humanAbort")}
              </Button>
            </div>
          </div>
        )}

        {/* 一控多群控激活提示条 */}
        {rawSyncTargets.length > 0 && !fullscreen && (
          <div
            className="pl-sync-active-pill"
            data-warn={effectiveSyncTargets.length === 0 ? "true" : undefined}
          >
            <Radio size={12} />
            {effectiveSyncTargets.length > 0 ? (
              <span>
                {t("devices.console.syncBannerBefore")}{" "}
                <strong>{effectiveSyncTargets.length}</strong>{" "}
                {t("devices.console.syncBannerAfter")}
                {skippedSyncCount > 0
                  ? t("devices.console.syncBannerSkipped", { count: skippedSyncCount })
                  : ""}
              </span>
            ) : (
              <span>{t("devices.console.syncAllUnavailable")}</span>
            )}
          </div>
        )}

        <div className="pl-console-stage-wrap">
          {!paused ? (
            <DeviceScreenPlayer
              key={`${deviceId}:${reconnectNonce}`}
              ref={playerRef}
              deviceId={deviceId}
              platform={platform}
              active={active}
              interactive={interactiveEnabled && !xrayData}
              holdScrcpy={holdScrcpy}
              clipboardSync={clipboardSyncEnabled}
              iosStreamMode={iosStreamMode}
              iosAutoUnlock={iosAutoUnlock}
              stageClassName={stageClassName}
              maxHeight={fullscreen ? undefined : maxHeight}
              inspectOverlay={xrayData}
              streamStatusLabel={streamStatusDetail}
              streamError={streamError}
              errorAction={virtualDisplayErrorAction}
              streamDisconnected={streamDisconnected}
              onRetry={handleReconnect}
              onFrameReadyChange={setHasFrame}
              onInspectPick={handleXrayPick}
              onUserGesture={handleUserGesture}
              onStatusChange={handleStreamStatus}
              onStatusEvent={handleStreamStatusEvent}
              onFpsChange={setFps}
              onTelemetryChange={handleTelemetryChange}
              onAudioStateChange={setAudioAvailable}
              onSizeChange={handleScreenSizeChange}
              onScreenSummaryChange={handleScreenSummary}
              onNotify={onNotify}
            />
          ) : (
            <EmptyState
              title={t("devices.console.pausedTitle")}
              detail={t("devices.console.pausedDetail")}
              action={
                <Button variant="primary" onClick={() => setPaused(false)}>
                  <Play size={13} /> {t("devices.console.resumeScreen")}
                </Button>
              }
            />
          )}

          {/* 出帧后断线/重连非阻断状态胶囊（普通与全屏均可见，避免旧帧静止却无任何提示） */}
          {!paused && hasFrame && streamDisconnected && !streamError && (
            <output className="pl-stage-float-pill pl-reconnect-float-pill" aria-live="polite">
              <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-nowrap">
                <AlertTriangle size={13} style={{ color: "var(--status-warn)", flexShrink: 0 }} />
                <span
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {streamStatusDetail || t("devices.player.disconnectedTitle")}
                </span>
              </div>
              <Button size="sm" variant="ghost" onClick={handleReconnect}>
                <RefreshCw size={11} /> {t("devices.console.retry")}
              </Button>
            </output>
          )}

          {/* 实时透视悬浮胶囊（覆盖在画面顶部边缘，不挤压设备 UI 高度） */}
          {!paused && !fullscreen && (xrayData || xrayLoading) && (
            <output className="pl-stage-float-pill pl-xray-float-pill" aria-live="polite">
              <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-nowrap">
                <ScanSearch size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
                {xrayLoading ? (
                  <span>{t("devices.console.xrayLoading")}</span>
                ) : (
                  <span
                    style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  >
                    <strong>{t("devices.console.xrayTitle")}</strong>
                    <span className="muted" style={{ marginLeft: 5 }}>
                      {t("devices.console.xrayStats", { nodes: xrayData?.nodes.length ?? 0 })}
                    </span>
                  </span>
                )}
              </div>
              <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  disabled={xrayLoading}
                  title={t("devices.console.refresh")}
                  aria-label={t("devices.console.refresh")}
                  onClick={() => void refreshXray()}
                >
                  <RefreshCw size={11} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  title={t("devices.console.close")}
                  aria-label={t("devices.console.close")}
                  onClick={() => setXrayData(null)}
                >
                  <X size={12} />
                </Button>
              </div>
            </output>
          )}

          {/* 手操录制悬浮胶囊（覆盖在画面底部边缘，不挤压画面，点击「查看步骤」展开抽屉保存） */}
          {!paused && !fullscreen && (recording || recordedSteps.length > 0) && (
            <output className="pl-stage-float-pill pl-recorder-float-pill">
              <div className="pl-row pl-gap-1-5 pl-min-w-0">
                <span className="pl-recorder-dot" data-active={recording ? "true" : undefined} />
                <span className="pl-font-semibold pl-nowrap">
                  {recording
                    ? t("devices.recorder.titleRecording")
                    : t("devices.recorder.titleIdle")}
                </span>
                <Badge tone={recording ? "danger" : "neutral"}>
                  {t("devices.recorder.stepCount", { count: recordedSteps.length })}
                </Badge>
              </div>
              <div className="pl-row pl-gap-1 pl-shrink-0">
                <Button
                  size="sm"
                  variant={recording ? "danger" : "primary"}
                  onClick={handleToggleRecorder}
                >
                  {recording ? (
                    <>
                      <Square size={10} /> {t("devices.recorder.stopBtn")}
                    </>
                  ) : (
                    <>
                      <Circle size={10} /> {t("devices.recorder.resumeBtn")}
                    </>
                  )}
                </Button>
                <Button size="sm" onClick={() => setRecorderDrawerOpen(true)}>
                  <ListChecks size={11} /> {t("devices.recorder.viewStepsBtn")}
                </Button>
                {!recording && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    title={t("devices.recorder.closeTitle")}
                    aria-label={t("devices.recorder.closeTitle")}
                    onClick={() => {
                      setRecorderDrawerOpen(false);
                      setRecordedSteps([]);
                      lastRecordedTsRef.current = 0;
                    }}
                  >
                    <X size={12} />
                  </Button>
                )}
              </div>
            </output>
          )}

          {/* 拖拽直装 APK / 传文件浮层 */}
          {(draggingFile || uploadingFileName) && platform === "android" && (
            <div className="pl-drop-overlay" aria-live="polite">
              <Upload size={26} />
              <strong>
                {uploadingFileName
                  ? t("devices.console.uploadingFile", { name: uploadingFileName })
                  : t("devices.console.dropTitle")}
              </strong>
              <span className="muted pl-text-xs">
                {uploadingFileName
                  ? t("devices.console.uploadingHint")
                  : t("devices.console.dropHint")}
              </span>
            </div>
          )}
        </div>

        {fullscreen && (
          <div
            ref={fsToolbarRef}
            className="pl-fs-toolbar"
            role="toolbar"
            aria-label={t("devices.console.fsToolbarAria")}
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
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className="pl-fs-btn pl-fs-btn-icon"
              title={
                fsToolbarCollapsed ? t("devices.console.fsExpand") : t("devices.console.fsCollapse")
              }
              aria-label={
                fsToolbarCollapsed ? t("devices.console.fsExpand") : t("devices.console.fsCollapse")
              }
              onClick={toggleFsToolbarCollapsed}
            >
              {fsToolbarCollapsed ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
            </Button>
            {!fsToolbarCollapsed && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-fs-btn pl-fs-btn-icon"
                  title={t("devices.console.fsBack")}
                  aria-label={t("devices.console.fsBack")}
                  onClick={() => playerRef.current?.pressBack()}
                >
                  <Undo2 size={15} />
                </Button>
                {platform === "android" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-fs-btn pl-fs-btn-icon"
                    title={t("devices.console.fsHome")}
                    aria-label={t("devices.console.fsHome")}
                    onClick={() => playerRef.current?.pressHome()}
                  >
                    <Home size={15} />
                  </Button>
                )}
                {platform === "android" && HAS_WEBCODECS && (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      className="pl-fs-btn pl-fs-btn-icon"
                      title={t("devices.console.fsRecent")}
                      aria-label={t("devices.console.fsRecent")}
                      onClick={() => playerRef.current?.pressAppSwitch()}
                    >
                      <Layers size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      className="pl-fs-btn pl-fs-btn-icon"
                      title={t("devices.console.fsRotate")}
                      aria-label={t("devices.console.fsRotate")}
                      onClick={() => playerRef.current?.rotateDevice()}
                    >
                      <RotateCw size={15} />
                    </Button>
                  </>
                )}
                {platform === "android" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-fs-btn pl-fs-btn-icon"
                    title={
                      isAndroidScreenOff
                        ? t("devices.console.fsScreenOn")
                        : t("devices.console.fsScreenOff")
                    }
                    aria-label={
                      isAndroidScreenOff
                        ? t("devices.console.fsScreenOn")
                        : t("devices.console.fsScreenOff")
                    }
                    onClick={() => void playerRef.current?.togglePhysicalScreen(isAndroidScreenOff)}
                  >
                    {isAndroidScreenOff ? <Sun size={15} /> : <Moon size={15} />}
                  </Button>
                )}
                {platform === "ios" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-fs-btn pl-fs-btn-icon"
                    disabled={powerPending}
                    title={
                      isIosLocked
                        ? t("devices.console.fsUnlockIos")
                        : t("devices.console.fsLockIos")
                    }
                    aria-label={
                      isIosLocked
                        ? t("devices.console.fsUnlockIos")
                        : t("devices.console.fsLockIos")
                    }
                    onClick={() => void handleToggleIosPower()}
                  >
                    {isIosLocked ? <Unlock size={15} /> : <Lock size={15} />}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-fs-btn pl-fs-btn-icon"
                  data-active={fsStretch ? "true" : undefined}
                  aria-pressed={fsStretch}
                  title={
                    fsStretch
                      ? t("devices.console.fsStretchOnTitle")
                      : t("devices.console.fsStretchOffTitle")
                  }
                  aria-label={
                    fsStretch
                      ? t("devices.console.fsStretchDisableAria")
                      : t("devices.console.fsStretchEnableAria")
                  }
                  onClick={toggleFsStretch}
                >
                  <Expand size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-fs-btn pl-fs-btn-icon"
                  data-active={!interactiveEnabled ? "true" : undefined}
                  aria-pressed={!interactiveEnabled}
                  title={
                    interactiveEnabled
                      ? t("devices.console.fsTouchOnTitle")
                      : t("devices.console.fsTouchOffTitle")
                  }
                  aria-label={
                    interactiveEnabled
                      ? t("devices.console.fsTouchDisableAria")
                      : t("devices.console.fsTouchEnableAria")
                  }
                  onClick={() => {
                    userTouchedInteractiveRef.current = true;
                    setInteractiveEnabled((v) => !v);
                  }}
                >
                  {interactiveEnabled ? <Hand size={15} /> : <ShieldAlert size={15} />}
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className="pl-fs-btn pl-fs-btn-icon"
              title={t("devices.console.fsExit")}
              aria-label={t("devices.console.fsExit")}
              onClick={() => void exitFullscreen()}
            >
              <Minimize2 size={15} />
            </Button>
          </div>
        )}

        {!paused && streamError && hasFrame && (
          <FormErrorBanner
            scrollIntoView={false}
            action={
              virtualDisplayErrorAction ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={virtualDisplayErrorAction.disabled}
                  onClick={virtualDisplayErrorAction.onClick}
                >
                  {virtualDisplayErrorAction.label}
                </Button>
              ) : (
                <Button size="sm" onClick={handleReconnect}>
                  <RefreshCw size={12} /> {t("devices.console.retry")}
                </Button>
              )
            }
          >
            <div className="pl-min-w-0 pl-break-words">
              <div style={{ fontWeight: 600, marginBottom: 2 }}>
                {t("devices.console.streamErrorTitle")}
              </div>
              <div className="muted" style={{ lineHeight: 1.45 }}>
                {streamError}
              </div>
            </div>
          </FormErrorBanner>
        )}

        {/* 触控与物理键控制条 */}
        <div className="pl-console-bar">
          <div className="pl-console-group">
            <Button
              variant="ghost"
              size="sm"
              className="pl-console-seg-btn"
              title={t("devices.console.backTitle")}
              onClick={() => playerRef.current?.pressBack()}
            >
              <Undo2 size={13} />
              <span>{t("devices.console.back")}</span>
            </Button>
            {platform === "android" && (
              <Button
                variant="ghost"
                size="sm"
                className="pl-console-seg-btn"
                title={t("devices.console.homeTitle")}
                onClick={() => playerRef.current?.pressHome()}
              >
                <Home size={13} />
                <span>{t("devices.console.home")}</span>
              </Button>
            )}
            {platform === "android" && HAS_WEBCODECS && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-console-seg-btn"
                  title={t("devices.console.recentTitle")}
                  aria-label={t("devices.console.recentTitle")}
                  onClick={() => playerRef.current?.pressAppSwitch()}
                >
                  <Layers size={13} />
                  <span>{t("devices.console.recent")}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-console-seg-btn"
                  title={t("devices.console.rotateTitle")}
                  aria-label={t("devices.console.rotateTitle")}
                  onClick={() => playerRef.current?.rotateDevice()}
                >
                  <RotateCw size={13} />
                  <span>{t("devices.console.rotate")}</span>
                </Button>
              </>
            )}
            {platform === "android" && (
              <Button
                variant="ghost"
                size="sm"
                className="pl-console-seg-btn"
                title={
                  isAndroidScreenOff
                    ? t("devices.console.screenOnTitle")
                    : t("devices.console.screenOffTitle")
                }
                onClick={() => void playerRef.current?.togglePhysicalScreen(isAndroidScreenOff)}
              >
                {isAndroidScreenOff ? <Sun size={13} /> : <Moon size={13} />}
                <span>
                  {isAndroidScreenOff
                    ? t("devices.console.screenOn")
                    : t("devices.console.screenOff")}
                </span>
              </Button>
            )}
            {platform === "ios" && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-console-seg-btn"
                  disabled={powerPending}
                  onClick={() => void handleToggleIosPower()}
                >
                  {isIosLocked ? <Unlock size={13} /> : <Lock size={13} />}
                  <span>
                    {isIosLocked ? t("devices.console.iosUnlock") : t("devices.console.iosLock")}
                  </span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-console-seg-btn"
                  onClick={() =>
                    setIosStreamMode((prev) => (prev === "poll" ? "realtime" : "poll"))
                  }
                >
                  <span>
                    {iosStreamMode === "poll"
                      ? t("devices.console.iosModePoll")
                      : t("devices.console.iosModeRealtime")}
                  </span>
                </Button>
              </>
            )}
          </div>

          <div className="pl-console-meta">
            {platform === "android" ? (
              <div className="pl-console-popover-wrap" ref={qualityMenuRef}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-console-quality-trigger mono tabular"
                  data-custom={activeQualityPreset !== "inherit" ? "true" : undefined}
                  disabled={qualitySaving}
                  aria-haspopup="menu"
                  aria-expanded={qualityMenuOpen}
                  title={t("devices.console.qualityBtnTitle")}
                  onClick={() => setQualityMenuOpen((v) => !v)}
                >
                  <span>
                    {screenSize.width}×{screenSize.height}
                  </span>
                  {fps > 0 && (
                    <>
                      <span className="pl-console-dot" aria-hidden="true" />
                      <span>{fps} FPS</span>
                    </>
                  )}
                  <ChevronDown size={11} className="pl-console-quality-caret" aria-hidden="true" />
                </Button>
                <Popover
                  open={qualityMenuOpen}
                  onClose={() => setQualityMenuOpen(false)}
                  containerRef={qualityMenuRef}
                  placement="top"
                  align="start"
                  mobileSheetTitle={t("devices.console.qualityMenuTitle")}
                  className="pl-console-quality-menu"
                >
                  <PopoverMenuLabel className="pl-popover-label--desktop-only">
                    {t("devices.console.qualityMenuTitle")}
                  </PopoverMenuLabel>
                  {(
                    [
                      {
                        key: "inherit",
                        label: t("devices.console.qualityInherit"),
                        tag: t("devices.console.qualityGlobalTag"),
                      },
                      { key: "smooth", label: t("settings.casting.qualitySmooth") },
                      { key: "balanced", label: t("settings.casting.qualityBalanced") },
                      { key: "sharp", label: t("settings.casting.qualitySharp") },
                      { key: "ultra", label: t("settings.casting.qualityUltra") },
                      { key: "tablet", label: t("settings.casting.qualityTablet") },
                      { key: "uhd", label: t("settings.casting.qualityUhd") },
                    ] as const
                  ).map((opt) => {
                    const selected = activeQualityPreset === opt.key;
                    return (
                      <PopoverMenuItem
                        key={opt.key}
                        role="menuitemradio"
                        active={selected}
                        badge={"tag" in opt ? opt.tag : undefined}
                        onClick={() => void handleApplyDeviceQuality(opt.key)}
                      >
                        <span className="pl-console-quality-check" aria-hidden="true">
                          {selected ? <Check size={13} /> : null}
                        </span>
                        <span>{opt.label}</span>
                      </PopoverMenuItem>
                    );
                  })}
                  {(!virtualDisplayHidden || activeDisplayMode !== "") && (
                    <>
                      <PopoverMenuDivider />
                      <PopoverMenuLabel>{t("devices.console.displayMenuTitle")}</PopoverMenuLabel>
                      {(
                        [
                          { key: "", label: t("devices.console.displayMain") },
                          {
                            key: "1080x1920/320",
                            label: t("devices.console.displayVirtualPortrait"),
                          },
                          {
                            key: "1920x1080/240",
                            label: t("devices.console.displayVirtualLandscape"),
                          },
                        ] as const
                      )
                        .filter(
                          (opt) =>
                            !virtualDisplayHidden ||
                            opt.key === "" ||
                            opt.key === activeDisplayMode,
                        )
                        .map((opt) => {
                          const selected = activeDisplayMode === opt.key;
                          return (
                            <PopoverMenuItem
                              key={opt.key || "main"}
                              role="menuitemradio"
                              active={selected}
                              onClick={() => void handleApplyDisplayMode(opt.key)}
                            >
                              <span className="pl-console-quality-check" aria-hidden="true">
                                {selected ? <Check size={13} /> : null}
                              </span>
                              <span>{opt.label}</span>
                            </PopoverMenuItem>
                          );
                        })}
                    </>
                  )}
                  {onOpenSettings && (
                    <>
                      <PopoverMenuDivider />
                      <PopoverMenuItem
                        onClick={() => {
                          setQualityMenuOpen(false);
                          onOpenSettings();
                        }}
                      >
                        <Settings2 size={13} />
                        <span>{t("devices.console.qualityOpenGlobal")}</span>
                      </PopoverMenuItem>
                    </>
                  )}
                </Popover>
              </div>
            ) : (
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
            )}
            <div className="pl-console-meta-actions">
              {platform === "android" && audioAvailable && (
                <Button
                  variant={audioEnabled ? "accent-soft" : "ghost"}
                  size="sm"
                  iconOnly
                  aria-pressed={audioEnabled}
                  title={
                    audioEnabled
                      ? t("devices.console.audioMuteTitle")
                      : t("devices.console.audioUnmuteTitle")
                  }
                  aria-label={
                    audioEnabled
                      ? t("devices.console.audioMuteTitle")
                      : t("devices.console.audioUnmuteTitle")
                  }
                  onClick={handleToggleAudio}
                >
                  {audioEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="pl-console-mini-toggle"
                data-state={
                  !interactiveEnabled ? "locked" : hasActiveRun ? "active-run" : "interactive"
                }
                aria-pressed={interactiveEnabled}
                title={
                  interactiveEnabled
                    ? t("devices.console.touchOnTitle")
                    : t("devices.console.touchOffTitle")
                }
                onClick={() => {
                  userTouchedInteractiveRef.current = true;
                  setInteractiveEnabled((v) => !v);
                }}
              >
                <span className="pl-console-mini-dot" aria-hidden="true" />
                <span>
                  {interactiveEnabled
                    ? t("devices.console.touchOn")
                    : t("devices.console.touchOff")}
                </span>
              </Button>
              {variant === "dock" && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-console-dock-dev-btn"
                    title={t("devices.console.toolsTitle")}
                    aria-label={t("devices.console.toolsAria")}
                    onClick={() => openToolsWithMode("elements")}
                  >
                    <Crosshair size={13} />
                  </Button>

                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-console-dock-dev-btn"
                    title={t("devices.console.templateTitle")}
                    aria-label={t("devices.console.templateAria")}
                    onClick={() => openToolsWithMode("template")}
                  >
                    <Crop size={13} />
                  </Button>
                  {!paused && (
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      title={t("devices.console.fullscreenTitle")}
                      aria-label={t("devices.console.fullscreenTitle")}
                      onClick={() => void enterFullscreen()}
                    >
                      <Maximize2 size={13} />
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Android 实时 Logcat 抽屉（供脚本编辑器分屏调试等无独立日志栏的宿主调用） */}
        {logcatOpen && platform === "android" && !fullscreen && (
          <Drawer
            open
            title={t("devices.logcat.title")}
            elevated
            wide
            onClose={() => setLogcatOpen(false)}
          >
            <Suspense fallback={null}>
              <DeviceLogcatPanel deviceId={deviceId} embedded onNotify={onNotify} />
            </Suspense>
          </Drawer>
        )}

        {/* 前台页面探针 & DeepLink 启动抽屉 */}
        {probeOpen && !fullscreen && (
          <Suspense fallback={null}>
            <DeviceProbeDrawer
              open
              deviceId={deviceId}
              platform={platform}
              onClose={() => setProbeOpen(false)}
              onInsertCode={onInsertCode}
              onNotify={onNotify}
            />
          </Suspense>
        )}

        {/* 手操录制步骤查看 / 代码预览 / 保存抽屉 */}
        {recorderDrawerOpen && !fullscreen && (
          <Drawer
            open
            title={t("devices.recorder.panelAria")}
            elevated
            wide
            onClose={() => setRecorderDrawerOpen(false)}
          >
            <Suspense fallback={null}>
              <ScriptRecorderPanel
                deviceId={deviceId}
                platform={platform}
                recording={recording}
                smartLookup={smartLookup}
                steps={recordedSteps}
                inDrawer
                onToggleRecording={() => {
                  setRecording((v) => {
                    const next = !v;
                    lastRecordedTsRef.current = 0;
                    if (next) {
                      setInteractiveEnabled(true);
                      setXrayData(null);
                      setRecorderDrawerOpen(false);
                    }
                    return next;
                  });
                }}
                onToggleSmartLookup={() => setSmartLookup((v) => !v)}
                onRemoveStep={(id) => setRecordedSteps((prev) => prev.filter((s) => s.id !== id))}
                onClearSteps={() => {
                  setRecordedSteps([]);
                  lastRecordedTsRef.current = 0;
                }}
                onScriptSaved={(scriptId) => {
                  setRecording(false);
                  setRecorderDrawerOpen(false);
                  onScriptCreated?.(scriptId);
                }}
                onNotify={onNotify}
              />
            </Suspense>
          </Drawer>
        )}

        {/* 统一画面工作室弹窗：元素拾取 / 坐标滑动 / 模板切图与资产 */}
        {toolsOpen && (
          <Suspense fallback={null}>
            <ScreenToolsModal
              deviceId={deviceId}
              open
              initialMode={toolsInitialMode}
              defaultScriptId={defaultScriptId}
              onInsertCode={onInsertCode}
              onAssetsChanged={onAssetsChanged}
              onClose={() => setToolsOpen(false)}
              onNotify={onNotify}
            />
          </Suspense>
        )}
      </div>
    );
  },
);
