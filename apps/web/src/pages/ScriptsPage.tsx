import {
  ArrowUpCircle,
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  ExternalLink,
  FileCode2,
  History,
  Info,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Store,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ScriptApiDocs } from "../components/scripts/ScriptApiDocs.js";
import {
  type ScriptEditorAsset,
  type ScriptEditorFile,
  ScriptEditorModal,
} from "../components/scripts/ScriptEditorModal.js";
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
  Drawer,
  EmptyState,
  FilterChip,
  Modal,
  PageHeader,
  SegmentedControl,
  Skeleton,
  SortableChips,
  ToggleSwitch,
} from "../components/ui/index.js";
import {
  type ScriptListItem,
  type ScriptPlatformItem,
  type ScriptTemplateItem,
  type ScriptTriggerModeItem,
  api,
} from "../lib/api/client.js";
import type { FleetDeviceItem } from "../lib/api/types.js";
import { type Locale, type TranslateFn, useI18n } from "../lib/i18n/index.js";
import { formatPlatform, formatTriggerMode } from "../lib/labels.js";
import {
  type RunScope,
  type ScriptUpdateItem,
  cancelQueueButtonLabel,
  findAllScriptQueuedRuns,
  findAllScriptRuns,
  runButtonLabel,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";

type WorkbenchSection = "installed" | "dev";
type ModeFilter = "all" | "queue" | "cooldown";

function buildDefaultScriptTemplate(t: TranslateFn): string {
  const logMsg = JSON.stringify(t("scripts.editor.defaultTemplateLog"));
  return `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info(${logMsg}, { size, app });
    return { status: "done", summary: \`\${app} (\${size.width}x\${size.height})\` };
  },
});
`;
}

function supportsDevicePlatform(
  platforms: ScriptPlatformItem[] | undefined,
  device?: FleetDeviceItem | null,
): boolean {
  if (!device || !platforms || platforms.length === 0) return true;
  return platforms.includes(device.platform);
}

function summarizePlatforms(platforms: ScriptPlatformItem[] | undefined, allLabel: string): string {
  if (!platforms || platforms.length === 0) return allLabel;
  return platforms.map((p) => formatPlatform(p)).join(" / ");
}

function formatInstalledAt(raw: string | number | undefined, locale: Locale): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(locale, { hour12: false });
}

function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

export function ScriptsPage({ section = "installed" }: { section?: WorkbenchSection } = {}) {
  const { t, locale } = useI18n();
  const permissionOptions = useMemo(
    () =>
      [
        {
          id: "device.read",
          label: t("scripts.perm.deviceRead.label"),
          desc: t("scripts.perm.deviceRead.desc"),
          riskLabel: t("scripts.perm.riskNormal"),
          riskTone: "success" as const,
        },
        {
          id: "ocr.read",
          label: t("scripts.perm.ocrRead.label"),
          desc: t("scripts.perm.ocrRead.desc"),
          riskLabel: t("scripts.perm.riskNormal"),
          riskTone: "success" as const,
        },
        {
          id: "device.input",
          label: t("scripts.perm.deviceInput.label"),
          desc: t("scripts.perm.deviceInput.desc"),
          riskLabel: t("scripts.perm.riskAction"),
          riskTone: "info" as const,
        },
        {
          id: "kv.rw",
          label: t("scripts.perm.kvRw.label"),
          desc: t("scripts.perm.kvRw.desc"),
          riskLabel: t("scripts.perm.riskNormal"),
          riskTone: "success" as const,
        },
        {
          id: "notify.send",
          label: t("scripts.perm.notifySend.label"),
          desc: t("scripts.perm.notifySend.desc"),
          riskLabel: t("scripts.perm.riskNormal"),
          riskTone: "success" as const,
        },
        {
          id: "device.shell",
          label: t("scripts.perm.deviceShell.label"),
          desc: t("scripts.perm.deviceShell.desc"),
          riskLabel: t("scripts.perm.riskHigh"),
          riskTone: "warn" as const,
        },
        {
          id: "http.outbound",
          label: t("scripts.perm.httpOutbound.label"),
          desc: t("scripts.perm.httpOutbound.desc"),
          riskLabel: t("scripts.perm.riskHigh"),
          riskTone: "warn" as const,
        },
      ] as const,
    [t],
  );
  const {
    devices,
    activeDeviceId,
    resolveTargetDeviceId,
    refreshStatus,
    pushToast,
    notifyRunStarted,
    navigate,
    openMonitor,
    openScheduleWithSteps,
    activeRuns,
    queuedRuns,
    isRunPending,
    markRunsPending,
    clearRunsPending,
    stopScopeRuns,
    scriptUpdates,
    scriptUpdateChecking,
    checkScriptUpdates,
    clearScriptUpdate,
  } = useAppStore();

  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [templates, setTemplates] = useState<ScriptTemplateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({});
  const [upgradingScriptId, setUpgradingScriptId] = useState<string | null>(null);
  const [confirmUpgrade, setConfirmUpgrade] = useState<ScriptUpdateItem | null>(null);

  // 过滤与目标设备（支持多选并发执行）
  const [searchQuery, setSearchQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>([]);
  const [deviceSelectionTouched, setDeviceSelectionTouched] = useState(false);

  // 批量队列编排
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const [batchOrderMode, setBatchOrderMode] = useState<"fixed" | "random">("fixed");
  const [batchRunning, setBatchRunning] = useState(false);
  const [patrolling, setPatrolling] = useState(false);
  const [uploadingZip, setUploadingZip] = useState(false);
  const [installingTemplateId, setInstallingTemplateId] = useState<string | null>(null);
  const [rollingBackKey, setRollingBackKey] = useState<string | null>(null);
  const [exportingScriptId, setExportingScriptId] = useState<string | null>(null);

  // 详情抽屉 & 删除确认
  const [detailScriptId, setDetailScriptId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ScriptListItem | null>(null);
  const [confirmDeleteVersion, setConfirmDeleteVersion] = useState<{
    scriptId: string;
    scriptName: string;
    version: string;
  } | null>(null);
  const [confirmPruneVersions, setConfirmPruneVersions] = useState<ScriptListItem | null>(null);

  // 代码编辑器弹窗
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingExisting, setEditingExisting] = useState(false);
  const [scriptId, setScriptId] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [scriptLang, setScriptLang] = useState<"ts" | "js">("ts");
  const [description, setDescription] = useState("");
  const [timeoutMs, setTimeoutMs] = useState("30000");
  const [author, setAuthor] = useState("");
  const [authorUrl, setAuthorUrl] = useState("");
  const [repository, setRepository] = useState("");
  const [targetAppName, setTargetAppName] = useState("");
  const [targetAppPkg, setTargetAppPkg] = useState("");
  const [targetAppIosBundleId, setTargetAppIosBundleId] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [paramsJson, setParamsJson] = useState("");
  const [triggerMode, setTriggerMode] = useState<ScriptTriggerModeItem>("manual");
  const [platforms, setPlatforms] = useState<ScriptPlatformItem[]>(["android"]);
  const [permissions, setPermissions] = useState<string[]>(["device.read", "ocr.read"]);
  const [entryPath, setEntryPath] = useState("index.ts");
  const [editorFiles, setEditorFiles] = useState<ScriptEditorFile[]>(() => [
    { path: "index.ts", content: buildDefaultScriptTemplate(t) },
  ]);
  const [activeFilePath, setActiveFilePath] = useState("index.ts");
  const [editorAssets, setEditorAssets] = useState<ScriptEditorAsset[]>([]);
  const [loadingEditorFiles, setLoadingEditorFiles] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);

  // 参数配置运行弹窗
  const [paramRunModal, setParamRunModal] = useState<{
    scriptId: string;
    entryId?: string;
    displayName: string;
    schema: ScriptParamsSchema;
    storageKey: string;
    platforms?: ScriptPlatformItem[];
  } | null>(null);
  const [paramRunDeviceIds, setParamRunDeviceIds] = useState<string[]>([]);
  const [paramRunValues, setParamRunValues] = useState<Record<string, unknown>>({});
  const [paramRunning, setParamRunning] = useState(false);

  // 按钮文案与禁用态：按 (脚本, 入口, 目标设备) 作用域查询真实运行态与排队态
  const runState = useCallback(
    (scope: RunScope, baseLabel?: string) => {
      // 运行/排队实例按「脚本 + 入口」跨所有设备汇总：启动时的设备可能与当前 UI 选中不一致，
      // 停止/取消排队必须覆盖该入口的全部实例。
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
          deviceCount: Math.max(scope.deviceIds.length, runningCount),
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
            {
              tone: "info",
            },
          );
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns, t],
  );

  const load = useCallback(async () => {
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
      pushToast(t("scripts.toast.loadFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (activeDeviceId && devices.some((d) => d.deviceId === activeDeviceId)) {
      setSelectedDeviceIds([activeDeviceId]);
      setDeviceSelectionTouched(true);
    }
  }, [activeDeviceId, devices]);

  const effectiveDeviceIds = useMemo(() => {
    const valid = selectedDeviceIds.filter((id) => devices.some((d) => d.deviceId === id));
    if (valid.length > 0 || deviceSelectionTouched) {
      return valid;
    }
    const fallback = resolveTargetDeviceId();
    return fallback ? [fallback] : [];
  }, [selectedDeviceIds, deviceSelectionTouched, devices, resolveTargetDeviceId]);

  const effectiveDevices = useMemo(
    () =>
      effectiveDeviceIds
        .map((id) => devices.find((d) => d.deviceId === id))
        .filter((d): d is FleetDeviceItem => Boolean(d)),
    [effectiveDeviceIds, devices],
  );

  const effectiveDeviceId = effectiveDeviceIds[0] ?? "";
  const effectiveDevice = effectiveDevices[0] ?? null;

  const toggleTargetDevice = (deviceId: string) => {
    setDeviceSelectionTouched(true);
    setSelectedDeviceIds((prev) => {
      const base = prev.length > 0 || deviceSelectionTouched ? prev : effectiveDeviceIds;
      return base.includes(deviceId) ? base.filter((id) => id !== deviceId) : [...base, deviceId];
    });
  };

  const selectAllDevices = () => {
    setDeviceSelectionTouched(true);
    setSelectedDeviceIds(devices.map((d) => d.deviceId));
  };

  const detailScript = useMemo(
    () => scripts.find((s) => s.scriptId === detailScriptId) ?? null,
    [scripts, detailScriptId],
  );

  // 构建可调度目标索引（用于批量选择展示名称与兼容性检查）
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

  const hasPatrolScripts = useMemo(() => {
    return scripts.some((sc) => {
      if (!sc.enabled) return false;
      if (sc.entries && sc.entries.length > 0) {
        return sc.entries.some((e) => {
          const m = e.triggerMode ?? sc.triggerMode;
          return e.enabled && (m === "cooldown" || m === "hybrid");
        });
      }
      return sc.triggerMode === "cooldown" || sc.triggerMode === "hybrid";
    });
  }, [scripts]);

  const filteredScripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scripts.filter((sc) => {
      if (modeFilter !== "all") {
        const entries = sc.entries ?? [];
        const matchesMode = (m?: ScriptTriggerModeItem) =>
          modeFilter === "queue"
            ? m === "queue" || m === "hybrid" || m === "manual" || !m
            : m === "cooldown" || m === "hybrid";
        const ok =
          entries.length > 0
            ? entries.some((e) => matchesMode(e.triggerMode ?? sc.triggerMode))
            : matchesMode(sc.triggerMode);
        if (!ok) return false;
      }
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

  const toggleSelectTarget = (targetId: string, label: string, plats?: ScriptPlatformItem[]) => {
    const hasCompatible =
      effectiveDevices.length === 0 ||
      effectiveDevices.some((dev) => supportsDevicePlatform(plats, dev));
    if (!selectedSet.has(targetId) && !hasCompatible) {
      pushToast(t("scripts.toast.unsupportedPlatform", { label }), {
        tone: "danger",
      });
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

  const bumpPatchVersion = (raw: string): string => {
    const clean = raw.trim();
    const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(clean);
    if (!match) return clean ? `${clean}.1` : "1.0.1";
    return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] ?? ""}`;
  };

  const openEditor = (existing?: ScriptListItem) => {
    setEditorError(null);
    setSavingEditor(false);
    if (existing) {
      const resolvedEntry = existing.manifest.entry || "index.ts";
      const isJs = /\.(?:js|mjs)$/i.test(resolvedEntry);
      const fallbackContent = existing.sourceCode || buildDefaultScriptTemplate(t);
      setEditingExisting(true);
      setScriptId(existing.scriptId);
      setScriptName(existing.name);
      setVersion(existing.version);
      setScriptLang(isJs ? "js" : "ts");
      setEntryPath(resolvedEntry);
      setEditorFiles([{ path: resolvedEntry, content: fallbackContent }]);
      setActiveFilePath(resolvedEntry);
      setEditorAssets([]);
      setDescription(existing.description ?? existing.manifest.description ?? "");
      setTimeoutMs(String(existing.manifest.timeoutMs ?? 30_000));
      setAuthor(existing.author ?? "");
      setAuthorUrl(existing.authorUrl ?? "");
      setRepository(existing.repository ?? "");
      setTargetAppName(existing.targetApp?.name ?? "");
      setTargetAppPkg(existing.targetApp?.androidPkg ?? "");
      setTargetAppIosBundleId(existing.targetApp?.iosBundleId ?? "");
      setTags([...(existing.tags ?? [])]);
      setParamsJson(existing.params ? JSON.stringify(existing.params, null, 2) : "");
      setTriggerMode(existing.triggerMode ?? "manual");
      setPlatforms(existing.platforms ?? []);
      setPermissions([...(existing.permissions ?? existing.manifest.permissions)]);
      setEditorOpen(true);

      setLoadingEditorFiles(true);
      void api
        .getScriptFiles(existing.scriptId)
        .then((res) => {
          const nextEntry = res.entry || resolvedEntry;
          setEntryPath(nextEntry);
          setScriptLang(/\.(?:js|mjs)$/i.test(nextEntry) ? "js" : "ts");
          if (res.files.length > 0) {
            setEditorFiles(res.files);
            setActiveFilePath(
              res.files.some((f) => f.path === nextEntry)
                ? nextEntry
                : (res.files[0]?.path ?? nextEntry),
            );
          }
          setEditorAssets(res.assets ?? []);
        })
        .catch(() => {
          // 读取失败时保留已展示的单文件回退内容
        })
        .finally(() => {
          setLoadingEditorFiles(false);
        });
    } else {
      setEditingExisting(false);
      setLoadingEditorFiles(false);
      setScriptId(`custom.script_${Date.now().toString(36)}`);
      setScriptName(t("scripts.toast.newScriptDefaultName"));
      setVersion("1.0.0");
      setScriptLang("ts");
      setEntryPath("index.ts");
      setEditorFiles([{ path: "index.ts", content: buildDefaultScriptTemplate(t) }]);
      setActiveFilePath("index.ts");
      setEditorAssets([]);
      setDescription("");
      setTimeoutMs("30000");
      setAuthor("me");
      setAuthorUrl("");
      setRepository("");
      setTargetAppName("");
      setTargetAppPkg("");
      setTargetAppIosBundleId("");
      setTags([]);
      setParamsJson("");
      setTriggerMode("manual");
      setPlatforms(["android"]);
      setPermissions(["device.read", "ocr.read"]);
      setEditorOpen(true);
    }
  };

  const handleScriptLangChange = (nextLang: "ts" | "js") => {
    setScriptLang(nextLang);
    const oldEntry = entryPath;
    const nextEntry = oldEntry.replace(/\.(?:ts|mts|js|mjs)$/i, nextLang === "js" ? ".js" : ".ts");
    const finalEntry =
      nextEntry === oldEntry ? (nextLang === "js" ? "index.js" : "index.ts") : nextEntry;
    if (finalEntry === oldEntry) return;
    setEntryPath(finalEntry);
    setEditorFiles((prev) =>
      prev.map((f) => {
        if (f.path !== oldEntry) return f;
        return { path: finalEntry, content: f.content };
      }),
    );
    if (activeFilePath === oldEntry) {
      setActiveFilePath(finalEntry);
    }
  };

  const handleUpdateFileContent = (path: string, content: string) => {
    setEditorFiles((prev) => prev.map((f) => (f.path === path ? { ...f, content } : f)));
  };

  const handleAddEditorFile = (rawPath: string): string | null => {
    const clean = rawPath.trim().replace(/\\/g, "/");
    if (!clean) return t("scripts.toast.errEmptyFile");
    if (
      clean.startsWith("/") ||
      clean.endsWith("/") ||
      clean.split("/").some((p) => !p || p === "." || p === "..")
    ) {
      return t("scripts.toast.errInvalidPath");
    }
    if (clean === "manifest.json" || clean === "bundle.mjs" || clean === ".pilot-install.json") {
      return t("scripts.toast.errReservedFile");
    }
    if (!/\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i.test(clean)) {
      return t("scripts.toast.errUnsupportedExt");
    }
    if (editorFiles.some((f) => f.path === clean)) {
      return t("scripts.toast.errFileExists", { path: clean });
    }
    const defaultBody = /\.json$/i.test(clean) ? "{\n  \n}\n" : `// ${clean}\n`;
    setEditorFiles((prev) => [...prev, { path: clean, content: defaultBody }]);
    setActiveFilePath(clean);
    return null;
  };

  const handleDeleteEditorFile = (path: string) => {
    if (path === entryPath) return;
    setEditorFiles((prev) => {
      const next = prev.filter((f) => f.path !== path);
      if (activeFilePath === path) {
        setActiveFilePath(next[0]?.path ?? entryPath);
      }
      return next;
    });
  };

  const handleFormatParamsJson = () => {
    const raw = paramsJson.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      setParamsJson(JSON.stringify(parsed, null, 2));
      setEditorError(null);
    } catch (err) {
      setEditorError(
        t("scripts.toast.errFormatParams", {
          detail: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const saveScript = async (opts?: { dryRun?: boolean }) => {
    setEditorError(null);
    const parsedTimeout = Number(timeoutMs.trim());
    if (!Number.isFinite(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 3_600_000) {
      setEditorError(t("scripts.toast.errTimeoutRange"));
      return;
    }

    let parsedParams: ScriptParamsSchema | undefined;
    const rawParams = paramsJson.trim();
    if (rawParams) {
      try {
        const obj = JSON.parse(rawParams) as unknown;
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
          setEditorError(t("scripts.toast.errParamsObject"));
          return;
        }
        parsedParams = obj as ScriptParamsSchema;
      } catch (err) {
        setEditorError(
          t("scripts.toast.errParamsInvalid", {
            detail: err instanceof Error ? err.message : String(err),
          }),
        );
        return;
      }
    }

    const cleanId = scriptId.trim();
    const cleanName = scriptName.trim() || cleanId;
    const cleanAppName = targetAppName.trim();
    const cleanAndroidPkg = targetAppPkg.trim();
    const cleanIosBundleId = targetAppIosBundleId.trim();
    const targetApp =
      cleanAppName || cleanAndroidPkg || cleanIosBundleId
        ? {
            id:
              (cleanAppName || cleanAndroidPkg || cleanIosBundleId)
                .toLowerCase()
                .replace(/[^a-z0-9._-]+/g, "") || "custom-app",
            name: cleanAppName || cleanAndroidPkg || cleanIosBundleId,
            androidPkg: cleanAndroidPkg || undefined,
            iosBundleId: cleanIosBundleId || undefined,
          }
        : undefined;

    const entryFileObj = editorFiles.find((f) => f.path === entryPath) ?? editorFiles[0];
    const resolvedEntry = entryFileObj?.path ?? entryPath;
    const entrySource = entryFileObj?.content ?? "";

    setSavingEditor(true);
    try {
      const saved = await api.saveScript({
        scriptId: cleanId,
        name: cleanName,
        version: version.trim() || "1.0.0",
        entry: resolvedEntry,
        runtime: "L2-subprocess",
        sourceCode: entrySource,
        files: editorFiles,
        description: description.trim() || undefined,
        timeoutMs: Math.round(parsedTimeout),
        author: author.trim() || undefined,
        authorUrl: authorUrl.trim() || undefined,
        repository: repository.trim() || undefined,
        targetApp,
        tags: tags.length > 0 ? tags : undefined,
        triggerMode,
        platforms: platforms.length > 0 ? platforms : undefined,
        permissions,
        params: parsedParams,
      });

      if (opts?.dryRun) {
        const compatibleDevice =
          effectiveDevices.find((d) => supportsDevicePlatform(platforms, d)) ??
          devices.find((d) => supportsDevicePlatform(platforms, d));
        if (!compatibleDevice) {
          pushToast(t("scripts.toast.savedNoDryRunDevice"), { tone: "warn" });
          setEditorOpen(false);
          navigate("automation", "installed");
          await load();
          return;
        }
        const dryParams = parsedParams ? buildDefaultScriptParams(parsedParams) : undefined;
        const runRes = await api.runScript(saved.item.scriptId, {
          deviceId: compatibleDevice.deviceId,
          dryRun: true,
          ...(dryParams ? { params: dryParams } : {}),
        });
        pushToast(t("scripts.toast.savedAndDryRun", { name: cleanName }), {
          tone: "success",
          detail: compatibleDevice.name,
        });
        setEditorOpen(false);
        navigate("automation", "installed");
        await Promise.all([load(), refreshStatus()]);
        if (runRes.item?.runId) {
          openMonitor(runRes.item.runId);
        }
        return;
      }

      pushToast(t("scripts.toast.saved"), { tone: "success" });
      setEditorOpen(false);
      navigate("automation", "installed");
      await load();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setEditorError(detail);
      pushToast(t("scripts.toast.saveFailed"), { tone: "danger", detail });
    } finally {
      setSavingEditor(false);
    }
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
    const scope = {
      scriptId: scriptIdVal,
      entryId: opts?.entryId,
      deviceIds: targetDevices.map((d) => d.deviceId),
    };
    markRunsPending(scope);
    try {
      const results = await Promise.allSettled(
        targetDevices.map((dev) =>
          api
            .runScript(scriptIdVal, {
              deviceId: dev.deviceId,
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

  const triggerScriptRun = (
    sc: ScriptListItem,
    entry?: NonNullable<ScriptListItem["entries"]>[number],
    forceParamsModal = false,
  ) => {
    const schema = entry?.params ?? sc.params;
    const displayName = entry ? `${sc.name} · ${entry.name}` : sc.name;
    const targetPlats = entry ? (entry.platforms ?? sc.platforms) : sc.platforms;
    const compatibleDevices = effectiveDevices.filter((dev) =>
      supportsDevicePlatform(targetPlats, dev),
    );
    if (effectiveDevices.length > 0 && compatibleDevices.length === 0) {
      pushToast(t("scripts.toast.unsupportedPlatform", { label: displayName }), {
        tone: "danger",
      });
      return;
    }

    const storageKey = entry ? `${sc.scriptId}:${entry.id}` : sc.scriptId;
    const hasParams = Boolean(hasScriptParams(schema) && schema);
    const savedParams = hasParams ? loadSavedScriptParams(storageKey, schema) : undefined;
    const needsModal =
      forceParamsModal ||
      (hasParams && hasMissingRequiredParams(schema, savedParams)) ||
      (effectiveDevices.length === 0 && hasParams);

    if (needsModal && schema) {
      const initialIds =
        compatibleDevices.length > 0
          ? compatibleDevices.map((d) => d.deviceId)
          : devices.filter((d) => supportsDevicePlatform(targetPlats, d)).map((d) => d.deviceId);
      setParamRunDeviceIds(initialIds);
      setParamRunValues(savedParams ?? buildDefaultScriptParams(schema));
      setParamRunModal({
        scriptId: sc.scriptId,
        entryId: entry?.id,
        displayName,
        schema,
        storageKey,
        platforms: targetPlats,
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

  const confirmParameterizedRun = async () => {
    if (!paramRunModal) return;
    const targetDevs = devices.filter(
      (d) =>
        paramRunDeviceIds.includes(d.deviceId) &&
        supportsDevicePlatform(paramRunModal.platforms, d),
    );
    if (targetDevs.length === 0) return;
    setParamRunning(true);
    try {
      saveScriptParams(paramRunModal.storageKey, paramRunValues);
      await executeScriptOnDevices(targetDevs, paramRunModal.scriptId, paramRunModal.displayName, {
        entryId: paramRunModal.entryId,
        params: paramRunValues,
      });
      setParamRunModal(null);
    } finally {
      setParamRunning(false);
    }
  };

  const launchBatchQueue = async () => {
    if (effectiveDevices.length === 0) {
      pushToast(t("scripts.toast.selectOneDevice"), { tone: "danger" });
      return;
    }
    if (selectedOrder.length === 0) return;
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
              deviceId: dev.deviceId,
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
    if (effectiveDevices.length === 0) {
      pushToast(t("scripts.toast.selectOneDevice"), { tone: "danger" });
      return;
    }
    setPatrolling(true);
    try {
      const results = await Promise.allSettled(
        effectiveDevices.map((dev) =>
          api.startPatrol({ deviceId: dev.deviceId }).then((res) => ({
            dev,
            runId: res.item?.runId,
            status: res.item?.status,
            queuePosition: res.item?.queuePosition,
          })),
        ),
      );
      const ok = results.filter((r) => r.status === "fulfilled");
      if (ok.length === 0) {
        const err = results[0];
        throw new Error(
          err?.status === "rejected" ? String(err.reason) : t("scripts.toast.noPatrolScript"),
        );
      }
      if (ok.length === 1 && effectiveDevices.length === 1 && ok[0]?.status === "fulfilled") {
        const first = ok[0].value;
        const isQueued = first.status === "queued";
        notifyRunStarted(
          isQueued ? t("scripts.toast.patrolQueuedOne") : t("scripts.toast.patrolStartedOne"),
          first.runId,
          first.dev.name,
          { status: first.status, queuePosition: first.queuePosition },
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
    const count = Object.keys(found).length;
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
        { tone: "success" },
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

  const downloadDts = async () => {
    try {
      const dts = await api.getSdkDts();
      const blob = new Blob([dts], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pilot-script-sdk.d.ts";
      a.click();
      URL.revokeObjectURL(url);
      pushToast(t("scripts.toast.dtsDownloaded"), { tone: "success" });
    } catch (err) {
      pushToast(t("scripts.toast.dtsDownloadFailed"), { tone: "danger", detail: String(err) });
    }
  };

  return (
    <>
      <PageHeader
        title={section === "dev" ? t("scripts.page.titleDev") : t("scripts.page.titleInstalled")}
        subtitle={
          section === "dev" ? t("scripts.page.subtitleDev") : t("scripts.page.subtitleInstalled")
        }
        actions={
          section === "installed" ? (
            <>
              {hasPatrolScripts && (
                <Button disabled={patrolling} onClick={() => void launchPatrol()}>
                  <Compass size={14} />{" "}
                  {patrolling ? t("scripts.batch.starting") : t("scripts.page.patrolNow")}
                </Button>
              )}
              <Button
                disabled={scriptUpdateChecking}
                onClick={() => void handleCheckScriptUpdates()}
              >
                <RefreshCw size={14} className={scriptUpdateChecking ? "pl-spin" : undefined} />{" "}
                {scriptUpdateChecking
                  ? t("scripts.page.checkingUpdates")
                  : t("scripts.page.checkUpdates")}
              </Button>
              <Button onClick={() => navigate("automation", "market")}>
                <Store size={14} /> {t("scripts.page.market")}
              </Button>
              <label
                className="pl-btn"
                style={{
                  cursor: uploadingZip ? "not-allowed" : "pointer",
                  opacity: uploadingZip ? 0.6 : 1,
                }}
              >
                <Upload size={14} />{" "}
                {uploadingZip ? t("market.btnInstalling") : t("scripts.page.uploadZip")}
                <input
                  type="file"
                  accept=".zip"
                  disabled={uploadingZip}
                  style={{ display: "none" }}
                  onChange={(e) => {
                    void handleZipUpload(e.target.files?.[0]);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <Button variant="primary" onClick={() => openEditor()}>
                <Plus size={14} /> {t("scripts.page.newScript")}
              </Button>
            </>
          ) : (
            <Button onClick={() => void downloadDts()}>
              <FileCode2 size={14} /> {t("scripts.page.downloadDts")}
            </Button>
          )
        }
      />

      {section === "installed" && (
        <>
          <Card>
            <div className="pl-between" style={{ flexWrap: "wrap", gap: 10 }}>
              <div className="pl-row" style={{ flexWrap: "wrap", flex: 1 }}>
                <input
                  type="search"
                  className="pl-input"
                  style={{ maxWidth: 260, minWidth: 180 }}
                  placeholder={t("scripts.page.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <SegmentedControl<ModeFilter>
                  ariaLabel={t("scripts.page.modeFilterAria")}
                  value={modeFilter}
                  onChange={setModeFilter}
                  options={[
                    { value: "all", label: t("scripts.page.filterAll", { count: scripts.length }) },
                    { value: "queue", label: t("scripts.page.filterQueue") },
                    { value: "cooldown", label: t("scripts.page.filterCooldown") },
                  ]}
                />
              </div>

              <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {t("scripts.page.targetDevicesLabel", {
                    selected: effectiveDevices.length,
                    total: devices.length,
                  })}
                </span>
                {devices.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {t("scripts.page.noRegisteredDevices")}
                  </span>
                ) : (
                  <>
                    {devices.map((d) => (
                      <FilterChip
                        key={d.deviceId}
                        active={effectiveDeviceIds.includes(d.deviceId)}
                        onClick={() => toggleTargetDevice(d.deviceId)}
                      >
                        {d.name} · {formatPlatform(d.platform)}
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
            </div>
          </Card>

          {loading ? (
            <Card>
              <Skeleton rows={4} />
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
                      <Button onClick={() => navigate("automation", "dev")}>
                        {t("scripts.page.browseTemplates")}
                      </Button>
                      <Button variant="primary" onClick={() => navigate("automation", "market")}>
                        {t("scripts.page.goToMarket")}
                      </Button>
                    </div>
                  ) : undefined
                }
              />
            </Card>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {group.items.map((sc) => {
                      const entries = sc.entries ?? [];
                      const isSuite = entries.length > 0;
                      const expanded = expandedBundles[sc.scriptId] ?? false;
                      const modeMeta = formatTriggerMode(sc.triggerMode);
                      const targetId = `script:${sc.scriptId}`;
                      const compatibleDevices = effectiveDevices.filter((dev) =>
                        supportsDevicePlatform(sc.platforms, dev),
                      );
                      const compatible =
                        effectiveDevices.length === 0 || compatibleDevices.length > 0;
                      const boundCount = sc.targetDevices?.length ?? 0;
                      const pendingUpdate = scriptUpdates[sc.scriptId];
                      const hasCooldownMode =
                        sc.triggerMode === "cooldown" ||
                        sc.triggerMode === "hybrid" ||
                        entries.some((e) => {
                          const m = e.triggerMode ?? sc.triggerMode;
                          return e.enabled && (m === "cooldown" || m === "hybrid");
                        });

                      return (
                        <div
                          key={sc.scriptId}
                          style={{
                            padding: 14,
                            borderRadius: 10,
                            background: selectedSet.has(targetId)
                              ? "var(--accent-soft)"
                              : "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                            opacity: sc.enabled ? 1 : 0.68,
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                          }}
                        >
                          <div className="pl-between" style={{ flexWrap: "wrap", gap: 10 }}>
                            <div className="pl-row" style={{ flexWrap: "wrap", gap: 8 }}>
                              {!isSuite && (
                                <input
                                  type="checkbox"
                                  aria-label={t("scripts.card.selectAria", { name: sc.name })}
                                  checked={selectedSet.has(targetId)}
                                  disabled={
                                    !sc.enabled || (!compatible && !selectedSet.has(targetId))
                                  }
                                  onChange={() =>
                                    toggleSelectTarget(targetId, sc.name, sc.platforms)
                                  }
                                />
                              )}
                              <strong style={{ fontSize: 15 }}>{sc.name}</strong>
                              <Badge tone="amber">v{sc.version}</Badge>
                              <Badge tone="neutral">
                                {summarizePlatforms(sc.platforms, t("scripts.page.allPlatforms"))}
                              </Badge>
                              <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>
                              {boundCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => setDetailScriptId(sc.scriptId)}
                                  title={t("scripts.card.autoPatrolTitle")}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    padding: 0,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Badge tone="info">
                                    {t("scripts.card.autoPatrolPrefix")}
                                    {boundCount === 1
                                      ? (devices.find((d) => d.deviceId === sc.targetDevices?.[0])
                                          ?.name ?? sc.targetDevices?.[0])
                                      : t("scripts.card.deviceCount", { count: boundCount })}
                                  </Badge>
                                </button>
                              ) : hasCooldownMode ? (
                                <button
                                  type="button"
                                  onClick={() => setDetailScriptId(sc.scriptId)}
                                  title={t("scripts.card.autoPatrolDisabledTitle")}
                                  style={{
                                    background: "none",
                                    border: "none",
                                    padding: 0,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Badge tone="neutral">
                                    {t("scripts.card.autoPatrolDisabled")}
                                  </Badge>
                                </button>
                              ) : null}
                              {!isSuite &&
                                (() => {
                                  const q = runState({
                                    scriptId: sc.scriptId,
                                    deviceIds: compatibleDevices.map((d) => d.deviceId),
                                  });
                                  if (q.queuedCount <= 0) return null;
                                  return (
                                    <Badge tone="info">
                                      {q.queuedCount > 1
                                        ? t("scripts.card.queuedMulti", { count: q.queuedCount })
                                        : t("scripts.card.queuedPos", {
                                            pos: q.queuePosition ?? 1,
                                          })}
                                    </Badge>
                                  );
                                })()}
                              {!sc.enabled && (
                                <Badge tone="warn">{t("scripts.card.disabled")}</Badge>
                              )}
                            </div>

                            <div className="pl-row" style={{ flexWrap: "wrap" }}>
                              {pendingUpdate && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  disabled={upgradingScriptId !== null}
                                  title={t("scripts.card.updateAvailableTitle", {
                                    version: pendingUpdate.latestVersion,
                                    source: pendingUpdate.sourceName,
                                  })}
                                  onClick={() => {
                                    if (pendingUpdate.requiresConfirmation) {
                                      setConfirmUpgrade(pendingUpdate);
                                    } else {
                                      void performScriptUpgrade(pendingUpdate, false);
                                    }
                                  }}
                                >
                                  <ArrowUpCircle size={12} />{" "}
                                  {upgradingScriptId === sc.scriptId
                                    ? t("scripts.card.updatingBtn")
                                    : t("scripts.card.updateBtn", {
                                        version: pendingUpdate.latestVersion,
                                      })}
                                </Button>
                              )}
                              {!isSuite && (
                                <>
                                  {hasScriptParams(sc.params) && (
                                    <Button
                                      size="sm"
                                      className="pl-quickrun-icon-btn"
                                      disabled={!sc.enabled || !compatible}
                                      title={t("scripts.card.adjustParamsTitle")}
                                      aria-label={t("scripts.card.adjustParamsAria", {
                                        name: sc.name,
                                      })}
                                      onClick={() => triggerScriptRun(sc, undefined, true)}
                                    >
                                      <SlidersHorizontal size={13} />
                                    </Button>
                                  )}
                                  {(() => {
                                    const st = runState({
                                      scriptId: sc.scriptId,
                                      deviceIds: compatibleDevices.map((d) => d.deviceId),
                                    });
                                    const key = `script:${sc.scriptId}`;
                                    if (st.runningCount > 0) {
                                      return (
                                        <Button
                                          size="sm"
                                          variant="danger"
                                          disabled={stoppingKey === key}
                                          onClick={() => void stopRuns(key, st.runIds, sc.name)}
                                        >
                                          <Square size={12} /> {st.stopLabel}
                                        </Button>
                                      );
                                    }
                                    if (st.queuedCount > 0) {
                                      return (
                                        <Button
                                          size="sm"
                                          title={t("scripts.card.removeFromQueueTitle")}
                                          disabled={stoppingKey === key}
                                          onClick={() =>
                                            void stopRuns(key, st.queuedRunIds, sc.name, true)
                                          }
                                        >
                                          <X size={12} /> {st.cancelQueueLabel}
                                        </Button>
                                      );
                                    }
                                    return (
                                      <Button
                                        size="sm"
                                        variant="primary"
                                        disabled={
                                          (effectiveDevices.length === 0 &&
                                            !hasScriptParams(sc.params)) ||
                                          !sc.enabled ||
                                          !compatible ||
                                          st.busy
                                        }
                                        onClick={() => triggerScriptRun(sc)}
                                      >
                                        <Play size={12} /> {st.label}
                                      </Button>
                                    );
                                  })()}
                                </>
                              )}
                              {isSuite && (
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    setExpandedBundles((prev) => ({
                                      ...prev,
                                      [sc.scriptId]: !expanded,
                                    }))
                                  }
                                >
                                  {expanded ? (
                                    <ChevronDown size={13} />
                                  ) : (
                                    <ChevronRight size={13} />
                                  )}
                                  {expanded
                                    ? t("scripts.card.collapseEntries", { count: entries.length })
                                    : t("scripts.card.expandEntries", { count: entries.length })}
                                </Button>
                              )}
                              <Button size="sm" onClick={() => setDetailScriptId(sc.scriptId)}>
                                <Info size={12} /> {t("scripts.card.details")}
                              </Button>
                              <Button
                                size="sm"
                                onClick={() =>
                                  void api
                                    .toggleScript(sc.scriptId, !sc.enabled)
                                    .then(() => load())
                                    .catch((err) =>
                                      pushToast(t("scripts.toast.toggleScriptFailed"), {
                                        tone: "danger",
                                        detail: err instanceof Error ? err.message : String(err),
                                      }),
                                    )
                                }
                              >
                                {sc.enabled ? t("scripts.card.disable") : t("scripts.card.enable")}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                iconOnly
                                title={t("scripts.card.uninstallTitle")}
                                aria-label={t("scripts.card.uninstallAria", { name: sc.name })}
                                onClick={() => setConfirmDelete(sc)}
                              >
                                <Trash2 size={12} />
                              </Button>
                            </div>
                          </div>

                          {sc.description && (
                            <div className="secondary" style={{ fontSize: 12.5 }}>
                              {sc.description}
                            </div>
                          )}

                          {isSuite && expanded && (
                            <div className="pl-entry-grid">
                              {entries.map((entry) => {
                                const entryTargetId = `script:${sc.scriptId}:${entry.id}`;
                                const entryModeMeta = formatTriggerMode(
                                  entry.triggerMode ?? sc.triggerMode,
                                );
                                const entryPlats = entry.platforms ?? sc.platforms;
                                const entryCompatibleDevices = effectiveDevices.filter((dev) =>
                                  supportsDevicePlatform(entryPlats, dev),
                                );
                                const entryCompatible =
                                  effectiveDevices.length === 0 ||
                                  entryCompatibleDevices.length > 0;
                                const st = runState({
                                  scriptId: sc.scriptId,
                                  entryId: entry.id,
                                  deviceIds: entryCompatibleDevices.map((d) => d.deviceId),
                                });
                                const key = `entry:${sc.scriptId}:${entry.id}`;
                                const displayName = `${sc.name} · ${entry.name}`;

                                return (
                                  <div
                                    key={entry.id}
                                    className="pl-entry-card"
                                    data-selected={selectedSet.has(entryTargetId) || undefined}
                                    data-disabled={!(sc.enabled && entry.enabled) || undefined}
                                  >
                                    <div className="pl-entry-card-head">
                                      <label className="pl-entry-card-title">
                                        <input
                                          type="checkbox"
                                          aria-label={t("scripts.card.selectAria", {
                                            name: entry.name,
                                          })}
                                          checked={selectedSet.has(entryTargetId)}
                                          disabled={
                                            !sc.enabled ||
                                            !entry.enabled ||
                                            (!entryCompatible && !selectedSet.has(entryTargetId))
                                          }
                                          onChange={() =>
                                            toggleSelectTarget(
                                              entryTargetId,
                                              displayName,
                                              entryPlats,
                                            )
                                          }
                                        />
                                        <strong title={entry.name}>{entry.name}</strong>
                                      </label>
                                      <div className="pl-entry-card-badges">
                                        {st.queuedCount > 0 && (
                                          <Badge tone="info" dot>
                                            <span className="tabular">
                                              {st.queuedCount > 1
                                                ? t("scripts.card.queuedMulti", {
                                                    count: st.queuedCount,
                                                  })
                                                : t("scripts.card.queuedPos", {
                                                    pos: st.queuePosition ?? 1,
                                                  })}
                                            </span>
                                          </Badge>
                                        )}
                                        <Badge tone={entryModeMeta.tone}>
                                          {entryModeMeta.label}
                                        </Badge>
                                      </div>
                                    </div>
                                    <div
                                      className="pl-entry-card-desc"
                                      title={entry.description || undefined}
                                    >
                                      {entry.description || t("scripts.card.noDescription")}
                                    </div>
                                    <div className="pl-entry-card-foot">
                                      <ToggleSwitch
                                        checked={entry.enabled}
                                        ariaLabel={
                                          entry.enabled
                                            ? t("scripts.card.disableEntryAria", {
                                                name: entry.name,
                                              })
                                            : t("scripts.card.enableEntryAria", {
                                                name: entry.name,
                                              })
                                        }
                                        onChange={(next) =>
                                          void api
                                            .toggleScriptEntry(sc.scriptId, entry.id, next)
                                            .then(() => load())
                                            .catch((err) =>
                                              pushToast(t("scripts.toast.toggleEntryFailed"), {
                                                tone: "danger",
                                                detail: String(err),
                                              }),
                                            )
                                        }
                                      />
                                      <div
                                        className="pl-row"
                                        style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}
                                      >
                                        {hasScriptParams(entry.params ?? sc.params) && (
                                          <Button
                                            size="sm"
                                            className="pl-quickrun-icon-btn"
                                            disabled={
                                              !sc.enabled || !entry.enabled || !entryCompatible
                                            }
                                            title={t("scripts.card.adjustParamsTitle")}
                                            aria-label={t("scripts.card.adjustParamsAria", {
                                              name: entry.name,
                                            })}
                                            onClick={() => triggerScriptRun(sc, entry, true)}
                                          >
                                            <SlidersHorizontal size={12} />
                                          </Button>
                                        )}
                                        {st.runningCount > 0 ? (
                                          <Button
                                            size="sm"
                                            variant="danger"
                                            disabled={stoppingKey === key}
                                            onClick={() =>
                                              void stopRuns(key, st.runIds, displayName)
                                            }
                                          >
                                            <Square size={11} /> {st.stopLabel}
                                          </Button>
                                        ) : st.queuedCount > 0 ? (
                                          <Button
                                            size="sm"
                                            title={t("scripts.card.removeFromQueueTitle")}
                                            disabled={stoppingKey === key}
                                            onClick={() =>
                                              void stopRuns(key, st.queuedRunIds, displayName, true)
                                            }
                                          >
                                            <X size={11} /> {st.cancelQueueLabel}
                                          </Button>
                                        ) : (
                                          <Button
                                            size="sm"
                                            variant="primary"
                                            disabled={
                                              (effectiveDevices.length === 0 &&
                                                !hasScriptParams(entry.params ?? sc.params)) ||
                                              !sc.enabled ||
                                              !entry.enabled ||
                                              !entryCompatible ||
                                              st.busy
                                            }
                                            onClick={() => triggerScriptRun(sc, entry)}
                                          >
                                            <Play size={11} /> {st.label}
                                          </Button>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Card>
              ))}
            </div>
          )}

          {selectedOrder.length > 0 && (
            <aside className="pl-batch-bar" aria-label={t("scripts.batch.aria")}>
              <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <strong>
                    {t("scripts.batch.selectedCount", { count: selectedOrder.length })}
                  </strong>
                  <select
                    className="pl-select"
                    style={{ width: "auto", minHeight: 34, padding: "4px 8px", fontSize: 12.5 }}
                    value={batchOrderMode}
                    onChange={(e) => setBatchOrderMode(e.target.value as "fixed" | "random")}
                  >
                    <option value="fixed">{t("scripts.batch.orderFixed")}</option>
                    <option value="random">{t("scripts.batch.orderRandom")}</option>
                  </select>
                </div>

                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <Button size="sm" onClick={() => setSelectedOrder([])}>
                    {t("scripts.batch.clearSelection")}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      openScheduleWithSteps(
                        selectedOrder,
                        effectiveDeviceIds.length > 0 ? effectiveDeviceIds : undefined,
                      )
                    }
                  >
                    <CalendarPlus size={13} /> {t("scripts.batch.saveAsSchedule")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={effectiveDevices.length === 0 || batchRunning}
                    onClick={() => void launchBatchQueue()}
                  >
                    <Play size={13} />{" "}
                    {batchRunning ? t("scripts.batch.starting") : t("scripts.batch.runNow")}
                  </Button>
                </div>
              </div>

              <SortableChips
                items={selectedOrder.map((id) => ({
                  id,
                  label: targetMetaMap.get(id)?.label ?? id,
                }))}
                onReorder={reorderSelectedStep}
                onRemove={(id) => setSelectedOrder((prev) => prev.filter((x) => x !== id))}
              />
            </aside>
          )}
        </>
      )}

      {section === "dev" && (
        <>
          <Card title={t("scripts.dev.templatesCardTitle")}>
            <div className="pl-grid pl-grid-2" style={{ alignItems: "stretch" }}>
              {templates.map((tpl) => {
                const tplName =
                  tpl.id === "hello-device"
                    ? t("scripts.dev.tpl.helloDevice.name")
                    : tpl.id === "ocr-find-and-tap"
                      ? t("scripts.dev.tpl.ocrFindAndTap.name")
                      : tpl.id === "feed-browse-loop"
                        ? t("scripts.dev.tpl.feedBrowseLoop.name")
                        : tpl.id === "scheduled-notify-check"
                          ? t("scripts.dev.tpl.scheduledNotifyCheck.name")
                          : tpl.manifest.name;
                const tplDesc =
                  tpl.id === "hello-device"
                    ? t("scripts.dev.tpl.helloDevice.desc")
                    : tpl.id === "ocr-find-and-tap"
                      ? t("scripts.dev.tpl.ocrFindAndTap.desc")
                      : tpl.id === "feed-browse-loop"
                        ? t("scripts.dev.tpl.feedBrowseLoop.desc")
                        : tpl.id === "scheduled-notify-check"
                          ? t("scripts.dev.tpl.scheduledNotifyCheck.desc")
                          : (tpl.manifest.description ?? tpl.id);
                return (
                  <div
                    key={tpl.id}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      height: "100%",
                    }}
                  >
                    <div className="pl-between">
                      <strong>{tplName}</strong>
                      <Badge tone="amber">v{tpl.manifest.version}</Badge>
                    </div>
                    <div className="secondary" style={{ fontSize: 12.5, flex: 1 }}>
                      {tplDesc}
                    </div>
                    <div
                      className="pl-between"
                      style={{ marginTop: "auto", gap: 8, flexWrap: "wrap", alignItems: "center" }}
                    >
                      <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                        {tpl.manifest.permissions.map((p) => (
                          <Badge key={p} tone="neutral">
                            {p}
                          </Badge>
                        ))}
                      </div>
                      <Button
                        size="sm"
                        disabled={installingTemplateId !== null}
                        onClick={() => {
                          if (installingTemplateId) return;
                          setInstallingTemplateId(tpl.id);
                          void api
                            .installTemplate(tpl.id)
                            .then(() => {
                              pushToast(t("scripts.dev.templateInstalled", { name: tplName }), {
                                tone: "success",
                              });
                              navigate("automation", "installed");
                              return load();
                            })
                            .catch((e) =>
                              pushToast(t("scripts.dev.templateInstallFailed"), {
                                tone: "danger",
                                detail: String(e),
                              }),
                            )
                            .finally(() => setInstallingTemplateId(null));
                        }}
                      >
                        <Download size={12} />{" "}
                        {installingTemplateId === tpl.id
                          ? t("market.btnInstalling")
                          : t("scripts.dev.installTemplate")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <ScriptApiDocs
            onDownloadDts={() => void downloadDts()}
            onCopySuccess={(msg) => pushToast(msg, { tone: "info" })}
          />
        </>
      )}

      {/* 脚本详情与版本管理抽屉 */}
      <Drawer
        open={Boolean(detailScript)}
        title={t("scripts.detail.title", { name: detailScript?.name ?? "" })}
        onClose={() => setDetailScriptId(null)}
      >
        {detailScript && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-grid pl-grid-2">
              <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t("scripts.detail.scriptId")}
                </div>
                <div className="mono" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                  {detailScript.scriptId}
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t("scripts.detail.versionAndAuthor")}
                </div>
                <div className="pl-row" style={{ fontSize: 12.5, gap: 6, flexWrap: "wrap" }}>
                  <span>v{detailScript.version}</span>
                  {detailScript.author && (
                    <>
                      <span className="muted">·</span>
                      {safeExternalUrl(detailScript.authorUrl) ? (
                        <a
                          href={safeExternalUrl(detailScript.authorUrl) ?? undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            color: "var(--accent-primary)",
                            textDecoration: "none",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          {detailScript.author}
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      ) : (
                        <span>{detailScript.author}</span>
                      )}
                    </>
                  )}
                  {safeExternalUrl(detailScript.repository) && (
                    <>
                      <span className="muted">·</span>
                      <a
                        href={safeExternalUrl(detailScript.repository) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          color: "var(--accent-primary)",
                          textDecoration: "none",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        {t("scripts.detail.viewSource")}
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    </>
                  )}
                </div>
              </div>
            </div>

            {detailScript.description && (
              <div className="secondary" style={{ fontSize: 13 }}>
                {detailScript.description}
              </div>
            )}

            <div>
              <div className="pl-label" style={{ marginBottom: 6 }}>
                {t("scripts.detail.permissions")}
              </div>
              <div className="pl-row" style={{ flexWrap: "wrap" }}>
                {(detailScript.permissions ?? detailScript.manifest.permissions).map((p) => (
                  <Badge key={p}>{p}</Badge>
                ))}
              </div>
            </div>

            <div>
              <div className="pl-label" style={{ marginBottom: 6 }}>
                {t("scripts.detail.patrolDevices")}
              </div>
              <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                {devices
                  .filter((d) => supportsDevicePlatform(detailScript.platforms, d))
                  .map((d) => {
                    const current = detailScript.targetDevices ?? [];
                    const bound = current.includes(d.deviceId);
                    return (
                      <FilterChip
                        key={d.deviceId}
                        active={bound}
                        onClick={() => {
                          const next = bound
                            ? current.filter((id) => id !== d.deviceId)
                            : [...current, d.deviceId];
                          void api
                            .setScriptTargetDevices(detailScript.scriptId, next)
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
                        }}
                      >
                        {d.name} · {formatPlatform(d.platform)}
                      </FilterChip>
                    );
                  })}
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                {t("scripts.detail.patrolHint")}
              </div>
            </div>

            <div>
              <div className="pl-between" style={{ marginBottom: 6 }}>
                <span className="pl-label">
                  <span className="pl-row">
                    <History size={13} />{" "}
                    {t("scripts.detail.versionsHeader", {
                      count: detailScript.versions?.length ?? 1,
                    })}
                  </span>
                </span>
                {(detailScript.versions?.filter((v) => !v.isActive).length ?? 0) > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmPruneVersions(detailScript)}
                  >
                    <Trash2 size={12} /> {t("scripts.detail.pruneOldVersions")}
                  </Button>
                )}
              </div>
              {detailScript.versions && detailScript.versions.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {detailScript.versions.map((v) => (
                    <div
                      key={v.version}
                      className="pl-between"
                      style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}
                    >
                      <div>
                        <strong className="mono">v{v.version}</strong>{" "}
                        {v.isActive && (
                          <Badge tone="success">{t("scripts.detail.activeVersion")}</Badge>
                        )}
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {formatInstalledAt(v.installedAt, locale)
                            ? `${formatInstalledAt(v.installedAt, locale)} · ${v.packageSha256.slice(0, 16)}…`
                            : `${v.packageSha256.slice(0, 16)}…`}
                        </div>
                      </div>
                      {!v.isActive && (
                        <div className="pl-row" style={{ gap: 6 }}>
                          <Button
                            size="sm"
                            disabled={rollingBackKey !== null}
                            onClick={() => {
                              const rbKey = `${detailScript.scriptId}:${v.version}`;
                              if (rollingBackKey) return;
                              setRollingBackKey(rbKey);
                              void api
                                .rollbackScript(detailScript.scriptId, v.version)
                                .then(() => {
                                  pushToast(t("scripts.toast.rolledBack", { version: v.version }), {
                                    tone: "success",
                                  });
                                  return load();
                                })
                                .catch((e) =>
                                  pushToast(t("scripts.toast.rollbackFailed"), {
                                    tone: "danger",
                                    detail: String(e),
                                  }),
                                )
                                .finally(() => setRollingBackKey(null));
                            }}
                          >
                            <RotateCcw size={12} />{" "}
                            {rollingBackKey === `${detailScript.scriptId}:${v.version}`
                              ? t("common.processing")
                              : t("scripts.detail.switchVersion")}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            iconOnly
                            aria-label={t("scripts.detail.deleteVersionAria", {
                              version: v.version,
                            })}
                            onClick={() =>
                              setConfirmDeleteVersion({
                                scriptId: detailScript.scriptId,
                                scriptName: detailScript.name,
                                version: v.version,
                              })
                            }
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  {t("scripts.detail.noVersionHistory")}
                </div>
              )}
            </div>

            <div
              className="pl-row"
              style={{
                paddingTop: 10,
                borderTop: "1px solid var(--border-subtle)",
                justifyContent: "space-between",
              }}
            >
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  onClick={() => {
                    const target = detailScript;
                    setDetailScriptId(null);
                    openEditor(target);
                  }}
                >
                  <FileCode2 size={12} /> {t("scripts.detail.editSource")}
                </Button>
                <Button
                  size="sm"
                  disabled={exportingScriptId === detailScript.scriptId}
                  onClick={() => void exportScriptProject(detailScript)}
                >
                  <Download size={12} />{" "}
                  {exportingScriptId === detailScript.scriptId
                    ? t("common.processing")
                    : t("scripts.detail.exportZip")}
                </Button>
              </div>
              <Button size="sm" variant="danger" onClick={() => setConfirmDelete(detailScript)}>
                <Trash2 size={12} /> {t("scripts.detail.uninstall")}
              </Button>
            </div>
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("scripts.confirm.deleteTitle")}
        message={t("scripts.confirm.deleteMessage", { name: confirmDelete?.name ?? "" })}
        danger
        confirmLabel={t("scripts.confirm.deleteConfirm")}
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteScript(confirmDelete.scriptId)
            .then(() => {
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

      <ScriptEditorModal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        editingExisting={editingExisting}
        loadingFiles={loadingEditorFiles}
        saving={savingEditor}
        canDryRun={devices.length > 0}
        editorError={editorError}
        scriptId={scriptId}
        onScriptIdChange={setScriptId}
        scriptName={scriptName}
        onScriptNameChange={setScriptName}
        version={version}
        onVersionChange={setVersion}
        onBumpVersion={() => setVersion((v) => bumpPatchVersion(v))}
        scriptLang={scriptLang}
        onScriptLangChange={handleScriptLangChange}
        entryPath={entryPath}
        files={editorFiles}
        activeFilePath={activeFilePath}
        onSelectFile={setActiveFilePath}
        onUpdateFileContent={handleUpdateFileContent}
        onAddFile={handleAddEditorFile}
        onDeleteFile={handleDeleteEditorFile}
        assets={editorAssets}
        description={description}
        onDescriptionChange={setDescription}
        timeoutMs={timeoutMs}
        onTimeoutMsChange={setTimeoutMs}
        author={author}
        onAuthorChange={setAuthor}
        authorUrl={authorUrl}
        onAuthorUrlChange={setAuthorUrl}
        repository={repository}
        onRepositoryChange={setRepository}
        targetAppName={targetAppName}
        onTargetAppNameChange={setTargetAppName}
        targetAppPkg={targetAppPkg}
        onTargetAppPkgChange={setTargetAppPkg}
        targetAppIosBundleId={targetAppIosBundleId}
        onTargetAppIosBundleIdChange={setTargetAppIosBundleId}
        triggerMode={triggerMode}
        onTriggerModeChange={setTriggerMode}
        platforms={platforms}
        onPlatformsChange={setPlatforms}
        permissions={permissions}
        onPermissionsChange={setPermissions}
        permissionOptions={permissionOptions}
        paramsJson={paramsJson}
        onParamsJsonChange={setParamsJson}
        onFormatParamsJson={handleFormatParamsJson}
        onSave={(opts) => void saveScript(opts)}
      />

      <Modal
        open={Boolean(paramRunModal)}
        title={t("scripts.paramModal.title", { name: paramRunModal?.displayName ?? "" })}
        onClose={() => setParamRunModal(null)}
        footer={
          <>
            {paramRunModal && (
              <>
                <Button
                  onClick={() => setParamRunValues(buildDefaultScriptParams(paramRunModal.schema))}
                >
                  {t("scripts.paramModal.resetDefault")}
                </Button>
                <Button
                  onClick={() => {
                    saveScriptParams(paramRunModal.storageKey, paramRunValues);
                    pushToast(t("scripts.paramModal.savedToast"), { tone: "success" });
                    setParamRunModal(null);
                  }}
                >
                  {t("scripts.paramModal.saveOnly")}
                </Button>
              </>
            )}
            <Button onClick={() => setParamRunModal(null)}>{t("common.cancel")}</Button>
            {(() => {
              const st = runState(
                {
                  scriptId: paramRunModal?.scriptId ?? "",
                  entryId: paramRunModal?.entryId,
                  deviceIds: paramRunDeviceIds,
                },
                paramRunDeviceIds.length > 1
                  ? t("scripts.paramModal.runMultiLabel", { count: paramRunDeviceIds.length })
                  : undefined,
              );
              const key = `modal:${paramRunModal?.scriptId ?? ""}:${paramRunModal?.entryId ?? ""}`;
              if (st.runningCount > 0 && paramRunModal) {
                return (
                  <Button
                    variant="danger"
                    disabled={stoppingKey === key}
                    onClick={() => void stopRuns(key, st.runIds, paramRunModal.displayName)}
                  >
                    <Square size={13} /> {st.stopLabel}
                  </Button>
                );
              }
              if (st.queuedCount > 0 && paramRunModal) {
                return (
                  <Button
                    title={t("scripts.card.removeFromQueueTitle")}
                    disabled={stoppingKey === key}
                    onClick={() =>
                      void stopRuns(key, st.queuedRunIds, paramRunModal.displayName, true)
                    }
                  >
                    <X size={13} /> {t("scripts.paramModal.cancelQueue")}
                  </Button>
                );
              }
              return (
                <Button
                  variant="primary"
                  disabled={paramRunDeviceIds.length === 0 || paramRunning || st.busy}
                  onClick={() => void confirmParameterizedRun()}
                >
                  <Play size={13} /> {paramRunning ? t("scripts.batch.starting") : st.label}
                </Button>
              );
            })()}
          </>
        }
      >
        {paramRunModal && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-field">
              <span className="pl-label">{t("scripts.paramModal.targetDevicesLabel")}</span>
              {(() => {
                const eligible = devices.filter((d) =>
                  supportsDevicePlatform(paramRunModal.platforms, d),
                );
                if (eligible.length === 0) {
                  return (
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      {t("scripts.paramModal.noCompatibleDevices")}
                    </span>
                  );
                }
                return (
                  <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                    {eligible.map((d) => {
                      const checked = paramRunDeviceIds.includes(d.deviceId);
                      return (
                        <FilterChip
                          key={d.deviceId}
                          active={checked}
                          onClick={() =>
                            setParamRunDeviceIds((prev) =>
                              prev.includes(d.deviceId)
                                ? prev.filter((id) => id !== d.deviceId)
                                : [...prev, d.deviceId],
                            )
                          }
                        >
                          {d.name} · {formatPlatform(d.platform)}
                        </FilterChip>
                      );
                    })}
                    {eligible.length > 1 && paramRunDeviceIds.length < eligible.length && (
                      <FilterChip
                        active={false}
                        onClick={() => setParamRunDeviceIds(eligible.map((d) => d.deviceId))}
                      >
                        {t("scripts.page.selectAll")}
                      </FilterChip>
                    )}
                  </div>
                );
              })()}
            </div>
            <ScriptParamsForm
              schema={paramRunModal.schema}
              value={paramRunValues}
              onChange={setParamRunValues}
            />
          </div>
        )}
      </Modal>
    </>
  );
}
