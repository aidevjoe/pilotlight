import type { AppConfig } from "@pilot/contracts";
import {
  Activity,
  ChevronDown,
  LayoutGrid,
  Monitor,
  Play,
  Plus,
  Scan,
  Smartphone,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DeviceScreenConsoleHandle } from "../components/device/DeviceScreenConsole.js";
import {
  buildDefaultScriptParams,
  hasMissingRequiredParams,
  hasScriptParams,
  resolveScriptParams,
} from "../components/scripts/ScriptParamsForm.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedControl,
  Tabs,
} from "../components/ui/index.js";
import { api, type ScriptListItem } from "../lib/api/client.js";
import type { FleetDeviceItem, ScannedDeviceItem } from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatActiveRunLabel, formatPlatform } from "../lib/labels.js";
import {
  cancelQueueButtonLabel,
  findScopeQueuedRuns,
  findScopeRuns,
  type RunScope,
  runButtonLabel,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";
import type { DeviceFormTarget } from "./devices/DeviceFormModal.js";
import { DeviceListItems, DeviceListRail } from "./devices/DeviceListRail.js";
import { DeviceLogsColumn, type DeviceLogsTab } from "./devices/DeviceLogsColumn.js";
import { DeviceStageColumn } from "./devices/DeviceStageColumn.js";
import type {
  ParamRunTarget,
  QuickRunEntry,
  QuickRunGroup,
  QuickRunState,
} from "./devices/types.js";

const LazyDeviceWallView = lazy(() =>
  import("../components/device/DeviceWallView.js").then((m) => ({ default: m.DeviceWallView })),
);
const LazyDeviceScanModal = lazy(() =>
  import("./devices/DeviceScanModal.js").then((m) => ({ default: m.DeviceScanModal })),
);
const LazyDeviceFormModal = lazy(() =>
  import("./devices/DeviceFormModal.js").then((m) => ({ default: m.DeviceFormModal })),
);
const LazyDeviceParamRunModal = lazy(() =>
  import("./devices/DeviceParamRunModal.js").then((m) => ({ default: m.DeviceParamRunModal })),
);

const STAGE_LAYOUT_STORAGE_KEY = "pilot.devices.stageLayout";
const RAIL_COLLAPSED_STORAGE_KEY = "pilot.devices.railCollapsed";
const WORKBENCH_WIDTHS_STORAGE_KEY = "pilot.devices.colWidths";
const STAGE_LOGS_ORDER_STORAGE_KEY = "pilot.devices.stageLogsOrder";

type StageLayoutPref = "auto" | "wide" | "split";
type StageLogsOrder = "stage-first" | "logs-first";
type MobileWorkbenchTab = "stage" | "quickrun" | "logs";
type WorkbenchColWidths = { rail: number; middle: number; wideTopPct: number };
type ResizeAxis = "rail" | "middle" | "wideTop";

const DEFAULT_COL_WIDTHS: WorkbenchColWidths = { rail: 305, middle: 430, wideTopPct: 68 };

function loadStageLayoutPref(): StageLayoutPref {
  try {
    const raw = window.localStorage.getItem(STAGE_LAYOUT_STORAGE_KEY);
    if (raw === "wide" || raw === "split" || raw === "auto") return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

function loadRailCollapsed(): boolean {
  try {
    return window.localStorage.getItem(RAIL_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function loadWorkbenchColWidths(): WorkbenchColWidths {
  try {
    const raw = window.localStorage.getItem(WORKBENCH_WIDTHS_STORAGE_KEY);
    if (!raw) return DEFAULT_COL_WIDTHS;
    const parsed = JSON.parse(raw) as Partial<WorkbenchColWidths>;
    return {
      rail: typeof parsed.rail === "number" ? Math.min(480, Math.max(240, parsed.rail)) : 305,
      middle: typeof parsed.middle === "number" ? Math.min(900, Math.max(300, parsed.middle)) : 430,
      wideTopPct:
        typeof parsed.wideTopPct === "number" ? Math.min(80, Math.max(35, parsed.wideTopPct)) : 68,
    };
  } catch {
    return DEFAULT_COL_WIDTHS;
  }
}

function loadStageLogsOrder(): StageLogsOrder {
  try {
    const raw = window.localStorage.getItem(STAGE_LOGS_ORDER_STORAGE_KEY);
    if (raw === "logs-first" || raw === "stage-first") return raw;
  } catch {
    // ignore storage errors
  }
  return "stage-first";
}

export function DevicesPage() {
  const { t } = useI18n();
  const {
    devices,
    devicesLoading,
    refreshDevices,
    activeDeviceId,
    setActiveDeviceId,
    syncTargetIds,
    toggleSyncTarget,
    status,
    statusError,
    updateInfo,
    monitorOpen,
    pushToast,
    refreshStatus,
    navigate,
    subTab,
    activeRuns,
    queuedRuns,
    activeInterventions,
    isRunPending,
    markRunsPending,
    clearRunsPending,
    stopScopeRuns,
  } = useAppStore();

  const viewMode: "workbench" | "wall" = subTab === "wall" ? "wall" : "workbench";
  const setViewMode = useCallback(
    (next: "workbench" | "wall") => {
      navigate("devices", next === "wall" ? "wall" : null);
    },
    [navigate],
  );
  const [scanned, setScanned] = useState<ScannedDeviceItem[]>([]);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [scanning, setScanning] = useState(false);
  const scanningRef = useRef(false);

  const [selectedId, setSelectedId] = useState<string>("");
  const [streamPaused, setStreamPaused] = useState(false);
  const [logsTab, setLogsTab] = useState<DeviceLogsTab>("run");
  const [mobileTab, setMobileTab] = useState<MobileWorkbenchTab>("stage");
  const [mobileDeviceDrawerOpen, setMobileDeviceDrawerOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1023px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 1023px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  const stageHiddenOnMobile = isMobileViewport && mobileTab !== "stage";
  const [stageScreenSize, setStageScreenSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [stageLayoutPref, setStageLayoutPref] = useState<StageLayoutPref>(loadStageLayoutPref);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(loadRailCollapsed);
  const [colWidths, setColWidths] = useState<WorkbenchColWidths>(loadWorkbenchColWidths);
  const [stageLogsOrder, setStageLogsOrder] = useState<StageLogsOrder>(loadStageLogsOrder);
  const [resizingAxis, setResizingAxis] = useState<ResizeAxis | null>(null);
  const [draggingCol, setDraggingCol] = useState<"stage" | "logs" | null>(null);
  const [dropTargetCol, setDropTargetCol] = useState<"stage" | "logs" | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);
  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const stageColRef = useRef<HTMLElement | null>(null);
  const logsColRef = useRef<HTMLElement | null>(null);
  const longPressRef = useRef<{
    col: "stage" | "logs";
    pointerId: number;
    startX: number;
    startY: number;
    timerId: number | null;
    active: boolean;
  } | null>(null);
  const resizeDragRef = useRef<{
    axis: ResizeAxis;
    pointerId: number;
    startPos: number;
    startVal: number;
    containerSize: number;
    railWidthAtStart: number;
  } | null>(null);
  const screenConsoleRef = useRef<DeviceScreenConsoleHandle | null>(null);

  const [formTarget, setFormTarget] = useState<DeviceFormTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FleetDeviceItem | null>(null);
  const [paramRunModal, setParamRunModal] = useState<ParamRunTarget | null>(null);
  const [paramRunValues, setParamRunValues] = useState<Record<string, unknown>>({});
  const [paramRunning, setParamRunning] = useState(false);
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);

  const loadAux = useCallback(async () => {
    const [cfg, scRes] = await Promise.all([
      api.getConfig().catch(() => null),
      api.listScripts().catch(() => ({ items: [] as ScriptListItem[] })),
    ]);
    if (cfg) {
      setAppConfig(cfg);
    }
    setScripts(scRes.items);
  }, []);

  useEffect(() => {
    void refreshDevices();
    void loadAux();
  }, [refreshDevices, loadAux]);

  useEffect(() => {
    if (subTab && devices.some((d) => d.deviceId === subTab)) {
      setSelectedId(subTab);
      return;
    }
    setSelectedId((prev) => {
      if (prev && devices.some((d) => d.deviceId === prev)) return prev;
      if (activeDeviceId && devices.some((d) => d.deviceId === activeDeviceId)) {
        return activeDeviceId;
      }
      return devices[0]?.deviceId ?? "";
    });
  }, [subTab, devices, activeDeviceId]);

  useEffect(() => {
    if (selectedId && selectedId !== activeDeviceId) {
      setActiveDeviceId(selectedId);
    }
  }, [selectedId, activeDeviceId, setActiveDeviceId]);

  const selectedDev = useMemo(
    () => devices.find((d) => d.deviceId === selectedId) ?? null,
    [devices, selectedId],
  );

  useEffect(() => {
    if (selectedDev?.platform !== "android" && logsTab === "logcat") {
      setLogsTab("run");
    }
  }, [selectedDev?.platform, logsTab]);

  const selectedDeviceId = selectedDev?.deviceId ?? "";
  useEffect(() => {
    if (!selectedDeviceId) {
      setStageScreenSize(null);
      return;
    }
    setStageScreenSize(null);
  }, [selectedDeviceId]);

  const isStageLandscape = Boolean(
    stageScreenSize && stageScreenSize.width > stageScreenSize.height,
  );
  const isWideStageLayout =
    stageLayoutPref === "wide" || (stageLayoutPref === "auto" && isStageLandscape);

  const handleToggleWideLayout = useCallback(() => {
    const next: StageLayoutPref = isWideStageLayout
      ? isStageLandscape
        ? "split"
        : "auto"
      : isStageLandscape
        ? "auto"
        : "wide";
    setStageLayoutPref(next);
    try {
      window.localStorage.setItem(STAGE_LAYOUT_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, [isStageLandscape, isWideStageLayout]);

  const handleToggleRailCollapsed = useCallback(() => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RAIL_COLLAPSED_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const persistColWidths = useCallback((next: WorkbenchColWidths) => {
    try {
      window.localStorage.setItem(WORKBENCH_WIDTHS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const clampAxisValue = useCallback(
    (axis: ResizeAxis, rawVal: number, containerSize: number, railWidthAtStart: number) => {
      if (axis === "rail") {
        const maxRail = Math.min(480, Math.max(260, containerSize - 520));
        return Math.round(Math.min(maxRail, Math.max(240, rawVal)));
      }
      if (axis === "middle") {
        const usedByRail = railCollapsed ? 12 : railWidthAtStart + 24;
        const maxMid = Math.max(340, containerSize - usedByRail - 280);
        return Math.round(Math.min(maxMid, Math.max(300, rawVal)));
      }
      return Math.round(Math.min(80, Math.max(35, rawVal)) * 10) / 10;
    },
    [railCollapsed],
  );

  const handleResizerPointerDown = useCallback(
    (axis: ResizeAxis, e: ReactPointerEvent<HTMLHRElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      const containerEl = workbenchRef.current;
      const containerSize =
        axis === "wideTop"
          ? (containerEl?.clientHeight ?? 700)
          : (containerEl?.clientWidth ?? 1200);
      const startPos = axis === "wideTop" ? e.clientY : e.clientX;
      const startVal =
        axis === "rail"
          ? colWidths.rail
          : axis === "middle"
            ? colWidths.middle
            : colWidths.wideTopPct;
      resizeDragRef.current = {
        axis,
        pointerId: e.pointerId,
        startPos,
        startVal,
        containerSize,
        railWidthAtStart: colWidths.rail,
      };
      setResizingAxis(axis);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture failure
      }
    },
    [colWidths],
  );

  const handleResizerPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLHRElement>) => {
      const drag = resizeDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const curPos = drag.axis === "wideTop" ? e.clientY : e.clientX;
      const delta = curPos - drag.startPos;
      const nextRaw =
        drag.axis === "wideTop"
          ? drag.startVal + (delta / Math.max(240, drag.containerSize)) * 100
          : drag.startVal + delta;
      const clamped = clampAxisValue(drag.axis, nextRaw, drag.containerSize, drag.railWidthAtStart);
      setColWidths((prev) => {
        if (drag.axis === "rail") return { ...prev, rail: clamped };
        if (drag.axis === "middle") return { ...prev, middle: clamped };
        return { ...prev, wideTopPct: clamped };
      });
    },
    [clampAxisValue],
  );

  const handleResizerPointerEnd = useCallback(
    (e: ReactPointerEvent<HTMLHRElement>) => {
      const drag = resizeDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      resizeDragRef.current = null;
      setResizingAxis(null);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      setColWidths((prev) => {
        persistColWidths(prev);
        return prev;
      });
    },
    [persistColWidths],
  );

  const handleResizerReset = useCallback(
    (axis: ResizeAxis) => {
      setColWidths((prev) => {
        const next = {
          ...prev,
          ...(axis === "rail"
            ? { rail: DEFAULT_COL_WIDTHS.rail }
            : axis === "middle"
              ? { middle: DEFAULT_COL_WIDTHS.middle }
              : { wideTopPct: DEFAULT_COL_WIDTHS.wideTopPct }),
        };
        persistColWidths(next);
        return next;
      });
    },
    [persistColWidths],
  );

  const handleResizerKeyDown = useCallback(
    (axis: ResizeAxis, e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Home" || e.key === "Enter") {
        e.preventDefault();
        handleResizerReset(axis);
        return;
      }
      const step = axis === "wideTop" ? 2 : 16;
      let dir = 0;
      if (axis === "wideTop") {
        if (e.key === "ArrowUp") dir = -1;
        if (e.key === "ArrowDown") dir = 1;
      } else {
        if (e.key === "ArrowLeft") dir = -1;
        if (e.key === "ArrowRight") dir = 1;
      }
      if (dir === 0) return;
      e.preventDefault();
      const containerEl = workbenchRef.current;
      const containerSize =
        axis === "wideTop"
          ? (containerEl?.clientHeight ?? 700)
          : (containerEl?.clientWidth ?? 1200);
      setColWidths((prev) => {
        const cur = axis === "rail" ? prev.rail : axis === "middle" ? prev.middle : prev.wideTopPct;
        const clamped = clampAxisValue(axis, cur + dir * step, containerSize, prev.rail);
        const next =
          axis === "rail"
            ? { ...prev, rail: clamped }
            : axis === "middle"
              ? { ...prev, middle: clamped }
              : { ...prev, wideTopPct: clamped };
        persistColWidths(next);
        return next;
      });
    },
    [clampAxisValue, handleResizerReset, persistColWidths],
  );

  const toggleStageLogsOrder = useCallback(() => {
    setStageLogsOrder((prev) => {
      const next: StageLogsOrder = prev === "stage-first" ? "logs-first" : "stage-first";
      try {
        window.localStorage.setItem(STAGE_LOGS_ORDER_STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleCardPointerDown = useCallback(
    (col: "stage" | "logs", e: ReactPointerEvent<HTMLElement>) => {
      if (window.innerWidth < 1024) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "button, a, input, textarea, select, [role='button'], [role='menuitem'], [role='tab'], .pl-screen-canvas, .pl-screen-img, .pl-log-box, .pl-logcat-stream",
        )
      ) {
        return;
      }
      if (longPressRef.current?.timerId !== null && longPressRef.current?.timerId !== undefined) {
        window.clearTimeout(longPressRef.current.timerId);
      }
      const pointerId = e.pointerId;
      const timerId = window.setTimeout(() => {
        const cur = longPressRef.current;
        if (!cur || cur.pointerId !== pointerId) return;
        cur.active = true;
        cur.timerId = null;
        window.getSelection()?.removeAllRanges();
        setDraggingCol(col);
        setDragOffset({ x: 0, y: 0 });
        setDropTargetCol(null);
      }, 360);
      longPressRef.current = {
        col,
        pointerId,
        startX: e.clientX,
        startY: e.clientY,
        timerId,
        active: false,
      };
    },
    [],
  );

  useEffect(() => {
    const isPointOverColumn = (col: "stage" | "logs", x: number, y: number) => {
      const el = col === "stage" ? stageColRef.current : logsColRef.current;
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };

    const onPointerMove = (e: PointerEvent) => {
      const lp = longPressRef.current;
      if (!lp || lp.pointerId !== e.pointerId) return;
      if (!lp.active) {
        if (Math.hypot(e.clientX - lp.startX, e.clientY - lp.startY) > 6) {
          if (lp.timerId !== null) window.clearTimeout(lp.timerId);
          longPressRef.current = null;
        }
        return;
      }
      e.preventDefault();
      setDragOffset({ x: e.clientX - lp.startX, y: e.clientY - lp.startY });
      const otherCol: "stage" | "logs" = lp.col === "stage" ? "logs" : "stage";
      setDropTargetCol(isPointOverColumn(otherCol, e.clientX, e.clientY) ? otherCol : null);
    };

    const onPointerEnd = (e: PointerEvent) => {
      const lp = longPressRef.current;
      if (!lp || lp.pointerId !== e.pointerId) return;
      if (lp.timerId !== null) window.clearTimeout(lp.timerId);
      if (lp.active && e.type === "pointerup") {
        const otherCol: "stage" | "logs" = lp.col === "stage" ? "logs" : "stage";
        if (isPointOverColumn(otherCol, e.clientX, e.clientY)) {
          toggleStageLogsOrder();
        }
      }
      longPressRef.current = null;
      setDraggingCol(null);
      setDropTargetCol(null);
      setDragOffset(null);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    return () => {
      if (longPressRef.current?.timerId !== null && longPressRef.current?.timerId !== undefined) {
        window.clearTimeout(longPressRef.current.timerId);
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
    };
  }, [toggleStageLogsOrder]);

  const deviceActiveRun = useMemo(() => {
    if (!selectedDev) return null;
    return (
      status?.activeRuns.find(
        (r) => r.targetKind === "device" && r.targetId === selectedDev.deviceId,
      ) ?? null
    );
  }, [selectedDev, status?.activeRuns]);

  const selectDevice = useCallback(
    (dev: FleetDeviceItem) => {
      setSelectedId(dev.deviceId);
      setActiveDeviceId(dev.deviceId);
      navigate("devices", dev.deviceId);
    },
    [navigate, setActiveDeviceId],
  );

  const handleScan = useCallback(async () => {
    setScanModalOpen(true);
    if (scanningRef.current) return;
    scanningRef.current = true;
    setScanning(true);
    try {
      const res = await api.scanDevices();
      setScanned(res.items);
    } catch (err) {
      pushToast(t("devices.scan.failedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
  }, [pushToast, t]);

  const openCreate = useCallback((preset?: ScannedDeviceItem) => {
    setScanModalOpen(false);
    setFormTarget({ mode: "create", preset });
  }, []);

  const openEdit = useCallback((dev: FleetDeviceItem) => {
    setFormTarget({ mode: "edit", device: dev });
  }, []);

  // 为当前选中设备筛选可快捷运行的脚本列表，并按所属脚本套件分组展示
  const quickRunGroups = useMemo<QuickRunGroup[]>(() => {
    if (!selectedDev) return [];
    const groups: QuickRunGroup[] = [];
    for (const sc of scripts) {
      if (!sc.enabled) continue;
      if (sc.entries && sc.entries.length > 0) {
        const groupItems: QuickRunEntry[] = [];
        for (const entry of sc.entries) {
          if (!entry.enabled) continue;
          const plats = entry.platforms ?? sc.platforms;
          if (plats && plats.length > 0 && !plats.includes(selectedDev.platform)) continue;
          groupItems.push({
            key: `${sc.scriptId}:${entry.id}`,
            scriptId: sc.scriptId,
            entryId: entry.id,
            title: entry.name,
            name: `${sc.name} · ${entry.name}`,
            schema: entry.params ?? sc.params,
            savedParams: entry.savedParams,
          });
        }
        if (groupItems.length > 0) {
          groups.push({
            key: sc.scriptId,
            groupTitle: sc.name,
            appName: sc.targetApp?.name,
            items: groupItems,
          });
        }
      } else {
        if (
          sc.platforms &&
          sc.platforms.length > 0 &&
          !sc.platforms.includes(selectedDev.platform)
        ) {
          continue;
        }
        groups.push({
          key: sc.scriptId,
          appName: sc.targetApp?.name,
          items: [
            {
              key: sc.scriptId,
              scriptId: sc.scriptId,
              title: sc.name,
              subtitle: sc.targetApp?.name,
              name: sc.name,
              schema: sc.params,
              savedParams: sc.savedParams,
            },
          ],
        });
      }
    }
    return groups;
  }, [scripts, selectedDev]);

  const quickRunState = useCallback(
    (item: Pick<QuickRunEntry, "scriptId" | "entryId">, baseLabel?: string): QuickRunState => {
      const resolvedBase = baseLabel ?? t("devices.quickRun.runBtn");
      if (!selectedDev) {
        return {
          busy: false,
          label: resolvedBase,
          runIds: [],
          runningCount: 0,
          queuedRunIds: [],
          queuedCount: 0,
          queuePosition: undefined,
          stopLabel: resolvedBase,
          cancelQueueLabel: t("devices.quickRun.cancelShort"),
        };
      }
      const scope: RunScope = {
        scriptId: item.scriptId,
        entryId: item.entryId,
        targetIds: [selectedDev.deviceId],
      };
      const scopeRuns = findScopeRuns(activeRuns, scope);
      const scopeQueued = findScopeQueuedRuns(queuedRuns, scope);
      const runningCount = scopeRuns.length;
      const queuedCount = scopeQueued.length;
      const pending = isRunPending(scope);
      return {
        busy: runningCount > 0 || queuedCount > 0 || pending,
        runningCount,
        runIds: scopeRuns.map((r) => r.runId),
        queuedCount,
        queuedRunIds: scopeQueued.map((r) => r.runId),
        queuePosition: scopeQueued[0]?.queuePosition,
        label: runButtonLabel({
          runningCount,
          pending,
          deviceCount: 1,
          baseLabel: resolvedBase,
        }),
        stopLabel: stopButtonLabel(runningCount),
        cancelQueueLabel: cancelQueueButtonLabel({
          queuedCount,
          singleDevice: true,
        }),
      };
    },
    [activeRuns, queuedRuns, isRunPending, selectedDev, t],
  );

  const stopQuickRuns = useCallback(
    async (key: string, runIds: string[], name: string, isQueued = false) => {
      if (runIds.length === 0) return;
      setStoppingKey(key);
      try {
        const { stopped, failed } = await stopScopeRuns(
          runIds,
          isQueued ? t("devices.quickRun.stopReasonQueued") : t("devices.quickRun.stopReasonUser"),
        );
        if (failed > 0) {
          pushToast(
            isQueued ? t("devices.quickRun.cancelQueuePartial") : t("devices.quickRun.stopPartial"),
            {
              tone: "warn",
              detail: t("devices.quickRun.stopPartialDetail", { stopped, failed, name }),
            },
          );
        } else {
          pushToast(
            isQueued
              ? t("devices.quickRun.cancelledQueue", { name })
              : t("devices.quickRun.stopped", { name }),
            { tone: "info" },
          );
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns, t],
  );

  const launchQuickRun = async (
    item: Pick<QuickRunEntry, "scriptId" | "entryId" | "name">,
    params?: Record<string, unknown>,
  ) => {
    if (!selectedDev) return;
    const scope: RunScope = {
      scriptId: item.scriptId,
      entryId: item.entryId,
      targetIds: [selectedDev.deviceId],
    };
    markRunsPending(scope);
    try {
      const res = await api.runScript(item.scriptId, {
        targetKind: "device",
        targetId: selectedDev.deviceId,
        entryId: item.entryId,
        ...(params ? { params } : {}),
      });
      if (res.item?.status === "queued") {
        const pos = res.item.queuePosition
          ? t("devices.quickRun.queuedPosDetail", { pos: res.item.queuePosition })
          : t("devices.quickRun.queuedDetail");
        pushToast(t("devices.quickRun.queuedToast", { name: item.name }), {
          tone: "info",
          detail: `${selectedDev.name} · ${pos}`,
        });
      } else {
        pushToast(t("devices.quickRun.startedToast", { name: item.name }), {
          tone: "success",
          detail: selectedDev.name,
        });
        if (isMobileViewport && mobileTab === "quickrun") {
          setMobileTab("stage");
        }
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("devices.quickRun.startFailed"), { tone: "danger", detail: String(err) });
    } finally {
      clearRunsPending(scope);
    }
  };

  const handleQuickRun = (item: QuickRunEntry, forceParamsModal = false) => {
    if (!selectedDev) return;
    const hasParams = Boolean(hasScriptParams(item.schema) && item.schema);
    const savedParams = hasParams ? resolveScriptParams(item.schema, item.savedParams) : undefined;
    if (
      (forceParamsModal || (hasParams && hasMissingRequiredParams(item.schema, savedParams))) &&
      item.schema
    ) {
      setParamRunValues(savedParams ?? buildDefaultScriptParams(item.schema));
      setParamRunModal({
        scriptId: item.scriptId,
        entryId: item.entryId,
        displayName: item.name,
        schema: item.schema,
      });
      return;
    }
    void launchQuickRun(item, savedParams);
  };

  const confirmParameterizedRun = async () => {
    if (!paramRunModal || !selectedDev) return;
    setParamRunning(true);
    try {
      const res = await api.saveScriptParams(paramRunModal.scriptId, {
        entryId: paramRunModal.entryId,
        params: paramRunValues,
      });
      setScripts((prev) =>
        prev.map((sc) => {
          if (sc.scriptId !== paramRunModal.scriptId) return sc;
          if (paramRunModal.entryId && sc.entries) {
            return {
              ...sc,
              entries: sc.entries.map((entry) =>
                entry.id === paramRunModal.entryId
                  ? { ...entry, savedParams: res.savedParams }
                  : entry,
              ),
            };
          }
          return { ...sc, savedParams: res.savedParams };
        }),
      );
      await launchQuickRun(
        {
          scriptId: paramRunModal.scriptId,
          entryId: paramRunModal.entryId,
          name: paramRunModal.displayName,
        },
        paramRunValues,
      );
      setParamRunModal(null);
    } catch (e) {
      pushToast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setParamRunning(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t("devices.page.title")}
        subtitle={t("devices.page.subtitle")}
        actions={
          devices.length > 0 ? (
            <SegmentedControl
              ariaLabel={t("devices.page.viewSwitchAria")}
              value={viewMode}
              onChange={setViewMode}
              options={[
                {
                  value: "workbench",
                  label: (
                    <>
                      <Monitor size={13} style={{ flexShrink: 0 }} />
                      <span>{t("devices.page.viewWorkbench")}</span>
                    </>
                  ),
                },
                {
                  value: "wall",
                  label: (
                    <>
                      <LayoutGrid size={13} style={{ flexShrink: 0 }} />
                      <span>{t("devices.page.viewWall", { count: devices.length })}</span>
                    </>
                  ),
                },
              ]}
            />
          ) : undefined
        }
      />

      {devicesLoading ? (
        <div className="pl-split-workbench" aria-busy="true">
          <div className="pl-workbench-rail">
            <Card className="pl-device-list-card">
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 96, height: 16 }} />
                <div className="pl-skeleton" style={{ width: 60, height: 28, borderRadius: 7 }} />
              </div>
              <div className="pl-device-list-col">
                {[0, 1].map((idx) => (
                  <div key={`sk-dev-${idx}`} className="pl-skeleton-item">
                    <div style={{ display: "flex", flexDirection: "column", gap: 7, flex: 1 }}>
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? "64%" : "52%", height: 15 }}
                      />
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? "82%" : "70%", height: 12 }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            <Card className="pl-quickrun-card">
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 112, height: 16 }} />
                <div className="pl-skeleton" style={{ width: 52, height: 22, borderRadius: 999 }} />
              </div>
              <div className="pl-skeleton-list">
                {[0, 1, 2].map((idx) => (
                  <div key={`sk-qr-${idx}`} className="pl-skeleton-item">
                    <div className="pl-flex-col pl-gap-1-5 pl-flex-1">
                      <div
                        className="pl-skeleton"
                        style={{ width: `${68 - idx * 10}%`, height: 14 }}
                      />
                      <div className="pl-skeleton" style={{ width: "44%", height: 11 }} />
                    </div>
                    <div
                      className="pl-skeleton"
                      style={{ width: 56, height: 28, borderRadius: 7 }}
                    />
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <div className="pl-device-stage-col">
            <Card>
              <div className="pl-stage-header">
                <div className="pl-row pl-gap-2">
                  <div className="pl-skeleton" style={{ width: 120, height: 18 }} />
                  <div
                    className="pl-skeleton"
                    style={{ width: 56, height: 20, borderRadius: 999 }}
                  />
                </div>
                <div
                  className="pl-skeleton"
                  style={{ width: 132, height: 30, borderRadius: 999 }}
                />
              </div>
              <div className="pl-screen-stage">
                <div className="pl-skeleton pl-skeleton-phone-screen" />
              </div>
              <div
                className="pl-skeleton"
                style={{ width: "100%", height: 36, borderRadius: 10 }}
              />
            </Card>
          </div>
          <div className="pl-device-logs-col">
            <Card>
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 116, height: 16 }} />
                <div className="pl-row pl-gap-1-5">
                  <div className="pl-skeleton" style={{ width: 64, height: 28, borderRadius: 7 }} />
                  <div className="pl-skeleton" style={{ width: 64, height: 28, borderRadius: 7 }} />
                </div>
              </div>
              <div className="pl-skeleton" style={{ width: "100%", height: 34, borderRadius: 8 }} />
              <div className="pl-skeleton-log-box">
                {[0, 1, 2, 3, 4, 5, 6].map((idx) => (
                  <div
                    key={`sk-dlog-${idx}`}
                    className="pl-skeleton"
                    style={{ width: `${92 - (idx % 3) * 14}%`, height: 13 }}
                  />
                ))}
              </div>
            </Card>
          </div>
        </div>
      ) : devices.length === 0 && statusError ? (
        <Card>
          <ErrorState
            title={t("devices.page.loadFailed")}
            detail={statusError}
            onRetry={() => void Promise.all([refreshStatus(), refreshDevices()])}
          />
        </Card>
      ) : devices.length === 0 ? (
        <Card>
          <EmptyState
            title={t("devices.page.emptyTitle")}
            detail={t("devices.page.emptyDetail")}
            action={
              <div className="pl-row">
                <Button onClick={() => void handleScan()} disabled={scanning}>
                  <Scan size={14} />{" "}
                  {scanning ? t("devices.page.scanning") : t("devices.page.scanDevices")}
                </Button>
                <Button variant="primary" onClick={() => openCreate()}>
                  <Plus size={14} /> {t("devices.page.addManual")}
                </Button>
              </div>
            }
          />
        </Card>
      ) : viewMode === "wall" ? (
        <Suspense
          fallback={
            <Card>
              <div className="muted pl-text-sm">{t("common.loading")}</div>
            </Card>
          }
        >
          <LazyDeviceWallView
            devices={devices}
            activeRuns={activeRuns}
            activeInterventions={activeInterventions}
            syncTargetIds={syncTargetIds}
            appConfig={appConfig}
            onToggleSyncTarget={toggleSyncTarget}
            onOpenDevice={selectDevice}
            onOpenCastingSettings={() => navigate("settings", "casting")}
            onInterventionResolved={refreshStatus}
            onNotify={pushToast}
          />
        </Suspense>
      ) : (
        <>
          {selectedDev && (
            <div className="pl-mobile-workbench-bar">
              <div className="pl-mobile-device-bar">
                <Button
                  variant="ghost"
                  className="pl-mobile-device-trigger"
                  aria-label={t("devices.mobile.switchDeviceAria")}
                  onClick={() => setMobileDeviceDrawerOpen(true)}
                >
                  <span
                    className="pl-status-dot"
                    data-state={
                      deviceActiveRun
                        ? "running"
                        : selectedDev.connectionStatus === "error"
                          ? "offline"
                          : "online"
                    }
                    aria-hidden="true"
                  />
                  <span className="pl-mobile-device-info">
                    <strong className="pl-mobile-device-name">{selectedDev.name}</strong>
                    <span className="pl-mobile-device-sub">
                      {formatActiveRunLabel(deviceActiveRun, selectedDev.lease?.ownerLabel) ??
                        formatPlatform(selectedDev.platform)}
                    </span>
                  </span>
                  {activeInterventions.some(
                    (item) => item.deviceId === selectedDev.deviceId && item.status === "waiting",
                  ) && (
                    <Badge tone="warn" dot pulse>
                      {t("devices.wall.pendingHuman")}
                    </Badge>
                  )}
                  <ChevronDown size={15} className="pl-mobile-device-chevron" aria-hidden="true" />
                </Button>
              </div>
              <Tabs<MobileWorkbenchTab>
                variant="underline"
                className="pl-mobile-workbench-tabs"
                ariaLabel={t("devices.mobile.tabAria")}
                value={mobileTab}
                onChange={setMobileTab}
                items={[
                  {
                    id: "stage",
                    label: (
                      <>
                        <Smartphone size={13} style={{ flexShrink: 0 }} />
                        <span>{t("devices.mobile.tabStage")}</span>
                      </>
                    ),
                  },
                  {
                    id: "quickrun",
                    label: (
                      <>
                        <Play size={13} style={{ flexShrink: 0 }} />
                        <span>{t("devices.mobile.tabQuickRun")}</span>
                      </>
                    ),
                  },
                  {
                    id: "logs",
                    label: (
                      <>
                        <Activity size={13} style={{ flexShrink: 0 }} />
                        <span>{t("devices.mobile.tabLogs")}</span>
                        {deviceActiveRun && (
                          <span className="pl-mobile-tab-dot" aria-hidden="true" />
                        )}
                      </>
                    ),
                  },
                ]}
              />
            </div>
          )}

          <div
            ref={workbenchRef}
            className="pl-split-workbench"
            data-resizable="true"
            data-layout={isWideStageLayout ? "wide" : "split"}
            data-rail={railCollapsed ? "collapsed" : "expanded"}
            data-order={stageLogsOrder}
            data-mobile-tab={mobileTab}
            style={
              {
                "--pl-rail-w": `${colWidths.rail}px`,
                "--pl-mid-w": `${colWidths.middle}px`,
                "--pl-wide-top-h": `${colWidths.wideTopPct}%`,
              } as CSSProperties
            }
          >
            <DeviceListRail
              devices={devices}
              selectedDev={selectedDev}
              activeRuns={activeRuns}
              queuedRuns={queuedRuns}
              activeInterventions={activeInterventions}
              quickRunGroups={quickRunGroups}
              stoppingKey={stoppingKey}
              getQuickRunState={quickRunState}
              onAddDevice={() => void handleScan()}
              onSelectDevice={selectDevice}
              onEditDevice={openEdit}
              onNavigateAutomation={(deviceId) => {
                if (deviceId) setActiveDeviceId(deviceId);
                navigate("automation", "installed");
              }}
              onQuickRun={handleQuickRun}
              onStopQuickRuns={(key, runIds, name, isQueued) =>
                void stopQuickRuns(key, runIds, name, isQueued)
              }
            />

            {selectedDev && (
              <hr
                className="pl-workbench-resizer pl-workbench-resizer-rail"
                tabIndex={0}
                aria-orientation="vertical"
                aria-valuemin={240}
                aria-valuemax={480}
                aria-valuenow={colWidths.rail}
                aria-label={t("devices.stage.resizeRailAria")}
                data-resizing={resizingAxis === "rail" ? "true" : undefined}
                onPointerDown={(e) => handleResizerPointerDown("rail", e)}
                onPointerMove={handleResizerPointerMove}
                onPointerUp={handleResizerPointerEnd}
                onPointerCancel={handleResizerPointerEnd}
                onDoubleClick={() => handleResizerReset("rail")}
                onKeyDown={(e) => handleResizerKeyDown("rail", e)}
              />
            )}

            {selectedDev &&
              (() => {
                const stageNode = (
                  <DeviceStageColumn
                    key="stage"
                    selectedDev={selectedDev}
                    devices={devices}
                    activeRuns={activeRuns}
                    activeInterventions={activeInterventions}
                    onSelectDevice={selectDevice}
                    appConfig={appConfig}
                    monitorOpen={monitorOpen}
                    stageHiddenOnMobile={stageHiddenOnMobile}
                    hasActiveRun={Boolean(deviceActiveRun)}
                    streamPaused={streamPaused}
                    isWideLayout={isWideStageLayout}
                    autoLandscape={stageLayoutPref === "auto" && isStageLandscape}
                    onToggleWideLayout={handleToggleWideLayout}
                    railCollapsed={!isMobileViewport && railCollapsed}
                    onToggleRailCollapsed={handleToggleRailCollapsed}
                    isDragging={draggingCol === "stage"}
                    isDropTarget={dropTargetCol === "stage"}
                    dragOffset={draggingCol === "stage" ? dragOffset : null}
                    onColRef={(el) => {
                      stageColRef.current = el;
                    }}
                    onCardPointerDown={(e) => handleCardPointerDown("stage", e)}
                    onScreenSizeChange={setStageScreenSize}
                    screenConsoleRef={screenConsoleRef}
                    onPausedChange={setStreamPaused}
                    onOpenCastingSettings={() => navigate("settings", "casting")}
                    onScriptCreated={() => void loadAux()}
                  />
                );
                const logsNode = (
                  <DeviceLogsColumn
                    key="logs"
                    selectedDev={selectedDev}
                    deviceActiveRun={deviceActiveRun}
                    activeTab={logsTab}
                    isDragging={draggingCol === "logs"}
                    isDropTarget={dropTargetCol === "logs"}
                    dragOffset={draggingCol === "logs" ? dragOffset : null}
                    onColRef={(el) => {
                      logsColRef.current = el;
                    }}
                    onTabChange={setLogsTab}
                    onCardPointerDown={(e) => handleCardPointerDown("logs", e)}
                  />
                );
                const middleAxis: ResizeAxis = isWideStageLayout ? "wideTop" : "middle";
                return (
                  <>
                    {stageLogsOrder === "stage-first" ? stageNode : logsNode}
                    <hr
                      className="pl-workbench-resizer pl-workbench-resizer-middle"
                      tabIndex={0}
                      data-axis={isWideStageLayout ? "y" : undefined}
                      aria-orientation={isWideStageLayout ? "horizontal" : "vertical"}
                      aria-valuemin={isWideStageLayout ? 35 : 300}
                      aria-valuemax={isWideStageLayout ? 80 : 900}
                      aria-valuenow={isWideStageLayout ? colWidths.wideTopPct : colWidths.middle}
                      aria-label={
                        isWideStageLayout
                          ? t("devices.stage.resizeWideSplitAria")
                          : t("devices.stage.resizeMiddleAria")
                      }
                      data-resizing={resizingAxis === middleAxis ? "true" : undefined}
                      onPointerDown={(e) => handleResizerPointerDown(middleAxis, e)}
                      onPointerMove={handleResizerPointerMove}
                      onPointerUp={handleResizerPointerEnd}
                      onPointerCancel={handleResizerPointerEnd}
                      onDoubleClick={() => handleResizerReset(middleAxis)}
                      onKeyDown={(e) => handleResizerKeyDown(middleAxis, e)}
                    />
                    {stageLogsOrder === "stage-first" ? logsNode : stageNode}
                  </>
                );
              })()}
          </div>
        </>
      )}

      <Drawer
        open={mobileDeviceDrawerOpen}
        title={t("devices.mobile.switcherTitle", { count: devices.length })}
        headerActions={
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            title={t("devices.list.addTitle")}
            aria-label={t("devices.list.addTitle")}
            onClick={() => {
              setMobileDeviceDrawerOpen(false);
              void handleScan();
            }}
          >
            <Plus size={16} />
          </Button>
        }
        onClose={() => setMobileDeviceDrawerOpen(false)}
      >
        <DeviceListItems
          devices={devices}
          selectedDev={selectedDev}
          activeRuns={activeRuns}
          queuedRuns={queuedRuns}
          activeInterventions={activeInterventions}
          onSelectDevice={(dev) => {
            selectDevice(dev);
            setMobileDeviceDrawerOpen(false);
          }}
          onEditDevice={(dev) => {
            setMobileDeviceDrawerOpen(false);
            openEdit(dev);
          }}
        />
      </Drawer>

      {scanModalOpen && (
        <Suspense fallback={null}>
          <LazyDeviceScanModal
            open={scanModalOpen}
            scanned={scanned}
            scanning={scanning}
            isDockerDeploy={updateInfo?.deployMode === "docker"}
            onRescan={() => void handleScan()}
            onSelectScanned={openCreate}
            onAddManual={() => openCreate()}
            onClose={() => setScanModalOpen(false)}
          />
        </Suspense>
      )}

      {formTarget && (
        <Suspense fallback={null}>
          <LazyDeviceFormModal
            target={formTarget}
            onClose={() => setFormTarget(null)}
            onSaved={async (createdId) => {
              if (createdId) setSelectedId(createdId);
              await refreshDevices();
            }}
            onRequestDelete={setConfirmDelete}
          />
        </Suspense>
      )}

      {paramRunModal && (
        <Suspense fallback={null}>
          <LazyDeviceParamRunModal
            target={paramRunModal}
            values={paramRunValues}
            running={paramRunning}
            stoppingKey={stoppingKey}
            getQuickRunState={quickRunState}
            onChangeValues={setParamRunValues}
            onConfirm={() => void confirmParameterizedRun()}
            onStopQuickRuns={(key, runIds, name, isQueued) =>
              void stopQuickRuns(key, runIds, name, isQueued)
            }
            onClose={() => setParamRunModal(null)}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("devices.confirm.deleteTitle")}
        message={t("devices.confirm.deleteMessage", {
          name: confirmDelete?.name ?? "",
          id: confirmDelete?.deviceId ?? "",
        })}
        danger
        confirmLabel={t("devices.confirm.deleteConfirm")}
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteDevice(confirmDelete.deviceId)
            .then(() => {
              pushToast(t("devices.confirm.deletedToast"), { tone: "info" });
              return refreshDevices();
            })
            .catch((err) =>
              pushToast(t("devices.confirm.deleteFailedToast"), {
                tone: "danger",
                detail: String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />
    </>
  );
}
