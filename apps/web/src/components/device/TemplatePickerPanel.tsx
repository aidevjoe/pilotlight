import {
  CheckCircle2,
  Copy,
  Crop,
  Image as ImageIcon,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type ScriptListItem, api } from "../../lib/api/client.js";
import type { DeviceTemplateMatchPayload, ScriptAssetItem } from "../../lib/api/types.js";
import { Badge, Button } from "../ui/index.js";

export interface TemplateCropCapture {
  dataUrl: string;
  width: number;
  height: number;
  /** 归一化选区 [x1, y1, x2, y2] */
  region: [number, number, number, number];
}

export interface TemplatePickerPanelProps {
  deviceId: string;
  defaultScriptId?: string;
  cropCapture: TemplateCropCapture | null;
  matchResult: DeviceTemplateMatchPayload | null;
  onMatchResult: (res: DeviceTemplateMatchPayload | null) => void;
  onClearCrop: () => void;
  onClose: () => void;
  onInsertCode?: (snippet: string, label?: string) => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function expandRegion(
  region: [number, number, number, number],
  pad = 0.08,
): [number, number, number, number] {
  return [
    Number(Math.max(0, region[0] - pad).toFixed(3)),
    Number(Math.max(0, region[1] - pad).toFixed(3)),
    Number(Math.min(1, region[2] + pad).toFixed(3)),
    Number(Math.min(1, region[3] + pad).toFixed(3)),
  ];
}

export function TemplatePickerPanel({
  deviceId,
  defaultScriptId,
  cropCapture,
  matchResult,
  onMatchResult,
  onClearCrop,
  onClose,
  onInsertCode,
  onNotify,
}: TemplatePickerPanelProps) {
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState(defaultScriptId || "");
  const [assets, setAssets] = useState<ScriptAssetItem[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetName, setAssetName] = useState("close_ad.png");
  const [threshold, setThreshold] = useState(0.85);
  const [mode, setMode] = useState<"auto" | "pixel" | "edge" | "mask">("auto");
  const [useRoi, setUseRoi] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [assetNonce, setAssetNonce] = useState(0);

  useEffect(() => {
    void api
      .listScripts()
      .then((res) => {
        setScripts(res.items);
        setSelectedScriptId((prev) => defaultScriptId || prev || res.items[0]?.scriptId || "");
      })
      .catch(() => undefined);
  }, [defaultScriptId]);

  const refreshAssets = useCallback(async (sid: string) => {
    if (!sid) {
      setAssets([]);
      return;
    }
    setLoadingAssets(true);
    try {
      const res = await api.listScriptAssets(sid);
      setAssets(res.assets);
    } catch {
      setAssets([]);
    } finally {
      setLoadingAssets(false);
    }
  }, []);

  useEffect(() => {
    void refreshAssets(selectedScriptId);
  }, [selectedScriptId, refreshAssets]);

  const normalizedAssetPath = useMemo(() => {
    const clean = assetName.trim().replace(/^\/+/, "");
    if (!clean) return "assets/icon.png";
    const withExt = /\.(?:png|jpe?g|webp)$/i.test(clean) ? clean : `${clean}.png`;
    return withExt.includes("/") ? withExt : `assets/${withExt}`;
  }, [assetName]);

  const activeRegion = useMemo(
    () => (useRoi && cropCapture ? expandRegion(cropCapture.region) : undefined),
    [useRoi, cropCapture],
  );

  const buildSnippet = useCallback(
    (relPath: string, opts?: { region?: [number, number, number, number] }) => {
      const parts: string[] = [`threshold: ${threshold}`];
      if (mode !== "auto") parts.push(`mode: ${JSON.stringify(mode)}`);
      if (opts?.region) parts.push(`region: [${opts.region.join(", ")}]`);
      return `const hit = await ctx.screen.findImage(${JSON.stringify(relPath)}, { ${parts.join(", ")} });\nif (hit) await ctx.device.click(hit.center.x, hit.center.y);`;
    },
    [mode, threshold],
  );

  const handleTestCrop = async () => {
    if (!cropCapture || testing) return;
    setTesting(true);
    try {
      const res = await api.matchDeviceTemplate(deviceId, {
        imageBase64: cropCapture.dataUrl,
        threshold,
        mode,
        region: activeRegion,
      });
      onMatchResult(res);
      const topScore = res.hits[0]?.score ?? 0;
      onNotify?.(
        res.hits.length > 0
          ? `找图命中 ${res.hits.length} 处（最高 ${(topScore * 100).toFixed(1)}%，${res.elapsedMs}ms）`
          : `未找到匹配目标（${res.elapsedMs}ms），可适当降低阈值`,
        { tone: res.hits.length > 0 ? "success" : "info" },
      );
    } catch (err) {
      onNotify?.("实测找图失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestAsset = async (assetPath: string) => {
    if (!selectedScriptId || testing) return;
    setTesting(true);
    try {
      const res = await api.matchDeviceTemplate(deviceId, {
        scriptId: selectedScriptId,
        assetPath,
        threshold,
        mode,
      });
      onMatchResult(res);
      const topScore = res.hits[0]?.score ?? 0;
      onNotify?.(
        res.hits.length > 0
          ? `「${assetPath}」命中 ${res.hits.length} 处（最高 ${(topScore * 100).toFixed(1)}%，${res.elapsedMs}ms）`
          : `「${assetPath}」未在当前画面命中（${res.elapsedMs}ms）`,
        { tone: res.hits.length > 0 ? "success" : "info" },
      );
    } catch (err) {
      onNotify?.("测试脚本资产找图失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAsset = async () => {
    if (!cropCapture || !selectedScriptId || saving) return;
    setSaving(true);
    try {
      const res = await api.uploadScriptAsset(selectedScriptId, {
        assetPath: normalizedAssetPath,
        imageBase64: cropCapture.dataUrl,
      });
      setAssets(res.assets);
      setAssetNonce((n) => n + 1);
      const snippet = buildSnippet(res.path, { region: activeRegion });
      void navigator.clipboard?.writeText(snippet);
      onInsertCode?.(snippet, res.path);
      onNotify?.(`已保存到 ${res.path} 并复制找图代码`, {
        tone: "success",
        detail: snippet,
      });
    } catch (err) {
      onNotify?.("保存图片资产失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAsset = async (assetPath: string) => {
    if (!selectedScriptId) return;
    try {
      const res = await api.deleteScriptAsset(selectedScriptId, assetPath);
      setAssets(res.assets);
      onNotify?.(`已删除图片资产 ${assetPath}`, { tone: "info" });
    } catch (err) {
      onNotify?.("删除资产失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="pl-template-panel" aria-label="框选截图标找图与脚本图片资产">
      <div className="pl-between" style={{ gap: 6 }}>
        <div className="pl-row" style={{ gap: 6 }}>
          <Crop size={13} style={{ color: "var(--accent-primary)" }} />
          <strong style={{ fontSize: 12.5 }}>框选截图标找图 &amp; 脚本图片资产</strong>
          {matchResult && (
            <Badge tone={matchResult.hits.length > 0 ? "success" : "neutral"}>
              命中 {matchResult.hits.length} · {matchResult.elapsedMs}ms
            </Badge>
          )}
        </div>
        <div className="pl-row" style={{ gap: 4 }}>
          {matchResult && (
            <Button size="sm" variant="ghost" onClick={() => onMatchResult(null)}>
              清除标注
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            <X size={12} />
          </Button>
        </div>
      </div>

      {/* 目标脚本选择 + 匹配参数 */}
      <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <label className="pl-row" style={{ gap: 5, fontSize: 12, flex: "1 1 180px" }}>
          <span className="muted" style={{ flexShrink: 0 }}>
            目标脚本
          </span>
          <select
            className="pl-select"
            style={{ height: 28, fontSize: 12, flex: 1, minWidth: 120 }}
            value={selectedScriptId}
            onChange={(e) => setSelectedScriptId(e.target.value)}
          >
            {scripts.length === 0 ? (
              <option value="">暂无已安装脚本</option>
            ) : (
              scripts.map((s) => (
                <option key={s.scriptId} value={s.scriptId}>
                  {s.name} ({s.scriptId})
                </option>
              ))
            )}
          </select>
        </label>

        <label className="pl-row" style={{ gap: 5, fontSize: 12 }}>
          <span className="muted">阈值</span>
          <input
            type="range"
            min={0.5}
            max={0.98}
            step={0.01}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
            style={{ width: 76 }}
          />
          <span className="mono tabular" style={{ width: 32 }}>
            {threshold.toFixed(2)}
          </span>
        </label>

        <select
          className="pl-select"
          style={{ height: 28, fontSize: 12, width: 92 }}
          value={mode}
          onChange={(e) => setMode(e.target.value as "auto" | "pixel" | "edge" | "mask")}
          title="匹配模式"
        >
          <option value="auto">自动模式</option>
          <option value="pixel">像素精确</option>
          <option value="edge">边缘轮廓</option>
          <option value="mask">透明遮罩</option>
        </select>
      </div>

      {/* 当前框选预览区 */}
      {cropCapture ? (
        <div className="pl-template-crop-card">
          <div className="pl-template-thumb-box">
            <img src={cropCapture.dataUrl} alt="已框选模板预览" />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="pl-between" style={{ gap: 6 }}>
              <span className="mono tabular" style={{ fontSize: 11.5 }}>
                {cropCapture.width}×{cropCapture.height} px
                {activeRegion && <span className="muted"> · ROI [{activeRegion.join(", ")}]</span>}
              </span>
              <Button size="sm" variant="ghost" onClick={onClearCrop}>
                重选
              </Button>
            </div>
            <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
              <input
                className="pl-input mono"
                style={{ flex: "1 1 130px", height: 28, fontSize: 12 }}
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
                placeholder="例如: close_ad.png"
                aria-label="模板图片文件名"
              />
              <label className="pl-row" style={{ gap: 4, fontSize: 11.5, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={useRoi}
                  onChange={(e) => setUseRoi(e.target.checked)}
                />
                <span>限定周边 ROI</span>
              </label>
            </div>
            <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
              <Button size="sm" disabled={testing} onClick={() => void handleTestCrop()}>
                <Search size={12} /> {testing ? "匹配中…" : "一键实测找图"}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={saving || !selectedScriptId}
                onClick={() => void handleSaveAsset()}
              >
                <Save size={12} /> {saving ? "保存中…" : `保存为 ${normalizedAssetPath}`}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="pl-template-hint">
          直接在上方手机画面上按住拖拽框选任意图标或按钮区域，即可截取模板并一键实测或保存到脚本资产。
        </div>
      )}

      {/* 已有脚本图片资产列表 */}
      {selectedScriptId && (
        <div className="pl-template-assets">
          <div className="pl-between" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              脚本图片资产（{assets.length}）
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={loadingAssets}
              onClick={() => {
                setAssetNonce((n) => n + 1);
                void refreshAssets(selectedScriptId);
              }}
            >
              <RefreshCw size={11} />
            </Button>
          </div>
          {assets.length === 0 ? (
            <div className="muted" style={{ fontSize: 11.5, padding: "4px 2px" }}>
              当前脚本暂无图片资产，框选上方画面后点击保存即可添加。
            </div>
          ) : (
            <div className="pl-template-asset-grid">
              {assets.map((asset) => {
                const isImage = /\.(?:png|jpe?g|webp)$/i.test(asset.path);
                const imgUrl = `${api.getScriptAssetUrl(selectedScriptId, asset.path)}&v=${assetNonce}`;
                return (
                  <div key={asset.path} className="pl-template-asset-item">
                    <div className="pl-template-asset-thumb">
                      {isImage ? (
                        <img src={imgUrl} alt={asset.path} />
                      ) : (
                        <ImageIcon size={14} className="muted" />
                      )}
                    </div>
                    <div className="pl-template-asset-meta">
                      <span className="pl-template-asset-name mono" title={asset.path}>
                        {asset.path}
                      </span>
                      <span className="pl-template-asset-size muted">
                        {formatSize(asset.sizeBytes)}
                      </span>
                    </div>
                    <div className="pl-template-asset-actions">
                      {isImage && (
                        <button
                          type="button"
                          className="pl-console-mini-icon"
                          title="在当前设备上实测此模板"
                          aria-label={`实测模板 ${asset.path}`}
                          disabled={testing}
                          onClick={() => void handleTestAsset(asset.path)}
                        >
                          <CheckCircle2 size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="pl-console-mini-icon"
                        title="复制 findImage 调用代码"
                        aria-label={`复制找图代码 ${asset.path}`}
                        onClick={() => {
                          const code = buildSnippet(asset.path);
                          void navigator.clipboard?.writeText(code);
                          onInsertCode?.(code, asset.path);
                          onNotify?.(`已复制 ${asset.path} 找图代码`, {
                            tone: "success",
                            detail: code,
                          });
                        }}
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        type="button"
                        className="pl-console-mini-icon"
                        title="删除此图片资产"
                        aria-label={`删除图片资产 ${asset.path}`}
                        onClick={() => void handleDeleteAsset(asset.path)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
