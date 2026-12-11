import { Copy, FolderPlus, Image as ImageIcon, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { useAppStore } from "../../../lib/store.js";
import { AssetThumbPreview } from "../../ui/AssetThumbPreview.js";
import { Badge, Button } from "../../ui/index.js";
import { type ScriptEditorAsset, type ScriptEditorFile, formatFileSize } from "./helpers.js";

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
            <div style={{ fontSize: 11.5, color: "var(--status-danger)" }}>{fileError}</div>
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
            const isActive = file.path === activeFilePath;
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
                  {isEntry && <Badge tone="amber">{t("scripts.editor.entryBadge")}</Badge>}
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
                {isImage && !isHeadless && (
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
                          onInsertImageSnippet(snippet);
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
                          onAssetDeleted(asset.path);
                          pushToast(t("scripts.editor.deletedAsset", { path: asset.path }), {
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
  );
}
