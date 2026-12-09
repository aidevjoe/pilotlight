import { Download, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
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
      onNotify?.("加载视觉模型列表失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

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
      onNotify?.("视觉模型下载完成", { tone: "success", detail: id });
    } catch (err) {
      await loadModels();
      onNotify?.("视觉模型下载失败", {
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
      onNotify?.("已删除本地模型文件", { tone: "info", detail: id });
    } catch (err) {
      onNotify?.("删除模型失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card
      title="端侧视觉图标模型（ONNX）"
      className="pl-span-all"
      action={
        <div className="pl-row" style={{ gap: 8 }}>
          <select
            className="pl-select"
            style={{ width: 170 }}
            value={mirror}
            onChange={(e) => setMirror(e.target.value as "hf-mirror" | "huggingface")}
          >
            <option value="hf-mirror">下载源：HF-Mirror（国内）</option>
            <option value="huggingface">下载源：HuggingFace 官方</option>
          </select>
          <Button size="sm" onClick={() => void loadModels()} disabled={loading}>
            <RefreshCw size={12} /> 刷新
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="pl-row muted" style={{ fontSize: 12.5, lineHeight: 1.55, gap: 8 }}>
          <span>
            供脚本 <code className="mono">ctx.screen.findIcon()</code> 在宿主机本地离线运行（macOS /
            Linux Docker 通用，懒加载且空闲 5 分钟自动释放内存）。
          </span>
          {modelsDir && (
            <span title={`本地持久化目录：${modelsDir}`}>
              <Badge tone="neutral">
                <HardDrive size={11} /> 本地持久化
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
                  gap: 12,
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="pl-row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                    <strong style={{ fontSize: 13.5 }}>{m.name}</strong>
                    {m.downloading ? (
                      <Badge tone="amber">下载中 {m.progress}%</Badge>
                    ) : m.installed ? (
                      <Badge tone="success">已就绪 · {formatBytes(m.sizeBytes)}</Badge>
                    ) : (
                      <Badge tone="neutral">未安装（约 {m.approxSizeMb} MB）</Badge>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                    {m.description}
                  </div>
                  {m.error && (
                    <div style={{ color: "var(--status-danger)", fontSize: 12, marginTop: 4 }}>
                      上次下载错误：{m.error}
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
                      <Download size={12} /> {isBusy ? `下载中 ${m.progress}%` : "一键下载"}
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" disabled={isBusy} onClick={() => void handleDownload(m.id)}>
                        <RefreshCw size={12} /> 重新下载
                      </Button>
                      {m.source === "runtime" && (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteModel(m)}
                        >
                          <Trash2 size={12} /> 删除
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
        title={`删除模型「${confirmDeleteModel?.name ?? ""}」？`}
        message={`将从本地目录删除 ${confirmDeleteModel?.filename ?? "模型文件"}，后续脚本调用 findIcon() 需重新下载。`}
        danger
        confirmLabel="确认删除"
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
