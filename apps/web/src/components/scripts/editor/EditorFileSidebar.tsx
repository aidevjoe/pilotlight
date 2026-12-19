import { Code2, FileText, FolderPlus, Image as ImageIcon, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { useAppStore } from "../../../lib/store.js";
import { AssetThumbPreview } from "../../ui/AssetThumbPreview.js";
import { Badge, Button, ConfirmDialog, Input } from "../../ui/index.js";
import { formatFileSize, type ScriptEditorAsset, type ScriptEditorFile } from "./helpers.js";

function renderFileTypeTag(path: string) {
  if (/\.(?:ts|mts|cts)$/i.test(path)) {
    return (
      <span className="pl-editor-file-ext mono" data-kind="ts" aria-hidden="true">
        TS
      </span>
    );
  }
  if (/\.(?:js|mjs|cjs)$/i.test(path)) {
    return (
      <span className="pl-editor-file-ext mono" data-kind="js" aria-hidden="true">
        JS
      </span>
    );
  }
  if (/\.json$/i.test(path)) {
    return (
      <span className="pl-editor-file-ext mono" data-kind="json" aria-hidden="true">
        {"{}"}
      </span>
    );
  }
  return <FileText size={12} className="muted pl-shrink-0" aria-hidden="true" />;
}

export interface EditorFileSidebarProps {
  files: ScriptEditorFile[];
  activeFilePath: string;
  entryPath: string;
  scriptLang: "ts" | "js";
  loadingFiles: boolean;
  visibleAssets: ScriptEditorAsset[];
  editingExisting: boolean;
  scriptId: string;
  isHeadless?: boolean;
  onSelectFile: (path: string) => void;
  onAddFile: (path: string) => string | null;
  onDeleteFile: (path: string) => void;
  onInsertImageSnippet: (snippet: string) => void;
  onAssetDeleted: (path: string) => void;
}

export function EditorFileSidebar({
  files,
  activeFilePath,
  entryPath,
  scriptLang,
  loadingFiles,
  visibleAssets,
  editingExisting,
  scriptId,
  isHeadless = false,
  onSelectFile,
  onAddFile,
  onDeleteFile,
  onInsertImageSnippet,
  onAssetDeleted,
}: EditorFileSidebarProps) {
  const { t } = useI18n();
  const { pushToast } = useAppStore();
  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [deletingAsset, setDeletingAsset] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    { kind: "file"; path: string } | { kind: "asset"; path: string } | null
  >(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (addingFile) {
      newFileInputRef.current?.focus();
    }
  }, [addingFile]);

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
    <aside className="pl-editor-sidebar" aria-label={t("scripts.editor.fileListAria")}>
      <div className="pl-between">
        <span className="pl-label">
          {t("scripts.editor.scriptFilesCount", { count: files.length })}
        </span>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          title={t("scripts.editor.newFileTitle")}
          aria-label={t("scripts.editor.newFileTitle")}
          onClick={() => {
            setAddingFile((v) => !v);
            setFileError(null);
          }}
        >
          <FolderPlus size={13} />
        </Button>
      </div>

      {addingFile && (
        <div className="pl-flex-col pl-gap-1-5">
          <Input
            ref={newFileInputRef}
            mono
            style={{ minHeight: 30, padding: "4px 8px", fontSize: "var(--text-xs)" }}
            placeholder={t("scripts.editor.newFilePlaceholder", {
              lang: scriptLang,
            })}
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitNewFile();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setAddingFile(false);
                setFileError(null);
              }
            }}
          />
          {fileError && <div className="pl-text-xs pl-text-danger">{fileError}</div>}
          <div className="pl-row pl-gap-1-5">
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

      <div className="pl-flex-col pl-gap-1">
        {loadingFiles ? (
          <div className="muted" style={{ fontSize: "var(--text-xs)", padding: 6 }}>
            {t("scripts.editor.loadingFiles")}
          </div>
        ) : (
          files.map((file) => {
            const isEntry = file.path === entryPath;
            const isActive = file.path === activeFilePath;
            return (
              <div
                key={file.path}
                className="pl-editor-file-item"
                data-active={isActive || undefined}
              >
                <button
                  type="button"
                  className="pl-editor-file-select-btn"
                  onClick={() => onSelectFile(file.path)}
                  title={file.path}
                >
                  {renderFileTypeTag(file.path)}
                  <span className="mono truncate pl-flex-1">{file.path}</span>
                  {isEntry && (
                    <Badge tone="amber" className="pl-shrink-0">
                      {t("scripts.editor.entryBadge")}
                    </Badge>
                  )}
                </button>
                {!isEntry && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="pl-editor-file-delete"
                    aria-label={t("scripts.editor.deleteFileAria", {
                      path: file.path,
                    })}
                    title={t("scripts.editor.deleteFileTitle", { path: file.path })}
                    onClick={() => setPendingDelete({ kind: "file", path: file.path })}
                  >
                    <Trash2 size={12} />
                  </Button>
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
                <div className="pl-min-w-0 pl-flex-1">
                  <div
                    className="mono"
                    style={{
                      fontSize: "var(--text-xs)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {asset.path}
                  </div>
                  <div className="muted pl-text-2xs">{formatFileSize(asset.sizeBytes)}</div>
                </div>
                {isImage && !isHeadless && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    title={t("scripts.editor.insertFindImageTitle")}
                    aria-label={t("scripts.editor.insertFindImageAria", {
                      path: asset.path,
                    })}
                    onClick={() => {
                      const snippet = `const hit = await ctx.screen.findImage(${JSON.stringify(asset.path)}, { threshold: 0.85 });\nif (hit) await ctx.device.click(hit.center.x, hit.center.y);`;
                      onInsertImageSnippet(snippet);
                      void navigator.clipboard?.writeText(snippet).catch(() => {
                        // Clipboard may be unavailable on non-HTTPS LAN origins; snippet is already inserted.
                      });
                      pushToast(
                        t("scripts.editor.insertedImageSnippet", {
                          path: asset.path,
                        }),
                        {
                          tone: "success",
                        },
                      );
                    }}
                  >
                    <Code2 size={11} />
                  </Button>
                )}
                {editingExisting && scriptId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    title={t("scripts.editor.deleteAssetTitle", {
                      path: asset.path,
                    })}
                    aria-label={t("scripts.editor.deleteAssetTitle", {
                      path: asset.path,
                    })}
                    disabled={deletingAsset === asset.path}
                    onClick={() => setPendingDelete({ kind: "asset", path: asset.path })}
                  >
                    <Trash2 size={11} />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={
          pendingDelete?.kind === "asset"
            ? t("scripts.editor.confirmDeleteAssetTitle")
            : t("scripts.editor.confirmDeleteFileTitle")
        }
        message={
          pendingDelete
            ? pendingDelete.kind === "asset"
              ? t("scripts.editor.confirmDeleteAssetMsg", { path: pendingDelete.path })
              : t("scripts.editor.confirmDeleteFileMsg", { path: pendingDelete.path })
            : ""
        }
        danger
        onClose={() => setPendingDelete(null)}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (!target) return;
          if (target.kind === "file") {
            onDeleteFile(target.path);
            return;
          }
          setDeletingAsset(target.path);
          void api
            .deleteScriptAsset(scriptId, target.path)
            .then(() => {
              onAssetDeleted(target.path);
              pushToast(t("scripts.editor.deletedAsset", { path: target.path }), {
                tone: "info",
              });
            })
            .catch((err) =>
              pushToast(t("scripts.editor.deleteAssetFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            )
            .finally(() => setDeletingAsset(null));
        }}
      />
    </aside>
  );
}
