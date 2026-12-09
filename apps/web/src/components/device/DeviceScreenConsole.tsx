import type { AppConfig, DevicePlatform } from "@pilot/contracts";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Compass,
  Copy,
  Crop,
  Crosshair,
  Expand,
  ExternalLink,
  Hand,
  Home,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Sun,
  Terminal,
  Undo2,
  Unlock,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import {
  type DragEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../../lib/api/client.js";
import type {
  DeviceForegroundPayload,
  DeviceInspectPayload,
  DeviceTemplateMatchPayload,
  IosSwiptStatePayload,
  RecordedUserGesture,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, EmptyState } from "../ui/index.js";
import { DeviceLogcatPanel } from "./DeviceLogcatPanel.js";
import {
  DeviceScreenPlayer,
  type DeviceScreenPlayerHandle,
  HAS_WEBCODECS,
} from "./DeviceScreenPlayer.js";
import { ScreenToolsModal } from "./ScreenToolsModal.js";
import { type RecordedStep, ScriptRecorderPanel } from "./ScriptRecorderPanel.js";
import { type TemplateCropCapture, TemplatePickerPanel } from "./TemplatePickerPanel.js";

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
  /** 一控多群控同步目标设备 ID 列表（不包含当前主控机）。 */
  syncTargetIds?: string[];
  stageClassName?: string;
  maxHeight?: string | number;
  onStatusChange?: (status: string) => void;
  onScreenSummaryChange?: (summary: ScrcpyScreenSummary | null) => void;
  onIosPowerChange?: (state: IosSwiptStatePayload | null) => void;
  onOcrTest?: (deviceId: string) => void;
  onOpenSettings?: () => void;
  onUserGesture?: (gesture: RecordedUserGesture) => void;
  onScriptCreated?: (scriptId: string) => void;
  defaultScriptId?: string;
  onInsertCode?: (snippet: string, label?: string) => void;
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

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}:${String(rem).padStart(2, "0")}` : `${rem}s`;
}

/**
 * 共享的设备实时投屏与操控台组件。
 * 同时承载「设备工作台」与「实时运行监视舱」，确保两者具备一致的触控交互、
 * iOS/Android 单按钮锁屏状态切换、手操录制、人机协作接管、拖拽安装与前台探针能力。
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
      syncTargetIds = [],
      stageClassName,
      maxHeight,
      onStatusChange,
      onScreenSummaryChange,
      onIosPowerChange,
      onOpenSettings,
      onUserGesture,
      onScriptCreated,
      defaultScriptId,
      onInsertCode,
      onNotify,
    },
    ref,
  ) {
    const { activeInterventions, refreshStatus } = useAppStore();
    const playerRef = useRef<DeviceScreenPlayerHandle | null>(null);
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
    const [xrayData, setXrayData] = useState<DeviceInspectPayload | null>(null);
    const [xrayLoading, setXrayLoading] = useState(false);
    const [iosStreamMode, setIosStreamMode] = useState<"poll" | "realtime">(() =>
      iosCastMode === "realtime" ? "realtime" : "poll",
    );

    // 功能 2：手操录制状态
    const [recorderOpen, setRecorderOpen] = useState(false);
    const [recording, setRecording] = useState(false);
    const [smartLookup, setSmartLookup] = useState(true);
    const [recordedSteps, setRecordedSteps] = useState<RecordedStep[]>([]);

    // 功能 3：人机协作接管状态
    const [interventionBusy, setInterventionBusy] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    // 功能 6：拖拽传文件 / 安装 APK + 前台探针 & DeepLink
    const [draggingFile, setDraggingFile] = useState(false);
    const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
    const [probeOpen, setProbeOpen] = useState(false);
    const [probeLoading, setProbeLoading] = useState(false);
    const [foregroundInfo, setForegroundInfo] = useState<DeviceForegroundPayload | null>(null);
    const [deepLinkUrl, setDeepLinkUrl] = useState("");
    const [openingUrl, setOpeningUrl] = useState(false);
    const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
    const [cropCapture, setCropCapture] = useState<TemplateCropCapture | null>(null);
    const [templateMatchResult, setTemplateMatchResult] =
      useState<DeviceTemplateMatchPayload | null>(null);
    const [logcatOpen, setLogcatOpen] = useState(false);

    const onStatusChangeRef = useRef(onStatusChange);
    const onScreenSummaryChangeRef = useRef(onScreenSummaryChange);
    const onIosPowerChangeRef = useRef(onIosPowerChange);
    onStatusChangeRef.current = onStatusChange;
    onScreenSummaryChangeRef.current = onScreenSummaryChange;
    onIosPowerChangeRef.current = onIosPowerChange;

    const iosCastDisabled = platform === "ios" && iosCastMode === "off";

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
      setNowMs(Date.now());
      const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
      return () => window.clearInterval(timer);
    }, [deviceIntervention]);

    const handleResolveIntervention = useCallback(
      async (action: "continue" | "abort") => {
        if (!deviceIntervention || interventionBusy) return;
        setInterventionBusy(true);
        try {
          await api.resumeHumanIntervention(deviceIntervention.runId, action);
          onNotify?.(action === "continue" ? "已恢复脚本继续执行" : "已中止当前脚本任务", {
            tone: action === "continue" ? "success" : "info",
          });
          await refreshStatus();
        } catch (err) {
          onNotify?.("操作失败", {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        } finally {
          setInterventionBusy(false);
        }
      },
      [deviceIntervention, interventionBusy, onNotify, refreshStatus],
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
      setScreenSummary(null);
      setIosPower(null);
      setFps(0);
      setPaused(false);
      setStreamError(null);
      setXrayData(null);
      setForegroundInfo(null);
      setProbeOpen(false);
      setTemplatePickerOpen(false);
      setCropCapture(null);
      setTemplateMatchResult(null);
      setLogcatOpen(false);
      setRecording(false);
      setRecordedSteps([]);
      lastRecordedTsRef.current = 0;
      recordInspectCacheRef.current = null;
      if (recordInspectTimerRef.current !== null) {
        window.clearTimeout(recordInspectTimerRef.current);
        recordInspectTimerRef.current = null;
      }
      onScreenSummaryChangeRef.current?.(null);
      onIosPowerChangeRef.current?.(null);
      if (iosCastDisabled) {
        onStatusChangeRef.current?.("iOS 投屏已关闭");
      }
    }, [deviceId, iosCastDisabled]);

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
          includeVision: true,
        });
        setXrayData(res);
      } catch (err) {
        onNotify?.("实时透视采集失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setXrayLoading(false);
      }
    }, [deviceId, onNotify]);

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
        onInsertCode?.(info.snippet, info.label);
        onNotify?.(`已复制「${info.label}」代码`, {
          tone: "success",
          detail: info.snippet,
        });
      },
      [onInsertCode, onNotify],
    );

    // 统一处理用户在投屏画面的真实操作：驱动手操录制（功能 2）与一控多群控广播（功能 4）
    const activeSyncTargets = useMemo(
      () => syncTargetIds.filter((id) => id && id !== deviceId),
      [syncTargetIds, deviceId],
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

    // 开启录制 + 语义反查时，预先缓存当前画面控件树，确保点击时反查的是「点击前」的界面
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

    const matchNodeFromInspect = useCallback(
      (res: DeviceInspectPayload, tapNx: number, tapNy: number) => {
        const px = tapNx * res.width;
        const py = tapNy * res.height;
        let bestText: string | undefined;
        let bestSource: "ui" | "ocr" | undefined;
        let bestArea = Number.POSITIVE_INFINITY;
        for (const node of res.nodes) {
          const text = (node.text || node.contentDesc || "").trim();
          if (!text || text.length > 32) continue;
          const [l, t, r, b] = node.bounds;
          const pad = 16;
          if (px >= l - pad && px <= r + pad && py >= t - pad && py <= b + pad) {
            const area = Math.max(1, (r - l) * (b - t));
            if (area < bestArea) {
              bestArea = area;
              bestText = text;
              bestSource = node.source;
            }
          }
        }
        return { bestText, bestSource };
      },
      [],
    );

    const handleUserGesture = useCallback(
      (gesture: RecordedUserGesture) => {
        onUserGesture?.(gesture);

        // 功能 4：一控多归一化手势同步广播
        if (activeSyncTargets.length > 0) {
          const { ts: _ts, ...payloadGesture } = gesture;
          void api
            .broadcastDeviceGesture({
              targetDeviceIds: activeSyncTargets,
              gesture: payloadGesture,
            })
            .catch(() => {
              // 广播为尽力而为，不打断主控机操作
            });
        }

        // 功能 2：手操录制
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
            const { bestText, bestSource } = matchNodeFromInspect(cached, gesture.nx, gesture.ny);
            setRecordedSteps((prev) => [
              ...prev,
              {
                id: stepId,
                gesture,
                delayMs,
                resolving: false,
                matchedText: bestText,
                matchedSource: bestSource,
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
                  const { bestText, bestSource } = matchNodeFromInspect(res, tapNx, tapNy);
                  setRecordedSteps((prev) =>
                    prev.map((s) =>
                      s.id === stepId
                        ? {
                            ...s,
                            resolving: false,
                            matchedText: bestText,
                            matchedSource: bestSource,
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

          // 每次操作后等待界面动画稳定，再刷新预缓存以供下一次点击使用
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
        activeSyncTargets,
        deviceId,
        matchNodeFromInspect,
        onUserGesture,
        recording,
        refreshRecordInspectCache,
        smartLookup,
      ],
    );

    const handleToggleRecorder = useCallback(() => {
      if (!recorderOpen) {
        setRecorderOpen(true);
        setRecording(true);
        setInteractiveEnabled(true);
        setXrayData(null);
        lastRecordedTsRef.current = 0;
        onNotify?.("开始录制手操步骤", {
          tone: "info",
          detail: "直接在投屏画面上操作即可自动生成脚本骨架",
        });
      } else if (recording) {
        setRecording(false);
        onNotify?.("已停止录制", { tone: "info" });
      } else {
        setRecorderOpen(false);
      }
    }, [recorderOpen, recording, onNotify]);

    // 功能 6：前台页面探针与 DeepLink 启动
    const fetchForeground = useCallback(async () => {
      if (!deviceId) return;
      setProbeLoading(true);
      try {
        const info = await api.getDeviceForeground(deviceId);
        setForegroundInfo(info);
      } catch (err) {
        onNotify?.("获取前台页面失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setProbeLoading(false);
      }
    }, [deviceId, onNotify]);

    const handleToggleProbe = useCallback(() => {
      setProbeOpen((prev) => {
        const next = !prev;
        if (next) {
          void fetchForeground();
        }
        return next;
      });
    }, [fetchForeground]);

    const handleOpenDeepLink = useCallback(async () => {
      const target = deepLinkUrl.trim();
      if (!target || openingUrl) return;
      setOpeningUrl(true);
      try {
        await api.openDeviceUrl(deviceId, {
          url: target,
          packageName: foregroundInfo?.packageName || undefined,
        });
        onNotify?.("已发送 DeepLink / URL 打开指令", { tone: "success", detail: target });
      } catch (err) {
        onNotify?.("打开链接失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setOpeningUrl(false);
      }
    }, [deepLinkUrl, deviceId, foregroundInfo?.packageName, onNotify, openingUrl]);

    // 功能 6：拖拽直装 APK / 推送文件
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
            onNotify?.(res.action === "install_apk" ? "APK 安装成功" : "文件已推送到手机", {
              tone: "success",
              detail: res.message,
            });
          } catch (err) {
            onNotify?.(`处理「${file.name}」失败`, {
              tone: "danger",
              detail: err instanceof Error ? err.message : String(err),
            });
          } finally {
            setUploadingFileName(null);
          }
        }
      },
      [deviceId, onNotify, platform],
    );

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
      <div
        ref={consoleRef}
        className="pl-screen-console"
        data-fullscreen={fullscreen ? "true" : undefined}
        data-stretch={fullscreen && fsStretch ? "true" : undefined}
        data-dragging={draggingFile ? "true" : undefined}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
      >
        {/* 功能 3：人机协作接管顶部横幅 */}
        {deviceIntervention && (
          <div className="pl-human-banner" role="alert" aria-live="assertive">
            <div className="pl-human-banner-head">
              <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
                <Hand size={15} style={{ color: "#f59e0b", flexShrink: 0 }} />
                <strong>{deviceIntervention.title || "人工处理中"}</strong>
                <Badge tone="warn" dot pulse>
                  剩余 {formatCountdown(deviceIntervention.expiresAt - nowMs)}
                </Badge>
              </div>
              <span className="muted" style={{ fontSize: 11 }}>
                已自动解锁画面操控
              </span>
            </div>
            <div className="pl-human-banner-msg">{deviceIntervention.message}</div>
            <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
              <Button
                size="sm"
                variant="primary"
                disabled={interventionBusy}
                onClick={() => void handleResolveIntervention("continue")}
              >
                <CheckCircle2 size={13} /> 已完成，继续执行
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={interventionBusy}
                onClick={() => void handleResolveIntervention("abort")}
              >
                <XCircle size={13} /> 中止任务
              </Button>
            </div>
          </div>
        )}

        {/* 功能 4：一控多群控激活提示条 */}
        {activeSyncTargets.length > 0 && !fullscreen && (
          <div className="pl-sync-active-pill">
            <Radio size={12} />
            <span>
              群控同步中：当前画面手势将按比例同步至 <strong>{activeSyncTargets.length}</strong>{" "}
              台设备
            </span>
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
              interactive={interactiveEnabled && !xrayData && !templatePickerOpen}
              holdScrcpy={holdScrcpy}
              clipboardSync={clipboardSyncEnabled}
              iosStreamMode={iosStreamMode}
              iosAutoUnlock={iosAutoUnlock}
              stageClassName={stageClassName}
              maxHeight={fullscreen ? undefined : maxHeight}
              inspectOverlay={xrayData}
              cropMode={templatePickerOpen && !fullscreen}
              onCropCapture={(cap) => {
                setCropCapture(cap);
                setTemplateMatchResult(null);
              }}
              templateMatchOverlay={templateMatchResult}
              onInspectPick={handleXrayPick}
              onUserGesture={handleUserGesture}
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

          {/* 功能 6：拖拽直装 APK / 传文件浮层 */}
          {(draggingFile || uploadingFileName) && platform === "android" && (
            <div className="pl-drop-overlay" aria-live="polite">
              <Upload size={26} />
              <strong>
                {uploadingFileName
                  ? `正在处理 ${uploadingFileName}…`
                  : "松开即可直装 APK 或推送文件"}
              </strong>
              <span className="muted" style={{ fontSize: 12 }}>
                {uploadingFileName
                  ? "APK 将自动执行安装，其它文件将推送至 /sdcard/Download/"
                  : ".apk 自动安装 · 图片/压缩包等推送到手机下载目录"}
              </span>
            </div>
          )}
        </div>

        {!paused && !fullscreen && (xrayData || xrayLoading) && (
          <output className="pl-xray-hud" aria-live="polite">
            <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
              <ScanSearch size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
              {xrayLoading ? (
                <span>正在采集元素透视层…</span>
              ) : (
                <span
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  <strong>实时透视</strong>
                  <span className="muted" style={{ marginLeft: 6 }}>
                    {xrayData?.nodes.length ?? 0} 节点
                    {xrayData?.visionIcons?.length
                      ? ` · ${xrayData.visionIcons.length} 视觉图标`
                      : ""}
                    {" · 点击框体复制代码 · 拖拽生成 swipe"}
                  </span>
                </span>
              )}
            </div>
            <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
              <Button size="sm" disabled={xrayLoading} onClick={() => void refreshXray()}>
                <RefreshCw size={11} /> 刷新
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setXrayData(null)}>
                <X size={12} /> 关闭
              </Button>
            </div>
          </output>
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
              {!paused && (
                <>
                  <button
                    type="button"
                    className="pl-console-mini-icon"
                    data-active={recording || recorderOpen ? "true" : undefined}
                    title={recording ? "停止录制手操脚本" : "开始手操录制（自动生成脚本骨架）"}
                    aria-label={recording ? "停止录制" : "手操录制"}
                    onClick={handleToggleRecorder}
                  >
                    <CircleDot
                      size={13}
                      style={recording ? { color: "var(--status-danger, #ef4444)" } : undefined}
                    />
                  </button>
                  <button
                    type="button"
                    className="pl-console-mini-icon"
                    data-active={probeOpen ? "true" : undefined}
                    title="前台页面探针（查看包名/Activity 并快捷打开 DeepLink）"
                    aria-label="前台页面探针"
                    onClick={handleToggleProbe}
                  >
                    <Compass size={13} />
                  </button>
                  <button
                    type="button"
                    className="pl-console-mini-icon"
                    data-active={xrayData ? "true" : undefined}
                    disabled={xrayLoading}
                    title={
                      xrayData
                        ? "关闭实时元素透视层"
                        : "开启实时元素透视（叠加 UI/OCR/视觉框体，点击即复制定位代码）"
                    }
                    aria-label={xrayData ? "关闭实时透视" : "开启实时透视"}
                    onClick={handleToggleXray}
                  >
                    <ScanSearch size={13} />
                  </button>
                  <button
                    type="button"
                    className="pl-console-mini-icon"
                    data-active={templatePickerOpen ? "true" : undefined}
                    title="框选截图标找图 & 脚本图片资产管理"
                    aria-label="框选截图标找图"
                    onClick={() => {
                      setTemplatePickerOpen((v) => {
                        const next = !v;
                        if (next) setXrayData(null);
                        else setTemplateMatchResult(null);
                        return next;
                      });
                    }}
                  >
                    <Crop size={13} />
                  </button>
                  {platform === "android" && (
                    <button
                      type="button"
                      className="pl-console-mini-icon"
                      data-active={logcatOpen ? "true" : undefined}
                      title="Android 实时 Logcat 过滤面板"
                      aria-label="实时 Logcat"
                      onClick={() => setLogcatOpen((v) => !v)}
                    >
                      <Terminal size={13} />
                    </button>
                  )}
                </>
              )}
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

        {/* 可视化框选截图标找图 & 脚本图片资产面板 */}
        {templatePickerOpen && !fullscreen && (
          <TemplatePickerPanel
            deviceId={deviceId}
            defaultScriptId={defaultScriptId}
            cropCapture={cropCapture}
            matchResult={templateMatchResult}
            onMatchResult={setTemplateMatchResult}
            onClearCrop={() => {
              setCropCapture(null);
              setTemplateMatchResult(null);
            }}
            onClose={() => {
              setTemplatePickerOpen(false);
              setTemplateMatchResult(null);
            }}
            onInsertCode={onInsertCode}
            onNotify={onNotify}
          />
        )}

        {/* Android 实时 Logcat 过滤面板 */}
        {logcatOpen && platform === "android" && !fullscreen && (
          <DeviceLogcatPanel
            deviceId={deviceId}
            onClose={() => setLogcatOpen(false)}
            onNotify={onNotify}
          />
        )}

        {/* 功能 6：前台页面探针 & DeepLink 启动面板 */}
        {probeOpen && !fullscreen && (
          <div className="pl-probe-panel" aria-label="前台页面探针">
            <div className="pl-between" style={{ gap: 6 }}>
              <div className="pl-row" style={{ gap: 6 }}>
                <Compass size={13} style={{ color: "var(--accent-primary)" }} />
                <strong style={{ fontSize: 12.5 }}>前台页面探针 &amp; DeepLink</strong>
              </div>
              <div className="pl-row" style={{ gap: 4 }}>
                <Button size="sm" disabled={probeLoading} onClick={() => void fetchForeground()}>
                  <RefreshCw size={11} /> 刷新
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setProbeOpen(false)}>
                  <X size={12} />
                </Button>
              </div>
            </div>

            {probeLoading && !foregroundInfo ? (
              <div className="muted" style={{ fontSize: 12 }}>
                正在读取当前前台应用信息…
              </div>
            ) : foregroundInfo ? (
              <div className="pl-probe-fields">
                <div className="pl-probe-row">
                  <span className="muted" style={{ fontSize: 11.5, width: 64, flexShrink: 0 }}>
                    包名
                  </span>
                  <code className="mono pl-probe-val">{foregroundInfo.packageName || "未知"}</code>
                  {foregroundInfo.packageName && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="复制包名"
                      onClick={() => {
                        void navigator.clipboard?.writeText(foregroundInfo.packageName);
                        onNotify?.("已复制前台包名", {
                          tone: "success",
                          detail: foregroundInfo.packageName,
                        });
                      }}
                    >
                      <Copy size={11} />
                    </Button>
                  )}
                </div>
                {foregroundInfo.activity && (
                  <div className="pl-probe-row">
                    <span className="muted" style={{ fontSize: 11.5, width: 64, flexShrink: 0 }}>
                      Activity
                    </span>
                    <code className="mono pl-probe-val">{foregroundInfo.activity}</code>
                    <Button
                      size="sm"
                      variant="ghost"
                      title="复制 Component"
                      onClick={() => {
                        const text = foregroundInfo.component || foregroundInfo.activity;
                        void navigator.clipboard?.writeText(text);
                        onNotify?.("已复制 Activity", { tone: "success", detail: text });
                      }}
                    >
                      <Copy size={11} />
                    </Button>
                  </div>
                )}
                {foregroundInfo.packageName && (
                  <div className="pl-row" style={{ gap: 6, marginTop: 2 }}>
                    <Button
                      size="sm"
                      onClick={() => {
                        const code = `await ctx.device.app.start(${JSON.stringify(foregroundInfo.packageName)});`;
                        void navigator.clipboard?.writeText(code);
                        onNotify?.("已复制启动应用代码", { tone: "success", detail: code });
                      }}
                    >
                      <Copy size={11} /> 复制 startApp 代码
                    </Button>
                  </div>
                )}
              </div>
            ) : null}

            <div className="pl-row" style={{ gap: 6 }}>
              <input
                className="pl-input mono"
                style={{ flex: 1, height: 28, fontSize: 12 }}
                value={deepLinkUrl}
                onChange={(e) => setDeepLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleOpenDeepLink();
                }}
                placeholder="输入 DeepLink 或 URL（如 taobao://... 或 https://...）"
                aria-label="DeepLink 或 URL"
              />
              <Button
                size="sm"
                variant="primary"
                disabled={openingUrl || !deepLinkUrl.trim()}
                onClick={() => void handleOpenDeepLink()}
              >
                <ExternalLink size={12} /> 打开
              </Button>
            </div>
          </div>
        )}

        {/* 功能 2：手操录制面板 */}
        {(recorderOpen || recordedSteps.length > 0) && !fullscreen && (
          <ScriptRecorderPanel
            deviceId={deviceId}
            platform={platform}
            recording={recording}
            smartLookup={smartLookup}
            steps={recordedSteps}
            onToggleRecording={() => {
              setRecording((v) => {
                const next = !v;
                lastRecordedTsRef.current = 0;
                if (next) {
                  setInteractiveEnabled(true);
                  setXrayData(null);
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
            onClose={() => {
              setRecording(false);
              setRecorderOpen(false);
              setRecordedSteps([]);
            }}
            onScriptSaved={(scriptId) => {
              setRecording(false);
              onScriptCreated?.(scriptId);
            }}
            onNotify={onNotify}
          />
        )}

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
