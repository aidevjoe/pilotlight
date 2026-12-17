import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  ChevronDown,
  Crosshair,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, type ScriptPlatformItem, type ScriptTriggerModeItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatShortcut } from "../../lib/platform.js";
import { useAppStore } from "../../lib/store.js";
import { Button, Checkbox, ConfirmDialog, useDialogLayer } from "../ui/index.js";
import type {
  CodeEditorCursorInfo,
  CodeEditorDiagnosticSummary,
  CodeEditorHandle,
} from "./CodeEditor.js";
import { formatCodeSource } from "./codeFormatter.js";
import { EditorFileSidebar } from "./editor/EditorFileSidebar.js";
import { EditorHeader } from "./editor/EditorHeader.js";
import { EditorMetaTab } from "./editor/EditorMetaTab.js";
import { EditorParamsTab } from "./editor/EditorParamsTab.js";
import { EditorPermissionsTab } from "./editor/EditorPermissionsTab.js";
import { EditorSnippetConsole } from "./editor/EditorSnippetConsole.js";
import { EditorSplitDebugPane } from "./editor/EditorSplitDebugPane.js";
import { EditorStatusBar } from "./editor/EditorStatusBar.js";
import {
  copyTextToClipboard,
  DEFAULT_SPLIT_WIDTH,
  type EditorFieldError,
  type EditorTab,
  type EvalResultState,
  EXAMPLE_HEADLESS_PARAMS_SCHEMA,
  EXAMPLE_PARAMS_SCHEMA,
  extractDefaultParamsFromSchema,
  inferCodeLanguage,
  MAX_SPLIT_WIDTH,
  MIN_SPLIT_WIDTH,
  type PermissionOptionItem,
  parseErrorLocation,
  readEditorSidebarPref,
  readEditorSplitWidth,
  readEditorWordWrap,
  type ScriptEditorAsset,
  type ScriptEditorFile,
  WIDE_SPLIT_WIDTH,
  writeEditorSidebarPref,
  writeEditorSplitWidth,
  writeEditorWordWrap,
} from "./editor/helpers.js";
import {
  buildDefaultScriptParams,
  hasScriptParams,
  ScriptParamsForm,
  type ScriptParamsSchema,
} from "./ScriptParamsForm.js";

function isNarrowEditorViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth <= 1023;
}

function resolveAutoSidebarOpen(fileCount: number, assetCount: number): boolean {
  if (isNarrowEditorViewport()) return false;
  const pref = readEditorSidebarPref();
  if (fileCount > 1 || assetCount > 0) {
    return pref !== "closed";
  }
  return pref === "open";
}

export type { PermissionOptionItem, ScriptEditorAsset, ScriptEditorFile };

const CodeEditor = lazy(() => import("./CodeEditor.js"));

export interface ScriptEditorModalProps {
  open: boolean;
  onClose: () => void;
  editingExisting: boolean;
  loadingFiles: boolean;
  saving: boolean;
  canDryRun: boolean;
  editorError: string | null;
  fieldError?: EditorFieldError | null;
  onClearEditorError?: () => void;
  savedSeq?: number;
  baselineSeq?: number;
  focusTabReq?: { tab: EditorTab; seq: number } | null;
  scriptId: string;
  onScriptIdChange: (v: string) => void;
  scriptName: string;
  onScriptNameChange: (v: string) => void;
  version: string;
  onVersionChange: (v: string) => void;
  onBumpVersion: () => void;
  minPilotVersion: string;
  onMinPilotVersionChange: (v: string) => void;
  scriptLang: "ts" | "js";
  onScriptLangChange: (lang: "ts" | "js") => void;
  entryPath: string;
  files: ScriptEditorFile[];
  activeFilePath: string;
  onSelectFile: (path: string) => void;
  onUpdateFileContent: (path: string, content: string) => void;
  onAddFile: (path: string) => string | null;
  onDeleteFile: (path: string) => void;
  assets: ScriptEditorAsset[];
  onAssetsChanged?: (scriptId: string, assets: ScriptEditorAsset[]) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  timeoutMs: string;
  onTimeoutMsChange: (v: string) => void;
  author: string;
  onAuthorChange: (v: string) => void;
  authorUrl: string;
  onAuthorUrlChange: (v: string) => void;
  repository: string;
  onRepositoryChange: (v: string) => void;
  targetAppName: string;
  onTargetAppNameChange: (v: string) => void;
  targetAppPkg: string;
  onTargetAppPkgChange: (v: string) => void;
  targetAppIosBundleId: string;
  onTargetAppIosBundleIdChange: (v: string) => void;
  triggerMode: ScriptTriggerModeItem;
  onTriggerModeChange: (v: ScriptTriggerModeItem) => void;
  defaultInQueue: boolean;
  onDefaultInQueueChange: (v: boolean) => void;
  isSuite?: boolean;
  platforms: ScriptPlatformItem[];
  onPlatformsChange: (next: ScriptPlatformItem[]) => void;
  permissions: string[];
  onPermissionsChange: (next: string[]) => void;
  accountEnv: string;
  onAccountEnvChange: (v: string) => void;
  allowedEnvText: string;
  onAllowedEnvTextChange: (v: string) => void;
  permissionOptions: ReadonlyArray<PermissionOptionItem>;
  paramsJson: string;
  onParamsJsonChange: (v: string) => void;
  onFormatParamsJson: () => void;
  onApplyScriptMode?: (mode: "device" | "headless") => void;
  onSave: (opts?: { dryRun?: boolean }) => void;
}

export function ScriptEditorModal(props: ScriptEditorModalProps) {
  const {
    open,
    onClose,
    editingExisting,
    loadingFiles,
    saving,
    canDryRun,
    editorError,
    fieldError,
    onClearEditorError,
    savedSeq = 0,
    baselineSeq = 0,
    focusTabReq,
    scriptId,
    onScriptIdChange,
    scriptName,
    onScriptNameChange,
    version,
    onVersionChange,
    onBumpVersion,
    minPilotVersion,
    onMinPilotVersionChange,
    scriptLang,
    onScriptLangChange,
    entryPath,
    files,
    activeFilePath,
    onSelectFile,
    onUpdateFileContent,
    onAddFile,
    onDeleteFile,
    assets,
    onAssetsChanged,
    description,
    onDescriptionChange,
    timeoutMs,
    onTimeoutMsChange,
    author,
    onAuthorChange,
    authorUrl,
    onAuthorUrlChange,
    repository,
    onRepositoryChange,
    targetAppName,
    onTargetAppNameChange,
    targetAppPkg,
    onTargetAppPkgChange,
    targetAppIosBundleId,
    onTargetAppIosBundleIdChange,
    triggerMode,
    onTriggerModeChange,
    defaultInQueue,
    onDefaultInQueueChange,
    isSuite,
    platforms,
    onPlatformsChange,
    permissions,
    onPermissionsChange,
    accountEnv,
    onAccountEnvChange,
    allowedEnvText,
    onAllowedEnvTextChange,
    permissionOptions,
    paramsJson,
    onParamsJsonChange,
    onFormatParamsJson,
    onApplyScriptMode,
    onSave,
  } = props;

  const { t } = useI18n();
  const dryRunCheckboxId = useId();
  const { isHeadlessMode, devices, activeDeviceId, pushToast } = useAppStore();
  const [activeTab, setActiveTab] = useState<EditorTab>("code");
  const [splitDebug, setSplitDebug] = useState(false);
  const [splitWidth, setSplitWidth] = useState<number | null>(() => readEditorSplitWidth());
  const [debugPreviewPref, setDebugPreviewPref] = useState<"auto" | "wide" | "compact">("auto");
  const [debugDeviceLandscape, setDebugDeviceLandscape] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    resolveAutoSidebarOpen(files.length, assets.length),
  );
  const [wordWrap, setWordWrap] = useState(() => readEditorWordWrap());
  const [formattingCode, setFormattingCode] = useState(false);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const [paramsPopoverOpen, setParamsPopoverOpen] = useState(false);
  const [draftParams, setDraftParams] = useState<Record<string, unknown>>({});
  const [cursorInfo, setCursorInfo] = useState<CodeEditorCursorInfo>({
    line: 1,
    col: 1,
    selectionLen: 0,
    cursorCount: 1,
    lineCount: 1,
  });
  const [diagSummary, setDiagSummary] = useState<CodeEditorDiagnosticSummary>({
    errors: 0,
    warnings: 0,
    infos: 0,
  });
  const [debugDeviceId, setDebugDeviceId] = useState("");
  const [evalRunning, setEvalRunning] = useState(false);
  const [evalDryRun, setEvalDryRun] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [evalResult, setEvalResult] = useState<EvalResultState | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [deletedAssets, setDeletedAssets] = useState<string[]>([]);
  const [openSessionSeq, setOpenSessionSeq] = useState(0);

  const codeEditorRef = useRef<CodeEditorHandle | null>(null);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  const paramsPopoverRef = useRef<HTMLDivElement | null>(null);
  const pendingJumpRef = useRef<{ filePath: string; line: number; col: number } | null>(null);
  const splitWidthRef = useRef<number>(DEFAULT_SPLIT_WIDTH);
  const evalAbortRef = useRef<AbortController | null>(null);
  const lastRunRef = useRef<{ mode: "script" } | { mode: "snippet"; code: string } | null>(null);
  const initialSigRef = useRef<string | null>(null);
  const wasLoadingFilesRef = useRef(false);
  const prevSavedSeqRef = useRef(savedSeq);
  const prevBaselineSeqRef = useRef(baselineSeq);
  const manualSidebarInSessionRef = useRef(false);
  const sidebarBeforeSplitRef = useRef<boolean | null>(null);
  const fileAssetCountRef = useRef({ files: files.length, assets: assets.length });
  fileAssetCountRef.current = { files: files.length, assets: assets.length };

  const canHeadlessEval = useMemo(
    () => platforms.length === 0 || platforms.includes("headless"),
    [platforms],
  );

  const isHeadlessOnly = useMemo(
    () => platforms.length > 0 && platforms.every((p) => p === "headless"),
    [platforms],
  );

  useEffect(() => {
    if ((isHeadlessOnly || isHeadlessMode) && splitDebug) {
      setSplitDebug(false);
    }
  }, [isHeadlessOnly, isHeadlessMode, splitDebug]);

  const debugPreviewWide =
    splitWidth !== null
      ? splitWidth >= 480
      : debugPreviewPref === "wide" || (debugPreviewPref === "auto" && debugDeviceLandscape);

  const effectiveSplitWidth =
    splitWidth ?? (debugPreviewWide ? WIDE_SPLIT_WIDTH : DEFAULT_SPLIT_WIDTH);
  splitWidthRef.current = effectiveSplitWidth;

  const handleToggleDebugPreviewWide = useCallback(() => {
    const currentlyWide =
      splitWidth !== null
        ? splitWidth >= 480
        : debugPreviewPref === "wide" || (debugPreviewPref === "auto" && debugDeviceLandscape);
    const nextWidth = currentlyWide ? DEFAULT_SPLIT_WIDTH : WIDE_SPLIT_WIDTH;
    setSplitWidth(nextWidth);
    writeEditorSplitWidth(nextWidth);
    setDebugPreviewPref(currentlyWide ? "compact" : "wide");
  }, [debugDeviceLandscape, debugPreviewPref, splitWidth]);

  const handleStartSplitResize = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = splitWidthRef.current;
    let latestW = startW;
    const onMove = (ev: globalThis.PointerEvent) => {
      const maxAllowed = Math.min(
        MAX_SPLIT_WIDTH,
        Math.max(MIN_SPLIT_WIDTH, window.innerWidth - 420),
      );
      latestW = Math.max(MIN_SPLIT_WIDTH, Math.min(maxAllowed, startW + (startX - ev.clientX)));
      setSplitWidth(latestW);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      writeEditorSplitWidth(latestW);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  const parsedParamsSchema = useMemo<ScriptParamsSchema | null>(() => {
    const raw = paramsJson.trim();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return parsed as ScriptParamsSchema;
    } catch {
      return null;
    }
  }, [paramsJson]);

  const hasConfiguredParams = useMemo(
    () => Boolean(parsedParamsSchema && hasScriptParams(parsedParamsSchema)),
    [parsedParamsSchema],
  );

  const prevParamsSessionRef = useRef(openSessionSeq);

  useEffect(() => {
    const isNewSession = prevParamsSessionRef.current !== openSessionSeq;
    prevParamsSessionRef.current = openSessionSeq;
    if (!parsedParamsSchema || !hasScriptParams(parsedParamsSchema)) {
      setDraftParams({});
      return;
    }
    const defaults = buildDefaultScriptParams(parsedParamsSchema);
    if (isNewSession) {
      setDraftParams(defaults);
      return;
    }
    const propKeys = new Set(Object.keys(parsedParamsSchema.properties ?? {}));
    setDraftParams((prev) => {
      const next: Record<string, unknown> = { ...defaults };
      for (const [k, v] of Object.entries(prev)) {
        if (propKeys.has(k) && v !== undefined) {
          next[k] = v;
        }
      }
      return next;
    });
  }, [parsedParamsSchema, openSessionSeq]);

  const isDraftParamsCustomized = useMemo(() => {
    if (!parsedParamsSchema || !hasScriptParams(parsedParamsSchema)) return false;
    const defaults = buildDefaultScriptParams(parsedParamsSchema);
    const keys = Object.keys(parsedParamsSchema.properties ?? {});
    return keys.some((k) => draftParams[k] !== defaults[k]);
  }, [draftParams, parsedParamsSchema]);

  useEffect(() => {
    if (!runMenuOpen && !paramsPopoverOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      const target = e.target as Node;
      if (runMenuOpen && runMenuRef.current && !runMenuRef.current.contains(target)) {
        setRunMenuOpen(false);
      }
      if (
        paramsPopoverOpen &&
        paramsPopoverRef.current &&
        !paramsPopoverRef.current.contains(target)
      ) {
        setParamsPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRunMenuOpen(false);
        setParamsPopoverOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [paramsPopoverOpen, runMenuOpen]);

  const [detectedPermissions, setDetectedPermissions] = useState<string[]>([]);

  useEffect(() => {
    if (!open || activeTab !== "permissions") return;
    let cancelled = false;
    void import("./codeEditorExtensions.js").then(({ detectUsedPermissionsFromFiles }) => {
      if (cancelled) return;
      setDetectedPermissions(
        detectUsedPermissionsFromFiles(files, isHeadlessOnly || isHeadlessMode),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, files, isHeadlessMode, isHeadlessOnly, open]);

  const bannerErrorLoc = useMemo(
    () => parseErrorLocation(editorError, files),
    [editorError, files],
  );

  const compatibleDebugDevices = useMemo(
    () =>
      isHeadlessOnly || isHeadlessMode
        ? []
        : devices.filter((d) => platforms.length === 0 || platforms.includes(d.platform)),
    [devices, isHeadlessOnly, isHeadlessMode, platforms],
  );

  const debugDevice = useMemo(() => {
    if (compatibleDebugDevices.length === 0) return null;
    return (
      compatibleDebugDevices.find((d) => d.deviceId === debugDeviceId) ??
      compatibleDebugDevices.find((d) => d.deviceId === activeDeviceId) ??
      compatibleDebugDevices.find((d) => d.connectionStatus === "online") ??
      compatibleDebugDevices[0] ??
      null
    );
  }, [compatibleDebugDevices, debugDeviceId, activeDeviceId]);

  const useHeadlessEval = useMemo(() => {
    if (isHeadlessMode) return canHeadlessEval;
    if (isHeadlessOnly) return true;
    if (splitDebug) return false;
    if (debugDeviceId === DEFAULT_HEADLESS_POOL_ID) return true;
    if (!debugDevice && canHeadlessEval) return true;
    return false;
  }, [isHeadlessMode, isHeadlessOnly, splitDebug, debugDeviceId, debugDevice, canHeadlessEval]);

  const canRunSnippet = isHeadlessMode ? canHeadlessEval : useHeadlessEval || Boolean(debugDevice);
  const exampleParamsSchema =
    isHeadlessOnly || isHeadlessMode ? EXAMPLE_HEADLESS_PARAMS_SCHEMA : EXAMPLE_PARAMS_SCHEMA;

  const visibleAssets = useMemo(
    () => assets.filter((a) => !deletedAssets.includes(a.path)),
    [assets, deletedAssets],
  );

  const visibleAssetPaths = useMemo(() => visibleAssets.map((a) => a.path), [visibleAssets]);
  const knownFilePaths = useMemo(() => files.map((f) => f.path), [files]);

  const currentSig = useMemo(
    () =>
      JSON.stringify({
        scriptId,
        scriptName,
        version,
        minPilotVersion,
        scriptLang,
        entryPath,
        files,
        description,
        timeoutMs,
        author,
        authorUrl,
        repository,
        targetAppName,
        targetAppPkg,
        targetAppIosBundleId,
        triggerMode,
        defaultInQueue,
        platforms,
        permissions,
        accountEnv,
        allowedEnvText,
        paramsJson,
      }),
    [
      scriptId,
      scriptName,
      version,
      minPilotVersion,
      scriptLang,
      entryPath,
      files,
      description,
      timeoutMs,
      author,
      authorUrl,
      repository,
      targetAppName,
      targetAppPkg,
      targetAppIosBundleId,
      triggerMode,
      defaultInQueue,
      platforms,
      permissions,
      accountEnv,
      allowedEnvText,
      paramsJson,
    ],
  );

  const currentSigRef = useRef(currentSig);
  currentSigRef.current = currentSig;

  useEffect(() => {
    if (!open) {
      initialSigRef.current = null;
      wasLoadingFilesRef.current = false;
      setConfirmDiscardOpen(false);
      setSplitDebug(false);
      setRunMenuOpen(false);
      setParamsPopoverOpen(false);
      setDraftParams({});
      setEvalResult(null);
      setConsoleOpen(false);
      evalAbortRef.current?.abort();
      evalAbortRef.current = null;
      setEvalRunning(false);
      setDiagSummary({ errors: 0, warnings: 0, infos: 0 });
      lastRunRef.current = null;
      return;
    }
    setOpenSessionSeq((n) => n + 1);
    setActiveTab("code");
    setRunMenuOpen(false);
    setParamsPopoverOpen(false);
    setDraftParams({});
    setDeletedAssets([]);
    setEvalResult(null);
    setConsoleOpen(false);
    setDiagSummary({ errors: 0, warnings: 0, infos: 0 });
    lastRunRef.current = null;
    manualSidebarInSessionRef.current = false;
    sidebarBeforeSplitRef.current = null;
    setSidebarOpen(
      resolveAutoSidebarOpen(fileAssetCountRef.current.files, fileAssetCountRef.current.assets),
    );
    initialSigRef.current = currentSigRef.current;
  }, [open]);

  // 拦截弹窗内 Cmd/Ctrl+S 直接编译并保存，避免触发浏览器保存网页
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!saving) onSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onSave]);

  useEffect(() => {
    if (!open) return;
    if (loadingFiles) {
      wasLoadingFilesRef.current = true;
      return;
    }
    if (wasLoadingFilesRef.current) {
      wasLoadingFilesRef.current = false;
      initialSigRef.current = currentSig;
      if (!manualSidebarInSessionRef.current && !splitDebug) {
        setSidebarOpen(resolveAutoSidebarOpen(files.length, visibleAssets.length));
      }
    }
  }, [open, loadingFiles, currentSig, files.length, visibleAssets.length, splitDebug]);

  // 原地保存成功后刷新脏检测基线，并清理因未保存导致的过期 scriptId 报错
  useEffect(() => {
    if (!open) return;
    if (savedSeq !== prevSavedSeqRef.current) {
      prevSavedSeqRef.current = savedSeq;
      initialSigRef.current = currentSig;
      setEvalResult((prev) =>
        prev && !prev.ok && /originating scriptId/i.test(prev.error ?? "") ? null : prev,
      );
    }
  }, [open, savedSeq, currentSig]);

  // 未修改默认模板时切换运行模式，同步刷新脏检测基线避免误报「未保存」
  useEffect(() => {
    if (!open) return;
    if (baselineSeq !== prevBaselineSeqRef.current) {
      prevBaselineSeqRef.current = baselineSeq;
      initialSigRef.current = currentSig;
    }
  }, [open, baselineSeq, currentSig]);

  // 校验失败时自动切换到对应标签页
  useEffect(() => {
    if (!open || !focusTabReq) return;
    setActiveTab(focusTabReq.tab);
  }, [open, focusTabReq]);

  const handleStopEval = useCallback(() => {
    evalAbortRef.current?.abort();
    evalAbortRef.current = null;
  }, []);

  useEffect(
    () => () => {
      evalAbortRef.current?.abort();
      evalAbortRef.current = null;
    },
    [],
  );

  const isDirty = Boolean(
    open && !loadingFiles && initialSigRef.current !== null && currentSig !== initialSigRef.current,
  );

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }, [isDirty, onClose, saving]);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLayer(open, dialogRef, requestClose, { closeOnEscape: false });

  const activeFile = files.find((f) => f.path === activeFilePath) ?? files[0];
  const activeFileLang = activeFile ? inferCodeLanguage(activeFile.path, scriptLang) : scriptLang;

  const handleJumpToLocation = useCallback(
    (filePath: string, line: number, col = 0) => {
      setActiveTab("code");
      if (activeFile?.path !== filePath) {
        pendingJumpRef.current = { filePath, line, col };
        onSelectFile(filePath);
        return;
      }
      pendingJumpRef.current = null;
      window.requestAnimationFrame(() => {
        codeEditorRef.current?.goToLocation(line, col);
      });
    },
    [activeFile?.path, onSelectFile],
  );

  useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || activeTab !== "code" || activeFile?.path !== pending.filePath) {
      return;
    }
    pendingJumpRef.current = null;
    window.requestAnimationFrame(() => {
      codeEditorRef.current?.goToLocation(pending.line, pending.col);
    });
  }, [activeFile?.path, activeTab]);

  const handleToggleSidebar = useCallback(() => {
    manualSidebarInSessionRef.current = true;
    setSidebarOpen((prev) => {
      const next = !prev;
      if (!splitDebug) {
        sidebarBeforeSplitRef.current = null;
        if (!isNarrowEditorViewport()) {
          writeEditorSidebarPref(next ? "open" : "closed");
        }
      }
      return next;
    });
  }, [splitDebug]);

  const handleToggleWordWrap = useCallback(() => {
    setWordWrap((prev) => {
      const next = !prev;
      writeEditorWordWrap(next);
      return next;
    });
  }, []);

  const handleToggleSplitDebug = useCallback(() => {
    if (isHeadlessMode || isHeadlessOnly) return;
    setSplitDebug((prev) => {
      const next = !prev;
      if (next) {
        setActiveTab("code");
        setSidebarOpen((curSidebar) => {
          sidebarBeforeSplitRef.current = curSidebar;
          return false;
        });
        if (!debugDeviceId && devices.length > 0) {
          const fallback =
            devices.find((d) => d.deviceId === activeDeviceId) ??
            devices.find((d) => d.connectionStatus === "online") ??
            devices[0];
          if (fallback) setDebugDeviceId(fallback.deviceId);
        }
      } else if (sidebarBeforeSplitRef.current !== null) {
        const restore = sidebarBeforeSplitRef.current;
        sidebarBeforeSplitRef.current = null;
        setSidebarOpen(restore);
      }
      return next;
    });
  }, [activeDeviceId, debugDeviceId, devices, isHeadlessMode, isHeadlessOnly]);

  const handleInsertSnippet = useCallback(
    (snippet: string, label?: string) => {
      if (activeTab === "code" && codeEditorRef.current) {
        codeEditorRef.current.insertAtCursor(snippet);
        pushToast(
          label
            ? t("scripts.editor.insertedSnippetNamed", { label })
            : t("scripts.editor.insertedSnippet"),
          { tone: "success" },
        );
      }
    },
    [activeTab, pushToast, t],
  );

  const handleAssetsChanged = useCallback(
    (targetScriptId: string, nextAssets: ScriptEditorAsset[]) => {
      if (targetScriptId === scriptId) {
        const nextPaths = new Set(nextAssets.map((a) => a.path));
        setDeletedAssets((prev) => prev.filter((p) => !nextPaths.has(p)));
      }
      onAssetsChanged?.(targetScriptId, nextAssets);
    },
    [onAssetsChanged, scriptId],
  );

  const handleQuickAddPermission = useCallback(
    (perm: string) => {
      if (permissions.includes(perm)) return;
      onPermissionsChange([...new Set([...permissions, perm])]);
      pushToast(t("scripts.editor.quickAddedPermission", { permission: perm }), {
        tone: "success",
      });
    },
    [onPermissionsChange, permissions, pushToast, t],
  );

  const handleFormatActiveFile = useCallback(async () => {
    if (formattingCode || !activeFile) return;
    setFormattingCode(true);
    try {
      const formatted = await formatCodeSource(activeFile.content, activeFileLang);
      if (formatted !== activeFile.content) {
        onUpdateFileContent(activeFile.path, formatted);
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      pushToast(t("scripts.editor.formatCodeFailed"), { tone: "danger", detail });
    } finally {
      setFormattingCode(false);
    }
  }, [activeFile, activeFileLang, formattingCode, onUpdateFileContent, pushToast, t]);

  const executeDraftEval = useCallback(
    async (
      target:
        | { mode: "script"; draftFiles: Array<{ path: string; content: string }> }
        | { mode: "snippet"; snippet: string },
    ) => {
      const parsedParams = hasConfiguredParams
        ? draftParams
        : extractDefaultParamsFromSchema(paramsJson);
      onClearEditorError?.();
      setEvalRunning(true);
      setConsoleOpen(true);
      const parsedAllowedEnv = Array.from(
        new Set(
          allowedEnvText
            .split(/[\s,，;；]+/)
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      );
      const basePayload = {
        scriptId: editingExisting && scriptId ? scriptId : undefined,
        permissions,
        ...(accountEnv.trim() ? { accountEnv: accountEnv.trim() } : {}),
        ...(parsedAllowedEnv.length > 0 ? { allowedEnv: parsedAllowedEnv } : {}),
        dryRun: evalDryRun,
        params: parsedParams,
      };
      const evalPayload =
        target.mode === "script"
          ? {
              ...basePayload,
              mode: "script" as const,
              entry: entryPath,
              files: target.draftFiles,
              language: scriptLang,
              timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 120_000) : 60_000,
            }
          : {
              ...basePayload,
              mode: "snippet" as const,
              code: target.snippet,
              language: (activeFileLang === "js" ? "js" : "ts") as "ts" | "js",
              timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 60_000) : 30_000,
            };
      const snippetPreview =
        target.mode === "script" ? entryPath : (target.snippet.split("\n")[0]?.slice(0, 60) ?? "");
      const controller = new AbortController();
      evalAbortRef.current = controller;
      try {
        const res =
          useHeadlessEval || !debugDevice
            ? await api.evalHeadlessSnippet(evalPayload, { signal: controller.signal })
            : await api.evalDeviceSnippet(debugDevice.deviceId, evalPayload, {
                signal: controller.signal,
              });
        setEvalResult({
          mode: target.mode,
          ok: res.ok,
          durationMs: res.durationMs,
          output: res.output,
          error: res.error,
          errorCode: res.errorCode,
          stack: res.stack,
          logs: res.logs.map((l, i) => ({ ...l, _key: `${l.ts}-${l.level}-${i}` })),
          snippetPreview,
        });
        if (res.ok) {
          pushToast(
            t(
              target.mode === "script"
                ? "scripts.editor.runScriptDoneToast"
                : "scripts.editor.evalDoneToast",
              { durationMs: res.durationMs },
            ),
            { tone: "success" },
          );
        } else {
          pushToast(
            t(
              target.mode === "script"
                ? "scripts.editor.runScriptFailToast"
                : "scripts.editor.evalFailToast",
            ),
            { tone: "danger", detail: res.error },
          );
        }
      } catch (err) {
        if (controller.signal.aborted) {
          pushToast(t("scripts.editor.evalAbortedToast"), { tone: "info" });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setEvalResult({
          mode: target.mode,
          ok: false,
          durationMs: 0,
          error: message,
          logs: [],
          snippetPreview,
        });
        pushToast(
          t(
            target.mode === "script"
              ? "scripts.editor.runScriptRequestFailToast"
              : "scripts.editor.evalRequestFailToast",
          ),
          { tone: "danger", detail: message },
        );
      } finally {
        if (evalAbortRef.current === controller) {
          evalAbortRef.current = null;
        }
        setEvalRunning(false);
      }
    },
    [
      accountEnv,
      activeFileLang,
      allowedEnvText,
      debugDevice,
      draftParams,
      editingExisting,
      entryPath,
      evalDryRun,
      hasConfiguredParams,
      onClearEditorError,
      paramsJson,
      permissions,
      pushToast,
      scriptId,
      scriptLang,
      t,
      timeoutMs,
      useHeadlessEval,
    ],
  );

  const ensureCanRunEval = useCallback(() => {
    if (canRunSnippet) return true;
    pushToast(
      isHeadlessMode ? t("scripts.editor.noDebugHeadlessTitle") : t("scripts.editor.noDebugDevice"),
      {
        tone: "warn",
        detail: isHeadlessMode
          ? t("scripts.editor.noDebugHeadlessDetail")
          : t("scripts.editor.noDebugDeviceDetail"),
      },
    );
    return false;
  }, [canRunSnippet, isHeadlessMode, pushToast, t]);

  const handleRunFullScript = useCallback(async () => {
    if (evalRunning || !ensureCanRunEval()) return;
    const draftFiles = files.map((f) => ({ path: f.path, content: f.content }));
    if (draftFiles.length === 0) return;
    lastRunRef.current = { mode: "script" };
    await executeDraftEval({ mode: "script", draftFiles });
  }, [ensureCanRunEval, evalRunning, executeDraftEval, files]);

  const handleRunSnippet = useCallback(
    async (overrideCode?: string) => {
      if (evalRunning || !ensureCanRunEval()) return;
      const snippet = (
        overrideCode ??
        codeEditorRef.current?.getSelectionOrLine()?.text ??
        ""
      ).trim();
      if (!snippet) {
        pushToast(t("scripts.editor.emptySnippet"), { tone: "info" });
        return;
      }
      // 选中了包含 export default / defineScript 的完整脚本模块时，直接按完整脚本试运行，避免包装进 run(ctx) 触发 Unexpected "export"
      if (
        /^\s*export\s+(?:default|async\s+function\s+run|function\s+run|const\s+run)\b/m.test(
          snippet,
        )
      ) {
        await handleRunFullScript();
        return;
      }
      lastRunRef.current = { mode: "snippet", code: snippet };
      await executeDraftEval({ mode: "snippet", snippet });
    },
    [ensureCanRunEval, evalRunning, executeDraftEval, handleRunFullScript, pushToast, t],
  );

  const handleRunShortcut = useCallback(() => {
    setRunMenuOpen(false);
    setParamsPopoverOpen(false);
    if (hasSelection && activeFileLang !== "json") {
      void handleRunSnippet();
    } else {
      void handleRunFullScript();
    }
  }, [activeFileLang, handleRunFullScript, handleRunSnippet, hasSelection]);

  const handleRerunLast = useCallback(() => {
    const last = lastRunRef.current;
    if (!last) return;
    if (last.mode === "script") {
      void handleRunFullScript();
    } else {
      void handleRunSnippet(last.code);
    }
  }, [handleRunFullScript, handleRunSnippet]);

  const handleCopyConsoleOutput = useCallback(() => {
    if (!evalResult) return;
    const parts: string[] = [];
    if (evalResult.error) parts.push(`ERROR: ${evalResult.error}`);
    if (evalResult.output !== undefined) {
      parts.push(
        typeof evalResult.output === "string"
          ? evalResult.output
          : JSON.stringify(evalResult.output, null, 2),
      );
    }
    for (const log of evalResult.logs) {
      const extra = [
        log.reason ? `(${log.reason})` : "",
        log.meta !== undefined ? JSON.stringify(log.meta) : "",
      ]
        .filter(Boolean)
        .join(" ");
      parts.push(`[${log.level}] ${log.message}${extra ? ` ${extra}` : ""}`);
    }
    const text = parts.join("\n") || "(empty)";
    void copyTextToClipboard(text).then((ok) =>
      pushToast(ok ? t("scripts.editor.copiedOutput") : t("scripts.editor.copyFailed"), {
        tone: ok ? "success" : "warn",
      }),
    );
  }, [evalResult, pushToast, t]);

  if (!open) return null;

  return (
    <>
      <dialog
        ref={dialogRef}
        open
        tabIndex={-1}
        aria-modal="true"
        className="pl-editor-workspace"
        aria-label={t("scripts.editor.dialogAria")}
      >
        <EditorHeader
          editingExisting={editingExisting}
          scriptId={scriptId}
          scriptName={scriptName}
          version={version}
          isHeadlessOnly={isHeadlessOnly}
          isHeadlessMode={isHeadlessMode}
          isDirty={isDirty}
          saving={saving}
          canDryRun={canDryRun}
          activeTab={activeTab}
          fileCount={files.length}
          permissionCount={permissions.length}
          hasParams={Boolean(paramsJson.trim())}
          splitDebug={splitDebug}
          onBumpVersion={onBumpVersion}
          onApplyScriptMode={onApplyScriptMode}
          onSelectTab={setActiveTab}
          onToggleSplitDebug={handleToggleSplitDebug}
          onSave={onSave}
          onRequestClose={requestClose}
        />

        {/* 中央工作区 */}
        <div className="pl-editor-body">
          {editorError && (
            <div role="alert" className="pl-editor-error-banner">
              <div className="pl-flex-1 pl-min-w-0">
                <strong>{t("scripts.editor.compileErrorPrefix")}</strong>
                <span className="mono">{editorError}</span>
              </div>
              {bannerErrorLoc && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="pl-editor-error-jump"
                  onClick={() =>
                    handleJumpToLocation(
                      bannerErrorLoc.filePath,
                      bannerErrorLoc.line,
                      bannerErrorLoc.col,
                    )
                  }
                >
                  <Crosshair size={12} />
                  {t("scripts.editor.jumpToErrorLocation", {
                    file: bannerErrorLoc.filePath,
                    line: bannerErrorLoc.line,
                  })}
                </Button>
              )}
              {onClearEditorError && (
                <button
                  type="button"
                  className="pl-editor-error-dismiss"
                  title={t("scripts.editor.dismissError")}
                  aria-label={t("scripts.editor.dismissError")}
                  onClick={onClearEditorError}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}

          <div
            role="tabpanel"
            id="editor-panel-code"
            aria-labelledby="editor-tab-code"
            className={splitDebug ? "pl-editor-split-layout" : "pl-editor-left-col"}
            data-wide-preview={splitDebug && debugPreviewWide ? "true" : undefined}
            style={
              activeTab === "code"
                ? splitDebug
                  ? ({
                      "--pl-editor-split-pane-w": `${effectiveSplitWidth}px`,
                    } as CSSProperties)
                  : undefined
                : { display: "none" }
            }
          >
            <div className="pl-editor-left-col">
              <div className="pl-editor-code-layout" data-sidebar={sidebarOpen ? "open" : "closed"}>
                {sidebarOpen && (
                  <EditorFileSidebar
                    key={openSessionSeq}
                    files={files}
                    activeFilePath={activeFile?.path ?? ""}
                    entryPath={entryPath}
                    scriptLang={scriptLang}
                    loadingFiles={loadingFiles}
                    visibleAssets={visibleAssets}
                    editingExisting={editingExisting}
                    scriptId={scriptId}
                    isHeadless={isHeadlessOnly || isHeadlessMode}
                    onSelectFile={onSelectFile}
                    onAddFile={onAddFile}
                    onDeleteFile={onDeleteFile}
                    onInsertImageSnippet={(snippet) =>
                      codeEditorRef.current?.insertAtCursor(snippet)
                    }
                    onAssetDeleted={(assetPath) => setDeletedAssets((prev) => [...prev, assetPath])}
                  />
                )}

                <section
                  className="pl-editor-code-pane"
                  aria-label={t("scripts.editor.codePaneAria")}
                >
                  <div className="pl-editor-toolbar">
                    <div className="pl-row pl-gap-1-5 pl-min-w-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        title={
                          sidebarOpen
                            ? t("scripts.editor.toggleSidebarHide")
                            : t("scripts.editor.toggleSidebarShow")
                        }
                        aria-label={
                          sidebarOpen
                            ? t("scripts.editor.toggleSidebarHide")
                            : t("scripts.editor.toggleSidebarShow")
                        }
                        onClick={handleToggleSidebar}
                      >
                        {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
                      </Button>
                      {!sidebarOpen && files.length > 1 ? (
                        <select
                          className="pl-select pl-editor-file-select mono"
                          value={activeFile?.path ?? entryPath}
                          aria-label={t("scripts.editor.fileListAria")}
                          onChange={(e) => onSelectFile(e.target.value)}
                        >
                          {files.map((file) => (
                            <option key={file.path} value={file.path}>
                              {file.path}
                              {file.path === entryPath
                                ? ` (${t("scripts.editor.entryBadge")})`
                                : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <strong className="mono truncate pl-text-sm">
                          {activeFile?.path ?? entryPath}
                        </strong>
                      )}
                    </div>
                    <div className="pl-row pl-gap-1-5">
                      {!splitDebug &&
                        !isHeadlessMode &&
                        !isHeadlessOnly &&
                        compatibleDebugDevices.length > 0 && (
                          <select
                            className="pl-select pl-editor-device-select"
                            value={
                              useHeadlessEval
                                ? DEFAULT_HEADLESS_POOL_ID
                                : (debugDevice?.deviceId ?? "")
                            }
                            onChange={(e) => setDebugDeviceId(e.target.value)}
                            aria-label={t("scripts.editor.selectDebugDeviceAria")}
                            title={t("scripts.editor.debugDevice")}
                          >
                            {canHeadlessEval && (
                              <option value={DEFAULT_HEADLESS_POOL_ID}>
                                {t("schedules.headlessBadge")}
                              </option>
                            )}
                            {compatibleDebugDevices.map((d) => (
                              <option key={d.deviceId} value={d.deviceId}>
                                {d.name}
                                {d.connectionStatus === "error"
                                  ? ` (${t("scripts.editor.deviceOffline")})`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        )}
                      {hasConfiguredParams && parsedParamsSchema && (
                        <div className="pl-editor-popover-wrap" ref={paramsPopoverRef}>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="pl-editor-tool-toggle"
                            data-active={paramsPopoverOpen || isDraftParamsCustomized || undefined}
                            aria-haspopup="dialog"
                            aria-expanded={paramsPopoverOpen}
                            title={t("scripts.editor.debugParamsTitle")}
                            onClick={() => setParamsPopoverOpen((v) => !v)}
                          >
                            <SlidersHorizontal size={12} />
                            <span>{t("scripts.editor.debugParamsBtn")}</span>
                          </Button>
                          {paramsPopoverOpen && (
                            <div
                              className="pl-editor-params-popover"
                              role="dialog"
                              aria-label={t("scripts.editor.debugParamsTitle")}
                            >
                              <div className="pl-between pl-gap-2">
                                <strong className="pl-text-xs">
                                  {t("scripts.editor.debugParamsTitle")}
                                </strong>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={!isDraftParamsCustomized}
                                  onClick={() =>
                                    setDraftParams(buildDefaultScriptParams(parsedParamsSchema))
                                  }
                                >
                                  <RotateCcw size={11} />
                                  {t("scripts.paramModal.resetDefault")}
                                </Button>
                              </div>
                              <div className="pl-editor-params-popover-body">
                                <ScriptParamsForm
                                  schema={parsedParamsSchema}
                                  value={draftParams}
                                  onChange={setDraftParams}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      <label
                        htmlFor={dryRunCheckboxId}
                        data-checked={evalDryRun || undefined}
                        className="pl-row pl-editor-dryrun-label"
                        title={
                          useHeadlessEval
                            ? t("scripts.editor.dryRunHeadlessTitle")
                            : t("scripts.editor.dryRunTitle")
                        }
                      >
                        <Checkbox
                          id={dryRunCheckboxId}
                          checked={evalDryRun}
                          onChange={(e) => setEvalDryRun(e.target.checked)}
                        />
                        <span className="muted">{t("scripts.editor.dryRunLabel")}</span>
                      </label>
                      {evalRunning ? (
                        <Button
                          size="sm"
                          variant="danger"
                          title={t("scripts.editor.stopRunTitle")}
                          onClick={handleStopEval}
                        >
                          <Square size={11} />
                          {t("scripts.editor.stopRun")}
                        </Button>
                      ) : (
                        <div className="pl-editor-run-split" ref={runMenuRef}>
                          <Button
                            size="sm"
                            className="pl-btn-accent-soft pl-editor-run-main"
                            disabled={!canRunSnippet || files.length === 0}
                            title={
                              !canRunSnippet && isHeadlessMode
                                ? t("scripts.editor.noDebugHeadlessTitle")
                                : hasSelection && activeFileLang !== "json"
                                  ? t("scripts.editor.runSnippetTitle")
                                  : t("scripts.editor.runScriptTitle")
                            }
                            onClick={handleRunShortcut}
                          >
                            {hasSelection && activeFileLang !== "json" ? (
                              <>
                                <Zap size={12} />
                                {t("scripts.editor.evalSelectionShort")}
                              </>
                            ) : (
                              <>
                                <Play size={12} />
                                {t("scripts.editor.runScript")}
                              </>
                            )}
                          </Button>
                          <button
                            type="button"
                            className="pl-btn pl-btn-sm pl-btn-accent-soft pl-editor-run-caret"
                            disabled={!canRunSnippet || files.length === 0}
                            aria-haspopup="menu"
                            aria-expanded={runMenuOpen}
                            aria-label={t("scripts.editor.runMenuAria")}
                            title={t("scripts.editor.runMenuAria")}
                            onClick={() => setRunMenuOpen((v) => !v)}
                          >
                            <ChevronDown size={12} aria-hidden="true" />
                          </button>
                          {runMenuOpen && (
                            <div className="pl-editor-run-menu" role="menu">
                              <button
                                type="button"
                                role="menuitem"
                                className="pl-editor-run-menu-item"
                                onClick={() => {
                                  setRunMenuOpen(false);
                                  void handleRunFullScript();
                                }}
                              >
                                <Play size={12} />
                                <span>{t("scripts.editor.runFullScriptMenu")}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="pl-editor-run-menu-item"
                                disabled={activeFileLang === "json"}
                                onClick={() => {
                                  setRunMenuOpen(false);
                                  void handleRunSnippet();
                                }}
                              >
                                <Zap size={12} />
                                <span>
                                  {t("scripts.editor.runSelectionOrLineMenu", {
                                    shortcut: formatShortcut("↵"),
                                  })}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      {(evalResult || evalRunning) && (
                        <Button size="sm" variant="ghost" onClick={() => setConsoleOpen((v) => !v)}>
                          <Terminal size={12} />{" "}
                          {consoleOpen
                            ? t("scripts.editor.hideOutput")
                            : t("scripts.editor.showOutput")}
                        </Button>
                      )}
                      <span className="pl-editor-toolbar-sep" aria-hidden="true" />
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        title={t("scripts.editor.findReplace", { shortcut: formatShortcut("F") })}
                        aria-label={t("scripts.editor.findReplace", {
                          shortcut: formatShortcut("F"),
                        })}
                        onClick={() => codeEditorRef.current?.openSearch()}
                      >
                        <Search size={13} />
                      </Button>
                    </div>
                  </div>
                  {activeFile && (
                    <Suspense
                      fallback={
                        <textarea
                          className="pl-textarea mono"
                          style={{ flex: 1, minHeight: 0 }}
                          value={activeFile.content}
                          onChange={(e) => onUpdateFileContent(activeFile.path, e.target.value)}
                        />
                      }
                    >
                      <CodeEditor
                        ref={codeEditorRef}
                        value={activeFile.content}
                        onChange={(next) => onUpdateFileContent(activeFile.path, next)}
                        language={activeFileLang}
                        fillHeight
                        frameless
                        wordWrap={wordWrap}
                        ariaLabel={t("scripts.editor.sourceAria", { path: activeFile.path })}
                        filePath={activeFile.path}
                        knownFilePaths={knownFilePaths}
                        permissions={permissions}
                        assets={visibleAssetPaths}
                        isHeadless={isHeadlessOnly || isHeadlessMode}
                        externalError={
                          editorError ?? (!evalResult?.ok ? evalResult?.error : null) ?? null
                        }
                        onQuickAddPermission={handleQuickAddPermission}
                        onRunSnippetShortcut={handleRunShortcut}
                        onSaveShortcut={() => {
                          if (!saving) onSave();
                        }}
                        onFormatShortcut={() => void handleFormatActiveFile()}
                        onSelectionChange={setHasSelection}
                        onCursorChange={setCursorInfo}
                        onDiagnosticsChange={setDiagSummary}
                      />
                    </Suspense>
                  )}

                  {consoleOpen && (evalResult || evalRunning) && (
                    <EditorSnippetConsole
                      evalResult={evalResult}
                      evalRunning={evalRunning}
                      canRerun={Boolean(lastRunRef.current)}
                      permissions={permissions}
                      files={files}
                      onRerun={handleRerunLast}
                      onCopy={handleCopyConsoleOutput}
                      onClear={() => {
                        setEvalResult(null);
                        setConsoleOpen(false);
                      }}
                      onHide={() => setConsoleOpen(false)}
                      onQuickAddPermission={handleQuickAddPermission}
                      onQuickSave={
                        !editingExisting
                          ? () => {
                              if (!saving) onSave();
                            }
                          : undefined
                      }
                      onJumpToLocation={handleJumpToLocation}
                    />
                  )}

                  <EditorStatusBar
                    cursorInfo={cursorInfo}
                    diagSummary={diagSummary}
                    language={activeFileLang}
                    wordWrap={wordWrap}
                    formattingCode={formattingCode}
                    canFormat={Boolean(activeFile)}
                    onFormatCode={() => void handleFormatActiveFile()}
                    onToggleWordWrap={handleToggleWordWrap}
                    onOpenLintPanel={() => codeEditorRef.current?.openLintPanel()}
                  />
                </section>
              </div>
            </div>

            {splitDebug && !isHeadlessMode && !isHeadlessOnly && (
              <>
                {/* biome-ignore lint/a11y/useSemanticElements: 可拖拽可聚焦的分屏分隔条按 ARIA 规范使用 role="separator" */}
                <div
                  className="pl-editor-split-resizer"
                  role="separator"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-valuenow={effectiveSplitWidth}
                  aria-valuemin={MIN_SPLIT_WIDTH}
                  aria-valuemax={MAX_SPLIT_WIDTH}
                  aria-label={t("scripts.editor.resizeSplitAria")}
                  onPointerDown={handleStartSplitResize}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      const next = Math.min(MAX_SPLIT_WIDTH, effectiveSplitWidth + 24);
                      setSplitWidth(next);
                      writeEditorSplitWidth(next);
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      const next = Math.max(MIN_SPLIT_WIDTH, effectiveSplitWidth - 24);
                      setSplitWidth(next);
                      writeEditorSplitWidth(next);
                    }
                  }}
                />
                <EditorSplitDebugPane
                  active={open && splitDebug}
                  devices={compatibleDebugDevices}
                  debugDevice={debugDevice}
                  editingExisting={editingExisting}
                  scriptId={scriptId}
                  widePreview={debugPreviewWide}
                  onToggleWidePreview={handleToggleDebugPreviewWide}
                  onLandscapeChange={setDebugDeviceLandscape}
                  onSelectDevice={setDebugDeviceId}
                  onInsertCode={handleInsertSnippet}
                  onAssetsChanged={handleAssetsChanged}
                  onNotify={pushToast}
                />
              </>
            )}
          </div>

          {activeTab === "meta" && (
            <div
              role="tabpanel"
              id="editor-panel-meta"
              aria-labelledby="editor-tab-meta"
              style={{ display: "contents" }}
            >
              <EditorMetaTab
                editingExisting={editingExisting}
                isHeadlessOnly={isHeadlessOnly}
                isHeadlessMode={isHeadlessMode}
                scriptId={scriptId}
                onScriptIdChange={onScriptIdChange}
                scriptName={scriptName}
                onScriptNameChange={onScriptNameChange}
                scriptLang={scriptLang}
                onScriptLangChange={onScriptLangChange}
                version={version}
                onVersionChange={onVersionChange}
                onBumpVersion={onBumpVersion}
                minPilotVersion={minPilotVersion}
                onMinPilotVersionChange={onMinPilotVersionChange}
                timeoutMs={timeoutMs}
                onTimeoutMsChange={onTimeoutMsChange}
                triggerMode={triggerMode}
                onTriggerModeChange={onTriggerModeChange}
                defaultInQueue={defaultInQueue}
                onDefaultInQueueChange={onDefaultInQueueChange}
                isSuite={isSuite}
                author={author}
                onAuthorChange={onAuthorChange}
                authorUrl={authorUrl}
                onAuthorUrlChange={onAuthorUrlChange}
                repository={repository}
                onRepositoryChange={onRepositoryChange}
                targetAppName={targetAppName}
                onTargetAppNameChange={onTargetAppNameChange}
                targetAppPkg={targetAppPkg}
                onTargetAppPkgChange={onTargetAppPkgChange}
                targetAppIosBundleId={targetAppIosBundleId}
                onTargetAppIosBundleIdChange={onTargetAppIosBundleIdChange}
                description={description}
                onDescriptionChange={onDescriptionChange}
                platforms={platforms}
                onPlatformsChange={onPlatformsChange}
                fieldError={fieldError}
                focusFieldSeq={focusTabReq?.seq ?? 0}
              />
            </div>
          )}

          {activeTab === "permissions" && (
            <div
              role="tabpanel"
              id="editor-panel-permissions"
              aria-labelledby="editor-tab-permissions"
              style={{ display: "contents" }}
            >
              <EditorPermissionsTab
                isHeadlessOnly={isHeadlessOnly}
                isHeadlessMode={isHeadlessMode}
                permissions={permissions}
                detectedPermissions={detectedPermissions}
                onPermissionsChange={onPermissionsChange}
                accountEnv={accountEnv}
                onAccountEnvChange={onAccountEnvChange}
                allowedEnvText={allowedEnvText}
                onAllowedEnvTextChange={onAllowedEnvTextChange}
                permissionOptions={permissionOptions}
              />
            </div>
          )}

          {activeTab === "params" && (
            <div
              role="tabpanel"
              id="editor-panel-params"
              aria-labelledby="editor-tab-params"
              style={{ display: "contents" }}
            >
              <EditorParamsTab
                paramsJson={paramsJson}
                onParamsJsonChange={onParamsJsonChange}
                onFormatParamsJson={onFormatParamsJson}
                exampleParamsSchema={exampleParamsSchema}
                previewValues={draftParams}
                onPreviewValuesChange={setDraftParams}
              />
            </div>
          )}
        </div>
      </dialog>

      <ConfirmDialog
        open={confirmDiscardOpen}
        title={t("scripts.editor.discardTitle")}
        message={t("scripts.editor.discardMessage")}
        danger
        confirmLabel={t("scripts.editor.discardConfirm")}
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
        onClose={() => setConfirmDiscardOpen(false)}
      />
    </>
  );
}
