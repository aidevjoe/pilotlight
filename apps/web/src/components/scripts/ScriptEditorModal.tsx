import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { PanelLeftClose, PanelLeftOpen, Play, Search, Terminal, WrapText, Zap } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { EditorFileSidebar } from "./editor/EditorFileSidebar.js";
import { EditorHeader } from "./editor/EditorHeader.js";
import { EditorMetaTab } from "./editor/EditorMetaTab.js";
import { EditorParamsTab } from "./editor/EditorParamsTab.js";
import { EditorPermissionsTab } from "./editor/EditorPermissionsTab.js";
import { EditorSnippetConsole } from "./editor/EditorSnippetConsole.js";
import { EditorSplitDebugPane } from "./editor/EditorSplitDebugPane.js";
import { EditorStatusBar } from "./editor/EditorStatusBar.js";
import {
  type EditorTab,
  type EvalResultState,
  EXAMPLE_HEADLESS_PARAMS_SCHEMA,
  EXAMPLE_PARAMS_SCHEMA,
  extractDefaultParamsFromSchema,
  inferCodeLanguage,
  type PermissionOptionItem,
  type ScriptEditorAsset,
  type ScriptEditorFile,
} from "./editor/helpers.js";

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
  const [debugPreviewPref, setDebugPreviewPref] = useState<"auto" | "wide" | "compact">("auto");
  const [debugDeviceLandscape, setDebugDeviceLandscape] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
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
  const lastRunRef = useRef<{ mode: "script" } | { mode: "snippet"; code: string } | null>(null);
  const initialSigRef = useRef<string | null>(null);
  const wasLoadingFilesRef = useRef(false);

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
    debugPreviewPref === "wide" || (debugPreviewPref === "auto" && debugDeviceLandscape);

  const handleToggleDebugPreviewWide = useCallback(() => {
    setDebugPreviewPref((prev) => {
      const currentlyWide = prev === "wide" || (prev === "auto" && debugDeviceLandscape);
      if (currentlyWide) {
        return debugDeviceLandscape ? "compact" : "auto";
      }
      return debugDeviceLandscape ? "auto" : "wide";
    });
  }, [debugDeviceLandscape]);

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
      setEvalResult(null);
      setConsoleOpen(false);
      setEvalRunning(false);
      setDiagSummary({ errors: 0, warnings: 0, infos: 0 });
      lastRunRef.current = null;
      return;
    }
    setOpenSessionSeq((n) => n + 1);
    setActiveTab("code");
    setDeletedAssets([]);
    setEvalResult(null);
    setConsoleOpen(false);
    setDiagSummary({ errors: 0, warnings: 0, infos: 0 });
    lastRunRef.current = null;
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
    }
  }, [open, loadingFiles, currentSig]);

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
  useDialogLayer(open, dialogRef, requestClose);

  const activeFile = files.find((f) => f.path === activeFilePath) ?? files[0];
  const activeFileLang = activeFile ? inferCodeLanguage(activeFile.path, scriptLang) : scriptLang;

  const handleToggleSplitDebug = useCallback(() => {
    if (isHeadlessMode || isHeadlessOnly) return;
    setSplitDebug((prev) => {
      const next = !prev;
      if (next) {
        setActiveTab("code");
        if (!debugDeviceId && devices.length > 0) {
          const fallback =
            devices.find((d) => d.deviceId === activeDeviceId) ??
            devices.find((d) => d.connectionStatus === "online") ??
            devices[0];
          if (fallback) setDebugDeviceId(fallback.deviceId);
        }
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

  const handleRunFullScript = useCallback(async () => {
    if (evalRunning) return;
    if (!canRunSnippet) {
      pushToast(
        isHeadlessMode
          ? t("scripts.editor.noDebugHeadlessTitle")
          : t("scripts.editor.noDebugDevice"),
        {
          tone: "warn",
          detail: isHeadlessMode
            ? t("scripts.editor.noDebugHeadlessDetail")
            : t("scripts.editor.noDebugDeviceDetail"),
        },
      );
      return;
    }
    const draftFiles = files.map((f) => ({ path: f.path, content: f.content }));
    if (draftFiles.length === 0) return;
    lastRunRef.current = { mode: "script" };
    const parsedParams = extractDefaultParamsFromSchema(paramsJson);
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
    const evalPayload = {
      mode: "script" as const,
      entry: entryPath,
      files: draftFiles,
      language: scriptLang,
      scriptId: editingExisting && scriptId ? scriptId : undefined,
      permissions,
      ...(accountEnv.trim() ? { accountEnv: accountEnv.trim() } : {}),
      ...(parsedAllowedEnv.length > 0 ? { allowedEnv: parsedAllowedEnv } : {}),
      timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 120_000) : 60_000,
      dryRun: evalDryRun,
      params: parsedParams,
    };
    try {
      const res =
        useHeadlessEval || !debugDevice
          ? await api.evalHeadlessSnippet(evalPayload)
          : await api.evalDeviceSnippet(debugDevice.deviceId, evalPayload);
      setEvalResult({
        mode: "script",
        ok: res.ok,
        durationMs: res.durationMs,
        output: res.output,
        error: res.error,
        logs: res.logs.map((l, i) => ({ ...l, _key: `${l.ts}-${l.level}-${i}` })),
        snippetPreview: entryPath,
      });
      if (res.ok) {
        pushToast(t("scripts.editor.runScriptDoneToast", { durationMs: res.durationMs }), {
          tone: "success",
        });
      } else {
        pushToast(t("scripts.editor.runScriptFailToast"), { tone: "danger", detail: res.error });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setEvalResult({
        mode: "script",
        ok: false,
        durationMs: 0,
        error: message,
        logs: [],
        snippetPreview: entryPath,
      });
      pushToast(t("scripts.editor.runScriptRequestFailToast"), {
        tone: "danger",
        detail: message,
      });
    } finally {
      setEvalRunning(false);
    }
  }, [
    accountEnv,
    allowedEnvText,
    canRunSnippet,
    debugDevice,
    editingExisting,
    entryPath,
    evalDryRun,
    evalRunning,
    files,
    isHeadlessMode,
    paramsJson,
    permissions,
    pushToast,
    scriptId,
    scriptLang,
    t,
    timeoutMs,
    useHeadlessEval,
  ]);

  const handleRunSnippet = useCallback(
    async (overrideCode?: string) => {
      if (evalRunning) return;
      if (!canRunSnippet) {
        pushToast(
          isHeadlessMode
            ? t("scripts.editor.noDebugHeadlessTitle")
            : t("scripts.editor.noDebugDevice"),
          {
            tone: "warn",
            detail: isHeadlessMode
              ? t("scripts.editor.noDebugHeadlessDetail")
              : t("scripts.editor.noDebugDeviceDetail"),
          },
        );
        return;
      }
      const snippet = (
        overrideCode ??
        codeEditorRef.current?.getSelectionOrLine()?.text ??
        ""
      ).trim();
      if (!snippet) {
        pushToast(t("scripts.editor.emptySnippet"), { tone: "info" });
        return;
      }
      lastRunRef.current = { mode: "snippet", code: snippet };
      const parsedParams = extractDefaultParamsFromSchema(paramsJson);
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
      const evalPayload = {
        mode: "snippet" as const,
        code: snippet,
        language: (activeFileLang === "js" ? "js" : "ts") as "ts" | "js",
        scriptId: editingExisting && scriptId ? scriptId : undefined,
        permissions,
        ...(accountEnv.trim() ? { accountEnv: accountEnv.trim() } : {}),
        ...(parsedAllowedEnv.length > 0 ? { allowedEnv: parsedAllowedEnv } : {}),
        timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 60_000) : 30_000,
        dryRun: evalDryRun,
        params: parsedParams,
      };
      try {
        const res =
          useHeadlessEval || !debugDevice
            ? await api.evalHeadlessSnippet(evalPayload)
            : await api.evalDeviceSnippet(debugDevice.deviceId, evalPayload);
        setEvalResult({
          mode: "snippet",
          ok: res.ok,
          durationMs: res.durationMs,
          output: res.output,
          error: res.error,
          logs: res.logs.map((l, i) => ({ ...l, _key: `${l.ts}-${l.level}-${i}` })),
          snippetPreview: snippet.split("\n")[0]?.slice(0, 60) ?? "",
        });
        if (res.ok) {
          pushToast(t("scripts.editor.evalDoneToast", { durationMs: res.durationMs }), {
            tone: "success",
          });
        } else {
          pushToast(t("scripts.editor.evalFailToast"), { tone: "danger", detail: res.error });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setEvalResult({
          mode: "snippet",
          ok: false,
          durationMs: 0,
          error: message,
          logs: [],
          snippetPreview: snippet.split("\n")[0]?.slice(0, 60) ?? "",
        });
        pushToast(t("scripts.editor.evalRequestFailToast"), { tone: "danger", detail: message });
      } finally {
        setEvalRunning(false);
      }
    },
    [
      accountEnv,
      activeFileLang,
      allowedEnvText,
      canRunSnippet,
      debugDevice,
      editingExisting,
      evalDryRun,
      evalRunning,
      isHeadlessMode,
      paramsJson,
      permissions,
      pushToast,
      scriptId,
      t,
      timeoutMs,
      useHeadlessEval,
    ],
  );

  const handleRunShortcut = useCallback(() => {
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
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast(t("scripts.editor.copiedOutput"), { tone: "success" }))
      .catch(() => pushToast(t("scripts.editor.copyFailed"), { tone: "warn" }));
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
          scriptLang={scriptLang}
          isHeadlessOnly={isHeadlessOnly}
          isHeadlessMode={isHeadlessMode}
          isDirty={isDirty}
          activeTab={activeTab}
          fileCount={files.length}
          permissionCount={permissions.length}
          hasParams={Boolean(paramsJson.trim())}
          splitDebug={splitDebug}
          onBumpVersion={onBumpVersion}
          onApplyScriptMode={onApplyScriptMode}
          onSelectTab={setActiveTab}
          onToggleSplitDebug={handleToggleSplitDebug}
          onRequestClose={requestClose}
        />

        {/* 中央工作区 */}
        <div className="pl-editor-body">
          {editorError && (
            <div role="alert" className="pl-editor-error-banner">
              <strong>{t("scripts.editor.compileErrorPrefix")}</strong>
              <span className="mono">{editorError}</span>
            </div>
          )}

          {activeTab === "code" && (
            <div
              role="tabpanel"
              id="editor-panel-code"
              aria-labelledby="editor-tab-code"
              className={splitDebug ? "pl-editor-split-layout" : "pl-editor-left-col"}
              data-wide-preview={splitDebug && debugPreviewWide ? "true" : undefined}
            >
              <div className="pl-editor-left-col">
                <div
                  className="pl-editor-code-layout"
                  data-sidebar={sidebarOpen ? "open" : "closed"}
                >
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
                      onAssetDeleted={(assetPath) =>
                        setDeletedAssets((prev) => [...prev, assetPath])
                      }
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
                          onClick={() => setSidebarOpen((v) => !v)}
                        >
                          {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
                        </Button>
                        <strong className="mono truncate pl-text-sm">
                          {activeFile?.path ?? entryPath}
                        </strong>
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
                        <label
                          htmlFor={dryRunCheckboxId}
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
                        <Button
                          size="sm"
                          className="pl-btn-accent-soft"
                          disabled={evalRunning || !canRunSnippet || files.length === 0}
                          title={
                            !canRunSnippet && isHeadlessMode
                              ? t("scripts.editor.noDebugHeadlessTitle")
                              : t("scripts.editor.runScriptTitle")
                          }
                          onClick={() => void handleRunFullScript()}
                        >
                          <Play size={12} />
                          {evalRunning
                            ? t("scripts.editor.runningScript")
                            : t("scripts.editor.runScript")}
                        </Button>
                        {activeFileLang !== "json" && hasSelection && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={evalRunning || !canRunSnippet}
                            title={
                              !canRunSnippet && isHeadlessMode
                                ? t("scripts.editor.noDebugHeadlessTitle")
                                : t("scripts.editor.runSnippetTitle")
                            }
                            onClick={() => void handleRunSnippet()}
                          >
                            <Zap size={12} />
                            {t("scripts.editor.evalSelection", { shortcut: formatShortcut("↵") })}
                          </Button>
                        )}
                        {(evalResult || evalRunning) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConsoleOpen((v) => !v)}
                          >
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
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          data-active={wordWrap || undefined}
                          className="pl-editor-tool-toggle"
                          title={
                            wordWrap
                              ? t("scripts.editor.wordWrapOn")
                              : t("scripts.editor.wordWrapOff")
                          }
                          aria-label={
                            wordWrap
                              ? t("scripts.editor.wordWrapOn")
                              : t("scripts.editor.wordWrapOff")
                          }
                          aria-pressed={wordWrap}
                          onClick={() => setWordWrap((v) => !v)}
                        >
                          <WrapText size={13} />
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
                          wordWrap={wordWrap}
                          ariaLabel={t("scripts.editor.sourceAria", { path: activeFile.path })}
                          filePath={activeFile.path}
                          permissions={permissions}
                          assets={visibleAssetPaths}
                          isHeadless={isHeadlessOnly || isHeadlessMode}
                          externalError={editorError}
                          onQuickAddPermission={handleQuickAddPermission}
                          onRunSnippetShortcut={handleRunShortcut}
                          onSaveShortcut={() => {
                            if (!saving) onSave();
                          }}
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
                        onRerun={handleRerunLast}
                        onCopy={handleCopyConsoleOutput}
                        onClear={() => {
                          setEvalResult(null);
                          setConsoleOpen(false);
                        }}
                        onHide={() => setConsoleOpen(false)}
                      />
                    )}

                    <EditorStatusBar
                      cursorInfo={cursorInfo}
                      diagSummary={diagSummary}
                      evalRunning={evalRunning}
                      canRunSnippet={canRunSnippet}
                      saving={saving}
                      onOpenLintPanel={() => codeEditorRef.current?.openLintPanel()}
                      onOpenSearch={() => codeEditorRef.current?.openSearch()}
                      onRunSnippet={handleRunShortcut}
                      onSave={() => onSave()}
                    />
                  </section>
                </div>
              </div>

              {splitDebug && !isHeadlessMode && !isHeadlessOnly && (
                <EditorSplitDebugPane
                  active={open && splitDebug}
                  devices={devices}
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
              )}
            </div>
          )}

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
              />
            </div>
          )}
        </div>

        {/* 底部固定操作栏 */}
        <footer className="pl-editor-footer">
          <span className="muted pl-text-xs">
            {t("scripts.editor.footerFiles", { count: files.length })}
            {visibleAssets.length > 0
              ? t("scripts.editor.footerAssets", { count: visibleAssets.length })
              : ""}
            {t("scripts.editor.footerPermissions", { count: permissions.length })}
          </span>
          <div className="pl-row pl-gap-2">
            <Button
              disabled={saving || !canDryRun}
              title={
                !canDryRun
                  ? isHeadlessMode
                    ? t("scripts.editor.dryRunHeadlessIncompatibleTitle")
                    : t("scripts.editor.dryRunNoDeviceTitle")
                  : t("scripts.editor.saveAndDryRunTitle")
              }
              onClick={() => onSave({ dryRun: true })}
            >
              <Play size={13} />{" "}
              {saving ? t("scripts.editor.processing") : t("scripts.editor.saveAndDryRun")}
            </Button>
            <Button variant="primary" loading={saving} onClick={() => onSave()}>
              {saving ? t("scripts.editor.compiling") : t("scripts.editor.compileAndSave")}
            </Button>
          </div>
        </footer>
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
