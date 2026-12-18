import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  BookOpen,
  ChevronDown,
  Compass,
  ExternalLink,
  FileCode2,
  LayoutTemplate,
  Plus,
  RefreshCw,
  Terminal,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadSdkDts, getScriptDocsUrl } from "../components/scripts/editor/helpers.js";
import { HttpImportModal } from "../components/scripts/HttpImportModal.js";
import { ScriptEditorModal } from "../components/scripts/ScriptEditorModal.js";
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
  EmptyState,
  ErrorState,
  FilterChip,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Skeleton,
} from "../components/ui/index.js";
import {
  api,
  type ScriptEnvBindingItem,
  type ScriptListItem,
  type ScriptPlatformItem,
  type ScriptTemplateItem,
} from "../lib/api/client.js";
import type { EnvVarItem, FleetDeviceItem } from "../lib/api/types.js";
import { readHashQuery, writeHashQuery } from "../lib/hash-query.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatPlatform } from "../lib/labels.js";

import { compareSemver } from "../lib/semver.js";
import {
  cancelQueueButtonLabel,
  findAllScriptQueuedRuns,
  findAllScriptRuns,
  type RunScope,
  runButtonLabel,
  type ScriptUpdateItem,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";
import {
  isHeadlessOnly,
  type ModeFilter,
  matchesTriggerModeFilter,
  type ParamRunModalState,
  type ScriptRunState,
  supportsDevicePlatform,
  supportsHeadless,
} from "./scripts/helpers.js";
import { ScriptBatchBar } from "./scripts/ScriptBatchBar.js";
import { ScriptCard } from "./scripts/ScriptCard.js";
import { ScriptDetailDrawer } from "./scripts/ScriptDetailDrawer.js";
import { ScriptParamRunModal } from "./scripts/ScriptParamRunModal.js";
import { ScriptTemplatesModal } from "./scripts/ScriptTemplatesModal.js";
import { useScriptEditorState } from "./scripts/useScriptEditorState.js";

const VALID_SCRIPT_MODES = new Set<ModeFilter>(["all", "standard", "cooldown"]);
const SCRIPTS_TARGET_DEVICES_KEY = "pilot.scripts.targetDeviceIds";

function readSavedTargetDevices(): { ids: string[]; touched: boolean } {
  try {
    const raw = localStorage.getItem(SCRIPTS_TARGET_DEVICES_KEY);
    if (raw === null) return { ids: [], touched: false };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { ids: [], touched: false };
    const ids = Array.from(
      new Set(parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0)),
    );
    return { ids, touched: true };
  } catch {
    return { ids: [], touched: false };
  }
}

function persistTargetDevices(ids: string[]): void {
  try {
    localStorage.setItem(SCRIPTS_TARGET_DEVICES_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function ScriptsPage() {
  const { t, locale } = useI18n();
  const {
    subTab,
    isHeadlessMode,
    devices,
    devicesLoading,
    resolveTargetDeviceId,
    refreshStatus,
    pushToast,
    notifyRunStarted,
    navigate,
    openScheduleWithSteps,
    activeRuns,
    queuedRuns,
    isRunPending,
    markRunsPending,
    clearRunsPending,
    stopScopeRuns,
    ignoredScriptVersions,
    ignoreScriptUpdateVersion,
    unignoreScriptUpdateVersion,
    scriptUpdates,
    visibleScriptUpdates,
    scriptUpdateChecking,
    checkScriptUpdates,
    clearScriptUpdate,
  } = useAppStore();

  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [templates, setTemplates] = useState<ScriptTemplateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({});
  const [upgradingScriptId, setUpgradingScriptId] = useState<string | null>(null);
  const [confirmUpgrade, setConfirmUpgrade] = useState<ScriptUpdateItem | null>(null);

  // 过滤与目标设备（支持多选并发执行，持久化在 localStorage）
  const [searchQuery, setSearchQuery] = useState(() => readHashQuery().get("q") ?? "");
  const [modeFilter, setModeFilter] = useState<ModeFilter>(() => {
    const raw = readHashQuery().get("mode") ?? "all";
    return VALID_SCRIPT_MODES.has(raw as ModeFilter) ? (raw as ModeFilter) : "all";
  });
  const [targetSelection, setTargetSelection] = useState<{ ids: string[]; touched: boolean }>(() =>
    readSavedTargetDevices(),
  );
  const selectedDeviceIds = targetSelection.ids;
  const deviceSelectionTouched = targetSelection.touched;

  // 批量队列编排
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const [batchOrderMode, setBatchOrderMode] = useState<"fixed" | "random">("fixed");
  const [batchRunning, setBatchRunning] = useState(false);
  const [patrolling, setPatrolling] = useState(false);
  const [uploadingZip, setUploadingZip] = useState(false);
  const [installingTemplateId, setInstallingTemplateId] = useState<string | null>(null);
  const [rollingBackKey, setRollingBackKey] = useState<string | null>(null);
  const [exportingScriptId, setExportingScriptId] = useState<string | null>(null);

  // 详情抽屉 & 确认弹窗
  const [detailScriptId, setDetailScriptId] = useState<string | null>(null);
  const [envVars, setEnvVars] = useState<EnvVarItem[]>([]);
  const [savingEnvBindings, setSavingEnvBindings] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ScriptListItem | null>(null);
  const [confirmDeleteVersion, setConfirmDeleteVersion] = useState<{
    scriptId: string;
    scriptName: string;
    version: string;
  } | null>(null);
  const [confirmPruneVersions, setConfirmPruneVersions] = useState<ScriptListItem | null>(null);
  const [confirmInstallTemplate, setConfirmInstallTemplate] = useState<{
    tpl: ScriptTemplateItem;
    name: string;
    existing?: ScriptListItem;
  } | null>(null);

  // HAR / cURL 导入弹窗 & 示例模板弹窗
  const [httpImportOpen, setHttpImportOpen] = useState(false);
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);

  // 参数配置运行弹窗
  const [paramRunModal, setParamRunModal] = useState<ParamRunModalState | null>(null);
  const [paramRunValues, setParamRunValues] = useState<Record<string, unknown>>({});
  const [paramRunning, setParamRunning] = useState(false);

  const runState = useCallback(
    (scope: RunScope, baseLabel?: string): ScriptRunState => {
      const scopeRuns = findAllScriptRuns(activeRuns, scope.scriptId, scope.entryId);
      const scopeQueued = findAllScriptQueuedRuns(queuedRuns, scope.scriptId, scope.entryId);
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
        pending,
        label: runButtonLabel({
          runningCount,
          pending,
          deviceCount: Math.max(scope.targetIds.length, runningCount),
          baseLabel: baseLabel ?? t("common.run"),
        }),
        stopLabel: stopButtonLabel(runningCount),
        cancelQueueLabel: cancelQueueButtonLabel({ queuedCount }),
      };
    },
    [activeRuns, queuedRuns, isRunPending, t],
  );

  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const stopRuns = useCallback(
    async (key: string, runIds: string[], displayName: string, isQueued = false) => {
      if (runIds.length === 0) return;
      setStoppingKey(key);
      try {
        const { stopped, failed } = await stopScopeRuns(
          runIds,
          isQueued ? t("scripts.toast.stopReasonQueued") : t("scripts.toast.stopReasonUser"),
        );
        if (failed > 0) {
          pushToast(
            isQueued ? t("scripts.toast.cancelQueuePartial") : t("scripts.toast.stopPartial"),
            {
              tone: "warn",
              detail: t("scripts.toast.stopPartialDetail", {
                stopped,
                failed,
                name: displayName,
              }),
            },
          );
        } else {
          pushToast(
            isQueued
              ? t("scripts.toast.cancelledQueue", { name: displayName })
              : t("scripts.toast.stopped", { name: displayName }),
            { tone: "info" },
          );
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns, t],
  );

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [sRes, tRes] = await Promise.all([api.listScripts(), api.listTemplates()]);
      setScripts(sRes.items);
      setTemplates(tRes.items);
      setExpandedBundles((prev) => {
        const next = { ...prev };
        for (const item of sRes.items) {
          if (item.entries && item.entries.length > 0 && next[item.scriptId] === undefined) {
            next[item.scriptId] = true;
          }
        }
        return next;
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setLoadError(detail);
      pushToast(t("scripts.toast.loadFailed"), { tone: "danger", detail });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!detailScriptId) return;
    let cancelled = false;
    void api
      .listEnvVars()
      .then((res) => {
        if (!cancelled) setEnvVars(res.items);
      })
      .catch(() => {
        // ignore; drawer still displays current binding state
      });
    return () => {
      cancelled = true;
    };
  }, [detailScriptId]);

  useEffect(() => {
    if (subTab === "templates") {
      setTemplatesModalOpen(true);
      navigate("automation", "installed");
    }
  }, [subTab, navigate]);

  useEffect(() => {
    writeHashQuery({ q: searchQuery, mode: modeFilter }, { mode: "all" });
  }, [searchQuery, modeFilter]);

  useEffect(() => {
    if (!importMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setImportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setImportMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [importMenuOpen]);

  const availableDevices = useMemo(
    () => (isHeadlessMode ? [] : devices),
    [isHeadlessMode, devices],
  );

  const effectiveDeviceIds = useMemo(() => {
    if (isHeadlessMode) return [];
    const valid = selectedDeviceIds.filter((id) => availableDevices.some((d) => d.deviceId === id));
    if (valid.length > 0) {
      return valid;
    }
    if (deviceSelectionTouched && selectedDeviceIds.length === 0) {
      return [];
    }
    if (deviceSelectionTouched && devicesLoading) {
      return [];
    }
    const fallback = resolveTargetDeviceId();
    return fallback ? [fallback] : [];
  }, [
    isHeadlessMode,
    selectedDeviceIds,
    deviceSelectionTouched,
    devicesLoading,
    availableDevices,
    resolveTargetDeviceId,
  ]);

  const effectiveDevices = useMemo(
    () =>
      effectiveDeviceIds
        .map((id) => availableDevices.find((d) => d.deviceId === id))
        .filter((d): d is FleetDeviceItem => Boolean(d)),
    [effectiveDeviceIds, availableDevices],
  );

  const { openEditor, openEditorFromImport, editorModalProps } = useScriptEditorState({
    effectiveDevices,
    onReload: load,
  });

  const toggleTargetDevice = (deviceId: string) => {
    setTargetSelection((prev) => {
      const base = prev.touched ? prev.ids : effectiveDeviceIds;
      const validBase = base.filter((id) => availableDevices.some((d) => d.deviceId === id));
      const nextIds = validBase.includes(deviceId)
        ? validBase.filter((id) => id !== deviceId)
        : [...validBase, deviceId];
      persistTargetDevices(nextIds);
      return { ids: nextIds, touched: true };
    });
  };

  const selectAllDevices = () => {
    const nextIds = availableDevices.map((d) => d.deviceId);
    persistTargetDevices(nextIds);
    setTargetSelection({ ids: nextIds, touched: true });
  };

  const detailScript = useMemo(
    () => scripts.find((s) => s.scriptId === detailScriptId) ?? null,
    [scripts, detailScriptId],
  );

  const installedScriptMap = useMemo(() => new Map(scripts.map((s) => [s.scriptId, s])), [scripts]);

  const targetMetaMap = useMemo(() => {
    const map = new Map<
      string,
      { label: string; platforms?: ScriptPlatformItem[]; enabled: boolean }
    >();
    for (const sc of scripts) {
      if (sc.entries && sc.entries.length > 0) {
        for (const entry of sc.entries) {
          map.set(`script:${sc.scriptId}:${entry.id}`, {
            label: `${sc.name} · ${entry.name}`,
            platforms: entry.platforms ?? sc.platforms,
            enabled: sc.enabled && entry.enabled,
          });
        }
      } else {
        map.set(`script:${sc.scriptId}`, {
          label: sc.name,
          platforms: sc.platforms,
          enabled: sc.enabled,
        });
      }
    }
    return map;
  }, [scripts]);

  const { hasPatrolScripts, hasHeadlessPatrolScripts, hasDevicePatrolScripts } = useMemo(() => {
    let hasHeadless = false;
    let hasDevice = false;
    for (const sc of scripts) {
      if (!sc.enabled) continue;
      if (sc.entries && sc.entries.length > 0) {
        for (const e of sc.entries) {
          const m = e.triggerMode ?? sc.triggerMode;
          if (!e.enabled || m !== "cooldown") continue;
          const plats = e.platforms ?? sc.platforms;
          if (supportsHeadless(plats)) hasHeadless = true;
          if (!isHeadlessOnly(plats)) hasDevice = true;
        }
      } else if (sc.triggerMode === "cooldown") {
        if (supportsHeadless(sc.platforms)) hasHeadless = true;
        if (!isHeadlessOnly(sc.platforms)) hasDevice = true;
      }
    }
    return {
      hasPatrolScripts: isHeadlessMode ? hasHeadless : hasHeadless || hasDevice,
      hasHeadlessPatrolScripts: hasHeadless,
      hasDevicePatrolScripts: isHeadlessMode ? false : hasDevice,
    };
  }, [scripts, isHeadlessMode]);

  const filteredScripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scripts.filter((sc) => {
      if (!matchesTriggerModeFilter(sc, modeFilter)) return false;
      if (!q) return true;
      const inRoot =
        sc.name.toLowerCase().includes(q) ||
        sc.scriptId.toLowerCase().includes(q) ||
        (sc.targetApp?.name ?? "").toLowerCase().includes(q) ||
        (sc.description ?? "").toLowerCase().includes(q);
      if (inRoot) return true;
      return (sc.entries ?? []).some(
        (e) => e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q),
      );
    });
  }, [modeFilter, scripts, searchQuery]);

  const groupedScripts = useMemo(() => {
    const map = new Map<string, { groupName: string; pkg?: string; items: ScriptListItem[] }>();
    for (const sc of filteredScripts) {
      const key = sc.targetApp?.id ?? "_general";
      const groupName = sc.targetApp?.name ?? t("scripts.page.generalGroup");
      const existing = map.get(key);
      if (existing) {
        existing.items.push(sc);
      } else {
        map.set(key, {
          groupName,
          pkg: sc.targetApp?.androidPkg ?? sc.targetApp?.iosBundleId,
          items: [sc],
        });
      }
    }
    return Array.from(map.entries());
  }, [filteredScripts, t]);

  const selectedSet = useMemo(() => new Set(selectedOrder), [selectedOrder]);
  const batchAllSupportHeadless = useMemo(
    () =>
      selectedOrder.length > 0 &&
      selectedOrder.every((id) => supportsHeadless(targetMetaMap.get(id)?.platforms)),
    [selectedOrder, targetMetaMap],
  );
  const batchAllHeadlessOnly = useMemo(
    () =>
      selectedOrder.length > 0 &&
      selectedOrder.every((id) => isHeadlessOnly(targetMetaMap.get(id)?.platforms)),
    [selectedOrder, targetMetaMap],
  );
  const batchEligibleDevices = useMemo(
    () =>
      selectedOrder.length === 0
        ? []
        : effectiveDevices.filter((dev) =>
            selectedOrder.every((id) => {
              const meta = targetMetaMap.get(id);
              return !meta || supportsDevicePlatform(meta.platforms, dev);
            }),
          ),
    [effectiveDevices, selectedOrder, targetMetaMap],
  );
  const canRunBatchHeadless =
    batchAllHeadlessOnly || (batchAllSupportHeadless && batchEligibleDevices.length === 0);

  const toggleSelectTarget = (targetId: string, label: string, plats?: ScriptPlatformItem[]) => {
    const hasCompatible = isHeadlessMode
      ? supportsHeadless(plats)
      : effectiveDevices.length === 0 ||
        supportsHeadless(plats) ||
        effectiveDevices.some((dev) => supportsDevicePlatform(plats, dev));
    if (!selectedSet.has(targetId) && !hasCompatible) {
      pushToast(t("scripts.toast.unsupportedPlatform", { label }), { tone: "danger" });
      return;
    }
    setSelectedOrder((prev) =>
      prev.includes(targetId) ? prev.filter((x) => x !== targetId) : [...prev, targetId],
    );
  };

  const reorderSelectedStep = (fromIndex: number, toIndex: number) => {
    setSelectedOrder((prev) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return prev;
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const exportScriptProject = async (sc: ScriptListItem) => {
    if (exportingScriptId) return;
    setExportingScriptId(sc.scriptId);
    try {
      const { blob, filename } = await api.exportScriptZip(sc.scriptId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      pushToast(t("scripts.toast.exportedZip", { filename }), {
        tone: "success",
        detail: t("scripts.toast.exportedZipDetail"),
      });
    } catch (err) {
      pushToast(t("scripts.toast.exportZipFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExportingScriptId(null);
    }
  };

  const executeScriptOnDevices = async (
    targetDevices: FleetDeviceItem[],
    scriptIdVal: string,
    displayName: string,
    opts?: { entryId?: string; params?: Record<string, unknown> },
  ) => {
    const scope: RunScope = {
      scriptId: scriptIdVal,
      entryId: opts?.entryId,
      targetIds: targetDevices.map((d) => d.deviceId),
    };
    markRunsPending(scope);
    try {
      const results = await Promise.allSettled(
        targetDevices.map((dev) =>
          api
            .runScript(scriptIdVal, {
              targetKind: "device",
              targetId: dev.deviceId,
              entryId: opts?.entryId,
              ...(opts?.params ? { params: opts.params } : {}),
            })
            .then((res) => ({
              dev,
              runId: res.item?.runId,
              status: res.item?.status,
              queuePosition: res.item?.queuePosition,
            })),
        ),
      );
      const succeeded: Array<{
        dev: FleetDeviceItem;
        runId?: string;
        status?: "running" | "queued";
        queuePosition?: number;
      }> = [];
      const failed: string[] = [];
      for (let i = 0; i < results.length; i += 1) {
        const r = results[i];
        const dev = targetDevices[i];
        if (!r || !dev) continue;
        if (r.status === "fulfilled") {
          succeeded.push(r.value);
        } else {
          failed.push(`${dev.name}: ${String(r.reason)}`);
        }
      }
      if (succeeded.length === 0) {
        pushToast(t("scripts.toast.startFailed"), {
          tone: "danger",
          detail: failed[0] ?? t("scripts.toast.noAvailableDevice"),
        });
        return;
      }
      if (succeeded.length === 1 && targetDevices.length === 1) {
        const first = succeeded[0];
        const isQueued = first?.status === "queued";
        notifyRunStarted(
          isQueued
            ? t("scripts.toast.queuedOne", { name: displayName })
            : t("scripts.toast.startedOne", { name: displayName }),
          first?.runId,
          first?.dev.name,
          { status: first?.status, queuePosition: first?.queuePosition },
        );
      } else {
        const queuedCount = succeeded.filter((s) => s.status === "queued").length;
        const startedCount = succeeded.length - queuedCount;
        const summaryTitle =
          queuedCount === 0
            ? t("scripts.toast.startedMulti", { count: startedCount, name: displayName })
            : startedCount === 0
              ? t("scripts.toast.queuedMulti", { count: queuedCount, name: displayName })
              : t("scripts.toast.mixedMulti", {
                  name: displayName,
                  started: startedCount,
                  queued: queuedCount,
                });
        pushToast(summaryTitle, {
          tone: startedCount > 0 ? "success" : "info",
          detail:
            failed.length > 0
              ? t("scripts.toast.skippedFailed", { detail: failed.join("; ") })
              : succeeded.map((s) => s.dev.name).join(", "),
        });
      }
      await refreshStatus();
    } finally {
      clearRunsPending(scope);
    }
  };

  const executeScriptHeadless = async (
    scriptIdVal: string,
    displayName: string,
    opts?: { entryId?: string; params?: Record<string, unknown> },
  ) => {
    const scope: RunScope = {
      scriptId: scriptIdVal,
      entryId: opts?.entryId,
      targetIds: [DEFAULT_HEADLESS_POOL_ID],
    };
    markRunsPending(scope);
    try {
      const res = await api.runScript(scriptIdVal, {
        targetKind: "headless",
        targetId: DEFAULT_HEADLESS_POOL_ID,
        entryId: opts?.entryId,
        ...(opts?.params ? { params: opts.params } : {}),
      });
      const isQueued = res.item?.status === "queued";
      const batchSize = res.item?.batchSize ?? 0;
      notifyRunStarted(
        batchSize > 1
          ? t("scripts.toast.startedAccountBatch", { name: displayName, count: batchSize })
          : isQueued
            ? t("scripts.toast.queuedOne", { name: displayName })
            : t("scripts.toast.startedOne", { name: displayName }),
        res.item?.runId,
        t("schedules.headlessBadge"),
        {
          status: res.item?.status,
          queuePosition: res.item?.queuePosition,
          targetKind: "headless",
        },
      );
      await refreshStatus();
    } catch (err) {
      pushToast(t("scripts.toast.startFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearRunsPending(scope);
    }
  };

  const triggerScriptRun = (
    sc: ScriptListItem,
    entry?: NonNullable<ScriptListItem["entries"]>[number],
    forceParamsModal = false,
  ) => {
    const schema = entry?.params ?? sc.params;
    const displayName = entry ? `${sc.name} · ${entry.name}` : sc.name;
    const targetPlats = entry ? (entry.platforms ?? sc.platforms) : sc.platforms;
    const headlessOnly = isHeadlessOnly(targetPlats);
    const canHeadless = supportsHeadless(targetPlats);
    if (isHeadlessMode && !canHeadless) {
      pushToast(t("scripts.card.fullModeOnlyTitle"), { tone: "warn" });
      return;
    }
    const compatibleDevices = headlessOnly
      ? []
      : effectiveDevices.filter((dev) => supportsDevicePlatform(targetPlats, dev));
    if (effectiveDevices.length > 0 && compatibleDevices.length === 0 && !headlessOnly) {
      pushToast(t("scripts.toast.unsupportedPlatform", { label: displayName }), { tone: "danger" });
      return;
    }

    const hasParams = Boolean(hasScriptParams(schema) && schema);
    const savedParams = hasParams
      ? resolveScriptParams(schema, entry ? entry.savedParams : sc.savedParams)
      : undefined;
    const needsModal =
      forceParamsModal ||
      (hasParams && hasMissingRequiredParams(schema, savedParams)) ||
      (effectiveDevices.length === 0 && !canHeadless && hasParams);

    if (needsModal && schema) {
      setParamRunValues(savedParams ?? buildDefaultScriptParams(schema));
      setParamRunModal({
        scriptId: sc.scriptId,
        entryId: entry?.id,
        displayName,
        schema,
        platforms: targetPlats,
      });
      return;
    }
    if (headlessOnly || (compatibleDevices.length === 0 && canHeadless)) {
      void executeScriptHeadless(sc.scriptId, displayName, {
        entryId: entry?.id,
        params: savedParams,
      });
      return;
    }
    if (compatibleDevices.length === 0) {
      pushToast(t("scripts.toast.selectTargetDevice"), { tone: "danger" });
      return;
    }
    void executeScriptOnDevices(compatibleDevices, sc.scriptId, displayName, {
      entryId: entry?.id,
      params: savedParams,
    });
  };

  const persistSavedParams = async (
    scriptId: string,
    entryId: string | undefined,
    params: Record<string, unknown>,
  ) => {
    const res = await api.saveScriptParams(scriptId, { entryId, params });
    setScripts((prev) =>
      prev.map((sc) => {
        if (sc.scriptId !== scriptId) return sc;
        if (entryId && sc.entries) {
          return {
            ...sc,
            entries: sc.entries.map((entry) =>
              entry.id === entryId ? { ...entry, savedParams: res.savedParams } : entry,
            ),
          };
        }
        return { ...sc, savedParams: res.savedParams };
      }),
    );
  };

  const paramRunTargets = useMemo(() => {
    if (!paramRunModal) {
      return {
        runHeadless: false,
        targetDevs: [] as FleetDeviceItem[],
        targetIds: [] as string[],
        targetLabels: [] as string[],
      };
    }
    const headlessOnly = isHeadlessOnly(paramRunModal.platforms);
    const canHeadless = supportsHeadless(paramRunModal.platforms);
    const compatibleDevs = headlessOnly
      ? []
      : effectiveDevices.filter((d) => supportsDevicePlatform(paramRunModal.platforms, d));
    if (headlessOnly || (compatibleDevs.length === 0 && canHeadless)) {
      return {
        runHeadless: true,
        targetDevs: [] as FleetDeviceItem[],
        targetIds: [DEFAULT_HEADLESS_POOL_ID],
        targetLabels: [t("schedules.headlessBadge")],
      };
    }
    return {
      runHeadless: false,
      targetDevs: compatibleDevs,
      targetIds: compatibleDevs.map((d) => d.deviceId),
      targetLabels: compatibleDevs.map((d) => d.name),
    };
  }, [paramRunModal, effectiveDevices, t]);

  const confirmParameterizedRun = async () => {
    if (!paramRunModal) return;
    const { runHeadless, targetDevs } = paramRunTargets;
    if (!runHeadless && targetDevs.length === 0) return;
    setParamRunning(true);
    try {
      await persistSavedParams(paramRunModal.scriptId, paramRunModal.entryId, paramRunValues);
      if (runHeadless) {
        await executeScriptHeadless(paramRunModal.scriptId, paramRunModal.displayName, {
          entryId: paramRunModal.entryId,
          params: paramRunValues,
        });
      }
      if (targetDevs.length > 0) {
        await executeScriptOnDevices(
          targetDevs,
          paramRunModal.scriptId,
          paramRunModal.displayName,
          {
            entryId: paramRunModal.entryId,
            params: paramRunValues,
          },
        );
      }
      setParamRunModal(null);
    } catch (e) {
      pushToast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setParamRunning(false);
    }
  };

  const launchBatchQueue = async () => {
    if (selectedOrder.length === 0) return;
    if (canRunBatchHeadless) {
      setBatchRunning(true);
      try {
        const res = await api.startRun({
          targetKind: "headless",
          targetId: DEFAULT_HEADLESS_POOL_ID,
          steps: selectedOrder.map((activityId) => ({ activityId })),
          dryRun: false,
          orderMode: batchOrderMode,
          label: t("scripts.batch.queueLabel", { count: selectedOrder.length }),
        });
        const isQueued = res.item?.status === "queued";
        notifyRunStarted(
          isQueued
            ? t("scripts.toast.batchQueuedOne", { count: selectedOrder.length })
            : t("scripts.toast.batchStartedOne", { count: selectedOrder.length }),
          res.item?.runId,
          t("schedules.headlessBadge"),
          {
            status: res.item?.status,
            queuePosition: res.item?.queuePosition,
            targetKind: "headless",
          },
        );
        await refreshStatus();
      } catch (err) {
        pushToast(t("scripts.toast.batchStartFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBatchRunning(false);
      }
      return;
    }
    if (effectiveDevices.length === 0) {
      pushToast(t("scripts.toast.selectOneDevice"), { tone: "danger" });
      return;
    }
    setBatchRunning(true);
    try {
      const eligibleDevices = effectiveDevices.filter((dev) =>
        selectedOrder.every((id) => {
          const meta = targetMetaMap.get(id);
          return !meta || supportsDevicePlatform(meta.platforms, dev);
        }),
      );
      if (eligibleDevices.length === 0) {
        pushToast(t("scripts.toast.batchIncompatible"), { tone: "danger" });
        return;
      }
      const results = await Promise.allSettled(
        eligibleDevices.map((dev) =>
          api
            .startRun({
              targetKind: "device",
              targetId: dev.deviceId,
              steps: selectedOrder.map((activityId) => ({ activityId })),
              dryRun: false,
              orderMode: batchOrderMode,
              label: t("scripts.batch.queueLabel", { count: selectedOrder.length }),
            })
            .then((res) => ({
              dev,
              runId: res.item?.runId,
              status: res.item?.status,
              queuePosition: res.item?.queuePosition,
            })),
        ),
      );
      const okItems: Array<{
        dev: FleetDeviceItem;
        runId?: string;
        status?: "running" | "queued";
        queuePosition?: number;
      }> = [];
      for (const r of results) {
        if (r.status === "fulfilled") {
          okItems.push(r.value);
        }
      }
      if (okItems.length === 0) {
        const firstErr = results.find((r) => r.status === "rejected");
        pushToast(t("scripts.toast.batchStartFailed"), {
          tone: "danger",
          detail: firstErr && firstErr.status === "rejected" ? String(firstErr.reason) : undefined,
        });
        return;
      }
      if (okItems.length === 1 && eligibleDevices.length === 1) {
        const firstOk = okItems[0];
        const isQueued = firstOk?.status === "queued";
        notifyRunStarted(
          isQueued
            ? t("scripts.toast.batchQueuedOne", { count: selectedOrder.length })
            : t("scripts.toast.batchStartedOne", { count: selectedOrder.length }),
          firstOk?.runId,
          eligibleDevices[0]?.name,
          { status: firstOk?.status, queuePosition: firstOk?.queuePosition },
        );
      } else {
        const queuedCount = okItems.filter((x) => x.status === "queued").length;
        const startedCount = okItems.length - queuedCount;
        const title =
          queuedCount === 0
            ? t("scripts.toast.batchStartedMulti", {
                devices: startedCount,
                tasks: selectedOrder.length,
              })
            : startedCount === 0
              ? t("scripts.toast.batchQueuedMulti", {
                  devices: queuedCount,
                  tasks: selectedOrder.length,
                })
              : t("scripts.toast.batchMixedMulti", {
                  started: startedCount,
                  queued: queuedCount,
                });
        pushToast(title, {
          tone: startedCount > 0 ? "success" : "info",
          detail: eligibleDevices.map((d) => d.name).join(", "),
        });
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("scripts.toast.batchStartFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchRunning(false);
    }
  };

  const launchPatrol = async () => {
    if (patrolling) return;
    const tasks: Array<
      () => Promise<{
        targetLabel: string;
        targetKind: "device" | "headless";
        runId?: string;
        status?: "running" | "queued";
        queuePosition?: number;
      }>
    > = [];
    if (hasDevicePatrolScripts) {
      for (const dev of effectiveDevices) {
        tasks.push(() =>
          api.startPatrol({ targetKind: "device", targetId: dev.deviceId }).then((res) => ({
            targetLabel: dev.name,
            targetKind: "device" as const,
            runId: res.item?.runId,
            status: res.item?.status,
            queuePosition: res.item?.queuePosition,
          })),
        );
      }
    }
    if (hasHeadlessPatrolScripts) {
      tasks.push(() =>
        api
          .startPatrol({ targetKind: "headless", targetId: DEFAULT_HEADLESS_POOL_ID })
          .then((res) => ({
            targetLabel: t("schedules.headlessBadge"),
            targetKind: "headless" as const,
            runId: res.item?.runId,
            status: res.item?.status,
            queuePosition: res.item?.queuePosition,
          })),
      );
    }
    if (tasks.length === 0) {
      pushToast(t("scripts.toast.selectOneDevice"), { tone: "danger" });
      return;
    }
    setPatrolling(true);
    try {
      const results = await Promise.allSettled(tasks.map((fn) => fn()));
      const ok = results.filter((r) => r.status === "fulfilled");
      if (ok.length === 0) {
        const err = results[0];
        throw new Error(
          err?.status === "rejected" ? String(err.reason) : t("scripts.toast.noPatrolScript"),
        );
      }
      if (ok.length === 1 && tasks.length === 1 && ok[0]?.status === "fulfilled") {
        const first = ok[0].value;
        const isQueued = first.status === "queued";
        notifyRunStarted(
          isQueued ? t("scripts.toast.patrolQueuedOne") : t("scripts.toast.patrolStartedOne"),
          first.runId,
          first.targetLabel,
          {
            status: first.status,
            queuePosition: first.queuePosition,
            targetKind: first.targetKind,
          },
        );
      } else {
        const queuedCount = ok.filter(
          (r) => r.status === "fulfilled" && r.value.status === "queued",
        ).length;
        const startedCount = ok.length - queuedCount;
        pushToast(
          queuedCount === 0
            ? t("scripts.toast.patrolStartedMulti", { count: startedCount })
            : startedCount === 0
              ? t("scripts.toast.patrolQueuedMulti", { count: queuedCount })
              : t("scripts.toast.patrolMixedMulti", {
                  started: startedCount,
                  queued: queuedCount,
                }),
          { tone: startedCount > 0 ? "success" : "info" },
        );
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("scripts.toast.patrolFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPatrolling(false);
    }
  };

  const handleZipUpload = async (file: File | undefined) => {
    if (!file || uploadingZip) return;
    setUploadingZip(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (const byte of buf) bin += String.fromCharCode(byte);
      const base64 = btoa(bin);
      const res = await api.installScriptZip(base64);
      pushToast(
        res.upgraded && res.previousVersion
          ? t("scripts.toast.zipUpgraded", {
              prev: res.previousVersion,
              next: res.item.version,
            })
          : t("scripts.toast.zipInstalled", { name: file.name }),
        {
          tone: "success",
          detail:
            res.upgraded && res.previousVersion ? t("scripts.toast.zipUpgradedDetail") : undefined,
        },
      );
      navigate("automation", "installed");
      await load();
    } catch (err) {
      pushToast(t("scripts.toast.zipInstallFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setUploadingZip(false);
    }
  };

  const handleCheckScriptUpdates = async () => {
    const found = await checkScriptUpdates(true);
    const count = Object.entries(found).filter(([id, item]) => {
      const ignoredVer = ignoredScriptVersions[id];
      return !ignoredVer || compareSemver(item.latestVersion, ignoredVer) > 0;
    }).length;
    if (count > 0) {
      pushToast(t("scripts.toast.updatesFound", { count }), { tone: "info" });
    } else {
      pushToast(t("scripts.toast.updatesNone"), { tone: "success" });
    }
  };

  const performScriptUpgrade = async (item: ScriptUpdateItem, confirmUnsafe: boolean) => {
    if (upgradingScriptId) return;
    setUpgradingScriptId(item.scriptId);
    try {
      await api.installMarketPackage({
        packageId: item.scriptId,
        version: item.latestVersion,
        sourceId: item.sourceId,
        confirmUnsafe,
      });
      clearScriptUpdate(item.scriptId);
      await load();
      pushToast(
        t("scripts.toast.updateUpgraded", { name: item.name, version: item.latestVersion }),
        {
          tone: "success",
          detail: item.fallbackRelease
            ? t("market.upgradedFallbackDetail", {
                prev: item.currentVersion,
                fallback: item.latestVersion,
                latest: item.latestUpstreamVersion ?? item.latestVersion,
                required: item.requiredPilotVersion ?? "-",
              })
            : undefined,
        },
      );
    } catch (err) {
      pushToast(t("scripts.toast.updateFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUpgradingScriptId(null);
    }
  };

  const performInstallTemplate = (tplId: string, tplName: string) => {
    if (installingTemplateId) return;
    setInstallingTemplateId(tplId);
    void api
      .installTemplate(tplId)
      .then(() => {
        pushToast(t("scripts.dev.templateInstalled", { name: tplName }), { tone: "success" });
        setTemplatesModalOpen(false);
        return load();
      })
      .catch((e) =>
        pushToast(t("scripts.dev.templateInstallFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setInstallingTemplateId(null));
  };

  const handleTogglePatrolTarget = (sc: ScriptListItem, targetId: string) => {
    const current = sc.targetDevices ?? [];
    const next = current.includes(targetId)
      ? current.filter((id) => id !== targetId)
      : [...current, targetId];
    void api
      .setScriptTargetDevices(sc.scriptId, next)
      .then(() => {
        pushToast(
          next.length > 0
            ? t("scripts.toast.patrolBound", { count: next.length })
            : t("scripts.toast.patrolUnbound"),
          { tone: "info" },
        );
        return load();
      })
      .catch((e) =>
        pushToast(t("scripts.toast.saveBindingFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      );
  };

  const handleSaveEnvBindings = (
    sc: ScriptListItem,
    bindings: Record<string, ScriptEnvBindingItem | null>,
  ) => {
    if (savingEnvBindings) return;
    setSavingEnvBindings(true);
    void api
      .setScriptEnvBindings(sc.scriptId, bindings)
      .then((res) => {
        setScripts((prev) => prev.map((item) => (item.scriptId === sc.scriptId ? res.item : item)));
        pushToast(t("scripts.toast.envBindingsSaved"), { tone: "success" });
      })
      .catch((e) =>
        pushToast(t("scripts.toast.envBindingsSaveFailed"), {
          tone: "danger",
          detail: e instanceof Error ? e.message : String(e),
        }),
      )
      .finally(() => setSavingEnvBindings(false));
  };

  const handleRollbackVersion = (sc: ScriptListItem, version: string) => {
    const rbKey = `${sc.scriptId}:${version}`;
    if (rollingBackKey) return;
    setRollingBackKey(rbKey);
    void api
      .rollbackScript(sc.scriptId, version)
      .then(() => {
        pushToast(t("scripts.toast.rolledBack", { version }), { tone: "success" });
        return load();
      })
      .catch((e) =>
        pushToast(t("scripts.toast.rollbackFailed"), {
          tone: "danger",
          detail: String(e),
        }),
      )
      .finally(() => setRollingBackKey(null));
  };

  return (
    <>
      <PageHeader
        title={t("scripts.page.titleInstalled")}
        subtitle={
          isHeadlessMode
            ? t("scripts.page.subtitleInstalledHeadless")
            : t("scripts.page.subtitleInstalled")
        }
        actions={
          <>
            {hasPatrolScripts && (
              <Button disabled={patrolling} onClick={() => void launchPatrol()}>
                <Compass size={14} />{" "}
                {patrolling ? t("scripts.batch.starting") : t("scripts.page.patrolNow")}
              </Button>
            )}
            <Button disabled={scriptUpdateChecking} onClick={() => void handleCheckScriptUpdates()}>
              <RefreshCw size={14} className={scriptUpdateChecking ? "pl-spin" : undefined} />{" "}
              {scriptUpdateChecking
                ? t("scripts.page.checkingUpdates")
                : t("scripts.page.checkUpdates")}
            </Button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip"
              disabled={uploadingZip}
              style={{ display: "none" }}
              onChange={(e) => {
                void handleZipUpload(e.target.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
            <div className="pl-more-wrap" ref={importMenuRef}>
              <Button
                disabled={uploadingZip}
                aria-haspopup="menu"
                aria-expanded={importMenuOpen}
                onClick={() => setImportMenuOpen((v) => !v)}
              >
                <Upload size={14} />{" "}
                {uploadingZip ? t("market.btnInstalling") : t("scripts.page.importBtn")}{" "}
                <ChevronDown size={13} />
              </Button>
              {importMenuOpen && (
                <div className="pl-popover-menu" role="menu" style={{ minWidth: 196 }}>
                  <button
                    type="button"
                    className="pl-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      zipInputRef.current?.click();
                    }}
                  >
                    <Upload size={14} /> {t("scripts.page.uploadZip")}
                  </button>
                  <button
                    type="button"
                    className="pl-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      setHttpImportOpen(true);
                    }}
                  >
                    <Terminal size={14} /> {t("scripts.page.importHttp")}
                  </button>
                  <button
                    type="button"
                    className="pl-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      setTemplatesModalOpen(true);
                    }}
                  >
                    <LayoutTemplate size={14} /> {t("scripts.page.starterTemplates")}
                  </button>
                  <hr
                    style={{
                      border: 0,
                      borderTop: "1px solid var(--border-subtle)",
                      margin: "4px 6px",
                    }}
                  />
                  <button
                    type="button"
                    className="pl-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      void downloadSdkDts(pushToast, t);
                    }}
                  >
                    <FileCode2 size={14} /> {t("scripts.page.downloadDts")}
                  </button>
                  <a
                    href={getScriptDocsUrl(locale)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pl-popover-item"
                    role="menuitem"
                    style={{ textDecoration: "none", justifyContent: "space-between" }}
                    onClick={() => setImportMenuOpen(false)}
                  >
                    <span className="pl-row pl-gap-2">
                      <BookOpen size={14} /> {t("scripts.page.sdkDocs")}
                    </span>
                    <ExternalLink size={12} className="muted" />
                  </a>
                </div>
              )}
            </div>
            <Button variant="primary" onClick={() => openEditor()}>
              <Plus size={14} /> {t("scripts.page.newScript")}
            </Button>
          </>
        }
      />
      <Card>
        <div className="pl-between pl-flex-wrap pl-gap-2-5">
          <div className="pl-row pl-flex-wrap pl-flex-1">
            <SearchInput
              className="pl-toolbar-search"
              ariaLabel={t("scripts.page.searchPlaceholder")}
              placeholder={t("scripts.page.searchPlaceholder")}
              value={searchQuery}
              onChange={setSearchQuery}
            />
            <SegmentedControl<ModeFilter>
              ariaLabel={t("scripts.page.modeFilterAria")}
              value={modeFilter}
              onChange={setModeFilter}
              options={[
                { value: "all", label: t("scripts.page.filterAll", { count: scripts.length }) },
                { value: "standard", label: t("scripts.page.filterStandard") },
                { value: "cooldown", label: t("scripts.page.filterCooldown") },
              ]}
            />
          </div>

          {!isHeadlessMode && (
            <div className="pl-row pl-scripts-targets">
              <span className="muted pl-scripts-targets-label">
                {t("scripts.page.targetDevicesLabel", {
                  selected: effectiveDevices.length,
                  total: devices.length,
                })}
              </span>
              {devices.length === 0 ? (
                <span className="muted pl-scripts-targets-label">
                  {t("scripts.page.noRegisteredDevicesHeadless")}
                </span>
              ) : (
                <>
                  {devices.map((d) => (
                    <FilterChip
                      key={d.deviceId}
                      active={effectiveDeviceIds.includes(d.deviceId)}
                      title={`${d.name} · ${formatPlatform(d.platform)}`}
                      onClick={() => toggleTargetDevice(d.deviceId)}
                    >
                      {d.name}
                    </FilterChip>
                  ))}
                  {devices.length > 1 && effectiveDeviceIds.length < devices.length && (
                    <FilterChip active={false} onClick={selectAllDevices}>
                      {t("scripts.page.selectAll")}
                    </FilterChip>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </Card>

      {loading ? (
        <Card>
          <Skeleton rows={4} />
        </Card>
      ) : loadError && scripts.length === 0 ? (
        <Card>
          <ErrorState
            title={t("scripts.page.loadFailedTitle")}
            detail={loadError}
            onRetry={() => void load()}
          />
        </Card>
      ) : groupedScripts.length === 0 ? (
        <Card>
          <EmptyState
            title={
              scripts.length === 0
                ? t("scripts.page.emptyTitle")
                : t("scripts.page.emptyFilteredTitle")
            }
            detail={
              scripts.length === 0
                ? t("scripts.page.emptyDetail")
                : t("scripts.page.emptyFilteredDetail")
            }
            action={
              scripts.length === 0 ? (
                <div className="pl-row">
                  <Button onClick={() => setTemplatesModalOpen(true)}>
                    {t("scripts.page.browseTemplates")}
                  </Button>
                  <Button variant="primary" onClick={() => navigate("automation", "market")}>
                    {t("scripts.page.goToMarket")}
                  </Button>
                </div>
              ) : (
                <Button
                  onClick={() => {
                    setSearchQuery("");
                    setModeFilter("all");
                  }}
                >
                  {t("scripts.page.resetFilters")}
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="pl-stack pl-stack-lg">
          {groupedScripts.map(([groupKey, group]) => (
            <Card
              key={groupKey}
              title={
                <span className="pl-row">
                  <span>{group.groupName}</span>
                  {group.pkg && <Badge tone="neutral">{group.pkg}</Badge>}
                </span>
              }
            >
              <div className="pl-stack pl-stack-md">
                {group.items.map((sc) => (
                  <ScriptCard
                    key={sc.scriptId}
                    script={sc}
                    devices={availableDevices}
                    effectiveDevices={effectiveDevices}
                    isHeadlessMode={isHeadlessMode}
                    expanded={expandedBundles[sc.scriptId] ?? false}
                    showSelection={targetMetaMap.size > 1}
                    selectedSet={selectedSet}
                    pendingUpdate={visibleScriptUpdates[sc.scriptId]}
                    upgradingScriptId={upgradingScriptId}
                    stoppingKey={stoppingKey}
                    runState={runState}
                    onToggleExpand={(id) =>
                      setExpandedBundles((prev) => ({ ...prev, [id]: !prev[id] }))
                    }
                    onToggleSelectTarget={toggleSelectTarget}
                    onOpenDetail={setDetailScriptId}
                    onTriggerRun={triggerScriptRun}
                    onStopRuns={stopRuns}
                    onToggleScript={(id, enabled) =>
                      void api
                        .toggleScript(id, enabled)
                        .then(() => load())
                        .catch((err) =>
                          pushToast(t("scripts.toast.toggleScriptFailed"), {
                            tone: "danger",
                            detail: err instanceof Error ? err.message : String(err),
                          }),
                        )
                    }
                    onToggleEntry={(id, entryId, enabled) =>
                      void api
                        .toggleScriptEntry(id, entryId, enabled)
                        .then(() => load())
                        .catch((err) =>
                          pushToast(t("scripts.toast.toggleEntryFailed"), {
                            tone: "danger",
                            detail: String(err),
                          }),
                        )
                    }
                    onRequestUpgrade={(update) => {
                      if (update.requiresConfirmation) {
                        setConfirmUpgrade(update);
                      } else {
                        void performScriptUpgrade(update, false);
                      }
                    }}
                    onIgnoreUpdate={(update) => {
                      ignoreScriptUpdateVersion(update.scriptId, update.latestVersion);
                      pushToast(
                        t("scripts.toast.updateIgnored", {
                          name: update.name,
                          version: update.latestVersion,
                        }),
                        { tone: "info" },
                      );
                    }}
                  />
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}

      <ScriptBatchBar
        selectedOrder={selectedOrder}
        batchOrderMode={batchOrderMode}
        batchRunning={batchRunning}
        canRun={batchEligibleDevices.length > 0 || canRunBatchHeadless}
        targetMetaMap={targetMetaMap}
        onOrderModeChange={setBatchOrderMode}
        onSaveAsSchedule={() =>
          openScheduleWithSteps(
            selectedOrder,
            canRunBatchHeadless
              ? undefined
              : batchEligibleDevices.length > 0
                ? batchEligibleDevices.map((d) => d.deviceId)
                : effectiveDeviceIds.length > 0
                  ? effectiveDeviceIds
                  : undefined,
            canRunBatchHeadless ? { targetKind: "headless" } : undefined,
          )
        }
        onLaunch={() => void launchBatchQueue()}
        onReorder={reorderSelectedStep}
        onRemove={(id) => setSelectedOrder((prev) => prev.filter((x) => x !== id))}
      />

      <ScriptTemplatesModal
        open={templatesModalOpen}
        onClose={() => setTemplatesModalOpen(false)}
        templates={templates}
        installedScriptMap={installedScriptMap}
        installingTemplateId={installingTemplateId}
        onSelectTemplate={setConfirmInstallTemplate}
      />

      <ScriptDetailDrawer
        script={detailScript}
        devices={availableDevices}
        envVars={envVars}
        savingEnvBindings={savingEnvBindings}
        rollingBackKey={rollingBackKey}
        exportingScriptId={exportingScriptId}
        ignoredUpdate={
          detailScript &&
          scriptUpdates[detailScript.scriptId] &&
          !visibleScriptUpdates[detailScript.scriptId]
            ? scriptUpdates[detailScript.scriptId]
            : undefined
        }
        upgradingScriptId={upgradingScriptId}
        onClose={() => setDetailScriptId(null)}
        onTogglePatrolTarget={handleTogglePatrolTarget}
        onSaveEnvBindings={handleSaveEnvBindings}
        onNavigateEnvVars={() => {
          setDetailScriptId(null);
          navigate("env");
        }}
        onRollback={handleRollbackVersion}
        onRequestDeleteVersion={setConfirmDeleteVersion}
        onRequestPruneVersions={setConfirmPruneVersions}
        onEditSource={(target) => {
          setDetailScriptId(null);
          openEditor(target);
        }}
        onExportZip={(target) => void exportScriptProject(target)}
        onRequestDelete={setConfirmDelete}
        onRestoreIgnoredUpdate={(scriptId, scriptName) => {
          unignoreScriptUpdateVersion(scriptId);
          pushToast(t("scripts.toast.updateRestored", { name: scriptName }), { tone: "info" });
        }}
        onRequestUpgrade={(update) => {
          if (update.requiresConfirmation) {
            setConfirmUpgrade(update);
          } else {
            void performScriptUpgrade(update, false);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("scripts.confirm.deleteTitle")}
        message={t("scripts.confirm.deleteMessage", { name: confirmDelete?.name ?? "" })}
        danger
        confirmLabel={t("scripts.confirm.deleteConfirm")}
        onConfirm={() => {
          if (!confirmDelete) return;
          const deletedId = confirmDelete.scriptId;
          void api
            .deleteScript(deletedId)
            .then(() => {
              clearScriptUpdate(deletedId);
              pushToast(t("scripts.toast.uninstalled"), { tone: "info" });
              setDetailScriptId(null);
              return load();
            })
            .catch((e) =>
              pushToast(t("scripts.toast.uninstallFailed"), {
                tone: "danger",
                detail: String(e),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteVersion)}
        title={t("scripts.confirm.deleteVersionTitle", {
          version: confirmDeleteVersion?.version ?? "",
        })}
        message={t("scripts.confirm.deleteVersionMessage", {
          name: confirmDeleteVersion?.scriptName ?? "",
          version: confirmDeleteVersion?.version ?? "",
        })}
        danger
        confirmLabel={t("scripts.confirm.deleteVersionConfirm")}
        onConfirm={() => {
          const target = confirmDeleteVersion;
          if (!target) return;
          void api
            .deleteScriptVersion(target.scriptId, target.version)
            .then(() => {
              pushToast(t("scripts.toast.deletedVersion", { version: target.version }), {
                tone: "info",
              });
              return load();
            })
            .catch((e) =>
              pushToast(t("scripts.toast.deleteVersionFailed"), {
                tone: "danger",
                detail: String(e),
              }),
            );
        }}
        onClose={() => setConfirmDeleteVersion(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmPruneVersions)}
        title={t("scripts.confirm.pruneTitle", { name: confirmPruneVersions?.name ?? "" })}
        message={t("scripts.confirm.pruneMessage")}
        danger
        confirmLabel={t("scripts.confirm.pruneConfirm")}
        onConfirm={() => {
          const target = confirmPruneVersions;
          if (!target) return;
          void api
            .pruneScriptVersions(target.scriptId)
            .then((res) => {
              pushToast(t("scripts.toast.prunedVersions", { count: res.removedVersions.length }), {
                tone: "info",
              });
              return load();
            })
            .catch((e) =>
              pushToast(t("scripts.toast.pruneVersionsFailed"), {
                tone: "danger",
                detail: String(e),
              }),
            );
        }}
        onClose={() => setConfirmPruneVersions(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmInstallTemplate)}
        title={
          confirmInstallTemplate?.existing
            ? t("scripts.confirm.installTemplateOverwriteTitle")
            : t("scripts.confirm.installTemplateTitle")
        }
        message={
          confirmInstallTemplate
            ? confirmInstallTemplate.existing
              ? t("scripts.confirm.installTemplateOverwriteMessage", {
                  name: confirmInstallTemplate.name,
                  version: confirmInstallTemplate.tpl.manifest.version,
                  existingName: confirmInstallTemplate.existing.name,
                  existingVersion: confirmInstallTemplate.existing.version,
                  perms: confirmInstallTemplate.tpl.manifest.permissions.join(", ") || "-",
                })
              : t("scripts.confirm.installTemplateMessage", {
                  name: confirmInstallTemplate.name,
                  version: confirmInstallTemplate.tpl.manifest.version,
                  perms: confirmInstallTemplate.tpl.manifest.permissions.join(", ") || "-",
                })
            : ""
        }
        confirmLabel={
          confirmInstallTemplate?.existing
            ? t("scripts.confirm.installTemplateOverwriteConfirm")
            : t("scripts.confirm.installTemplateConfirm")
        }
        onConfirm={() => {
          if (!confirmInstallTemplate) return;
          const target = confirmInstallTemplate;
          performInstallTemplate(target.tpl.id, target.name);
        }}
        onClose={() => setConfirmInstallTemplate(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmUpgrade)}
        title={t("market.confirmSensitiveTitle", {
          name: confirmUpgrade?.name ?? "",
        })}
        message={
          confirmUpgrade
            ? t("market.confirmSensitiveMsg", {
                version: confirmUpgrade.latestVersion,
                sourceName: confirmUpgrade.sourceName,
                perms:
                  confirmUpgrade.sensitivePermissions.join(", ") || t("market.highRiskFallback"),
                envSuffix: "",
                author: confirmUpgrade.author ?? "-",
              })
            : ""
        }
        danger
        confirmLabel={t("market.btnAuthorizeUpgrade")}
        onConfirm={() => {
          if (!confirmUpgrade) return;
          const target = confirmUpgrade;
          setConfirmUpgrade(null);
          void performScriptUpgrade(target, true);
        }}
        onClose={() => setConfirmUpgrade(null)}
      />

      <HttpImportModal
        open={httpImportOpen}
        onClose={() => setHttpImportOpen(false)}
        onGenerated={(draft) => {
          setHttpImportOpen(false);
          openEditorFromImport(draft);
          pushToast(
            draft.createdEnvVar
              ? t("scripts.httpImport.toastGeneratedWithEnv", {
                  envName: draft.createdEnvVar.name,
                })
              : t("scripts.httpImport.toastGenerated"),
            { tone: "success" },
          );
          if (draft.warnings.length > 0) {
            const preview = draft.warnings.slice(0, 3).join(" · ");
            const suffix = draft.warnings.length > 3 ? ` (+${draft.warnings.length - 3})` : "";
            pushToast(
              t("scripts.httpImport.toastWarningsTitle", { count: draft.warnings.length }),
              {
                tone: "warn",
                detail: `${preview}${suffix}`,
              },
            );
          }
        }}
      />

      <ScriptEditorModal {...editorModalProps} />

      <ScriptParamRunModal
        modal={paramRunModal}
        targetIds={paramRunTargets.targetIds}
        targetLabels={paramRunTargets.targetLabels}
        values={paramRunValues}
        running={paramRunning}
        stoppingKey={stoppingKey}
        runState={runState}
        onClose={() => setParamRunModal(null)}
        onValuesChange={setParamRunValues}
        onResetDefault={() => {
          if (paramRunModal) {
            setParamRunValues(buildDefaultScriptParams(paramRunModal.schema));
          }
        }}
        onSaveOnly={() => {
          if (!paramRunModal) return;
          setParamRunning(true);
          void persistSavedParams(paramRunModal.scriptId, paramRunModal.entryId, paramRunValues)
            .then(() => {
              pushToast(t("scripts.paramModal.savedToast"), { tone: "success" });
              setParamRunModal(null);
            })
            .catch((e) => {
              pushToast(e instanceof Error ? e.message : String(e), { tone: "danger" });
            })
            .finally(() => {
              setParamRunning(false);
            });
        }}
        onConfirmRun={() => void confirmParameterizedRun()}
        onStopRuns={stopRuns}
      />
    </>
  );
}
