import {
  FileCode2,
  FolderPlus,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScriptPlatformItem, ScriptTriggerModeItem } from "../../lib/api/client.js";
import { formatPlatform } from "../../lib/labels.js";
import { Badge, Button, ConfirmDialog } from "../ui/index.js";
import type { CodeEditorLanguage } from "./CodeEditor.js";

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

  const [activeTab, setActiveTab] = useState<EditorTab>("code");
  const [fullscreen, setFullscreen] = useState(false);
  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const initialSigRef = useRef<string | null>(null);
  const wasLoadingFilesRef = useRef(false);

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
      return;
    }
    setActiveTab("code");
    setAddingFile(false);
    setNewFileName("");
    setFileError(null);
    initialSigRef.current = currentSigRef.current;
  }, [open]);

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

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, requestClose]);

  if (!open) return null;

  const activeFile = files.find((f) => f.path === activeFilePath) ?? files[0];
  const activeFileLang = activeFile ? inferCodeLanguage(activeFile.path, scriptLang) : scriptLang;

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
        aria-label="关闭脚本编辑器遮罩"
        onClick={requestClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        open
        className="pl-modal pl-editor-modal"
        data-fullscreen={fullscreen || undefined}
        aria-label="在线脚本编辑器"
        style={{ position: "relative", margin: 0, color: "inherit" }}
      >
        {/* 顶部栏：标题、版本快速递增、工作区标签、全屏与关闭 */}
        <header className="pl-editor-header">
          <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
            <FileCode2 size={17} />
            <h3 className="pl-card-title" style={{ margin: 0 }}>
              {editingExisting ? `编辑脚本 · ${scriptName || scriptId}` : "编写新脚本"}
            </h3>
            <Badge tone="amber">v{version || "1.0.0"}</Badge>
            {isDirty && <Badge tone="warn">未保存</Badge>}
            <Button
              size="sm"
              variant="ghost"
              title="递增补丁版本号，保留旧版本可回滚"
              onClick={onBumpVersion}
            >
              +0.0.1
            </Button>
            <Badge tone="neutral">{scriptLang === "js" ? "JavaScript" : "TypeScript"}</Badge>
          </div>

          <div className="pl-row" style={{ gap: 8 }}>
            <div className="pl-tabs" role="tablist" aria-label="编辑器视图切换">
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "code" || undefined}
                aria-selected={activeTab === "code"}
                onClick={() => setActiveTab("code")}
              >
                代码编辑 ({files.length})
              </button>
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "meta" || undefined}
                aria-selected={activeTab === "meta"}
                onClick={() => setActiveTab("meta")}
              >
                基础信息与权限
              </button>
              <button
                type="button"
                role="tab"
                className="pl-tab"
                data-active={activeTab === "params" || undefined}
                aria-selected={activeTab === "params"}
                onClick={() => setActiveTab("params")}
              >
                运行参数
                {paramsJson.trim() ? " · 已配" : ""}
              </button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              title={fullscreen ? "还原窗口大小" : "全屏编辑"}
              aria-label={fullscreen ? "还原窗口大小" : "全屏编辑"}
              onClick={() => setFullscreen((f) => !f)}
            >
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </Button>
            <Button size="sm" variant="ghost" onClick={requestClose} aria-label="关闭脚本编辑器">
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
              <strong>编译 / 校验失败：</strong>
              <span className="mono">{editorError}</span>
            </div>
          )}

          {activeTab === "code" && (
            <div className="pl-editor-code-layout">
              <aside className="pl-editor-sidebar" aria-label="脚本文件列表">
                <div className="pl-between">
                  <span className="pl-label">脚本文件 ({files.length})</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="新建辅助模块文件"
                    onClick={() => {
                      setAddingFile((v) => !v);
                      setFileError(null);
                    }}
                  >
                    <FolderPlus size={13} /> 新建
                  </Button>
                </div>

                {addingFile && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <input
                      className="pl-input mono"
                      style={{ minHeight: 30, padding: "4px 8px", fontSize: 12 }}
                      placeholder={`例如: utils.${scriptLang}`}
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
                        <Plus size={12} /> 添加
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setAddingFile(false);
                          setFileError(null);
                        }}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {loadingFiles ? (
                    <div className="muted" style={{ fontSize: 12, padding: 6 }}>
                      加载脚本文件中...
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
                            {isEntry && <Badge tone="amber">入口</Badge>}
                          </button>
                          {!isEntry && (
                            <button
                              type="button"
                              aria-label={`删除文件 ${file.path}`}
                              title={`删除 ${file.path}`}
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

                {assets.length > 0 && (
                  <div
                    style={{
                      marginTop: "auto",
                      paddingTop: 10,
                      borderTop: "1px dashed var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <span className="pl-label">只读资源 ({assets.length}，保存时自动保留)</span>
                    {assets.map((asset) => (
                      <div
                        key={asset.path}
                        className="pl-between muted mono"
                        style={{ fontSize: 11.5, padding: "2px 4px" }}
                        title={asset.path}
                      >
                        <span
                          className="pl-row"
                          style={{
                            gap: 4,
                            flexWrap: "nowrap",
                            minWidth: 0,
                            overflow: "hidden",
                          }}
                        >
                          <ImageIcon size={11} style={{ flexShrink: 0 }} />
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {asset.path}
                          </span>
                        </span>
                        <span style={{ flexShrink: 0 }}>{formatFileSize(asset.sizeBytes)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </aside>

              <section className="pl-editor-code-pane" aria-label="代码编辑区">
                <div className="pl-between">
                  <div className="pl-row" style={{ gap: 8 }}>
                    <strong className="mono" style={{ fontSize: 13 }}>
                      {activeFile?.path ?? entryPath}
                    </strong>
                    {activeFile?.path === entryPath && <Badge tone="info">主入口</Badge>}
                  </div>
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    支持语法高亮、行号、折叠、Tab 缩进与 Ctrl/Cmd+F 查找
                  </span>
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
                      value={activeFile.content}
                      onChange={(next) => onUpdateFileContent(activeFile.path, next)}
                      language={activeFileLang}
                      fillHeight
                      ariaLabel={`脚本源码 (${activeFile.path})`}
                    />
                  </Suspense>
                )}
              </section>
            </div>
          )}

          {activeTab === "meta" && (
            <div className="pl-editor-scroll-pane">
              <div className="pl-grid pl-grid-2">
                <label className="pl-field">
                  <span className="pl-label">
                    脚本 ID{editingExisting ? "（编辑时锁定，避免误拆为新脚本）" : ""}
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
                  <span className="pl-label">显示名称</span>
                  <input
                    className="pl-input"
                    value={scriptName}
                    onChange={(e) => onScriptNameChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">脚本语言（主入口后缀）</span>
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
                  <span className="pl-label">版本号</span>
                  <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <input
                      className="pl-input mono"
                      style={{ flex: 1, minWidth: 0 }}
                      value={version}
                      onChange={(e) => onVersionChange(e.target.value)}
                    />
                    <Button
                      size="sm"
                      title="递增补丁版本号，保留旧版本可回滚"
                      onClick={onBumpVersion}
                    >
                      +0.0.1
                    </Button>
                  </div>
                </label>
                <label className="pl-field">
                  <span className="pl-label">超时时间 (ms)</span>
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
                  <span className="pl-label">执行模式</span>
                  <select
                    className="pl-select"
                    value={triggerMode}
                    onChange={(e) => onTriggerModeChange(e.target.value as ScriptTriggerModeItem)}
                  >
                    <option value="manual">仅手动执行</option>
                    <option value="queue">每日定时队列</option>
                    <option value="cooldown">自动冷却巡检</option>
                    <option value="hybrid">队列 + 自动冷却</option>
                  </select>
                </label>
                <label className="pl-field">
                  <span className="pl-label">作者标识</span>
                  <input
                    className="pl-input mono"
                    placeholder="例如: alice"
                    value={author}
                    onChange={(e) => onAuthorChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">作者主页链接（可选）</span>
                  <input
                    type="url"
                    className="pl-input mono"
                    placeholder="https://example.com/author"
                    value={authorUrl}
                    onChange={(e) => onAuthorUrlChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">源码 / 项目链接（可选）</span>
                  <input
                    type="url"
                    className="pl-input mono"
                    placeholder="https://example.com/repo"
                    value={repository}
                    onChange={(e) => onRepositoryChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">所属 App（可选分组名）</span>
                  <input
                    className="pl-input"
                    placeholder="例如: 示例应用"
                    value={targetAppName}
                    onChange={(e) => onTargetAppNameChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">Android 包名（可选）</span>
                  <input
                    className="pl-input mono"
                    placeholder="例如: com.example.app"
                    value={targetAppPkg}
                    onChange={(e) => onTargetAppPkgChange(e.target.value)}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">iOS Bundle ID（可选）</span>
                  <input
                    className="pl-input mono"
                    placeholder="例如: com.example.ios"
                    value={targetAppIosBundleId}
                    onChange={(e) => onTargetAppIosBundleIdChange(e.target.value)}
                  />
                </label>
              </div>

              <label className="pl-field">
                <span className="pl-label">脚本描述（可选）</span>
                <input
                  className="pl-input"
                  placeholder="简述脚本用途与注意事项"
                  value={description}
                  onChange={(e) => onDescriptionChange(e.target.value)}
                />
              </label>

              <div className="pl-field">
                <span className="pl-label">支持运行平台（全不选 = 不限平台）</span>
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
                  <span className="pl-label">权限白名单（已选 {permissions.length} 项）</span>
                  <div className="pl-row" style={{ gap: 6 }}>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onPermissionsChange(["device.read", "ocr.read"])}
                    >
                      最小只读
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onPermissionsChange(["device.read", "ocr.read", "device.input", "kv.rw"])
                      }
                    >
                      常规自动化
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
            <section className="pl-editor-code-pane" aria-label="运行参数 Schema 编辑器">
              <div className="pl-between">
                <div>
                  <strong style={{ fontSize: 13 }}>运行参数 Schema (JSON Schema)</strong>
                  <div className="muted" style={{ fontSize: 12 }}>
                    留空表示无参数；配置后运行脚本时将自动渲染参数表单并支持记住上次填写值。
                  </div>
                </div>
                <div className="pl-row" style={{ gap: 6 }}>
                  <Button size="sm" onClick={onFormatParamsJson}>
                    <Sparkles size={13} /> 格式化 JSON
                  </Button>
                  {paramsJson.trim() && (
                    <Button size="sm" variant="ghost" onClick={() => onParamsJsonChange("")}>
                      清空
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
                  ariaLabel="运行参数 Schema (JSON)"
                />
              </Suspense>
            </section>
          )}
        </div>

        {/* 底部固定操作栏 */}
        <footer className="pl-editor-footer">
          <span className="muted" style={{ fontSize: 12 }}>
            共 {files.length} 个源码文件
            {assets.length > 0 ? ` · ${assets.length} 个静态资源` : ""}
            {` · 已选 ${permissions.length} 项权限`}
          </span>
          <div className="pl-row" style={{ gap: 8 }}>
            <Button disabled={saving} onClick={requestClose}>
              取消
            </Button>
            <Button
              disabled={saving || !canDryRun}
              title={!canDryRun ? "请先添加至少一台设备" : "保存并在兼容设备上执行演练"}
              onClick={() => onSave({ dryRun: true })}
            >
              <Play size={13} /> {saving ? "处理中..." : "保存并演练"}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => onSave()}>
              {saving ? "编译中..." : "编译并保存"}
            </Button>
          </div>
        </footer>
      </dialog>

      <ConfirmDialog
        open={confirmDiscardOpen}
        title="放弃未保存的修改？"
        message="当前脚本存在尚未保存的更改，关闭后这些修改将会丢失。"
        danger
        confirmLabel="确认放弃"
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
        onClose={() => setConfirmDiscardOpen(false)}
      />
    </div>
  );
}
