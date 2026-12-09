import type { AppConfig, DevicePlatform, LogEvent } from "@pilot/contracts";
import {
  Activity,
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  Edit3,
  Eraser,
  HeartPulse,
  History,
  LayoutGrid,
  Link2,
  Maximize2,
  Monitor,
  Play,
  PlugZap,
  Plus,
  Radio,
  RefreshCw,
  Scan,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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

function runStatusMeta(status: RunSummaryItem["status"]): {
  label: string;
  tone: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
} {
  switch (status) {
    case "queued":
      return { label: "排队中", tone: "info" };
    case "success":
      return { label: "已完成", tone: "success" };
    case "failed":
      return { label: "执行失败", tone: "danger" };
    case "stopped":
      return { label: "已停止", tone: "warn" };
    default:
      return { label: "运行中", tone: "amber" };
  }
}

export function DevicesPage() {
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
  const [confirmDelete, setConfirmDelete] = useState<FleetDeviceItem | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<DeviceProbePayload | null>(null);
  const [authPolling, setAuthPolling] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairAddr, setPairAddr] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairResult, setPairResult] = useState<DevicePairPayload | null>(null);

  const [streamStatus, setStreamStatus] = useState("未连接");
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
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [stoppingRun, setStoppingRun] = useState(false);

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
    setOcrResult("");
    setLogClearedAt(0);
    if (iosCastDisabled) {
      setStreamStatus("iOS 投屏已关闭");
    }
  }, [selectedDev?.deviceId, iosCastDisabled]);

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
              pushToast("手机已完成授权，连接成功", { tone: "success", detail: res.resolvedAddr });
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
  }, [formOpen, platform, probeResult?.state, transportAddr, pushToast]);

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
      pushToast(`扫描发现 ${res.items.length} 台设备`, { tone: "info" });
    } catch (err) {
      pushToast("扫描设备失败", {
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
      pushToast("请先填写连接地址", { tone: "warn" });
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
        pushToast("连接测试成功", {
          tone: "success",
          detail: `${res.resolvedAddr} · ${res.latencyMs}ms`,
        });
      } else if (res.state === "unauthorized") {
        pushToast("请在手机屏幕上点击「允许」", { tone: "warn", detail: res.message });
      } else {
        pushToast("连接测试失败", { tone: "danger", detail: res.message });
      }
    } catch (err) {
      pushToast("测试连接请求失败", {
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
      pushToast("请填写配对地址与 6 位配对码", { tone: "warn" });
      return;
    }
    setPairing(true);
    setPairResult(null);
    try {
      const res = await api.pairDevice({ pairAddr: addr, pairingCode: code });
      setPairResult(res);
      if (res.ok) {
        pushToast("无线调试配对成功", {
          tone: "success",
          detail: "请在上方填写设备「IP 地址和端口」并点击测试连接",
        });
      } else {
        pushToast("配对失败", { tone: "danger", detail: res.message });
      }
    } catch (err) {
      pushToast("配对请求失败", {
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
    try {
      if (editing) {
        await api.updateDevice(deviceId, { name, platform, transportAddr });
        pushToast("设备配置已更新", { tone: "success" });
      } else {
        await api.createDevice({ deviceId, name, platform, transportAddr });
        pushToast("设备已添加", { tone: "success" });
        setSelectedId(deviceId);
      }
      setFormOpen(false);
      resetFormProbeState();
      await refreshDevices();
    } catch (err) {
      pushToast("保存设备失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const checkHealth = async (id: string) => {
    try {
      const h = await api.getDeviceHealth(id);
      setHealthMap((prev) => ({ ...prev, [id]: h }));
      void refreshDevices();
      if (h.adbState === "unauthorized") {
        pushToast("设备待授权：请在手机屏幕上点击「允许」USB / 无线调试", { tone: "warn" });
      } else {
        pushToast(`连接状态：${h.adbState === "online" ? "在线" : h.adbState}`, {
          tone: h.adbState === "online" ? "success" : "danger",
        });
      }
    } catch (err) {
      pushToast("探活检查失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const runOcrTest = async (id: string) => {
    try {
      const res = await api.testDeviceOcr(id);
      setDiagOpen(true);
      const degraded = res.warnings?.find((w) => w.code === "NO_COORDINATES");
      const engine = res.engine ? `${res.engine.provider}/${res.engine.name}` : res.backend;
      const header = degraded
        ? `识别引擎: ${engine} · 耗时 ${res.latencyMs}ms · 服务未返回坐标，仅 ${res.unpositionedText?.length ?? 0} 行纯文本`
        : `识别引擎: ${engine} · 耗时 ${res.latencyMs}ms · 识别 ${res.nodeCount} 条文本`;
      setOcrResult(
        `${header}\n${res.nodes
          .slice(0, 12)
          .map((n) => n.text)
          .join(
            " | ",
          )}${res.unpositionedText?.length ? `\n仅文本: ${res.unpositionedText.slice(0, 12).join(" | ")}` : ""}`,
      );
      if (degraded) {
        pushToast("识别成功，但当前 OCR 服务不返回坐标（无法点击定位）", { tone: "warn" });
      } else {
        pushToast(`画面文字识别成功 (${res.nodeCount} 条)`, { tone: "success" });
      }
    } catch (err) {
      pushToast("文字识别失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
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
    (item: Pick<(typeof quickRunItems)[number], "scriptId" | "entryId">, baseLabel = "运行") => {
      if (!selectedDev) {
        return {
          busy: false,
          label: baseLabel,
          runIds: [] as string[],
          runningCount: 0,
          queuedRunIds: [] as string[],
          queuedCount: 0,
          queuePosition: undefined as number | undefined,
          stopLabel: baseLabel,
          cancelQueueLabel: "取消",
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
        label: runButtonLabel({ runningCount, pending, deviceCount: 1, baseLabel }),
        stopLabel: stopButtonLabel(runningCount),
        cancelQueueLabel: cancelQueueButtonLabel({
          queuedCount,
          singleDevice: true,
        }),
      };
    },
    [activeRuns, queuedRuns, isRunPending, selectedDev],
  );

  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const stopQuickRuns = useCallback(
    async (key: string, runIds: string[], name: string, isQueued = false) => {
      if (runIds.length === 0) return;
      setStoppingKey(key);
      try {
        const { stopped, failed } = await stopScopeRuns(
          runIds,
          isQueued ? "从待执行队列移出" : "用户取消脚本执行",
        );
        if (failed > 0) {
          pushToast(isQueued ? "取消排队未全部成功" : "停止未全部成功", {
            tone: "warn",
            detail: `已处理 ${stopped} 个，失败 ${failed} 个：${name}`,
          });
        } else {
          pushToast(isQueued ? `已取消排队「${name}」` : `已停止「${name}」`, { tone: "info" });
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns],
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
        const pos = res.item.queuePosition ? `排第 ${res.item.queuePosition} 位` : "已进入队列";
        pushToast(`已加入队列「${item.name}」`, {
          tone: "info",
          detail: `${selectedDev.name} · ${pos}`,
        });
      } else {
        pushToast(`已启动「${item.name}」`, { tone: "success", detail: selectedDev.name });
      }
      await refreshStatus();
    } catch (err) {
      pushToast("启动失败", { tone: "danger", detail: String(err) });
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

  return (
    <>
      <PageHeader
        title="设备工作台"
        subtitle="多端设备管理、实时投屏操控、群控同步与监控墙"
        actions={
          devices.length > 0 ? (
            <div className="pl-segmented" role="tablist" aria-label="设备视图切换">
              <button
                type="button"
                role="tab"
                className="pl-segmented-btn"
                aria-selected={viewMode === "workbench"}
                data-active={viewMode === "workbench" ? "true" : undefined}
                onClick={() => setViewMode("workbench")}
              >
                <span className="pl-row" style={{ gap: 5 }}>
                  <Monitor size={13} /> 单机工作台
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
                  <LayoutGrid size={13} /> 监控墙 ({devices.length})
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
            title="暂无已连接设备"
            detail="点击下方「扫描设备」自动发现局域网 ADB 设备，或手动填写 Android / iOS 设备地址。"
            action={
              <div className="pl-row">
                <Button onClick={() => void handleScan()} disabled={scanning}>
                  <Scan size={14} /> {scanning ? "扫描中..." : "扫描设备"}
                </Button>
                <Button variant="primary" onClick={() => openCreate()}>
                  <Plus size={14} /> 手动添加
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
              title={`设备 (${devices.length})`}
              action={
                <div className="pl-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    title="扫描在线设备"
                    disabled={scanning}
                    onClick={() => void handleScan()}
                  >
                    <Scan size={12} /> {scanning ? "扫描中" : "扫描"}
                  </Button>
                  <Button size="sm" variant="primary" title="添加设备" onClick={() => openCreate()}>
                    <Plus size={12} /> 添加
                  </Button>
                </div>
              }
            >
              <div className="pl-device-list-col" aria-label="设备列表">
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
                              待人工处理
                            </Badge>
                          ) : (
                            <Badge
                              tone={isRunning ? "amber" : hasConnError ? "danger" : "success"}
                              dot
                              pulse={isRunning}
                            >
                              {isRunning ? "运行中" : hasConnError ? "连接异常" : "空闲"}
                            </Badge>
                          )}
                          {devQueuedCount > 0 && (
                            <Badge tone="info" dot>
                              排队 {devQueuedCount}
                            </Badge>
                          )}
                        </div>
                        <div className="pl-row" style={{ gap: 2 }}>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={`编辑 ${dev.name}`}
                            aria-label={`编辑 ${dev.name}`}
                            style={{ padding: "2px 6px", minHeight: 24 }}
                            onClick={() => openEdit(dev)}
                          >
                            <Edit3 size={12} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={`删除 ${dev.name}`}
                            aria-label={`删除 ${dev.name}`}
                            style={{
                              padding: "2px 6px",
                              minHeight: 24,
                              color: "var(--danger, #dc2626)",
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
                              ? `${dev.lastError}（将于 ${new Date(dev.nextRetryAt).toLocaleTimeString("zh-CN", { hour12: false })} 自动静默重试探测）`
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
                title={`快捷运行 (${selectedDev.name})`}
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      setActiveDeviceId(selectedDev.deviceId);
                      navigate("automation", "installed");
                    }}
                  >
                    去自动化库
                  </Button>
                }
              >
                {quickRunGroups.length === 0 ? (
                  <EmptyState
                    title="暂无匹配该设备的启用脚本"
                    detail="前往「自动化」安装脚本或启用适配当前平台的任务。"
                    action={
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => navigate("automation", "installed")}
                      >
                        前往自动化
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
                                          队列 #{st.queuePosition ?? 1}
                                        </span>
                                      </Badge>
                                    )}
                                  </div>
                                )}
                              </div>
                              <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
                                {st.runningCount > 0 ? (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    className="pl-quickrun-action-btn"
                                    disabled={stoppingKey === key}
                                    onClick={() => void stopQuickRuns(key, st.runIds, item.name)}
                                  >
                                    <Square size={12} /> {st.stopLabel}
                                  </Button>
                                ) : st.queuedCount > 0 ? (
                                  <Button
                                    size="sm"
                                    className="pl-quickrun-action-btn"
                                    title="点击移出队列"
                                    disabled={stoppingKey === key}
                                    onClick={() =>
                                      void stopQuickRuns(key, st.queuedRunIds, item.name, true)
                                    }
                                  >
                                    <X size={12} /> {st.cancelQueueLabel}
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    className="pl-quickrun-action-btn"
                                    disabled={st.busy}
                                    onClick={() => handleQuickRun(item)}
                                  >
                                    <Play size={12} /> {st.label}
                                  </Button>
                                )}
                                {hasScriptParams(item.schema) && (
                                  <Button
                                    size="sm"
                                    title="调整运行参数"
                                    aria-label={`调整 ${item.name} 参数`}
                                    onClick={() => handleQuickRun(item, true)}
                                  >
                                    <SlidersHorizontal size={12} />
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
                        streamStatus === "已连接"
                          ? "online"
                          : streamStatus === "连接异常" || streamStatus === "已断开"
                            ? "offline"
                            : undefined
                      }
                      title={`画面状态：${streamStatus}`}
                      aria-label={`画面状态：${streamStatus}`}
                    />
                    <h2 className="pl-stage-title" title={selectedDev.name}>
                      {selectedDev.name}
                    </h2>
                    {streamStatus !== "已连接" && <Badge tone="amber">{streamStatus}</Badge>}
                    {selectedDev.platform === "android" &&
                      screenSummary &&
                      screenSummary.screenOn !== null && (
                        <Badge tone={screenSummary.screenOn === false ? "success" : "neutral"} dot>
                          {screenSummary.screenOn === false ? "物理屏已熄" : "物理屏点亮"}
                          {screenSummary.guardEnabled ? " · 看护中" : ""}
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
                            ? "已手动锁屏"
                            : "已锁屏"
                          : "已解锁"}
                      </Badge>
                    )}
                    {streamStatus === "已连接" &&
                      !(
                        selectedDev.platform === "android" &&
                        screenSummary &&
                        screenSummary.screenOn !== null
                      ) &&
                      !(selectedDev.platform === "ios" && iosPowerState) && (
                        <Badge tone="success">{streamStatus}</Badge>
                      )}
                  </div>
                  <div className="pl-stage-actions">
                    <div className="pl-stage-icon-group">
                      <button
                        type="button"
                        className="pl-stage-icon-btn"
                        title="画面工具：元素拾取（UI + OCR）、图标切图与保存原图"
                        aria-label="画面工具"
                        onClick={() => screenConsoleRef.current?.openTools()}
                      >
                        <Crosshair size={14} />
                      </button>
                      <button
                        type="button"
                        className="pl-stage-icon-btn"
                        title="全屏投屏并锁定本机手势"
                        aria-label="全屏投屏"
                        onClick={() => screenConsoleRef.current?.enterFullscreen()}
                      >
                        <Maximize2 size={14} />
                      </button>
                      <button
                        type="button"
                        className="pl-stage-icon-btn"
                        data-active={diagOpen ? "true" : undefined}
                        title={diagOpen ? "收起诊断" : "设备连接与文字识别诊断"}
                        aria-label={diagOpen ? "收起诊断" : "诊断"}
                        onClick={() => setDiagOpen((v) => !v)}
                      >
                        <HeartPulse size={14} />
                        <span className="pl-sr-only">{diagOpen ? "收起诊断" : "诊断"}</span>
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
                              连接：
                              {selectedHealth.adbState === "online"
                                ? "在线"
                                : selectedHealth.adbState === "unauthorized"
                                  ? "待手机授权"
                                  : selectedHealth.adbState === "offline"
                                    ? "离线"
                                    : selectedHealth.adbState}
                            </Badge>
                            <Badge tone={selectedHealth.ocrOk ? "success" : "danger"}>
                              文字识别：
                              {selectedHealth.ocrOk ? `${selectedHealth.ocrLatencyMs}ms` : "离线"}
                            </Badge>
                          </>
                        )}
                      </div>
                      <div className="pl-row" style={{ flexWrap: "wrap" }}>
                        <Button size="sm" onClick={() => void checkHealth(selectedDev.deviceId)}>
                          <HeartPulse size={12} /> 连接检测
                        </Button>
                        <Button size="sm" onClick={() => void runOcrTest(selectedDev.deviceId)}>
                          <Search size={12} /> 文字识别测试
                        </Button>
                        {selectedDev.platform === "android" && (
                          <>
                            <Button
                              size="sm"
                              onClick={() =>
                                void api
                                  .ensureDeviceOcr(selectedDev.deviceId, false)
                                  .then(() => pushToast("端侧 OCR 服务已就绪", { tone: "success" }))
                                  .catch((e) =>
                                    pushToast("拉起 OCR 失败", {
                                      tone: "danger",
                                      detail: String(e),
                                    }),
                                  )
                              }
                            >
                              <Sparkles size={12} /> 拉起 OCR
                            </Button>
                            <Button
                              size="sm"
                              onClick={() =>
                                void api
                                  .ensureDeviceOcr(selectedDev.deviceId, true)
                                  .then((res) =>
                                    pushToast("已重装/重启端侧 OCR", {
                                      tone: "success",
                                      detail: res.host,
                                    }),
                                  )
                                  .catch((e) =>
                                    pushToast("重启 OCR 失败", {
                                      tone: "danger",
                                      detail: String(e),
                                    }),
                                  )
                              }
                            >
                              <RefreshCw size={12} /> 更新 OCR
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
                    当前为非 HTTPS 环境，画面已降级为截图轮询；通过 localhost 或 HTTPS
                    访问可恢复流畅实时流。
                  </p>
                )}

                {devices.length > 1 && (
                  <div className="pl-sync-bar" aria-label="一控多群控同步目标">
                    <span className="pl-row" style={{ gap: 4, color: "var(--text-secondary)" }}>
                      <Radio size={12} />
                      <span>同步到:</span>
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
                        清空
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
                    <span>实时运行日志</span>
                    {deviceActiveRun ? (
                      <Badge tone="amber">运行中</Badge>
                    ) : lastDeviceRun ? (
                      <Badge tone={runStatusMeta(lastDeviceRun.status).tone}>
                        {runStatusMeta(lastDeviceRun.status).label}
                      </Badge>
                    ) : (
                      <Badge tone="neutral">待机</Badge>
                    )}
                  </span>
                }
                action={
                  <div
                    className="pl-row"
                    style={{ flexWrap: "wrap", gap: 6, alignItems: "center" }}
                  >
                    <select
                      className="pl-select"
                      aria-label="日志级别筛选"
                      value={logLevelFilter}
                      onChange={(e) => setLogLevelFilter(e.target.value as LogLevelFilter)}
                      style={{
                        width: "auto",
                        minWidth: 112,
                        height: 30,
                        minHeight: 30,
                        padding: "0 8px",
                        fontSize: 12,
                      }}
                    >
                      {LOG_LEVEL_FILTER_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {deviceActiveRun && (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={stoppingRun}
                        onClick={() => {
                          setStoppingRun(true);
                          void api
                            .stopRun(deviceActiveRun.runId)
                            .then(() => {
                              pushToast("已发送停止信号", { tone: "info" });
                              return refreshStatus();
                            })
                            .catch((err) =>
                              pushToast("停止失败", { tone: "danger", detail: String(err) }),
                            )
                            .finally(() => setStoppingRun(false));
                        }}
                      >
                        <Square size={12} /> 停止
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => {
                        const text = deviceLogRows
                          .map(
                            (evt) =>
                              `[${new Date(evt.ts).toLocaleTimeString("zh-CN", { hour12: false })}] ${evt.line}`,
                          )
                          .join("\n");
                        if (!text) return;
                        void navigator.clipboard
                          ?.writeText(text)
                          .then(() => pushToast("已复制当前日志", { tone: "success" }))
                          .catch(() => {});
                      }}
                    >
                      <ClipboardCopy size={12} /> 复制
                    </Button>
                    <Button size="sm" onClick={() => setLogClearedAt(Date.now())}>
                      <Eraser size={12} /> 清空
                    </Button>
                    <Button size="sm" onClick={() => navigate("history")}>
                      <History size={12} /> 历史
                    </Button>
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
                            ? ` · 耗时 ${formatRunElapsed(lastDeviceRun.startedAt, lastDeviceRun.finishedAt)}`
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
                  ariaLabel="设备实时日志"
                  emptyText={
                    deviceActiveRun
                      ? "任务正在执行，等待日志输出…"
                      : "点击左侧「运行」，即可在此同步查看执行日志（任务结束后也会保留结果）。"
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
        title={`在线设备扫描结果 (${scanned.length})`}
        onClose={() => setScanModalOpen(false)}
        footer={
          <>
            <Button onClick={() => void handleScan()} disabled={scanning}>
              <RefreshCw size={13} /> {scanning ? "扫描中..." : "重新扫描"}
            </Button>
            <Button variant="primary" onClick={() => setScanModalOpen(false)}>
              关闭
            </Button>
          </>
        }
      >
        {scanned.length === 0 ? (
          <EmptyState
            title="未扫描到新的在线设备"
            detail="请确认手机已开启无线调试 / Swipt 服务并与主机在同一局域网，也可尝试手动添加。"
          />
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
                        ? "在线"
                        : s.state === "unauthorized"
                          ? "待手机授权"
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
                        color: "var(--warn, #d97706)",
                        marginTop: 4,
                      }}
                    >
                      请在手机弹窗点击「允许」USB / 无线调试，再点击「重新扫描」或添加后测试连接。
                    </div>
                  )}
                </div>
                <Button size="sm" variant="primary" onClick={() => openCreate(s)}>
                  {s.resolvedDeviceId ? "更新配置" : "添加设备"}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={formOpen}
        title={editing ? "编辑设备" : "添加新设备"}
        onClose={() => {
          setFormOpen(false);
          resetFormProbeState();
        }}
        footer={
          <>
            {editing && (
              <Button
                variant="danger"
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
                <Trash2 size={13} /> 删除设备
              </Button>
            )}
            <Button
              onClick={() => {
                setFormOpen(false);
                resetFormProbeState();
              }}
            >
              取消
            </Button>
            <Button variant="primary" onClick={() => void submitForm()}>
              保存
            </Button>
          </>
        }
      >
        <label className="pl-field">
          <span className="pl-label">设备唯一 ID</span>
          <input
            className="pl-input mono"
            value={deviceId}
            disabled={editing}
            onChange={(e) => setDeviceId(e.target.value)}
            placeholder="android:m20 或 ios:my-iphone"
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">显示名称</span>
          <input
            className="pl-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="留空可在测试连接时自动识别型号"
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">平台</span>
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
          <span className="pl-label">连接地址</span>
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
                platform === "android" ? "192.168.1.100:5555 或 USB 序列号" : "Swipt 地址或设备名"
              }
            />
            <Button
              type="button"
              disabled={probing || !transportAddr.trim()}
              onClick={() => void runProbe()}
            >
              <PlugZap size={13} /> {probing ? "测试中..." : "测试连接"}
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
                  ? "1px solid var(--success, #16a34a)"
                  : probeResult.state === "unauthorized"
                    ? "1px solid var(--warn, #d97706)"
                    : "1px solid var(--danger, #dc2626)",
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
                  <CheckCircle2 size={15} style={{ color: "var(--success, #16a34a)" }} />
                ) : probeResult.state === "unauthorized" ? (
                  <ShieldAlert size={15} style={{ color: "var(--warn, #d97706)" }} />
                ) : (
                  <XCircle size={15} style={{ color: "var(--danger, #dc2626)" }} />
                )}
                <strong>
                  {probeResult.state === "online"
                    ? `连接成功 (${probeResult.latencyMs}ms)`
                    : probeResult.state === "unauthorized"
                      ? "等待手机端点击「允许」"
                      : "连接失败"}
                </strong>
              </div>
              {probeResult.state === "unauthorized" && authPolling && (
                <Badge tone="warn" dot pulse>
                  自动检测中...
                </Badge>
              )}
            </div>
            <div className="muted">{probeResult.message}</div>
            {probeResult.state === "unauthorized" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
                <div style={{ lineHeight: 1.5 }}>
                  1. 点亮手机屏幕，在弹出的「允许 USB 调试 /
                  允许无线调试」窗口中勾选「一律允许」并点击 <strong>允许</strong>。
                  <br />
                  2. 点击允许后页面将自动识别通过，也可以点击下方按钮立即重试。
                </div>
                <div className="pl-row">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={probing}
                    onClick={() => void runProbe()}
                  >
                    <RefreshCw size={12} /> 我已点允许，重新检测
                  </Button>
                </div>
              </div>
            )}
            {probeResult.state !== "online" &&
              probeResult.state !== "unauthorized" &&
              platform === "android" && (
                <div className="muted" style={{ fontSize: 12 }}>
                  提示：确认手机与主机在同一局域网且已开启无线调试；Android 11+
                  首次无线连接请先展开下方「无线调试配对」完成配对。
                </div>
              )}
          </div>
        )}

        {platform === "android" && (
          <div style={{ marginTop: 4 }}>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPairOpen((v) => !v)}>
              <Link2 size={13} />{" "}
              {pairOpen ? "收起 Android 11+ 无线调试配对" : "首次无线连接？Android 11+ 配对码配对"}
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
                  在手机打开「设置 → 开发者选项 → 无线调试 →
                  使用配对码配对设备」，填入下方配对端口与 6
                  位配对码（配对成功后，再用无线调试主页的 IP:端口 进行上方测试连接）。
                </div>
                <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <input
                    className="pl-input mono"
                    style={{ flex: 2, minWidth: 160 }}
                    value={pairAddr}
                    onChange={(e) => setPairAddr(e.target.value)}
                    placeholder="配对地址 192.168.1.100:37123"
                  />
                  <input
                    className="pl-input mono"
                    style={{ flex: 1, minWidth: 100 }}
                    value={pairingCode}
                    onChange={(e) => setPairingCode(e.target.value)}
                    placeholder="6 位配对码"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    disabled={pairing || !pairAddr.trim() || !pairingCode.trim()}
                    onClick={() => void runPair()}
                  >
                    {pairing ? "配对中..." : "执行配对"}
                  </Button>
                </div>
                {pairResult && (
                  <div
                    style={{
                      fontSize: 12,
                      color: pairResult.ok ? "var(--success, #16a34a)" : "var(--danger, #dc2626)",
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
        title={`配置参数并运行 · ${paramRunModal?.displayName ?? ""}`}
        onClose={() => setParamRunModal(null)}
        footer={
          <>
            {paramRunModal && (
              <Button
                onClick={() => setParamRunValues(buildDefaultScriptParams(paramRunModal.schema))}
              >
                恢复默认
              </Button>
            )}
            <Button onClick={() => setParamRunModal(null)}>取消</Button>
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
              const st = modalItem ? quickRunState(modalItem, "立即运行") : null;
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
                    title="点击移出队列"
                    disabled={stoppingKey === key}
                    onClick={() => void stopQuickRuns(key, st.queuedRunIds, modalItem.name, true)}
                  >
                    <X size={13} /> 取消排队
                  </Button>
                );
              }
              return (
                <Button
                  variant="primary"
                  disabled={paramRunning || Boolean(st?.busy)}
                  onClick={() => void confirmParameterizedRun()}
                >
                  <Play size={13} /> {paramRunning ? "启动中..." : (st?.label ?? "立即运行")}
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
        title="确认移除设备？"
        message={`将从控制台中移除设备「${confirmDelete?.name ?? ""}」(${confirmDelete?.deviceId ?? ""})。`}
        danger
        confirmLabel="确认移除"
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteDevice(confirmDelete.deviceId)
            .then(() => {
              pushToast("设备已移除", { tone: "info" });
              return refreshDevices();
            })
            .catch((err) => pushToast("移除失败", { tone: "danger", detail: String(err) }));
        }}
        onClose={() => setConfirmDelete(null)}
      />
    </>
  );
}
