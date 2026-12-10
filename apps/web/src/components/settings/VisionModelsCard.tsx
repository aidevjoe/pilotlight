import { Download, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, Card, ConfirmDialog } from "../ui/index.js";

type VisionModelItem = Awaited<ReturnType<typeof api.listVisionModels>>["models"][number];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function VisionModelsCard({
  onNotify,
}: {
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}) {
  const { t } = useI18n();
  const [models, setModels] = useState<VisionModelItem[]>([]);
  const [modelsDir, setModelsDir] = useState("");
  const [mirror, setMirror] = useState<"hf-mirror" | "huggingface">("hf-mirror");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteModel, setConfirmDeleteModel] = useState<VisionModelItem | null>(null);

  const loadModels = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listVisionModels();
      setModels(Array.isArray(res?.models) ? res.models : []);
      setModelsDir(typeof res?.modelsDir === "string" ? res.modelsDir : "");
    } catch (err) {
      onNotify?.(t("vision.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [onNotify, t]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  // 下载进行中时每秒刷新进度
  useEffect(() => {
    if (!models.some((m) => m.downloading)) return;
    const timer = window.setInterval(() => {
      void loadModels();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [models, loadModels]);

  const handleDownload = async (id: "icon-detect" | "icon-embed") => {
    setBusyId(id);
    try {
      await api.downloadVisionModel({ id, mirror });
      await loadModels();
      onNotify?.(t("vision.downloadDone"), { tone: "success", detail: id });
    } catch (err) {
      await loadModels();
      onNotify?.(t("vision.downloadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: "icon-detect" | "icon-embed") => {
    setBusyId(id);
    try {
      await api.deleteVisionModel(id);
      await loadModels();
      onNotify?.(t("vision.deleteDone"), { tone: "info", detail: id });
    } catch (err) {
      onNotify?.(t("vision.deleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const getModelName = (m: VisionModelItem) => {
    if (m.id === "icon-detect") return t("vision.model.iconDetect.name");
    if (m.id === "icon-embed") return t("vision.model.iconEmbed.name");
    return m.name;
  };

  const getModelDesc = (m: VisionModelItem) => {
    if (m.id === "icon-detect") return t("vision.model.iconDetect.desc");
    if (m.id === "icon-embed") return t("vision.model.iconEmbed.desc");
    return m.description;
  };

  return (
    <Card
      title={t("vision.cardTitle")}
      className="pl-span-all"
      action={
        <div className="pl-row" style={{ gap: 8 }}>
          <select
            className="pl-select"
            style={{ width: "auto", minWidth: 0, maxWidth: "100%" }}
            value={mirror}
            onChange={(e) => setMirror(e.target.value as "hf-mirror" | "huggingface")}
          >
            <option value="hf-mirror">{t("vision.mirrorHfMirror")}</option>
            <option value="huggingface">{t("vision.mirrorHuggingFace")}</option>
          </select>
          <Button size="sm" onClick={() => void loadModels()} disabled={loading}>
            <RefreshCw size={12} /> {t("common.refresh")}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="pl-row muted" style={{ fontSize: 12.5, lineHeight: 1.55, gap: 8 }}>
          <span>
            {t("vision.descPrefix")} <code className="mono">ctx.screen.findIcon()</code>{" "}
            {t("vision.descSuffix")}
          </span>
          {modelsDir && (
            <span title={t("vision.localDirTitle", { dir: modelsDir })}>
              <Badge tone="neutral">
                <HardDrive size={11} /> {t("vision.localPersistent")}
              </Badge>
            </span>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {models.map((m) => {
            const isBusy = busyId === m.id || m.downloading;
            return (
              <div
                key={m.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 12,
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                  <div className="pl-row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                    <strong style={{ fontSize: 13.5 }}>{getModelName(m)}</strong>
                    {m.downloading ? (
                      <Badge tone="amber">
                        {t("vision.downloading", { progress: m.progress })}
                      </Badge>
                    ) : m.installed ? (
                      <Badge tone="success">
                        {t("vision.ready", { size: formatBytes(m.sizeBytes) })}
                      </Badge>
                    ) : (
                      <Badge tone="neutral">
                        {t("vision.notInstalled", { mb: m.approxSizeMb })}
                      </Badge>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                    {getModelDesc(m)}
                  </div>
                  {m.error && (
                    <div style={{ color: "var(--status-danger)", fontSize: 12, marginTop: 4 }}>
                      {t("vision.lastError", { error: m.error })}
                    </div>
                  )}
                </div>

                <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
                  {!m.installed ? (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={isBusy}
                      onClick={() => void handleDownload(m.id)}
                    >
                      <Download size={12} />{" "}
                      {isBusy
                        ? t("vision.downloading", { progress: m.progress })
                        : t("vision.downloadBtn")}
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" disabled={isBusy} onClick={() => void handleDownload(m.id)}>
                        <RefreshCw size={12} /> {t("vision.redownloadBtn")}
                      </Button>
                      {m.source === "runtime" && (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteModel(m)}
                        >
                          <Trash2 size={12} /> {t("common.delete")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmDeleteModel)}
        title={t("vision.confirmDeleteTitle", {
          name: confirmDeleteModel ? getModelName(confirmDeleteModel) : "",
        })}
        message={t("vision.confirmDeleteMsg", {
          filename: confirmDeleteModel?.filename ?? t("vision.defaultFilename"),
        })}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteModel;
          if (!target) return;
          void handleDelete(target.id);
        }}
        onClose={() => setConfirmDeleteModel(null)}
      />
    </Card>
  );
}
