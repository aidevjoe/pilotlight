import {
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
import { formatPlatform, formatTriggerMode } from "../lib/labels.js";
import {
  type RunScope,
  cancelQueueButtonLabel,
  findAllScriptQueuedRuns,
  findAllScriptRuns,
  runButtonLabel,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";

type WorkbenchSection = "installed" | "dev";
type ModeFilter = "all" | "queue" | "cooldown";

const DEFAULT_SCRIPT_TEMPLATE = `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("设备探测完成", { size, app });
    return { status: "done", summary: \`\${app} (\${size.width}x\${size.height})\` };
  },
});
`;

const DEFAULT_SCRIPT_TEMPLATE_JS = `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("设备探测完成", { size, app });
    return { status: "done", summary: \`\${app} (\${size.width}x\${size.height})\` };
  },
});
`;

function supportsDevicePlatform(
  platforms: ScriptPlatformItem[] | undefined,
  device?: FleetDeviceItem | null,
): boolean {
  if (!device || !platforms || platforms.length === 0) return true;
  return platforms.includes(device.platform);
}

function summarizePlatforms(platforms?: ScriptPlatformItem[]): string {
  if (!platforms || platforms.length === 0) return "全平台";
  return platforms.map((p) => formatPlatform(p)).join(" / ");
}

function formatInstalledAt(raw?: string | number): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("zh-CN", { hour12: false });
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

const PERMISSION_OPTIONS: ReadonlyArray<{
  id: string;
  label: string;
  desc: string;
  riskLabel: string;
  riskTone: "success" | "info" | "warn";
}> = [
  {
    id: "device.read",
    label: "读取设备与画面",
    desc: "读取屏幕尺寸、前台应用、截图与控件树",
    riskLabel: "常规",
    riskTone: "success",
  },
  {
    id: "ocr.read",
    label: "文字与图标识别",
    desc: "调用 OCR 与模板/视觉图标识别能力",
    riskLabel: "常规",
    riskTone: "success",
  },
  {
    id: "device.input",
    label: "模拟触控与输入",
    desc: "执行点击、滑动、按键与文本输入操作",
    riskLabel: "操作",
    riskTone: "info",
  },
  {
    id: "kv.rw",
    label: "脚本私有存储",
    desc: "读写该脚本隔离命名空间下的 KV 数据",
    riskLabel: "常规",
    riskTone: "success",
  },
  {
    id: "notify.send",
    label: "发送告警通知",
    desc: "通过已配置的通知渠道推送消息",
    riskLabel: "常规",
    riskTone: "success",
  },
  {
    id: "device.shell",
    label: "设备 Shell 命令",
    desc: "在设备上执行自定义 Shell 命令",
    riskLabel: "敏感高风险",
    riskTone: "warn",
  },
  {
    id: "http.outbound",
    label: "发起外部网络请求",
    desc: "通过 ctx.http.fetch 访问外部 HTTP 服务",
    riskLabel: "敏感高风险",
    riskTone: "warn",
  },
];

export function ScriptsPage({ section = "installed" }: { section?: WorkbenchSection } = {}) {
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
  } = useAppStore();

  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [templates, setTemplates] = useState<ScriptTemplateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({});

  // 过滤与目标设备（支持多选并发执行）
  const [searchQuery, setSearchQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>([]);
  const [deviceSelectionTouched, setDeviceSelectionTouched] = useState(false);

  // 批量队列编排
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const [batchOrderMode, setBatchOrderMode] = useState<"fixed" | "random">("fixed");
  const [batchRunning, setBatchRunning] = useState(false);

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
  const [editorFiles, setEditorFiles] = useState<ScriptEditorFile[]>([
    { path: "index.ts", content: DEFAULT_SCRIPT_TEMPLATE },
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
    (scope: RunScope, baseLabel = "立即运行") => {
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
          baseLabel,
        }),
        stopLabel: stopButtonLabel(runningCount),
        cancelQueueLabel: cancelQueueButtonLabel({ queuedCount }),
      };
    },
    [activeRuns, queuedRuns, isRunPending],
  );

  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const stopRuns = useCallback(
    async (key: string, runIds: string[], displayName: string, isQueued = false) => {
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
            detail: `已处理 ${stopped} 个，失败 ${failed} 个：${displayName}`,
          });
        } else {
          pushToast(isQueued ? `已取消排队「${displayName}」` : `已停止「${displayName}」`, {
            tone: "info",
          });
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns],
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
      pushToast("加载脚本列表失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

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
      const groupName = sc.targetApp?.name ?? "通用脚本";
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
  }, [filteredScripts]);

  const selectedSet = useMemo(() => new Set(selectedOrder), [selectedOrder]);

  const toggleSelectTarget = (targetId: string, label: string, plats?: ScriptPlatformItem[]) => {
    const hasCompatible =
      effectiveDevices.length === 0 ||
      effectiveDevices.some((dev) => supportsDevicePlatform(plats, dev));
    if (!selectedSet.has(targetId) && !hasCompatible) {
      pushToast(`「${label}」不支持当前已选设备平台`, {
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
      const fallbackContent =
        existing.sourceCode || (isJs ? DEFAULT_SCRIPT_TEMPLATE_JS : DEFAULT_SCRIPT_TEMPLATE);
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
      setScriptName("自定义自动化脚本");
      setVersion("1.0.0");
      setScriptLang("ts");
      setEntryPath("index.ts");
      setEditorFiles([{ path: "index.ts", content: DEFAULT_SCRIPT_TEMPLATE }]);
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
        const nextContent =
          f.content === DEFAULT_SCRIPT_TEMPLATE || f.content === DEFAULT_SCRIPT_TEMPLATE_JS
            ? nextLang === "js"
              ? DEFAULT_SCRIPT_TEMPLATE_JS
              : DEFAULT_SCRIPT_TEMPLATE
            : f.content;
        return { path: finalEntry, content: nextContent };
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
    if (!clean) return "请输入文件名，例如 utils.ts";
    if (
      clean.startsWith("/") ||
      clean.endsWith("/") ||
      clean.split("/").some((p) => !p || p === "." || p === "..")
    ) {
      return "文件路径不合法，请使用相对路径";
    }
    if (clean === "manifest.json" || clean === "bundle.mjs" || clean === ".pilot-install.json") {
      return "该文件名为系统保留名称";
    }
    if (!/\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i.test(clean)) {
      return "仅支持 .ts / .js / .json / .md 等文本源码文件";
    }
    if (editorFiles.some((f) => f.path === clean)) {
      return `文件 ${clean} 已存在`;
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
        `参数 Schema JSON 格式化失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const saveScript = async (opts?: { dryRun?: boolean }) => {
    setEditorError(null);
    const parsedTimeout = Number(timeoutMs.trim());
    if (!Number.isFinite(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 3_600_000) {
      setEditorError("超时时间必须是 1000 ~ 3600000 之间的毫秒数");
      return;
    }

    let parsedParams: ScriptParamsSchema | undefined;
    const rawParams = paramsJson.trim();
    if (rawParams) {
      try {
        const obj = JSON.parse(rawParams) as unknown;
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
          setEditorError("运行参数 Schema 必须是 JSON 对象（例如包含 type 与 properties）");
          return;
        }
        parsedParams = obj as ScriptParamsSchema;
      } catch (err) {
        setEditorError(
          `运行参数 Schema JSON 格式无效：${err instanceof Error ? err.message : String(err)}`,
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
          pushToast("脚本已保存，但当前没有兼容平台的设备可供演练", { tone: "warn" });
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
        pushToast(`已保存并启动演练「${cleanName}」`, {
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

      pushToast("脚本已编译并保存", { tone: "success" });
      setEditorOpen(false);
      navigate("automation", "installed");
      await load();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setEditorError(detail);
      pushToast("脚本编译保存失败", { tone: "danger", detail });
    } finally {
      setSavingEditor(false);
    }
  };

  const exportScriptProject = async (sc: ScriptListItem) => {
    try {
      const { blob, filename } = await api.exportScriptZip(sc.scriptId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      pushToast(`已导出「${filename}」`, {
        tone: "success",
        detail: "已附带 manifest.json、源码与 pilot-script-sdk.d.ts",
      });
    } catch (err) {
      pushToast("导出 ZIP 工程失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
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
        pushToast("启动失败", { tone: "danger", detail: failed[0] ?? "无可用设备" });
        return;
      }
      if (succeeded.length === 1 && targetDevices.length === 1) {
        const first = succeeded[0];
        const isQueued = first?.status === "queued";
        notifyRunStarted(
          isQueued ? `已加入队列「${displayName}」` : `已启动「${displayName}」`,
          first?.runId,
          first?.dev.name,
          { status: first?.status, queuePosition: first?.queuePosition },
        );
      } else {
        const queuedCount = succeeded.filter((s) => s.status === "queued").length;
        const startedCount = succeeded.length - queuedCount;
        const summaryTitle =
          queuedCount === 0
            ? `已在 ${startedCount} 台设备启动「${displayName}」`
            : startedCount === 0
              ? `已在 ${queuedCount} 台设备加入队列「${displayName}」`
              : `「${displayName}」：${startedCount} 台已启动，${queuedCount} 台已加入队列`;
        pushToast(summaryTitle, {
          tone: startedCount > 0 ? "success" : "info",
          detail:
            failed.length > 0
              ? `跳过/失败: ${failed.join("；")}`
              : succeeded.map((s) => s.dev.name).join("、"),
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
      pushToast(`「${displayName}」不支持当前已选设备平台`, {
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
      pushToast("请先添加并选择目标设备", { tone: "danger" });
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
      pushToast("请先选择至少一台目标设备", { tone: "danger" });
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
        pushToast("已选任务与当前目标设备平台均不兼容", { tone: "danger" });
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
              label: `批量队列 (${selectedOrder.length} 项)`,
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
        pushToast("启动批量队列失败", {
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
            ? `批量队列 (${selectedOrder.length} 项) 已加入队列`
            : `已开始批量执行 (${selectedOrder.length} 项)`,
          firstOk?.runId,
          eligibleDevices[0]?.name,
          { status: firstOk?.status, queuePosition: firstOk?.queuePosition },
        );
      } else {
        const queuedCount = okItems.filter((x) => x.status === "queued").length;
        const startedCount = okItems.length - queuedCount;
        const title =
          queuedCount === 0
            ? `已在 ${startedCount} 台设备启动批量队列 (${selectedOrder.length} 项)`
            : startedCount === 0
              ? `已在 ${queuedCount} 台设备加入批量队列 (${selectedOrder.length} 项)`
              : `批量队列：${startedCount} 台已启动，${queuedCount} 台已加入队列`;
        pushToast(title, {
          tone: startedCount > 0 ? "success" : "info",
          detail: eligibleDevices.map((d) => d.name).join("、"),
        });
      }
      await refreshStatus();
    } catch (err) {
      pushToast("启动批量队列失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchRunning(false);
    }
  };

  const launchPatrol = async () => {
    if (effectiveDevices.length === 0) {
      pushToast("请先选择至少一台目标设备", { tone: "danger" });
      return;
    }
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
        throw new Error(err?.status === "rejected" ? String(err.reason) : "没有可执行巡检脚本");
      }
      if (ok.length === 1 && effectiveDevices.length === 1 && ok[0]?.status === "fulfilled") {
        const first = ok[0].value;
        const isQueued = first.status === "queued";
        notifyRunStarted(
          isQueued ? "冷却任务巡检已加入队列" : "已启动冷却任务巡检",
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
            ? `已在 ${startedCount} 台设备启动冷却任务巡检`
            : startedCount === 0
              ? `已在 ${queuedCount} 台设备加入冷却巡检队列`
              : `冷却巡检：${startedCount} 台已启动，${queuedCount} 台已加入队列`,
          { tone: startedCount > 0 ? "success" : "info" },
        );
      }
      await refreshStatus();
    } catch (err) {
      pushToast("触发巡检失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleZipUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (const byte of buf) bin += String.fromCharCode(byte);
      const base64 = btoa(bin);
      const res = await api.installScriptZip(base64);
      pushToast(
        res.upgraded && res.previousVersion
          ? `ZIP 升级成功：v${res.previousVersion} → v${res.item.version}`
          : `已安装「${file.name}」`,
        {
          tone: "success",
          detail:
            res.upgraded && res.previousVersion ? "已覆盖同 ID 脚本并保留开关状态" : undefined,
        },
      );
      navigate("automation", "installed");
      await load();
    } catch (err) {
      pushToast("ZIP 安装失败", { tone: "danger", detail: String(err) });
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
      pushToast("已下载 pilot-script-sdk.d.ts 类型声明", { tone: "success" });
    } catch (err) {
      pushToast("下载类型文件失败", { tone: "danger", detail: String(err) });
    }
  };

  return (
    <>
      <PageHeader
        title={section === "dev" ? "脚本开发与模板工具" : "自动化脚本库"}
        subtitle={
          section === "dev"
            ? "安装官方示例模板、在线调试脚本并查阅 SDK 接口文档"
            : "按应用管理自动化任务，支持单步运行、批量编排与定时保存"
        }
        actions={
          section === "installed" ? (
            <>
              {hasPatrolScripts && (
                <Button onClick={() => void launchPatrol()}>
                  <Compass size={14} /> 立即巡检
                </Button>
              )}
              <Button onClick={() => navigate("automation", "market")}>
                <Store size={14} /> 脚本市场
              </Button>
              <label className="pl-btn" style={{ cursor: "pointer" }}>
                <Upload size={14} /> 上传 ZIP
                <input
                  type="file"
                  accept=".zip"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    void handleZipUpload(e.target.files?.[0]);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <Button variant="primary" onClick={() => openEditor()}>
                <Plus size={14} /> 编写新脚本
              </Button>
            </>
          ) : (
            <Button onClick={() => void downloadDts()}>
              <FileCode2 size={14} /> 下载 SDK 类型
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
                  placeholder="搜索脚本名称、应用或关键词..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <SegmentedControl<ModeFilter>
                  ariaLabel="脚本模式筛选"
                  value={modeFilter}
                  onChange={setModeFilter}
                  options={[
                    { value: "all", label: `全部 (${scripts.length})` },
                    { value: "queue", label: "队列/手动" },
                    { value: "cooldown", label: "自动冷却" },
                  ]}
                />
              </div>

              <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  执行目标设备 ({effectiveDevices.length}/{devices.length}):
                </span>
                {devices.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    暂无已登记设备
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
                        全选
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
                title={scripts.length === 0 ? "尚未安装任何脚本" : "没有匹配的脚本"}
                detail={
                  scripts.length === 0
                    ? "你可以从「脚本市场」订阅安装、上传脚本包 ZIP，或在「开发工具」安装官方示例模板。"
                    : "尝试清空搜索词或切换任务模式筛选。"
                }
                action={
                  scripts.length === 0 ? (
                    <div className="pl-row">
                      <Button onClick={() => navigate("automation", "dev")}>浏览示例模板</Button>
                      <Button variant="primary" onClick={() => navigate("automation", "market")}>
                        前往脚本市场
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
                                  aria-label={`选择 ${sc.name}`}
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
                              <Badge tone="neutral">{summarizePlatforms(sc.platforms)}</Badge>
                              <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>
                              {boundCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => setDetailScriptId(sc.scriptId)}
                                  title="点击调整后台自动巡检设备"
                                  style={{
                                    background: "none",
                                    border: "none",
                                    padding: 0,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Badge tone="info">
                                    自动巡检：
                                    {boundCount === 1
                                      ? (devices.find((d) => d.deviceId === sc.targetDevices?.[0])
                                          ?.name ?? sc.targetDevices?.[0])
                                      : `${boundCount} 台设备`}
                                  </Badge>
                                </button>
                              ) : hasCooldownMode ? (
                                <button
                                  type="button"
                                  onClick={() => setDetailScriptId(sc.scriptId)}
                                  title="未勾选设备时不会自动巡检，点击去勾选"
                                  style={{
                                    background: "none",
                                    border: "none",
                                    padding: 0,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Badge tone="neutral">未启用自动巡检</Badge>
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
                                        ? `排队 ${q.queuedCount} 台`
                                        : `队列 #${q.queuePosition ?? 1}`}
                                    </Badge>
                                  );
                                })()}
                              {!sc.enabled && <Badge tone="warn">已停用</Badge>}
                            </div>

                            <div className="pl-row" style={{ flexWrap: "wrap" }}>
                              {!isSuite && (
                                <>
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
                                          title="点击移出队列"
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
                                  {hasScriptParams(sc.params) && (
                                    <Button
                                      size="sm"
                                      disabled={!sc.enabled || !compatible}
                                      title="调整运行参数"
                                      aria-label={`调整 ${sc.name} 参数`}
                                      onClick={() => triggerScriptRun(sc, undefined, true)}
                                    >
                                      <SlidersHorizontal size={12} /> 参数
                                    </Button>
                                  )}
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
                                    ? `收起子任务 (${entries.length})`
                                    : `子任务 (${entries.length})`}
                                </Button>
                              )}
                              <Button size="sm" onClick={() => setDetailScriptId(sc.scriptId)}>
                                <Info size={12} /> 详情
                              </Button>
                              <Button
                                size="sm"
                                onClick={() =>
                                  void api
                                    .toggleScript(sc.scriptId, !sc.enabled)
                                    .then(() => load())
                                    .catch((err) =>
                                      pushToast("切换脚本状态失败", {
                                        tone: "danger",
                                        detail: err instanceof Error ? err.message : String(err),
                                      }),
                                    )
                                }
                              >
                                {sc.enabled ? "停用" : "启用"}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                title="卸载脚本"
                                aria-label={`卸载 ${sc.name}`}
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
                                          aria-label={`选择 ${entry.name}`}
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
                                                ? `排队 ${st.queuedCount} 台`
                                                : `队列 #${st.queuePosition ?? 1}`}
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
                                      {entry.description || "暂无描述"}
                                    </div>
                                    <div className="pl-entry-card-foot">
                                      <div className="pl-row" style={{ fontSize: 12, gap: 6 }}>
                                        <ToggleSwitch
                                          checked={entry.enabled}
                                          ariaLabel={
                                            entry.enabled
                                              ? `关闭 ${entry.name}`
                                              : `开启 ${entry.name}`
                                          }
                                          onChange={(next) =>
                                            void api
                                              .toggleScriptEntry(sc.scriptId, entry.id, next)
                                              .then(() => load())
                                              .catch((err) =>
                                                pushToast("切换状态失败", {
                                                  tone: "danger",
                                                  detail: String(err),
                                                }),
                                              )
                                          }
                                        />
                                        <span className="muted">
                                          {entry.enabled ? "已开启" : "已关闭"}
                                        </span>
                                      </div>
                                      <div
                                        className="pl-row"
                                        style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}
                                      >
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
                                            title="点击移出队列"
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
                                        {hasScriptParams(entry.params ?? sc.params) && (
                                          <Button
                                            size="sm"
                                            disabled={
                                              !sc.enabled || !entry.enabled || !entryCompatible
                                            }
                                            title="调整运行参数"
                                            aria-label={`调整 ${entry.name} 参数`}
                                            onClick={() => triggerScriptRun(sc, entry, true)}
                                          >
                                            <SlidersHorizontal size={11} /> 参数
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
            <aside className="pl-batch-bar" aria-label="批量编排动作栏">
              <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <strong>已选 {selectedOrder.length} 项任务</strong>
                  <select
                    className="pl-select"
                    style={{ width: "auto", minHeight: 34, padding: "4px 8px", fontSize: 12.5 }}
                    value={batchOrderMode}
                    onChange={(e) => setBatchOrderMode(e.target.value as "fixed" | "random")}
                  >
                    <option value="fixed">按顺序执行</option>
                    <option value="random">随机打乱执行</option>
                  </select>
                </div>

                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <Button size="sm" onClick={() => setSelectedOrder([])}>
                    清空选择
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
                    <CalendarPlus size={13} /> 存为定时计划
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={effectiveDevices.length === 0 || batchRunning}
                    onClick={() => void launchBatchQueue()}
                  >
                    <Play size={13} /> {batchRunning ? "启动中..." : "立即批量执行"}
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
          <Card title="入门示例模板（一键安装到脚本库）">
            <div className="pl-grid pl-grid-2" style={{ alignItems: "stretch" }}>
              {templates.map((tpl) => (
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
                    <strong>{tpl.manifest.name}</strong>
                    <Badge tone="amber">v{tpl.manifest.version}</Badge>
                  </div>
                  <div className="secondary" style={{ fontSize: 12.5, flex: 1 }}>
                    {tpl.manifest.description ?? tpl.id}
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
                      onClick={() =>
                        void api
                          .installTemplate(tpl.id)
                          .then(() => {
                            pushToast(`已安装模板「${tpl.manifest.name}」`, { tone: "success" });
                            navigate("automation", "installed");
                            return load();
                          })
                          .catch((e) =>
                            pushToast("模板安装失败", { tone: "danger", detail: String(e) }),
                          )
                      }
                    >
                      <Download size={12} /> 安装模板
                    </Button>
                  </div>
                </div>
              ))}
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
        title={`脚本详情 · ${detailScript?.name ?? ""}`}
        onClose={() => setDetailScriptId(null)}
      >
        {detailScript && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-grid pl-grid-2">
              <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  脚本 ID
                </div>
                <div className="mono" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                  {detailScript.scriptId}
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  版本与作者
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
                        查看源码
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
                所需设备权限
              </div>
              <div className="pl-row" style={{ flexWrap: "wrap" }}>
                {(detailScript.permissions ?? detailScript.manifest.permissions).map((p) => (
                  <Badge key={p}>{p}</Badge>
                ))}
              </div>
            </div>

            <div>
              <div className="pl-label" style={{ marginBottom: 6 }}>
                后台自动巡检设备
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
                                  ? `已开启自动巡检 (${next.length} 台设备)`
                                  : "已关闭后台自动巡检（未勾选任何设备）",
                                { tone: "info" },
                              );
                              return load();
                            })
                            .catch((e) =>
                              pushToast("保存绑定失败", { tone: "danger", detail: String(e) }),
                            );
                        }}
                      >
                        {d.name} · {formatPlatform(d.platform)}
                      </FilterChip>
                    );
                  })}
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                仅对勾选的设备自动触发后台冷却巡检；全部不选时不会后台自动执行（仅支持手动运行）。
              </div>
            </div>

            <div>
              <div className="pl-between" style={{ marginBottom: 6 }}>
                <span className="pl-label">
                  <span className="pl-row">
                    <History size={13} /> 安装版本与回滚 ({detailScript.versions?.length ?? 1}
                    ，自动保留最近 3 个)
                  </span>
                </span>
                {(detailScript.versions?.filter((v) => !v.isActive).length ?? 0) > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmPruneVersions(detailScript)}
                  >
                    <Trash2 size={12} /> 清理全部旧版本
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
                        {v.isActive && <Badge tone="success">当前激活</Badge>}
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {formatInstalledAt(v.installedAt)
                            ? `${formatInstalledAt(v.installedAt)} · ${v.packageSha256.slice(0, 16)}…`
                            : `${v.packageSha256.slice(0, 16)}…`}
                        </div>
                      </div>
                      {!v.isActive && (
                        <div className="pl-row" style={{ gap: 6 }}>
                          <Button
                            size="sm"
                            onClick={() =>
                              void api
                                .rollbackScript(detailScript.scriptId, v.version)
                                .then(() => {
                                  pushToast(`已回滚至 v${v.version}`, { tone: "success" });
                                  return load();
                                })
                                .catch((e) =>
                                  pushToast("回滚失败", { tone: "danger", detail: String(e) }),
                                )
                            }
                          >
                            <RotateCcw size={12} /> 切换到此版本
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            aria-label={`删除历史版本 v${v.version}`}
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
                  暂无历史版本记录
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
                  <FileCode2 size={12} /> 编辑源码
                </Button>
                <Button size="sm" onClick={() => void exportScriptProject(detailScript)}>
                  <Download size={12} /> 导出 ZIP 工程
                </Button>
              </div>
              <Button size="sm" variant="danger" onClick={() => setConfirmDelete(detailScript)}>
                <Trash2 size={12} /> 卸载脚本
              </Button>
            </div>
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title="确认卸载脚本？"
        message={`将删除脚本「${confirmDelete?.name ?? ""}」及其已安装版本。`}
        danger
        confirmLabel="卸载"
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteScript(confirmDelete.scriptId)
            .then(() => {
              pushToast("已卸载脚本", { tone: "info" });
              setDetailScriptId(null);
              return load();
            })
            .catch((e) => pushToast("卸载失败", { tone: "danger", detail: String(e) }));
        }}
        onClose={() => setConfirmDelete(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteVersion)}
        title={`删除历史版本 v${confirmDeleteVersion?.version ?? ""}？`}
        message={`将从磁盘与数据库中移除「${confirmDeleteVersion?.scriptName ?? ""}」的历史版本 v${confirmDeleteVersion?.version ?? ""}，当前激活版本不受影响。`}
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteVersion;
          if (!target) return;
          void api
            .deleteScriptVersion(target.scriptId, target.version)
            .then(() => {
              pushToast(`已删除历史版本 v${target.version}`, { tone: "info" });
              return load();
            })
            .catch((e) => pushToast("删除旧版本失败", { tone: "danger", detail: String(e) }));
        }}
        onClose={() => setConfirmDeleteVersion(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmPruneVersions)}
        title={`清理「${confirmPruneVersions?.name ?? ""}」全部旧版本？`}
        message="仅保留当前激活版本，其余历史版本将被移除且无法回滚。"
        danger
        confirmLabel="确认清理"
        onConfirm={() => {
          const target = confirmPruneVersions;
          if (!target) return;
          void api
            .pruneScriptVersions(target.scriptId)
            .then((res) => {
              pushToast(`已清理 ${res.removedVersions.length} 个历史版本`, { tone: "info" });
              return load();
            })
            .catch((e) => pushToast("清理旧版本失败", { tone: "danger", detail: String(e) }));
        }}
        onClose={() => setConfirmPruneVersions(null)}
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
        permissionOptions={PERMISSION_OPTIONS}
        paramsJson={paramsJson}
        onParamsJsonChange={setParamsJson}
        onFormatParamsJson={handleFormatParamsJson}
        onSave={(opts) => void saveScript(opts)}
      />

      <Modal
        open={Boolean(paramRunModal)}
        title={`配置参数并运行 · ${paramRunModal?.displayName ?? ""}`}
        onClose={() => setParamRunModal(null)}
        footer={
          <>
            {paramRunModal && (
              <>
                <Button
                  onClick={() => setParamRunValues(buildDefaultScriptParams(paramRunModal.schema))}
                >
                  恢复默认
                </Button>
                <Button
                  onClick={() => {
                    saveScriptParams(paramRunModal.storageKey, paramRunValues);
                    pushToast("运行参数已保存", { tone: "success" });
                    setParamRunModal(null);
                  }}
                >
                  仅保存参数
                </Button>
              </>
            )}
            <Button onClick={() => setParamRunModal(null)}>取消</Button>
            {(() => {
              const st = runState(
                {
                  scriptId: paramRunModal?.scriptId ?? "",
                  entryId: paramRunModal?.entryId,
                  deviceIds: paramRunDeviceIds,
                },
                paramRunDeviceIds.length > 1
                  ? `立即运行 (${paramRunDeviceIds.length} 台)`
                  : "立即运行",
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
                    title="点击移出队列"
                    disabled={stoppingKey === key}
                    onClick={() =>
                      void stopRuns(key, st.queuedRunIds, paramRunModal.displayName, true)
                    }
                  >
                    <X size={13} /> 取消排队
                  </Button>
                );
              }
              return (
                <Button
                  variant="primary"
                  disabled={paramRunDeviceIds.length === 0 || paramRunning || st.busy}
                  onClick={() => void confirmParameterizedRun()}
                >
                  <Play size={13} /> {paramRunning ? "启动中..." : st.label}
                </Button>
              );
            })()}
          </>
        }
      >
        {paramRunModal && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-field">
              <span className="pl-label">执行目标设备（可多选，仅本次手动运行生效）</span>
              {(() => {
                const eligible = devices.filter((d) =>
                  supportsDevicePlatform(paramRunModal.platforms, d),
                );
                if (eligible.length === 0) {
                  return (
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      暂无兼容该脚本平台的已登记设备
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
                        全选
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
