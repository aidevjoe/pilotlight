import type { AppConfigView } from "@pilot/contracts";
import {
  Columns2,
  Copy,
  FileCode2,
  FolderPlus,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  WrapText,
  X,
  Zap,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ScriptPlatformItem, type ScriptTriggerModeItem, api } from "../../lib/api/client.js";
import type { DeviceEvalSnippetLogItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import { DeviceScreenConsole } from "../device/DeviceScreenConsole.js";
import { AssetThumbPreview } from "../ui/AssetThumbPreview.js";
import { Badge, Button, ConfirmDialog, useDialogLayer } from "../ui/index.js";
import type { CodeEditorCursorInfo, CodeEditorHandle, CodeEditorLanguage } from "./CodeEditor.js";

const CodeEditor = lazy(() => import("./CodeEditor.js"));

export interface ScriptEditorFile {
  path: string;
  content: string;
}

export interface ScriptEditorAsset {
  path: string;
  sizeBytes: number;
}

export interface PermissionOptionItem {
  id: string;
  label: string;
  desc: string;
  riskLabel: string;
  riskTone: "success" | "info" | "warn";
}

type EditorTab = "code" | "meta" | "params";

function inferCodeLanguage(filePath: string, fallback: "ts" | "js"): CodeEditorLanguage {
  if (/\.json$/i.test(filePath)) return "json";
  if (/\.(?:js|mjs|cjs)$/i.test(filePath)) return "js";
  if (/\.(?:ts|mts|cts)$/i.test(filePath)) return "ts";
  return fallback;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function extractDefaultParamsFromSchema(rawJson: string): Record<string, unknown> | undefined {
  const trimmed = rawJson.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const props = parsed.properties;
    if (!props || typeof props !== "object" || Array.isArray(props)) return undefined;
    const defaults: Record<string, unknown> = {};
    for (const [key, propSchema] of Object.entries(props as Record<string, unknown>)) {
      if (
        propSchema &&
        typeof propSchema === "object" &&
        !Array.isArray(propSchema) &&
        "default" in propSchema
      ) {
        defaults[key] = (propSchema as { default?: unknown }).default;
      }
    }
    return Object.keys(defaults).length > 0 ? defaults : undefined;
  } catch {
    return undefined;
  }
}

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
  permissionOptions: ReadonlyArray<PermissionOptionItem>;
  paramsJson: string;
  onParamsJsonChange: (v: string) => void;
  onFormatParamsJson: () => void;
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
    permissionOptions,
    paramsJson,
    onParamsJsonChange,
    onFormatParamsJson,
    onSave,
  } = props;

  const { t } = useI18n();
  const { devices, activeDeviceId, pushToast } = useAppStore();
  const [appConfig, setAppConfig] = useState<AppConfigView | null>(null);
  const [activeTab, setActiveTab] = useState<EditorTab>("code");
  const [fullscreen, setFullscreen] = useState(false);
  const [splitDebug, setSplitDebug] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
  const [consoleHeight, setConsoleHeight] = useState(168);
  const [cursorInfo, setCursorInfo] = useState<CodeEditorCursorInfo>({
    line: 1,
    col: 1,
    selectionLen: 0,
    lineCount: 1,
  });
  const [debugDeviceId, setDebugDeviceId] = useState("");
  const [evalRunning, setEvalRunning] = useState(false);
  const [evalDryRun, setEvalDryRun] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [evalResult, setEvalResult] = useState<{
    ok: boolean;
    durationMs: number;
    output?: unknown;
    error?: string;
    logs: Array<DeviceEvalSnippetLogItem & { _key: string }>;
    snippetPreview: string;
  } | null>(null);
  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [deletedAssets, setDeletedAssets] = useState<string[]>([]);
  const [deletingAsset, setDeletingAsset] = useState<string | null>(null);
  const codeEditorRef = useRef<CodeEditorHandle | null>(null);
  const lastSnippetRef = useRef<string>("");
  const initialSigRef = useRef<string | null>(null);
  const wasLoadingFilesRef = useRef(false);

  useEffect(() => {
    if (!open || !splitDebug) return;
    let cancelled = false;
    void api
      .getConfig()
      .then((cfg) => {
        if (!cancelled) setAppConfig(cfg);
      })
      .catch(() => {
        // 使用默认配置回退
      });
    return () => {
      cancelled = true;
    };
  }, [open, splitDebug]);

  const debugDevice = useMemo(() => {
    if (devices.length === 0) return null;
    return (
      devices.find((d) => d.deviceId === debugDeviceId) ??
      devices.find((d) => d.deviceId === activeDeviceId) ??
      devices.find((d) => d.connectionStatus === "online") ??
      devices[0] ??
      null
    );
  }, [devices, debugDeviceId, activeDeviceId]);

  const visibleAssets = useMemo(
    () => assets.filter((a) => !deletedAssets.includes(a.path)),
    [assets, deletedAssets],
  );

  const currentSig = useMemo(
    () =>
      JSON.stringify({
        scriptId,
        scriptName,
        version,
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
        paramsJson,
      }),
    [
      scriptId,
      scriptName,
      version,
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
      lastSnippetRef.current = "";
      return;
    }
    setActiveTab("code");
    setAddingFile(false);
    setNewFileName("");
    setFileError(null);
    setDeletedAssets([]);
    setDeletingAsset(null);
    setEvalResult(null);
    setConsoleOpen(false);
    lastSnippetRef.current = "";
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
    setSplitDebug((prev) => {
      const next = !prev;
      if (next) {
        setFullscreen(true);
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
  }, [activeDeviceId, debugDeviceId, devices]);

  const handleInsertSnippet = useCallback(
    (snippet: string, label?: string) => {
      if (activeTab === "code" && codeEditorRef.current) {
        codeEditorRef.current.insertAtCursor(snippet);
        pushToast(
          label
            ? t("scripts.editor.insertedSnippetNamed", { label })
            : t("scripts.editor.insertedSnippet"),
          {
            tone: "success",
          },
        );
      }
    },
    [activeTab, pushToast, t],
  );

  const handleRunSnippet = useCallback(
    async (overrideCode?: string) => {
      if (evalRunning) return;
      if (!debugDevice) {
        pushToast(t("scripts.editor.noDebugDevice"), {
          tone: "warn",
          detail: t("scripts.editor.noDebugDeviceDetail"),
        });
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
      lastSnippetRef.current = snippet;
      const parsedParams = extractDefaultParamsFromSchema(paramsJson);
      setEvalRunning(true);
      setConsoleOpen(true);
      try {
        const res = await api.evalDeviceSnippet(debugDevice.deviceId, {
          code: snippet,
          language: activeFileLang === "js" ? "js" : "ts",
          scriptId: editingExisting && scriptId ? scriptId : undefined,
          permissions,
          timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 60_000) : 30_000,
          dryRun: evalDryRun,
          params: parsedParams,
        });
        setEvalResult({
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
      activeFileLang,
      debugDevice,
      editingExisting,
      evalDryRun,
      evalRunning,
      paramsJson,
      permissions,
      pushToast,
      scriptId,
      t,
      timeoutMs,
    ],
  );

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

  const handleStartConsoleResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = consoleHeight;
      const onMove = (ev: PointerEvent) => {
        const next = Math.max(100, Math.min(420, startH + (startY - ev.clientY)));
        setConsoleHeight(next);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [consoleHeight],
  );

  if (!open) return null;

  const submitNewFile = () => {
    const err = onAddFile(newFileName);
    if (err) {
      setFileError(err);
      return;
    }
    setFileError(null);
    setNewFileName("");
    setAddingFile(false);
  };

  return (
    <div className="pl-backdrop">
      <button
        type="button"
        aria-label={t("scripts.editor.backdropAria")}
        onClick={requestClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        ref={dialogRef}
        open
        tabIndex={-1}
        aria-modal="true"
        className="pl-modal pl-editor-modal"
        data-fullscreen={fullscreen || undefined}
        aria-label={t("scripts.editor.dialogAria")}
        style={{ position: "relative", margin: 0, color: "inherit", outline: "none" }}
      >
        {/* 顶部栏：标题、版本快速递增、工作区标签、全屏与关闭 */}
        <header className="pl-editor-header">
          <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
            <FileCode2 size={17} />
            <h3 className="pl-card-title" style={{ margin: 0 }}>
              {editingExisting
                ? t("scripts.editor.titleEdit", { name: scriptName || scriptId })
                : t("scripts.editor.titleNew")}
            </h3>
            <span className="pl-editor-ver-pill">
              <span className="pl-editor-ver-tag mono">v{version || "1.0.0"}</span>
              <button
                type="button"
                className="pl-editor-ver-bump mono"
                title={t("scripts.editor.bumpVersionTitle")}
                onClick={onBumpVersion}
              >
                +0.0.1
              </button>
            </span>
            <Badge tone="neutral">{scriptLang === "js" ? "JavaScript" : "TypeScript"}</Badge>
            {isDirty && <Badge tone="warn">{t("scripts.editor.unsaved")}</Badge>}
          </div>

          <div className="pl-row" style={{ gap: 8 }}>
            <div className="pl-tabs" role="tablist" aria-label={t("scripts.editor.tabsAria")}>
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "code" || undefined}
                aria-selected={activeTab === "code"}
                onClick={() => setActiveTab("code")}
              >
                {t("scripts.editor.tabCode", { count: files.length })}
              </button>
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "meta" || undefined}
                aria-selected={activeTab === "meta"}
                onClick={() => setActiveTab("meta")}
              >
                {t("scripts.editor.tabMeta")}
              </button>
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "params" || undefined}
                aria-selected={activeTab === "params"}
                onClick={() => setActiveTab("params")}
              >
                {t("scripts.editor.tabParams")}
                {paramsJson.trim() ? t("scripts.editor.tabParamsConfigured") : ""}
              </button>
            </div>
            <Button
              size="sm"
              variant={splitDebug ? "primary" : "ghost"}
              title={
                splitDebug
                  ? t("scripts.editor.splitDebugOnTitle")
                  : t("scripts.editor.splitDebugOffTitle")
              }
              onClick={handleToggleSplitDebug}
            >
              <Columns2 size={14} />{" "}
              {splitDebug
                ? t("scripts.editor.exitSplitDebug")
                : t("scripts.editor.enterSplitDebug")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              title={
                fullscreen ? t("scripts.editor.restoreWindow") : t("scripts.editor.fullscreenEdit")
              }
              aria-label={
                fullscreen ? t("scripts.editor.restoreWindow") : t("scripts.editor.fullscreenEdit")
              }
              onClick={() => setFullscreen((f) => !f)}
            >
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={requestClose}
              aria-label={t("scripts.editor.closeAria")}
            >
              <X size={16} />
            </Button>
          </div>
        </header>

        {/* 中央工作区 */}
        <div className="pl-editor-body">
          {editorError && (
            <div
              role="alert"
              style={{
                padding: "9px 12px",
                borderRadius: 8,
                border: "1px solid var(--status-danger)",
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                color: "var(--status-danger)",
                fontSize: 12.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                flexShrink: 0,
              }}
            >
              <strong>{t("scripts.editor.compileErrorPrefix")}</strong>
              <span className="mono">{editorError}</span>
            </div>
          )}

          {activeTab === "code" && (
            <div className={splitDebug ? "pl-editor-split-layout" : "pl-editor-left-col"}>
              <div className="pl-editor-left-col">
                <div
                  className="pl-editor-code-layout"
                  data-sidebar={sidebarOpen ? "open" : "closed"}
                >
                  {sidebarOpen && (
                    <aside
                      className="pl-editor-sidebar"
                      aria-label={t("scripts.editor.fileListAria")}
                    >
                      <div className="pl-between">
                        <span className="pl-label">
                          {t("scripts.editor.scriptFilesCount", { count: files.length })}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          title={t("scripts.editor.newFileTitle")}
                          onClick={() => {
                            setAddingFile((v) => !v);
                            setFileError(null);
                          }}
                        >
                          <FolderPlus size={13} /> {t("scripts.editor.newFile")}
                        </Button>
                      </div>

                      {addingFile && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <input
                            className="pl-input mono"
                            style={{ minHeight: 30, padding: "4px 8px", fontSize: 12 }}
                            placeholder={t("scripts.editor.newFilePlaceholder", {
                              lang: scriptLang,
                            })}
                            value={newFileName}
                            onChange={(e) => setNewFileName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                submitNewFile();
                              }
                            }}
                          />
                          {fileError && (
                            <div style={{ fontSize: 11.5, color: "var(--status-danger)" }}>
                              {fileError}
                            </div>
                          )}
                          <div className="pl-row" style={{ gap: 6 }}>
                            <Button size="sm" variant="primary" onClick={submitNewFile}>
                              <Plus size={12} /> {t("scripts.editor.addFile")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setAddingFile(false);
                                setFileError(null);
                              }}
                            >
                              {t("common.cancel")}
                            </Button>
                          </div>
                        </div>
                      )}

                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        {loadingFiles ? (
                          <div className="muted" style={{ fontSize: 12, padding: 6 }}>
                            {t("scripts.editor.loadingFiles")}
                          </div>
                        ) : (
                          files.map((file) => {
                            const isEntry = file.path === entryPath;
                            const isActive = file.path === activeFile?.path;
                            return (
                              <div
                                key={file.path}
                                className="pl-editor-file-item"
                                data-active={isActive || undefined}
                              >
                                <button
                                  type="button"
                                  onClick={() => onSelectFile(file.path)}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    border: 0,
                                    background: "transparent",
                                    color: "inherit",
                                    textAlign: "left",
                                    padding: 0,
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                    overflow: "hidden",
                                  }}
                                  title={file.path}
                                >
                                  <span
                                    className="mono"
                                    style={{
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {file.path}
                                  </span>
                                  {isEntry && (
                                    <Badge tone="amber">{t("scripts.editor.entryBadge")}</Badge>
                                  )}
                                </button>
                                {!isEntry && (
                                  <button
                                    type="button"
                                    aria-label={t("scripts.editor.deleteFileAria", {
                                      path: file.path,
                                    })}
                                    title={t("scripts.editor.deleteFileTitle", { path: file.path })}
                                    onClick={() => onDeleteFile(file.path)}
                                    style={{
                                      border: 0,
                                      background: "transparent",
                                      color: "var(--text-muted)",
                                      padding: 2,
                                      display: "inline-flex",
                                      alignItems: "center",
                                    }}
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>

                      {visibleAssets.length > 0 && (
                        <div
                          style={{
                            marginTop: "auto",
                            paddingTop: 10,
                            borderTop: "1px dashed var(--border-subtle)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                          }}
                        >
                          <span className="pl-label">
                            {t("scripts.editor.assetsHeader", { count: visibleAssets.length })}
                          </span>
                          {visibleAssets.map((asset) => {
                            const isImage = /\.(png|jpe?g|webp)$/i.test(asset.path);
                            return (
                              <div
                                key={asset.path}
                                className="pl-editor-asset-item"
                                title={`${asset.path} (${formatFileSize(asset.sizeBytes)})`}
                              >
                                {isImage && editingExisting && scriptId ? (
                                  <AssetThumbPreview
                                    className="pl-editor-asset-thumb"
                                    src={api.getScriptAssetUrl(scriptId, asset.path)}
                                    alt={asset.path}
                                    label={asset.path}
                                    sizeText={formatFileSize(asset.sizeBytes)}
                                  />
                                ) : (
                                  <ImageIcon size={13} style={{ flexShrink: 0 }} />
                                )}
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div
                                    className="mono"
                                    style={{
                                      fontSize: 11.5,
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {asset.path}
                                  </div>
                                  <div className="muted" style={{ fontSize: 10.5 }}>
                                    {formatFileSize(asset.sizeBytes)}
                                  </div>
                                </div>
                                {isImage && (
                                  <button
                                    type="button"
                                    className="pl-console-mini-icon"
                                    title={t("scripts.editor.copyFindImageTitle")}
                                    aria-label={t("scripts.editor.copyFindImageAria", {
                                      path: asset.path,
                                    })}
                                    onClick={() => {
                                      const snippet = `const hit = await ctx.screen.findImage(${JSON.stringify(asset.path)}, { threshold: 0.85 });\nif (hit) await ctx.device.click(hit.center.x, hit.center.y);`;
                                      void navigator.clipboard
                                        ?.writeText(snippet)
                                        .then(() => {
                                          codeEditorRef.current?.insertAtCursor(snippet);
                                          pushToast(
                                            t("scripts.editor.copiedAndInsertedImage", {
                                              path: asset.path,
                                            }),
                                            {
                                              tone: "success",
                                            },
                                          );
                                        })
                                        .catch(() =>
                                          pushToast(t("scripts.editor.copyFailed"), {
                                            tone: "warn",
                                          }),
                                        );
                                    }}
                                  >
                                    <Copy size={11} />
                                  </button>
                                )}
                                {editingExisting && scriptId && (
                                  <button
                                    type="button"
                                    className="pl-console-mini-icon"
                                    title={t("scripts.editor.deleteAssetTitle", {
                                      path: asset.path,
                                    })}
                                    aria-label={t("scripts.editor.deleteAssetTitle", {
                                      path: asset.path,
                                    })}
                                    disabled={deletingAsset === asset.path}
                                    onClick={() => {
                                      setDeletingAsset(asset.path);
                                      void api
                                        .deleteScriptAsset(scriptId, asset.path)
                                        .then(() => {
                                          setDeletedAssets((prev) => [...prev, asset.path]);
                                          pushToast(
                                            t("scripts.editor.deletedAsset", { path: asset.path }),
                                            { tone: "info" },
                                          );
                                        })
                                        .catch((err) =>
                                          pushToast(t("scripts.editor.deleteAssetFailed"), {
                                            tone: "danger",
                                            detail:
                                              err instanceof Error ? err.message : String(err),
                                          }),
                                        )
                                        .finally(() => setDeletingAsset(null));
                                    }}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </aside>
                  )}

                  <section
                    className="pl-editor-code-pane"
                    aria-label={t("scripts.editor.codePaneAria")}
                  >
                    <div className="pl-editor-toolbar">
                      <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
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
                        <strong className="mono truncate" style={{ fontSize: 13 }}>
                          {activeFile?.path ?? entryPath}
                        </strong>
                      </div>
                      <div className="pl-row" style={{ gap: 6 }}>
                        {activeFileLang !== "json" && (
                          <>
                            {!splitDebug && devices.length > 0 && (
                              <select
                                className="pl-select pl-editor-device-select"
                                value={debugDevice?.deviceId ?? ""}
                                onChange={(e) => setDebugDeviceId(e.target.value)}
                                aria-label={t("scripts.editor.selectDebugDeviceAria")}
                                title={t("scripts.editor.debugDevice")}
                              >
                                {devices.map((d) => (
                                  <option key={d.deviceId} value={d.deviceId}>
                                    {d.name}
                                    {d.connectionStatus !== "online"
                                      ? ` (${t("scripts.editor.deviceOffline")})`
                                      : ""}
                                  </option>
                                ))}
                              </select>
                            )}
                            <label
                              className="pl-row"
                              style={{ gap: 4, fontSize: 12, cursor: "pointer", padding: "0 2px" }}
                              title={t("scripts.editor.dryRunTitle")}
                            >
                              <input
                                type="checkbox"
                                checked={evalDryRun}
                                onChange={(e) => setEvalDryRun(e.target.checked)}
                              />
                              <span className="muted">{t("scripts.editor.dryRunLabel")}</span>
                            </label>
                            <Button
                              size="sm"
                              className="pl-btn-accent-soft"
                              disabled={evalRunning || !debugDevice}
                              title={t("scripts.editor.runSnippetTitle")}
                              onClick={() => void handleRunSnippet()}
                            >
                              <Zap size={12} />
                              {evalRunning
                                ? t("scripts.editor.evalRunning")
                                : hasSelection
                                  ? t("scripts.editor.evalSelection")
                                  : t("scripts.editor.evalCurrentLine")}
                            </Button>
                            {evalResult && (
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
                          </>
                        )}
                        <span className="pl-editor-toolbar-sep" aria-hidden="true" />
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          title={t("scripts.editor.findReplace")}
                          aria-label={t("scripts.editor.findReplace")}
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
                          onRunSnippetShortcut={() => void handleRunSnippet()}
                          onSaveShortcut={() => {
                            if (!saving) onSave();
                          }}
                          onSelectionChange={setHasSelection}
                          onCursorChange={setCursorInfo}
                        />
                      </Suspense>
                    )}

                    {consoleOpen && evalResult && (
                      <div
                        className="pl-editor-snippet-console"
                        style={{ height: consoleHeight }}
                        aria-label={t("scripts.editor.consoleAria")}
                      >
                        <div
                          className="pl-editor-console-resizer"
                          role="separator"
                          tabIndex={0}
                          aria-orientation="horizontal"
                          aria-valuenow={consoleHeight}
                          aria-valuemin={100}
                          aria-valuemax={420}
                          aria-label={t("scripts.editor.resizeConsoleAria")}
                          onPointerDown={handleStartConsoleResize}
                          onKeyDown={(e) => {
                            if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setConsoleHeight((h) => Math.min(420, h + 24));
                            } else if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setConsoleHeight((h) => Math.max(100, h - 24));
                            }
                          }}
                        />
                        <div className="pl-editor-console-head">
                          <div className="pl-row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                            <Terminal size={13} style={{ flexShrink: 0 }} />
                            <strong style={{ fontSize: 12, flexShrink: 0 }}>
                              {t("scripts.editor.consoleTitle")}
                            </strong>
                            <Badge tone={evalResult.ok ? "success" : "danger"}>
                              {evalResult.ok
                                ? t("scripts.editor.evalSuccess")
                                : t("scripts.editor.evalFail")}
                            </Badge>
                            <span className="muted mono" style={{ fontSize: 11.5, flexShrink: 0 }}>
                              {evalResult.durationMs}ms
                            </span>
                            {evalResult.snippetPreview && (
                              <code className="muted mono truncate" style={{ fontSize: 11 }}>
                                {evalResult.snippetPreview}
                              </code>
                            )}
                          </div>
                          <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
                            {lastSnippetRef.current && (
                              <button
                                type="button"
                                className="pl-console-mini-icon"
                                disabled={evalRunning}
                                title={t("scripts.editor.rerunSnippet")}
                                aria-label={t("scripts.editor.rerunSnippet")}
                                onClick={() => void handleRunSnippet(lastSnippetRef.current)}
                              >
                                <RotateCw size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              className="pl-console-mini-icon"
                              title={t("scripts.editor.copyOutput")}
                              aria-label={t("scripts.editor.copyOutput")}
                              onClick={handleCopyConsoleOutput}
                            >
                              <Copy size={12} />
                            </button>
                            <button
                              type="button"
                              className="pl-console-mini-icon"
                              title={t("scripts.editor.clearOutput")}
                              aria-label={t("scripts.editor.clearOutput")}
                              onClick={() => {
                                setEvalResult(null);
                                setConsoleOpen(false);
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                            <button
                              type="button"
                              className="pl-console-mini-icon"
                              title={t("scripts.editor.hideOutput")}
                              aria-label={t("scripts.editor.hideOutput")}
                              onClick={() => setConsoleOpen(false)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        </div>
                        <div className="pl-editor-console-body">
                          {evalResult.error && (
                            <div className="pl-editor-snippet-error mono">{evalResult.error}</div>
                          )}
                          {evalResult.output !== undefined && (
                            <pre className="pl-editor-snippet-output mono">
                              {typeof evalResult.output === "string"
                                ? evalResult.output
                                : JSON.stringify(evalResult.output, null, 2)}
                            </pre>
                          )}
                          {evalResult.logs.length > 0 && (
                            <div className="pl-editor-snippet-logs mono">
                              {evalResult.logs.map((log) => (
                                <div key={log._key} className="pl-editor-snippet-log-line">
                                  <span
                                    className="pl-editor-snippet-log-level"
                                    data-level={log.level.toLowerCase()}
                                  >
                                    [{log.level}]
                                  </span>
                                  <span>{log.message}</span>
                                  {log.reason && <span className="muted">({log.reason})</span>}
                                  {log.meta !== undefined && (
                                    <span className="muted">{JSON.stringify(log.meta)}</span>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                          {evalResult.ok &&
                            evalResult.output === undefined &&
                            evalResult.logs.length === 0 && (
                              <div className="pl-editor-snippet-empty">
                                {t("scripts.editor.emptyOutputHint")}
                              </div>
                            )}
                        </div>
                      </div>
                    )}

                    <div className="pl-editor-statusbar">
                      <div className="pl-row" style={{ gap: 10 }}>
                        <span className="mono tabular">
                          {t("scripts.editor.statusCursor", {
                            line: cursorInfo.line,
                            col: cursorInfo.col,
                          })}
                        </span>
                        {cursorInfo.selectionLen > 0 && (
                          <span className="mono tabular">
                            {t("scripts.editor.statusSelected", { count: cursorInfo.selectionLen })}
                          </span>
                        )}
                        <span className="mono tabular">
                          {t("scripts.editor.statusLines", { count: cursorInfo.lineCount })}
                        </span>
                      </div>
                      <div className="pl-row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="pl-editor-status-action"
                          onClick={() => codeEditorRef.current?.openSearch()}
                        >
                          <kbd>⌘F</kbd> {t("scripts.editor.shortcutFind")}
                        </button>
                        {activeFileLang !== "json" && (
                          <button
                            type="button"
                            className="pl-editor-status-action"
                            disabled={evalRunning || !debugDevice}
                            onClick={() => void handleRunSnippet()}
                          >
                            <kbd>⌘↵</kbd> {t("scripts.editor.shortcutRun")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="pl-editor-status-action"
                          disabled={saving}
                          onClick={() => onSave()}
                        >
                          <kbd>⌘S</kbd> {t("scripts.editor.shortcutSave")}
                        </button>
                      </div>
                    </div>
                  </section>
                </div>
              </div>

              {splitDebug && (
                <aside
                  className="pl-editor-device-pane"
                  aria-label={t("scripts.editor.devicePaneAria")}
                >
                  <div className="pl-between" style={{ gap: 8 }}>
                    <div className="pl-row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                      <strong style={{ fontSize: 12.5, flexShrink: 0 }}>
                        {t("scripts.editor.debugDevice")}
                      </strong>
                      <select
                        className="pl-select"
                        style={{ height: 28, fontSize: 12, flex: 1, minWidth: 120 }}
                        value={debugDevice?.deviceId ?? ""}
                        onChange={(e) => setDebugDeviceId(e.target.value)}
                        aria-label={t("scripts.editor.selectDebugDeviceAria")}
                      >
                        {devices.length === 0 ? (
                          <option value="">{t("scripts.editor.noConnectedDevice")}</option>
                        ) : (
                          devices.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.name} ({d.platform} ·{" "}
                              {d.connectionStatus === "online"
                                ? t("scripts.editor.deviceOnline")
                                : t("scripts.editor.deviceOffline")}
                              )
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>
                  {debugDevice ? (
                    <DeviceScreenConsole
                      deviceId={debugDevice.deviceId}
                      platform={debugDevice.platform}
                      active={open && splitDebug}
                      variant="workbench"
                      iosCastMode={appConfig?.iosCast.mode ?? "poll"}
                      iosAutoUnlock={appConfig?.iosCast.autoUnlock ?? true}
                      clipboardSyncEnabled={appConfig?.scrcpy.clipboardSync ?? true}
                      defaultScriptId={editingExisting ? scriptId : undefined}
                      onInsertCode={handleInsertSnippet}
                      onNotify={pushToast}
                    />
                  ) : (
                    <div
                      className="muted"
                      style={{ fontSize: 12, padding: 16, textAlign: "center" }}
                    >
                      {t("scripts.editor.noDevicePlaceholder")}
                    </div>
                  )}
                </aside>
              )}
            </div>
          )}

          {activeTab === "meta" && (
            <div className="pl-editor-scroll-pane">
              <div className="pl-grid pl-grid-2">
                <label className="pl-field">
                  <span className="pl-label">
                    {t("scripts.editor.fieldScriptId")}
                    {editingExisting ? t("scripts.editor.fieldScriptIdLocked") : ""}
                  </span>
                  <input
                    className="pl-input mono"
                    value={scriptId}
                    readOnly={editingExisting}
                    style={editingExisting ? { opacity: 0.72, cursor: "not-allowed" } : undefined}
                    onChange={(e) => {
                      if (!editingExisting) onScriptIdChange(e.target.value);
                    }}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldDisplayName")}</span>
                  <input
                    className="pl-input"
                    value={scriptName}
                    onChange={(e) => onScriptNameChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldLanguage")}</span>
                  <select
                    className="pl-select"
                    value={scriptLang}
                    onChange={(e) => onScriptLangChange(e.target.value === "js" ? "js" : "ts")}
                  >
                    <option value="ts">TypeScript (index.ts)</option>
                    <option value="js">JavaScript (index.js)</option>
                  </select>
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldVersion")}</span>
                  <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <input
                      className="pl-input mono"
                      style={{ flex: 1, minWidth: 0 }}
                      value={version}
                      onChange={(e) => onVersionChange(e.target.value)}
                    />
                    <Button
                      size="sm"
                      title={t("scripts.editor.bumpVersionTitle")}
                      onClick={onBumpVersion}
                    >
                      +0.0.1
                    </Button>
                  </div>
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldTimeout")}</span>
                  <input
                    type="number"
                    min={1000}
                    max={3600000}
                    step={1000}
                    className="pl-input mono"
                    value={timeoutMs}
                    onChange={(e) => onTimeoutMsChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldTriggerMode")}</span>
                  <select
                    className="pl-select"
                    value={triggerMode}
                    onChange={(e) => onTriggerModeChange(e.target.value as ScriptTriggerModeItem)}
                  >
                    <option value="manual">{t("scripts.editor.triggerManual")}</option>
                    <option value="queue">{t("scripts.editor.triggerQueue")}</option>
                    <option value="cooldown">{t("scripts.editor.triggerCooldown")}</option>
                    <option value="hybrid">{t("scripts.editor.triggerHybrid")}</option>
                  </select>
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldAuthor")}</span>
                  <input
                    className="pl-input mono"
                    placeholder={t("scripts.editor.placeholderAuthor")}
                    value={author}
                    onChange={(e) => onAuthorChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldAuthorUrl")}</span>
                  <input
                    type="url"
                    className="pl-input mono"
                    placeholder="https://example.com/author"
                    value={authorUrl}
                    onChange={(e) => onAuthorUrlChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldRepository")}</span>
                  <input
                    type="url"
                    className="pl-input mono"
                    placeholder="https://example.com/repo"
                    value={repository}
                    onChange={(e) => onRepositoryChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldTargetApp")}</span>
                  <input
                    className="pl-input"
                    placeholder={t("scripts.editor.placeholderTargetApp")}
                    value={targetAppName}
                    onChange={(e) => onTargetAppNameChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldAndroidPkg")}</span>
                  <input
                    className="pl-input mono"
                    placeholder={t("scripts.editor.placeholderAndroidPkg")}
                    value={targetAppPkg}
                    onChange={(e) => onTargetAppPkgChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldIosBundleId")}</span>
                  <input
                    className="pl-input mono"
                    placeholder={t("scripts.editor.placeholderIosBundleId")}
                    value={targetAppIosBundleId}
                    onChange={(e) => onTargetAppIosBundleIdChange(e.target.value)}
                  />
                </label>
              </div>

              <label className="pl-field">
                <span className="pl-label">{t("scripts.editor.fieldDescription")}</span>
                <input
                  className="pl-input"
                  placeholder={t("scripts.editor.placeholderDescription")}
                  value={description}
                  onChange={(e) => onDescriptionChange(e.target.value)}
                />
              </label>

              <div className="pl-field">
                <span className="pl-label">{t("scripts.editor.fieldPlatforms")}</span>
                <div className="pl-row">
                  {(["android", "ios"] as const).map((plat) => (
                    <label key={plat} className="pl-row" style={{ cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={platforms.includes(plat)}
                        onChange={(e) =>
                          onPlatformsChange(
                            e.target.checked
                              ? [...platforms, plat]
                              : platforms.filter((x) => x !== plat),
                          )
                        }
                      />
                      <span>{formatPlatform(plat)}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pl-field">
                <div className="pl-between">
                  <span className="pl-label">
                    {t("scripts.editor.fieldPermissions", { count: permissions.length })}
                  </span>
                  <div className="pl-row" style={{ gap: 6 }}>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onPermissionsChange(["device.read", "ocr.read"])}
                    >
                      {t("scripts.editor.presetReadonly")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onPermissionsChange(["device.read", "ocr.read", "device.input", "kv.rw"])
                      }
                    >
                      {t("scripts.editor.presetStandard")}
                    </Button>
                  </div>
                </div>
                <div className="pl-grid pl-grid-2" style={{ gap: 8 }}>
                  {permissionOptions.map((perm) => {
                    const checked = permissions.includes(perm.id);
                    return (
                      <label
                        key={perm.id}
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 8,
                          padding: "8px 10px",
                          borderRadius: 8,
                          border: checked
                            ? "1px solid var(--accent-primary)"
                            : "1px solid var(--border-subtle)",
                          background: checked ? "var(--accent-soft)" : "var(--bg-elevated)",
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          style={{ marginTop: 3 }}
                          onChange={(e) =>
                            onPermissionsChange(
                              e.target.checked
                                ? [...new Set([...permissions, perm.id])]
                                : permissions.filter((p) => p !== perm.id),
                            )
                          }
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 12.5 }}>{perm.label}</strong>
                            <Badge tone={perm.riskTone}>{perm.riskLabel}</Badge>
                          </div>
                          <div className="muted mono" style={{ fontSize: 11 }}>
                            {perm.id}
                          </div>
                          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                            {perm.desc}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === "params" && (
            <section className="pl-editor-code-pane" aria-label={t("scripts.editor.paramsAria")}>
              <div className="pl-between">
                <div>
                  <strong style={{ fontSize: 13 }}>{t("scripts.editor.paramsTitle")}</strong>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {t("scripts.editor.paramsHint")}
                  </div>
                </div>
                <div className="pl-row" style={{ gap: 6 }}>
                  <Button size="sm" onClick={onFormatParamsJson}>
                    <Sparkles size={13} /> {t("scripts.editor.formatJson")}
                  </Button>
                  {paramsJson.trim() && (
                    <Button size="sm" variant="ghost" onClick={() => onParamsJsonChange("")}>
                      {t("scripts.editor.clearParams")}
                    </Button>
                  )}
                </div>
              </div>
              <Suspense
                fallback={
                  <textarea
                    className="pl-textarea mono"
                    style={{ flex: 1, minHeight: 0 }}
                    value={paramsJson}
                    onChange={(e) => onParamsJsonChange(e.target.value)}
                  />
                }
              >
                <CodeEditor
                  value={paramsJson}
                  onChange={onParamsJsonChange}
                  language="json"
                  fillHeight
                  ariaLabel={t("scripts.editor.paramsCodeAria")}
                />
              </Suspense>
            </section>
          )}
        </div>

        {/* 底部固定操作栏 */}
        <footer className="pl-editor-footer">
          <span className="muted" style={{ fontSize: 12 }}>
            {t("scripts.editor.footerFiles", { count: files.length })}
            {visibleAssets.length > 0
              ? t("scripts.editor.footerAssets", { count: visibleAssets.length })
              : ""}
            {t("scripts.editor.footerPermissions", { count: permissions.length })}
          </span>
          <div className="pl-row" style={{ gap: 8 }}>
            <Button disabled={saving} onClick={requestClose}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={saving || !canDryRun}
              title={
                !canDryRun
                  ? t("scripts.editor.dryRunNoDeviceTitle")
                  : t("scripts.editor.saveAndDryRunTitle")
              }
              onClick={() => onSave({ dryRun: true })}
            >
              <Play size={13} />{" "}
              {saving ? t("scripts.editor.processing") : t("scripts.editor.saveAndDryRun")}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => onSave()}>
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
    </div>
  );
}
