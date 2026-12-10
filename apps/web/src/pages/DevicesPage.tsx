import type { AppConfig, DevicePlatform, LogEvent } from "@pilot/contracts";
import {
  Activity,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  ClipboardCopy,
  Compass,
  Crop,
  Crosshair,
  Edit3,
  Eraser,
  HeartPulse,
  LayoutGrid,
  Link2,
  Maximize2,
  Monitor,
  Pause,
  Play,
  PlugZap,
  Plus,
  Radio,
  RefreshCw,
  Scan,
  ScanSearch,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ConsoleToolboxState,
  DeviceScreenConsole,
  type DeviceScreenConsoleHandle,
} from "../components/device/DeviceScreenConsole.js";
import { HAS_WEBCODECS } from "../components/device/DeviceScreenPlayer.js";
import { DeviceWallView } from "../components/device/DeviceWallView.js";
import {
  LOG_LEVEL_FILTER_OPTIONS,
  LiveLogViewer,
  type LogLevelFilter,
  matchesLogLevelFilter,
} from "../components/logs/LiveLogViewer.js";
import { DeviceQueuePanel } from "../components/monitor/DeviceQueuePanel.js";
import {
  ScriptParamsForm,
  type ScriptParamsSchema,
  buildDefaultScriptParams,
  hasMissingRequiredParams,
  hasScriptParams,
  loadSavedScriptParams,
  saveScriptParams,
} from "../components/scripts/ScriptParamsForm.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Modal,
  PageHeader,
  Skeleton,
} from "../components/ui/index.js";
import { type ScriptListItem, api } from "../lib/api/client.js";
import type {
  DeviceHealthPayload,
  DevicePairPayload,
  DeviceProbePayload,
  FleetDeviceItem,
  IosSwiptStatePayload,
  RunSummaryItem,
  ScannedDeviceItem,
  ScrcpyScreenSummary,
} from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatPlatform } from "../lib/labels.js";
import {
  type RunScope,
  cancelQueueButtonLabel,
  findScopeQueuedRuns,
  findScopeRuns,
  runButtonLabel,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";

function formatRunElapsed(startedAt: number, endAt: number): string {
  const sec = Math.max(0, Math.floor((endAt - startedAt) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`;
}

export function DevicesPage() {
  const { t, locale } = useI18n();
  const {
    devices,
    devicesLoading,
    refreshDevices,
    activeDeviceId,
    setActiveDeviceId,
    status,
    liveLogs,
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

  const [viewMode, setViewMode] = useState<"workbench" | "wall">("workbench");
  const [syncTargetIds, setSyncTargetIds] = useState<string[]>([]);
  const [scanned, setScanned] = useState<ScannedDeviceItem[]>([]);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [healthMap, setHealthMap] = useState<Record<string, DeviceHealthPayload>>({});
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [scanning, setScanning] = useState(false);

  const [selectedId, setSelectedId] = useState<string>("");
  const [diagOpen, setDiagOpen] = useState(false);
  const screenConsoleRef = useRef<DeviceScreenConsoleHandle | null>(null);

  const toggleSyncTarget = useCallback((id: string) => {
    setSyncTargetIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  useEffect(() => {
    setSyncTargetIds((prev) => prev.filter((id) => devices.some((d) => d.deviceId === id)));
  }, [devices]);

  const [formOpen, setFormOpen] = useState(false);
  const [deviceId, setDeviceId] = useState("");
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<DevicePlatform>("android");
  const [transportAddr, setTransportAddr] = useState("");
  const [editing, setEditing] = useState(false);
  const [savingDevice, setSavingDevice] = useState(false);
  const [diagBusy, setDiagBusy] = useState<"health" | "ocrTest" | "ensureOcr" | "updateOcr" | null>(
    null,
  );
  const [confirmDelete, setConfirmDelete] = useState<FleetDeviceItem | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<DeviceProbePayload | null>(null);
  const [authPolling, setAuthPolling] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairAddr, setPairAddr] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairResult, setPairResult] = useState<DevicePairPayload | null>(null);

  const [streamStatus, setStreamStatus] = useState("");
  const [streamPaused, setStreamPaused] = useState(false);
  const [ocrResult, setOcrResult] = useState("");
  const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);

  const [paramRunModal, setParamRunModal] = useState<{
    scriptId: string;
    entryId?: string;
    displayName: string;
    schema: ScriptParamsSchema;
    storageKey: string;
  } | null>(null);
  const [paramRunValues, setParamRunValues] = useState<Record<string, unknown>>({});
  const [paramRunning, setParamRunning] = useState(false);

  const [lastDeviceRun, setLastDeviceRun] = useState<RunSummaryItem | null>(null);
  const [persistedDeviceLogs, setPersistedDeviceLogs] = useState<LogEvent[]>([]);
  const [logClearedAt, setLogClearedAt] = useState(0);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>("standard");
  const [logLevelMenuOpen, setLogLevelMenuOpen] = useState(false);
  const logLevelMenuRef = useRef<HTMLDivElement | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const toolboxRef = useRef<HTMLDivElement | null>(null);
  const [toolboxState, setToolboxState] = useState<ConsoleToolboxState>({
    recording: false,
    recorderOpen: false,
    probeOpen: false,
    xrayActive: false,
    xrayLoading: false,
    templatePickerOpen: false,
    logcatOpen: false,
  });
  const hasActiveTool =
    toolboxState.recording ||
    toolboxState.recorderOpen ||
    toolboxState.probeOpen ||
    toolboxState.xrayActive ||
    toolboxState.templatePickerOpen ||
    toolboxState.logcatOpen ||
    diagOpen;

  useEffect(() => {
    if (!toolboxOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolboxRef.current && !toolboxRef.current.contains(e.target as Node)) {
        setToolboxOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolboxOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toolboxOpen]);

  useEffect(() => {
    if (!logLevelMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (logLevelMenuRef.current && !logLevelMenuRef.current.contains(e.target as Node)) {
        setLogLevelMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLogLevelMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [logLevelMenuOpen]);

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
      setViewMode("workbench");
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

  const selectedDev = useMemo(
    () => devices.find((d) => d.deviceId === selectedId) ?? null,
    [devices, selectedId],
  );

  const iosCastDisabled = selectedDev?.platform === "ios" && appConfig?.iosCast?.mode === "off";

  const deviceActiveRun = useMemo(() => {
    if (!selectedDev) return null;
    return status?.activeRuns.find((r) => r.deviceId === selectedDev.deviceId) ?? null;
  }, [selectedDev, status?.activeRuns]);

  useEffect(() => {
    if (!deviceActiveRun) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deviceActiveRun]);

  useEffect(() => {
    if (!selectedDev?.deviceId) return;
    setScreenSummary(null);
    setIosPowerState(null);
    setStreamPaused(false);
    setOcrResult("");
    setLogClearedAt(0);
    if (iosCastDisabled) {
      setStreamStatus(t("devices.console.iosCastOff"));
    }
  }, [selectedDev?.deviceId, iosCastDisabled, t]);

  // 当 Android 设备处于待手机授权状态时，每 2 秒静默轮询一次（最长 30 秒），用户点完「允许」自动变绿
  useEffect(() => {
    if (
      !formOpen ||
      platform !== "android" ||
      probeResult?.state !== "unauthorized" ||
      !transportAddr.trim()
    ) {
      setAuthPolling(false);
      return;
    }
    let cancelled = false;
    let attempts = 0;
    const addr = transportAddr.trim();
    setAuthPolling(true);
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 15) {
        window.clearInterval(timer);
        if (!cancelled) setAuthPolling(false);
        return;
      }
      void api
        .probeDevice({ platform: "android", transportAddr: addr })
        .then((res) => {
          if (cancelled) return;
          if (res.state !== "unauthorized") {
            window.clearInterval(timer);
            setAuthPolling(false);
            setProbeResult(res);
            if (res.state === "online") {
              if (res.suggestedName) {
                setName((prev) => (prev.trim() ? prev : (res.suggestedName ?? prev)));
              }
              pushToast(t("devices.form.authSuccessToast"), {
                tone: "success",
                detail: res.resolvedAddr,
              });
            }
          }
        })
        .catch(() => {
          // 轮询出错时继续等待下次重试
        });
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      setAuthPolling(false);
    };
  }, [formOpen, platform, probeResult?.state, transportAddr, pushToast, t]);

  // 选中设备或设备刚结束一次运行时，拉取最近一次任务与持久化日志，避免运行一结束日志消失
  const activeRunIdForDevice = deviceActiveRun?.runId ?? null;
  useEffect(() => {
    if (!selectedDev?.deviceId) {
      setLastDeviceRun(null);
      setPersistedDeviceLogs([]);
      return;
    }
    if (activeRunIdForDevice) {
      setLastDeviceRun(null);
      return;
    }
    let cancelled = false;
    void api
      .listRuns(3, selectedDev.deviceId)
      .then(async (res) => {
        if (cancelled) return;
        const latest = res.items[0] ?? null;
        setLastDeviceRun(latest);
        if (!latest) {
          setPersistedDeviceLogs([]);
          return;
        }
        const logsRes = await api
          .queryLogs({
            runId: latest.runId,
            deviceId: selectedDev.deviceId,
            limit: 100,
            includeMachine: true,
          })
          .catch(() => ({ items: [] as LogEvent[] }));
        if (!cancelled) {
          setPersistedDeviceLogs(logsRes.items);
        }
      })
      .catch(() => {
        // 忽略后台拉取失败
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDev?.deviceId, activeRunIdForDevice]);

  const deviceLogRows = useMemo(() => {
    if (!selectedDev?.deviceId) return [];
    const sseForDevice = liveLogs.filter((evt) => evt.deviceId === selectedDev.deviceId);
    const seen = new Set<string>();
    const combined: LogEvent[] = [];
    for (const evt of [...persistedDeviceLogs, ...sseForDevice]) {
      if (evt.ts <= logClearedAt) continue;
      if (!matchesLogLevelFilter(evt, logLevelFilter)) continue;
      const key = `${evt.seq ?? ""}:${evt.ts}:${evt.line}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(evt);
      }
    }
    return combined.slice(-120);
  }, [selectedDev?.deviceId, liveLogs, persistedDeviceLogs, logClearedAt, logLevelFilter]);

  const selectDevice = (dev: FleetDeviceItem) => {
    setSelectedId(dev.deviceId);
    setActiveDeviceId(dev.deviceId);
    navigate("devices", dev.deviceId);
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await api.scanDevices();
      setScanned(res.items);
      setScanModalOpen(true);
      pushToast(t("devices.scan.foundToast", { count: res.items.length }), { tone: "info" });
    } catch (err) {
      pushToast(t("devices.scan.failedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setScanning(false);
    }
  };

  const resetFormProbeState = () => {
    setProbeResult(null);
    setAuthPolling(false);
    setPairOpen(false);
    setPairAddr("");
    setPairingCode("");
    setPairResult(null);
  };

  const runProbe = async (override?: { platform?: DevicePlatform; transportAddr?: string }) => {
    const targetPlatform = override?.platform ?? platform;
    const addr = (override?.transportAddr ?? transportAddr).trim();
    if (!addr) {
      pushToast(t("devices.form.enterAddrToast"), { tone: "warn" });
      return;
    }
    setProbing(true);
    try {
      const res = await api.probeDevice({ platform: targetPlatform, transportAddr: addr });
      setProbeResult(res);
      if (res.state === "online") {
        if (res.suggestedName) {
          setName((prev) => (prev.trim() ? prev : (res.suggestedName ?? prev)));
        }
        if (!editing) {
          setDeviceId((prev) => {
            if (!prev.trim() || prev === "android:dev" || prev === "ios:dev") {
              const slug = (res.suggestedName || addr).replace(/[^a-zA-Z0-9._-]/g, "_");
              return `${targetPlatform}:${slug}`;
            }
            return prev;
          });
        }
        pushToast(t("devices.form.probeSuccessToast"), {
          tone: "success",
          detail: `${res.resolvedAddr} · ${res.latencyMs}ms`,
        });
      } else if (res.state === "unauthorized") {
        pushToast(t("devices.form.probeUnauthorizedToast"), {
          tone: "warn",
          detail: res.message,
        });
      } else {
        pushToast(t("devices.form.probeFailedToast"), { tone: "danger", detail: res.message });
      }
    } catch (err) {
      pushToast(t("devices.form.probeErrToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbing(false);
    }
  };

  const runPair = async () => {
    const addr = pairAddr.trim();
    const code = pairingCode.trim();
    if (!addr || !code) {
      pushToast(t("devices.form.pairInputWarn"), { tone: "warn" });
      return;
    }
    setPairing(true);
    setPairResult(null);
    try {
      const res = await api.pairDevice({ pairAddr: addr, pairingCode: code });
      setPairResult(res);
      if (res.ok) {
        pushToast(t("devices.form.pairSuccessToast"), {
          tone: "success",
          detail: t("devices.form.pairSuccessDetail"),
        });
      } else {
        pushToast(t("devices.form.pairFailedToast"), { tone: "danger", detail: res.message });
      }
    } catch (err) {
      pushToast(t("devices.form.pairErrToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPairing(false);
    }
  };

  const openCreate = (preset?: ScannedDeviceItem) => {
    resetFormProbeState();
    const nextPlatform = preset?.platform ?? "android";
    const nextAddr = preset?.transportAddr ?? "";
    setEditing(false);
    setPlatform(nextPlatform);
    setTransportAddr(nextAddr);
    setName(preset?.suggestedName ?? "");
    setDeviceId(
      preset?.resolvedDeviceId ??
        `${nextPlatform}:${(nextAddr || "dev").replace(/[^a-zA-Z0-9._-]/g, "_")}`,
    );
    setScanModalOpen(false);
    setFormOpen(true);
    if (preset?.state === "unauthorized" && nextAddr) {
      void runProbe({ platform: nextPlatform, transportAddr: nextAddr });
    }
  };

  const openEdit = (dev: FleetDeviceItem) => {
    resetFormProbeState();
    setEditing(true);
    setDeviceId(dev.deviceId);
    setName(dev.name);
    setPlatform(dev.platform);
    setTransportAddr(dev.transportAddr);
    setFormOpen(true);
  };

  const submitForm = async () => {
    if (savingDevice) return;
    setSavingDevice(true);
    try {
      if (editing) {
        await api.updateDevice(deviceId, { name, platform, transportAddr });
        pushToast(t("devices.form.updatedToast"), { tone: "success" });
      } else {
        await api.createDevice({ deviceId, name, platform, transportAddr });
        pushToast(t("devices.form.addedToast"), { tone: "success" });
        setSelectedId(deviceId);
      }
      setFormOpen(false);
      resetFormProbeState();
      await refreshDevices();
    } catch (err) {
      pushToast(t("devices.form.saveFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingDevice(false);
    }
  };

  const checkHealth = async (id: string) => {
    if (diagBusy) return;
    setDiagBusy("health");
    try {
      const h = await api.getDeviceHealth(id);
      setHealthMap((prev) => ({ ...prev, [id]: h }));
      void refreshDevices();
      if (h.adbState === "unauthorized") {
        pushToast(t("devices.diag.healthUnauthorized"), { tone: "warn" });
      } else {
        pushToast(
          t("devices.diag.healthStatus", {
            state: h.adbState === "online" ? t("devices.diag.online") : h.adbState,
          }),
          {
            tone: h.adbState === "online" ? "success" : "danger",
          },
        );
      }
    } catch (err) {
      pushToast(t("devices.diag.healthFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDiagBusy(null);
    }
  };

  const runOcrTest = async (id: string) => {
    if (diagBusy) return;
    setDiagBusy("ocrTest");
    try {
      const res = await api.testDeviceOcr(id);
      setDiagOpen(true);
      const degraded = res.warnings?.find((w) => w.code === "NO_COORDINATES");
      const engine = res.engine ? `${res.engine.provider}/${res.engine.name}` : res.backend;
      const header = degraded
        ? t("devices.diag.ocrNoCoordsHeader", {
            engine,
            ms: res.latencyMs,
            count: res.unpositionedText?.length ?? 0,
          })
        : t("devices.diag.ocrHeader", {
            engine,
            ms: res.latencyMs,
            count: res.nodeCount,
          });
      setOcrResult(
        `${header}\n${res.nodes
          .slice(0, 12)
          .map((n) => n.text)
          .join(
            " | ",
          )}${res.unpositionedText?.length ? `\n${t("devices.diag.ocrTextOnlyPrefix")}${res.unpositionedText.slice(0, 12).join(" | ")}` : ""}`,
      );
      if (degraded) {
        pushToast(t("devices.diag.ocrNoCoordsToast"), { tone: "warn" });
      } else {
        pushToast(t("devices.diag.ocrSuccessToast", { count: res.nodeCount }), { tone: "success" });
      }
    } catch (err) {
      pushToast(t("devices.diag.ocrFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDiagBusy(null);
    }
  };

  // 为当前选中设备筛选可快捷运行的脚本列表，并按所属脚本套件分组展示
  const quickRunGroups = useMemo(() => {
    if (!selectedDev) return [];
    type QuickRunEntry = {
      key: string;
      scriptId: string;
      entryId?: string;
      title: string;
      subtitle?: string;
      name: string;
      schema?: ScriptParamsSchema;
    };
    const groups: Array<{
      key: string;
      groupTitle?: string;
      appName?: string;
      items: QuickRunEntry[];
    }> = [];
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
            },
          ],
        });
      }
    }
    return groups;
  }, [scripts, selectedDev]);

  const quickRunItems = useMemo(() => quickRunGroups.flatMap((g) => g.items), [quickRunGroups]);

  // 单设备作用域：按钮文案区分「运行 / 排队中 #N / 停止 / 启动中...」
  const quickRunState = useCallback(
    (item: Pick<(typeof quickRunItems)[number], "scriptId" | "entryId">, baseLabel?: string) => {
      const resolvedBase = baseLabel ?? t("devices.quickRun.runBtn");
      if (!selectedDev) {
        return {
          busy: false,
          label: resolvedBase,
          runIds: [] as string[],
          runningCount: 0,
          queuedRunIds: [] as string[],
          queuedCount: 0,
          queuePosition: undefined as number | undefined,
          stopLabel: resolvedBase,
          cancelQueueLabel: t("devices.quickRun.cancelShort"),
        };
      }
      const scope: RunScope = {
        scriptId: item.scriptId,
        entryId: item.entryId,
        deviceIds: [selectedDev.deviceId],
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

  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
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
    item: Pick<(typeof quickRunItems)[number], "scriptId" | "entryId" | "name">,
    params?: Record<string, unknown>,
  ) => {
    if (!selectedDev) return;
    const scope: RunScope = {
      scriptId: item.scriptId,
      entryId: item.entryId,
      deviceIds: [selectedDev.deviceId],
    };
    markRunsPending(scope);
    try {
      const res = await api.runScript(item.scriptId, {
        deviceId: selectedDev.deviceId,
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
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("devices.quickRun.startFailed"), { tone: "danger", detail: String(err) });
    } finally {
      clearRunsPending(scope);
    }
  };

  const handleQuickRun = (item: (typeof quickRunItems)[number], forceParamsModal = false) => {
    if (!selectedDev) return;
    const hasParams = Boolean(hasScriptParams(item.schema) && item.schema);
    const savedParams = hasParams ? loadSavedScriptParams(item.key, item.schema) : undefined;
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
        storageKey: item.key,
      });
      return;
    }
    void launchQuickRun(item, savedParams);
  };

  const confirmParameterizedRun = async () => {
    if (!paramRunModal || !selectedDev) return;
    setParamRunning(true);
    try {
      saveScriptParams(paramRunModal.storageKey, paramRunValues);
      await launchQuickRun(
        {
          scriptId: paramRunModal.scriptId,
          entryId: paramRunModal.entryId,
          name: paramRunModal.displayName,
        },
        paramRunValues,
      );
      setParamRunModal(null);
    } finally {
      setParamRunning(false);
    }
  };

  const clipboardSyncEnabled = appConfig?.scrcpy?.clipboardSync !== false;
  const selectedHealth = selectedDev ? healthMap[selectedDev.deviceId] : undefined;
  const resolvedStreamStatus = streamStatus || t("devices.stream.notConnected");
  const isStreamConnected = resolvedStreamStatus === t("monitor.statusConnected");
  const isStreamOffline =
    resolvedStreamStatus === t("devices.stream.error") ||
    resolvedStreamStatus === t("devices.stream.disconnected");

  return (
    <>
      <PageHeader
        title={t("devices.page.title")}
        subtitle={t("devices.page.subtitle")}
        actions={
          devices.length > 0 ? (
            <div
              className="pl-segmented"
              role="tablist"
              aria-label={t("devices.page.viewSwitchAria")}
            >
              <button
                type="button"
                role="tab"
                className="pl-segmented-btn"
                aria-selected={viewMode === "workbench"}
                data-active={viewMode === "workbench" ? "true" : undefined}
                onClick={() => setViewMode("workbench")}
              >
                <span className="pl-row" style={{ gap: 5 }}>
                  <Monitor size={13} /> {t("devices.page.viewWorkbench")}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                className="pl-segmented-btn"
                aria-selected={viewMode === "wall"}
                data-active={viewMode === "wall" ? "true" : undefined}
                onClick={() => setViewMode("wall")}
              >
                <span className="pl-row" style={{ gap: 5 }}>
                  <LayoutGrid size={13} /> {t("devices.page.viewWall", { count: devices.length })}
                </span>
              </button>
            </div>
          ) : undefined
        }
      />

      {devicesLoading ? (
        <Card>
          <Skeleton rows={4} />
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
        <DeviceWallView
          devices={devices}
          activeRuns={activeRuns}
          activeInterventions={activeInterventions}
          syncTargetIds={syncTargetIds}
          onToggleSyncTarget={toggleSyncTarget}
          onOpenDevice={(dev) => {
            selectDevice(dev);
            setViewMode("workbench");
          }}
        />
      ) : (
        <div className="pl-split-workbench">
          {/* 左轨：设备管理与列表 + 按套件分组的快捷运行 */}
          <div className="pl-workbench-rail">
            <Card
              className="pl-device-list-card"
              title={t("devices.list.title", { count: devices.length })}
              action={
                <div className="pl-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    title={t("devices.list.scanTitle")}
                    disabled={scanning}
                    onClick={() => void handleScan()}
                  >
                    <Scan size={12} />{" "}
                    {scanning ? t("devices.list.scanningShort") : t("devices.list.scanShort")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    title={t("devices.list.addTitle")}
                    onClick={() => openCreate()}
                  >
                    <Plus size={12} /> {t("devices.list.addShort")}
                  </Button>
                </div>
              }
            >
              <div className="pl-device-list-col" aria-label={t("devices.list.aria")}>
                {devices.map((dev) => {
                  const isSelected = selectedDev?.deviceId === dev.deviceId;
                  const devActiveRun = activeRuns.find((r) => r.deviceId === dev.deviceId);
                  const devQueuedCount = queuedRuns.filter(
                    (r) => r.deviceId === dev.deviceId,
                  ).length;
                  const devIntervention = activeInterventions.find(
                    (item) => item.deviceId === dev.deviceId && item.status === "waiting",
                  );
                  const runningLabel = devActiveRun?.label ?? dev.lease?.ownerLabel ?? null;
                  const isRunning = Boolean(runningLabel);
                  const hasConnError = dev.connectionStatus === "error" && !isRunning;
                  return (
                    <div
                      key={dev.deviceId}
                      className="pl-device-list-item"
                      data-active={isSelected}
                      data-error={hasConnError}
                    >
                      <button
                        type="button"
                        onClick={() => selectDevice(dev)}
                        style={{
                          all: "unset",
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                          width: "100%",
                          cursor: "pointer",
                          boxSizing: "border-box",
                        }}
                      >
                        <div className="pl-between" style={{ gap: 6 }}>
                          <strong className="pl-device-name" title={dev.name}>
                            {dev.name}
                          </strong>
                          <Badge tone={dev.platform === "ios" ? "info" : "amber"}>
                            {formatPlatform(dev.platform)}
                          </Badge>
                        </div>
                        <div
                          className="muted mono"
                          style={{
                            fontSize: 11.5,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {dev.transportAddr}
                        </div>
                      </button>
                      <div className="pl-between" style={{ gap: 6 }}>
                        <div className="pl-row" style={{ gap: 4 }}>
                          {devIntervention ? (
                            <Badge tone="warn" dot pulse>
                              {t("devices.wall.pendingHuman")}
                            </Badge>
                          ) : (
                            <Badge
                              tone={isRunning ? "amber" : hasConnError ? "danger" : "success"}
                              dot
                              pulse={isRunning}
                            >
                              {isRunning
                                ? t("devices.runStatus.running")
                                : hasConnError
                                  ? t("devices.wall.connError")
                                  : t("devices.wall.idle")}
                            </Badge>
                          )}
                          {devQueuedCount > 0 && (
                            <Badge tone="info" dot>
                              {t("devices.list.queuedBadge", { count: devQueuedCount })}
                            </Badge>
                          )}
                        </div>
                        <div className="pl-row" style={{ gap: 2 }}>
                          {isSelected && (
                            <Button
                              size="sm"
                              variant="ghost"
                              title={
                                streamPaused
                                  ? t("devices.console.resumeTitle")
                                  : t("devices.console.pauseTitle")
                              }
                              aria-label={
                                streamPaused
                                  ? t("devices.console.connectAria")
                                  : t("devices.console.pauseAria")
                              }
                              style={{
                                padding: "2px 6px",
                                minHeight: 24,
                                ...(streamPaused ? { color: "var(--accent-primary)" } : {}),
                              }}
                              onClick={() => screenConsoleRef.current?.togglePause()}
                            >
                              {streamPaused ? <Play size={12} /> : <Pause size={12} />}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t("devices.list.editAria", { name: dev.name })}
                            aria-label={t("devices.list.editAria", { name: dev.name })}
                            style={{ padding: "2px 6px", minHeight: 24 }}
                            onClick={() => openEdit(dev)}
                          >
                            <Edit3 size={12} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t("devices.list.deleteAria", { name: dev.name })}
                            aria-label={t("devices.list.deleteAria", { name: dev.name })}
                            style={{
                              padding: "2px 6px",
                              minHeight: 24,
                              color: "var(--status-danger)",
                            }}
                            onClick={() => setConfirmDelete(dev)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      </div>
                      {runningLabel ? (
                        <div className="pl-device-running-bar" title={runningLabel}>
                          {runningLabel}
                        </div>
                      ) : hasConnError && dev.lastError ? (
                        <div
                          className="pl-device-error-bar"
                          title={
                            dev.nextRetryAt
                              ? t("devices.list.retryHint", {
                                  error: dev.lastError,
                                  time: new Date(dev.nextRetryAt).toLocaleTimeString(locale, {
                                    hour12: false,
                                  }),
                                })
                              : dev.lastError
                          }
                        >
                          {dev.lastError}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </Card>

            {selectedDev && (
              <Card
                className="pl-quickrun-card"
                title={t("devices.quickRun.title", { name: selectedDev.name })}
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      setActiveDeviceId(selectedDev.deviceId);
                      navigate("automation", "installed");
                    }}
                  >
                    {t("devices.quickRun.goAutomation")}
                  </Button>
                }
              >
                {quickRunGroups.length === 0 ? (
                  <EmptyState
                    title={t("devices.quickRun.emptyTitle")}
                    detail={t("devices.quickRun.emptyDetail")}
                    action={
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => navigate("automation", "installed")}
                      >
                        {t("devices.quickRun.goAutomationBtn")}
                      </Button>
                    }
                  />
                ) : (
                  <div className="pl-quickrun-list">
                    {quickRunGroups.map((group) => (
                      <div key={group.key} className="pl-quickrun-group">
                        {group.groupTitle && (
                          <div className="pl-quickrun-group-head">
                            <div className="pl-quickrun-group-title">{group.groupTitle}</div>
                            {group.appName && <Badge tone="neutral">{group.appName}</Badge>}
                          </div>
                        )}
                        {group.items.map((item) => {
                          const st = quickRunState(item);
                          const key = `quick:${item.key}`;
                          return (
                            <div key={item.key} className="pl-quickrun-row">
                              <div className="pl-quickrun-row-main">
                                <div className="pl-quickrun-row-head">
                                  <div className="pl-quickrun-row-name" title={item.name}>
                                    {item.title}
                                  </div>
                                </div>
                                {(st.queuedCount > 0 || (!group.groupTitle && item.subtitle)) && (
                                  <div className="pl-quickrun-row-meta">
                                    {!group.groupTitle && item.subtitle && (
                                      <span className="pl-quickrun-row-sub">{item.subtitle}</span>
                                    )}
                                    {st.queuedCount > 0 && (
                                      <Badge tone="info" dot>
                                        <span className="tabular">
                                          {t("devices.quickRun.queuePos", {
                                            pos: st.queuePosition ?? 1,
                                          })}
                                        </span>
                                      </Badge>
                                    )}
                                  </div>
                                )}
                              </div>
                              <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
                                {hasScriptParams(item.schema) && (
                                  <Button
                                    size="sm"
                                    className="pl-quickrun-icon-btn"
                                    title={t("devices.quickRun.adjustParamsTitle")}
                                    aria-label={t("devices.quickRun.adjustParamsAria", {
                                      name: item.name,
                                    })}
                                    onClick={() => handleQuickRun(item, true)}
                                  >
                                    <SlidersHorizontal size={13} />
                                  </Button>
                                )}
                                {st.runningCount > 0 ? (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    className="pl-quickrun-icon-btn"
                                    title={st.stopLabel}
                                    aria-label={`${st.stopLabel} ${item.name}`}
                                    disabled={stoppingKey === key}
                                    onClick={() => void stopQuickRuns(key, st.runIds, item.name)}
                                  >
                                    <Square size={13} />
                                  </Button>
                                ) : st.queuedCount > 0 ? (
                                  <Button
                                    size="sm"
                                    className="pl-quickrun-icon-btn"
                                    title={t("devices.quickRun.removeFromQueueTitle")}
                                    aria-label={`${st.cancelQueueLabel} ${item.name}`}
                                    disabled={stoppingKey === key}
                                    onClick={() =>
                                      void stopQuickRuns(key, st.queuedRunIds, item.name, true)
                                    }
                                  >
                                    <X size={13} />
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    className="pl-quickrun-icon-btn"
                                    title={st.label}
                                    aria-label={`${st.label} ${item.name}`}
                                    disabled={st.busy}
                                    onClick={() => handleQuickRun(item)}
                                  >
                                    <Play size={13} />
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}
          </div>

          {/* 中栏：常驻交互式设备投屏与操控台 */}
          {selectedDev && (
            <div className="pl-device-stage-col">
              <Card>
                <header className="pl-stage-header">
                  <div className="pl-stage-identity">
                    <span
                      className="pl-status-dot"
                      data-state={
                        isStreamConnected ? "online" : isStreamOffline ? "offline" : undefined
                      }
                      title={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
                      aria-label={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
                    />
                    <h2 className="pl-stage-title" title={selectedDev.name}>
                      {selectedDev.name}
                    </h2>
                    {!isStreamConnected && <Badge tone="amber">{resolvedStreamStatus}</Badge>}
                    {selectedDev.platform === "android" &&
                      screenSummary &&
                      screenSummary.screenOn !== null && (
                        <Badge tone={screenSummary.screenOn === false ? "success" : "neutral"} dot>
                          {screenSummary.screenOn === false
                            ? t("devices.stage.screenOff")
                            : t("devices.stage.screenOn")}
                          {screenSummary.guardEnabled ? t("devices.stage.guarding") : ""}
                        </Badge>
                      )}
                    {selectedDev.platform === "ios" && iosPowerState && (
                      <Badge
                        tone={
                          !iosPowerState.isAwake ||
                          iosPowerState.locked ||
                          iosPowerState.manualLocked
                            ? "warn"
                            : "success"
                        }
                        dot
                      >
                        {!iosPowerState.isAwake ||
                        iosPowerState.locked ||
                        iosPowerState.manualLocked
                          ? iosPowerState.manualLocked
                            ? t("devices.stage.iosManualLocked")
                            : t("devices.stage.iosLocked")
                          : t("devices.stage.iosUnlocked")}
                      </Badge>
                    )}
                  </div>
                  <div className="pl-stage-actions">
                    <div className="pl-stage-icon-group">
                      <div className="pl-toolbox-wrap" ref={toolboxRef}>
                        <button
                          type="button"
                          className="pl-stage-icon-btn"
                          data-active={toolboxOpen || hasActiveTool ? "true" : undefined}
                          aria-haspopup="menu"
                          aria-expanded={toolboxOpen}
                          title={t("devices.toolbox.title")}
                          aria-label={t("devices.toolbox.title")}
                          onClick={() => setToolboxOpen((v) => !v)}
                        >
                          <Wrench size={14} />
                          {hasActiveTool && <span className="pl-toolbox-dot" aria-hidden="true" />}
                        </button>
                        {toolboxOpen && (
                          <div className="pl-toolbox-menu" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              onClick={() => {
                                setToolboxOpen(false);
                                screenConsoleRef.current?.openTools();
                              }}
                            >
                              <Crosshair size={14} />
                              <span>{t("devices.toolbox.inspect")}</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              disabled={capturingScreenshot}
                              onClick={() => {
                                setToolboxOpen(false);
                                if (capturingScreenshot) return;
                                setCapturingScreenshot(true);
                                void api
                                  .fetchScreenshotBlob(selectedDev.deviceId)
                                  .then(({ blob, mime }) => {
                                    const ext = mime.includes("png") ? "png" : "jpg";
                                    const safeId = selectedDev.deviceId.replace(
                                      /[^a-zA-Z0-9._-]/g,
                                      "_",
                                    );
                                    const stamp = new Date()
                                      .toISOString()
                                      .replace(/[:.]/g, "-")
                                      .slice(0, 19);
                                    const url = URL.createObjectURL(blob);
                                    const a = document.createElement("a");
                                    a.href = url;
                                    a.download = `pilotlight-${safeId}-${stamp}.${ext}`;
                                    a.click();
                                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                                    pushToast(t("devices.tools.savedFullToast"), {
                                      tone: "success",
                                      detail: a.download,
                                    });
                                  })
                                  .catch((err) =>
                                    pushToast(t("devices.toolbox.screenshotFailed"), {
                                      tone: "danger",
                                      detail: err instanceof Error ? err.message : String(err),
                                    }),
                                  )
                                  .finally(() => setCapturingScreenshot(false));
                              }}
                            >
                              <Camera size={14} />
                              <span>{t("devices.toolbox.screenshot")}</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              disabled={streamPaused}
                              data-active={
                                toolboxState.recording || toolboxState.recorderOpen
                                  ? "true"
                                  : undefined
                              }
                              onClick={() => {
                                setToolboxOpen(false);
                                screenConsoleRef.current?.toggleRecorder();
                              }}
                            >
                              <CircleDot
                                size={14}
                                style={
                                  toolboxState.recording
                                    ? { color: "var(--status-danger, #ef4444)" }
                                    : undefined
                                }
                              />
                              <span>
                                {toolboxState.recording
                                  ? t("devices.toolbox.recordStop")
                                  : t("devices.toolbox.record")}
                              </span>
                              {(toolboxState.recording || toolboxState.recorderOpen) && (
                                <span className="pl-toolbox-item-badge">
                                  {t("devices.toolbox.activeTag")}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              disabled={streamPaused}
                              data-active={toolboxState.probeOpen ? "true" : undefined}
                              onClick={() => {
                                setToolboxOpen(false);
                                screenConsoleRef.current?.toggleProbe();
                              }}
                            >
                              <Compass size={14} />
                              <span>{t("devices.toolbox.probe")}</span>
                              {toolboxState.probeOpen && (
                                <span className="pl-toolbox-item-badge">
                                  {t("devices.toolbox.activeTag")}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              disabled={streamPaused || toolboxState.xrayLoading}
                              data-active={toolboxState.xrayActive ? "true" : undefined}
                              onClick={() => {
                                setToolboxOpen(false);
                                screenConsoleRef.current?.toggleXray();
                              }}
                            >
                              <ScanSearch size={14} />
                              <span>{t("devices.toolbox.xray")}</span>
                              {toolboxState.xrayActive && (
                                <span className="pl-toolbox-item-badge">
                                  {t("devices.toolbox.activeTag")}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              disabled={streamPaused}
                              data-active={toolboxState.templatePickerOpen ? "true" : undefined}
                              onClick={() => {
                                setToolboxOpen(false);
                                screenConsoleRef.current?.toggleTemplatePicker();
                              }}
                            >
                              <Crop size={14} />
                              <span>{t("devices.toolbox.template")}</span>
                              {toolboxState.templatePickerOpen && (
                                <span className="pl-toolbox-item-badge">
                                  {t("devices.toolbox.activeTag")}
                                </span>
                              )}
                            </button>
                            {selectedDev.platform === "android" && (
                              <button
                                type="button"
                                role="menuitem"
                                className="pl-toolbox-item"
                                disabled={streamPaused}
                                data-active={toolboxState.logcatOpen ? "true" : undefined}
                                onClick={() => {
                                  setToolboxOpen(false);
                                  screenConsoleRef.current?.toggleLogcat();
                                }}
                              >
                                <Terminal size={14} />
                                <span>{t("devices.toolbox.logcat")}</span>
                                {toolboxState.logcatOpen && (
                                  <span className="pl-toolbox-item-badge">
                                    {t("devices.toolbox.activeTag")}
                                  </span>
                                )}
                              </button>
                            )}
                            <div className="pl-toolbox-divider" aria-hidden="true" />
                            <button
                              type="button"
                              role="menuitem"
                              className="pl-toolbox-item"
                              data-active={diagOpen ? "true" : undefined}
                              onClick={() => {
                                setToolboxOpen(false);
                                setDiagOpen((v) => !v);
                              }}
                            >
                              <HeartPulse size={14} />
                              <span>
                                {diagOpen
                                  ? t("devices.stage.diagCollapse")
                                  : t("devices.stage.diagLabel")}
                              </span>
                              {diagOpen && (
                                <span className="pl-toolbox-item-badge">
                                  {t("devices.toolbox.activeTag")}
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="pl-stage-icon-btn"
                        title={t("devices.stage.fullscreenTitle")}
                        aria-label={t("devices.console.fullscreenTitle")}
                        onClick={() => screenConsoleRef.current?.enterFullscreen()}
                      >
                        <Maximize2 size={14} />
                      </button>
                    </div>
                  </div>
                </header>
                {diagOpen && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
                      <div className="pl-row" style={{ flexWrap: "wrap" }}>
                        <span className="muted mono" style={{ fontSize: 12 }}>
                          {selectedDev.deviceId} · {selectedDev.transportAddr}
                        </span>
                        {selectedHealth && (
                          <>
                            <Badge
                              tone={
                                selectedHealth.adbState === "online"
                                  ? "success"
                                  : selectedHealth.adbState === "unauthorized"
                                    ? "warn"
                                    : "danger"
                              }
                            >
                              {t("devices.diag.connLabel")}
                              {selectedHealth.adbState === "online"
                                ? t("devices.diag.online")
                                : selectedHealth.adbState === "unauthorized"
                                  ? t("devices.diag.unauthorized")
                                  : selectedHealth.adbState === "offline"
                                    ? t("devices.diag.offline")
                                    : selectedHealth.adbState}
                            </Badge>
                            <Badge tone={selectedHealth.ocrOk ? "success" : "danger"}>
                              {t("devices.diag.ocrLabel")}
                              {selectedHealth.ocrOk
                                ? `${selectedHealth.ocrLatencyMs}ms`
                                : t("devices.diag.offline")}
                            </Badge>
                          </>
                        )}
                      </div>
                      <div className="pl-row" style={{ flexWrap: "wrap" }}>
                        <Button
                          size="sm"
                          disabled={diagBusy !== null}
                          onClick={() => void checkHealth(selectedDev.deviceId)}
                        >
                          <HeartPulse size={12} />{" "}
                          {diagBusy === "health"
                            ? t("common.processing")
                            : t("devices.diag.checkConn")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={diagBusy !== null}
                          onClick={() => void runOcrTest(selectedDev.deviceId)}
                        >
                          <Search size={12} />{" "}
                          {diagBusy === "ocrTest"
                            ? t("common.processing")
                            : t("devices.diag.testOcr")}
                        </Button>
                        {selectedDev.platform === "android" && (
                          <>
                            <Button
                              size="sm"
                              disabled={diagBusy !== null}
                              onClick={() => {
                                if (diagBusy) return;
                                setDiagBusy("ensureOcr");
                                void api
                                  .ensureDeviceOcr(selectedDev.deviceId, false)
                                  .then(() =>
                                    pushToast(t("devices.diag.ocrReady"), { tone: "success" }),
                                  )
                                  .catch((e) =>
                                    pushToast(t("devices.diag.ocrStartFailed"), {
                                      tone: "danger",
                                      detail: String(e),
                                    }),
                                  )
                                  .finally(() => setDiagBusy(null));
                              }}
                            >
                              <Sparkles size={12} />{" "}
                              {diagBusy === "ensureOcr"
                                ? t("common.processing")
                                : t("devices.diag.ensureOcr")}
                            </Button>
                            <Button
                              size="sm"
                              disabled={diagBusy !== null}
                              onClick={() => {
                                if (diagBusy) return;
                                setDiagBusy("updateOcr");
                                void api
                                  .ensureDeviceOcr(selectedDev.deviceId, true)
                                  .then((res) =>
                                    pushToast(t("devices.diag.ocrUpdated"), {
                                      tone: "success",
                                      detail: res.host,
                                    }),
                                  )
                                  .catch((e) =>
                                    pushToast(t("devices.diag.ocrRestartFailed"), {
                                      tone: "danger",
                                      detail: String(e),
                                    }),
                                  )
                                  .finally(() => setDiagBusy(null));
                              }}
                            >
                              <RefreshCw size={12} />{" "}
                              {diagBusy === "updateOcr"
                                ? t("common.processing")
                                : t("devices.diag.updateOcr")}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                    {ocrResult && (
                      <pre className="pl-log-box" style={{ whiteSpace: "pre-wrap", margin: 0 }}>
                        {ocrResult}
                      </pre>
                    )}
                  </div>
                )}

                {selectedDev.platform === "android" && !HAS_WEBCODECS && (
                  <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                    {t("devices.stage.noWebCodecsNotice")}
                  </p>
                )}

                {devices.length > 1 && (
                  <div className="pl-sync-bar" aria-label={t("devices.stage.syncAria")}>
                    <span className="pl-row" style={{ gap: 4, color: "var(--text-secondary)" }}>
                      <Radio size={12} />
                      <span>{t("devices.stage.syncTo")}</span>
                    </span>
                    {devices
                      .filter((d) => d.deviceId !== selectedDev.deviceId)
                      .map((d) => {
                        const checked = syncTargetIds.includes(d.deviceId);
                        return (
                          <button
                            key={d.deviceId}
                            type="button"
                            className="pl-filter-chip"
                            data-active={checked ? "true" : undefined}
                            onClick={() => toggleSyncTarget(d.deviceId)}
                          >
                            {d.name}
                          </button>
                        );
                      })}
                    {syncTargetIds.filter((id) => id !== selectedDev.deviceId).length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        style={{ height: 24, minHeight: 24, padding: "0 6px" }}
                        onClick={() => setSyncTargetIds([])}
                      >
                        {t("devices.stage.clearSync")}
                      </Button>
                    )}
                  </div>
                )}

                <DeviceScreenConsole
                  ref={screenConsoleRef}
                  deviceId={selectedDev.deviceId}
                  platform={selectedDev.platform}
                  active={!monitorOpen}
                  variant="workbench"
                  iosCastMode={appConfig?.iosCast?.mode ?? "poll"}
                  iosAutoUnlock={appConfig?.iosCast?.autoUnlock !== false}
                  clipboardSyncEnabled={clipboardSyncEnabled}
                  holdScrcpy
                  hasActiveRun={Boolean(deviceActiveRun)}
                  syncTargetIds={syncTargetIds}
                  onStatusChange={setStreamStatus}
                  onPausedChange={setStreamPaused}
                  onToolboxStateChange={setToolboxState}
                  onScreenSummaryChange={setScreenSummary}
                  onIosPowerChange={setIosPowerState}
                  onOcrTest={(id) => void runOcrTest(id)}
                  onOpenSettings={() => navigate("settings", "casting")}
                  onScriptCreated={() => {
                    void loadAux();
                  }}
                  onNotify={pushToast}
                />
              </Card>
            </div>
          )}

          {/* 右栏 / 中屏底栏：实时运行日志 */}
          {selectedDev && (
            <div className="pl-device-logs-col">
              <Card
                title={
                  <span className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                    <Activity size={15} />
                    <span>{t("devices.logs.title")}</span>
                  </span>
                }
                action={
                  <div className="pl-stage-icon-group">
                    <div className="pl-toolbox-wrap" ref={logLevelMenuRef}>
                      <button
                        type="button"
                        className="pl-stage-icon-btn pl-stage-pill-select-btn"
                        data-active={
                          logLevelMenuOpen || logLevelFilter !== "standard" ? "true" : undefined
                        }
                        aria-haspopup="menu"
                        aria-expanded={logLevelMenuOpen}
                        aria-label={t("devices.logs.levelFilterAria")}
                        title={t("devices.logs.levelFilterAria")}
                        onClick={() => setLogLevelMenuOpen((v) => !v)}
                      >
                        <span>
                          {t(
                            LOG_LEVEL_FILTER_OPTIONS.find((o) => o.value === logLevelFilter)
                              ?.labelKey ?? "logs.filter.standard",
                          )}
                        </span>
                        <ChevronDown size={12} />
                      </button>
                      {logLevelMenuOpen && (
                        <div className="pl-toolbox-menu" role="menu" style={{ minWidth: 140 }}>
                          {LOG_LEVEL_FILTER_OPTIONS.map((opt) => {
                            const active = opt.value === logLevelFilter;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                className="pl-toolbox-item"
                                data-active={active ? "true" : undefined}
                                onClick={() => {
                                  setLogLevelFilter(opt.value);
                                  setLogLevelMenuOpen(false);
                                }}
                              >
                                <span style={{ flex: 1 }}>{t(opt.labelKey)}</span>
                                {active && <Check size={13} aria-hidden="true" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="pl-stage-icon-btn"
                      title={t("devices.logs.copyBtn")}
                      aria-label={t("devices.logs.copyBtn")}
                      onClick={() => {
                        const text = deviceLogRows
                          .map(
                            (evt) =>
                              `[${new Date(evt.ts).toLocaleTimeString(locale, { hour12: false })}] ${evt.line}`,
                          )
                          .join("\n");
                        if (!text) return;
                        void navigator.clipboard
                          ?.writeText(text)
                          .then(() => pushToast(t("devices.logs.copiedToast"), { tone: "success" }))
                          .catch(() => {});
                      }}
                    >
                      <ClipboardCopy size={14} />
                    </button>
                    <button
                      type="button"
                      className="pl-stage-icon-btn"
                      title={t("devices.logs.clearBtn")}
                      aria-label={t("devices.logs.clearBtn")}
                      onClick={() => setLogClearedAt(Date.now())}
                    >
                      <Eraser size={14} />
                    </button>
                  </div>
                }
              >
                {(deviceActiveRun || lastDeviceRun) && (
                  <div
                    className="pl-log-run-banner"
                    title={deviceActiveRun?.label ?? lastDeviceRun?.label}
                  >
                    {deviceActiveRun
                      ? `${deviceActiveRun.label} · ${formatRunElapsed(deviceActiveRun.startedAt, nowMs)}`
                      : `${lastDeviceRun?.label ?? ""}${
                          lastDeviceRun?.finishedAt
                            ? t("devices.logs.elapsedPrefix", {
                                time: formatRunElapsed(
                                  lastDeviceRun.startedAt,
                                  lastDeviceRun.finishedAt,
                                ),
                              })
                            : ""
                        }`}
                  </div>
                )}
                <DeviceQueuePanel
                  deviceId={selectedDev.deviceId}
                  deviceName={selectedDev.name}
                  compact
                  collapsible
                />
                <LiveLogViewer
                  logs={deviceLogRows}
                  showDetails={logLevelFilter === "debug"}
                  hideRedundantScriptTag
                  fillHeight
                  minHeight={360}
                  maxHeight="58dvh"
                  ariaLabel={t("devices.logs.viewerAria")}
                  emptyText={
                    deviceActiveRun ? t("devices.logs.emptyRunning") : t("devices.logs.emptyIdle")
                  }
                />
              </Card>
            </div>
          )}
        </div>
      )}

      {/* 扫描结果弹窗 */}
      <Modal
        open={scanModalOpen}
        title={t("devices.scan.modalTitle", { count: scanned.length })}
        onClose={() => setScanModalOpen(false)}
        footer={
          <>
            <Button onClick={() => void handleScan()} disabled={scanning}>
              <RefreshCw size={13} />{" "}
              {scanning ? t("devices.page.scanning") : t("devices.scan.rescan")}
            </Button>
            <Button variant="primary" onClick={() => setScanModalOpen(false)}>
              {t("common.close")}
            </Button>
          </>
        }
      >
        {scanned.length === 0 ? (
          <EmptyState title={t("devices.scan.emptyTitle")} detail={t("devices.scan.emptyDetail")} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {scanned.map((s) => (
              <div
                key={`${s.platform}-${s.transportAddr}`}
                className="pl-between"
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="pl-row" style={{ flexWrap: "wrap" }}>
                    <strong>{s.suggestedName}</strong>
                    <Badge tone={s.platform === "ios" ? "info" : "amber"}>
                      {formatPlatform(s.platform)}
                    </Badge>
                    <Badge
                      tone={
                        s.state === "online"
                          ? "success"
                          : s.state === "unauthorized"
                            ? "warn"
                            : "danger"
                      }
                    >
                      {s.state === "online"
                        ? t("devices.diag.online")
                        : s.state === "unauthorized"
                          ? t("devices.diag.unauthorized")
                          : s.state}
                    </Badge>
                  </div>
                  <div className="muted mono" style={{ fontSize: 12 }}>
                    {s.transportAddr}
                  </div>
                  {s.state === "unauthorized" && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--status-warn)",
                        marginTop: 4,
                      }}
                    >
                      {t("devices.scan.unauthorizedHint")}
                    </div>
                  )}
                </div>
                <Button size="sm" variant="primary" onClick={() => openCreate(s)}>
                  {s.resolvedDeviceId
                    ? t("devices.scan.updateConfig")
                    : t("devices.scan.addDevice")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={formOpen}
        title={editing ? t("devices.form.editTitle") : t("devices.form.addTitle")}
        onClose={() => {
          if (savingDevice) return;
          setFormOpen(false);
          resetFormProbeState();
        }}
        footer={
          <>
            {editing && (
              <Button
                variant="danger"
                disabled={savingDevice}
                style={{ marginRight: "auto" }}
                onClick={() => {
                  const target = devices.find((d) => d.deviceId === deviceId);
                  if (target) {
                    setFormOpen(false);
                    resetFormProbeState();
                    setConfirmDelete(target);
                  }
                }}
              >
                <Trash2 size={13} /> {t("devices.form.deleteBtn")}
              </Button>
            )}
            <Button
              disabled={savingDevice}
              onClick={() => {
                setFormOpen(false);
                resetFormProbeState();
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="primary" disabled={savingDevice} onClick={() => void submitForm()}>
              {savingDevice ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        <label className="pl-field">
          <span className="pl-label">{t("devices.form.deviceIdLabel")}</span>
          <input
            className="pl-input mono"
            value={deviceId}
            disabled={editing}
            onChange={(e) => setDeviceId(e.target.value)}
            placeholder={t("devices.form.deviceIdPlaceholder")}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("devices.form.nameLabel")}</span>
          <input
            className="pl-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("devices.form.namePlaceholder")}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("devices.form.platformLabel")}</span>
          <select
            className="pl-select"
            value={platform}
            onChange={(e) => {
              setPlatform(e.target.value as DevicePlatform);
              setProbeResult(null);
            }}
          >
            <option value="android">Android (ADB + Scrcpy)</option>
            <option value="ios">iOS (Swipt)</option>
          </select>
        </label>
        <div className="pl-field">
          <span className="pl-label">{t("devices.form.addrLabel")}</span>
          <div className="pl-row" style={{ gap: 8 }}>
            <input
              className="pl-input mono"
              style={{ flex: 1 }}
              value={transportAddr}
              onChange={(e) => {
                setTransportAddr(e.target.value);
                setProbeResult(null);
              }}
              placeholder={
                platform === "android"
                  ? t("devices.form.addrPlaceholderAndroid")
                  : t("devices.form.addrPlaceholderIos")
              }
            />
            <Button
              type="button"
              disabled={probing || !transportAddr.trim()}
              onClick={() => void runProbe()}
            >
              <PlugZap size={13} />{" "}
              {probing ? t("devices.form.probing") : t("devices.form.testConn")}
            </Button>
          </div>
        </div>

        {probeResult && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              border:
                probeResult.state === "online"
                  ? "1px solid var(--status-success)"
                  : probeResult.state === "unauthorized"
                    ? "1px solid var(--status-warn)"
                    : "1px solid var(--status-danger)",
              background: "var(--bg-elevated)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 12.5,
            }}
          >
            <div className="pl-between" style={{ gap: 8 }}>
              <div className="pl-row" style={{ gap: 6 }}>
                {probeResult.state === "online" ? (
                  <CheckCircle2 size={15} style={{ color: "var(--status-success)" }} />
                ) : probeResult.state === "unauthorized" ? (
                  <ShieldAlert size={15} style={{ color: "var(--status-warn)" }} />
                ) : (
                  <XCircle size={15} style={{ color: "var(--status-danger)" }} />
                )}
                <strong>
                  {probeResult.state === "online"
                    ? t("devices.form.probeOnlineTitle", { ms: probeResult.latencyMs })
                    : probeResult.state === "unauthorized"
                      ? t("devices.form.probeUnauthTitle")
                      : t("devices.form.probeFailTitle")}
                </strong>
              </div>
              {probeResult.state === "unauthorized" && authPolling && (
                <Badge tone="warn" dot pulse>
                  {t("devices.form.authPolling")}
                </Badge>
              )}
            </div>
            <div className="muted">{probeResult.message}</div>
            {probeResult.state === "unauthorized" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
                <div style={{ lineHeight: 1.5 }}>
                  {t("devices.form.authStep1Prefix")}
                  <strong>{t("devices.form.authStep1Allow")}</strong>
                  {t("devices.form.authStep1Suffix")}
                  <br />
                  {t("devices.form.authStep2")}
                </div>
                <div className="pl-row">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={probing}
                    onClick={() => void runProbe()}
                  >
                    <RefreshCw size={12} /> {t("devices.form.recheckAuth")}
                  </Button>
                </div>
              </div>
            )}
            {probeResult.state !== "online" &&
              probeResult.state !== "unauthorized" &&
              platform === "android" && (
                <div className="muted" style={{ fontSize: 12 }}>
                  {t("devices.form.probeHint")}
                </div>
              )}
          </div>
        )}

        {platform === "android" && (
          <div style={{ marginTop: 4 }}>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPairOpen((v) => !v)}>
              <Link2 size={13} />{" "}
              {pairOpen ? t("devices.form.pairCollapse") : t("devices.form.pairExpand")}
            </Button>
            {pairOpen && (
              <div
                style={{
                  marginTop: 6,
                  padding: 10,
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div className="muted" style={{ fontSize: 12 }}>
                  {t("devices.form.pairGuide")}
                </div>
                <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <input
                    className="pl-input mono"
                    style={{ flex: 2, minWidth: 160 }}
                    value={pairAddr}
                    onChange={(e) => setPairAddr(e.target.value)}
                    placeholder={t("devices.form.pairAddrPlaceholder")}
                  />
                  <input
                    className="pl-input mono"
                    style={{ flex: 1, minWidth: 100 }}
                    value={pairingCode}
                    onChange={(e) => setPairingCode(e.target.value)}
                    placeholder={t("devices.form.pairCodePlaceholder")}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={pairing || !pairAddr.trim() || !pairingCode.trim()}
                    onClick={() => void runPair()}
                  >
                    {pairing ? t("devices.form.pairing") : t("devices.form.pairBtn")}
                  </Button>
                </div>
                {pairResult && (
                  <div
                    style={{
                      fontSize: 12,
                      color: pairResult.ok ? "var(--status-success)" : "var(--status-danger)",
                    }}
                  >
                    {pairResult.message}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(paramRunModal)}
        title={t("devices.paramModal.title", { name: paramRunModal?.displayName ?? "" })}
        onClose={() => setParamRunModal(null)}
        footer={
          <>
            {paramRunModal && (
              <Button
                onClick={() => setParamRunValues(buildDefaultScriptParams(paramRunModal.schema))}
              >
                {t("devices.paramModal.resetDefault")}
              </Button>
            )}
            <Button onClick={() => setParamRunModal(null)}>{t("common.cancel")}</Button>
            {(() => {
              const modalItem = paramRunModal
                ? {
                    key: paramRunModal.storageKey,
                    scriptId: paramRunModal.scriptId,
                    entryId: paramRunModal.entryId,
                    name: paramRunModal.displayName,
                    schema: paramRunModal.schema,
                  }
                : null;
              const st = modalItem
                ? quickRunState(modalItem, t("devices.paramModal.runNow"))
                : null;
              const key = `modal:${paramRunModal?.storageKey ?? ""}`;
              if (st && st.runningCount > 0 && modalItem) {
                return (
                  <Button
                    variant="danger"
                    disabled={stoppingKey === key}
                    onClick={() => void stopQuickRuns(key, st.runIds, modalItem.name)}
                  >
                    <Square size={13} /> {st.stopLabel}
                  </Button>
                );
              }
              if (st && st.queuedCount > 0 && modalItem) {
                return (
                  <Button
                    title={t("devices.quickRun.removeFromQueueTitle")}
                    disabled={stoppingKey === key}
                    onClick={() => void stopQuickRuns(key, st.queuedRunIds, modalItem.name, true)}
                  >
                    <X size={13} /> {t("devices.paramModal.cancelQueue")}
                  </Button>
                );
              }
              return (
                <Button
                  variant="primary"
                  disabled={paramRunning || Boolean(st?.busy)}
                  onClick={() => void confirmParameterizedRun()}
                >
                  <Play size={13} />{" "}
                  {paramRunning
                    ? t("devices.paramModal.starting")
                    : (st?.label ?? t("devices.paramModal.runNow"))}
                </Button>
              );
            })()}
          </>
        }
      >
        {paramRunModal && (
          <ScriptParamsForm
            schema={paramRunModal.schema}
            value={paramRunValues}
            onChange={setParamRunValues}
          />
        )}
      </Modal>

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
