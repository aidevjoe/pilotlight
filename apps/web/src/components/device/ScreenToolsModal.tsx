import {
  Check,
  Copy,
  Crop,
  Crosshair,
  Download,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import { Badge, Button } from "../ui/index.js";

export interface ScreenToolsModalProps {
  deviceId: string;
  open: boolean;
  initialTab?: "inspect" | "crop";
  onClose: () => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

type InspectPayload = Awaited<ReturnType<typeof api.inspectDevice>>;
type InspectNode = InspectPayload["nodes"][number];

interface SelectionRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const CHECKERBOARD_BG =
  "repeating-conic-gradient(rgba(128,128,128,0.22) 0% 25%, transparent 0% 50%) 50% / 14px 14px";

function buildMatcherSnippet(
  node: InspectNode,
  width: number,
  height: number,
  method: "find" | "click",
): string {
  const fields: string[] = [];
  if (node.text.trim()) {
    fields.push(`text: ${JSON.stringify(node.text.trim())}`);
  } else if (node.contentDesc?.trim()) {
    fields.push(`contentDesc: ${JSON.stringify(node.contentDesc.trim())}`);
  } else if (node.resourceId?.trim()) {
    fields.push(`resourceId: ${JSON.stringify(node.resourceId.trim())}`);
  }
  const [l, t, r, b] = node.bounds;
  if (width > 0 && height > 0) {
    const pad = 0.05;
    const region = [
      Number(Math.max(0, l / width - pad).toFixed(3)),
      Number(Math.max(0, t / height - pad).toFixed(3)),
      Number(Math.min(1, r / width + pad).toFixed(3)),
      Number(Math.min(1, b / height + pad).toFixed(3)),
    ];
    fields.push(`region: [${region.join(", ")}]`);
  }
  const srcOpt = node.source === "ocr" ? ', { source: "full" }' : "";
  return `await ctx.screen.${method}({ ${fields.join(", ")} }${srcOpt});`;
}

export function ScreenToolsModal({
  deviceId,
  open,
  initialTab = "inspect",
  onClose,
  onNotify,
}: ScreenToolsModalProps) {
  const [tab, setTab] = useState<"inspect" | "crop">(initialTab);
  const [source, setSource] = useState<"auto" | "full" | "ocr" | "tree">("full");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<InspectPayload | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);

  // Inspector state
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [filterText, setFilterText] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Crop state
  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [filename, setFilename] = useState("close-btn.png");
  const [maskEnabled, setMaskEnabled] = useState(true);
  const [maskPolarity, setMaskPolarity] = useState<"bright" | "dark">("bright");
  const [maskThreshold, setMaskThreshold] = useState(205);

  const imgSrc = useMemo(() => {
    if (!data?.screenshotBase64 || !data.screenshotMime) return null;
    return `data:${data.screenshotMime};base64,${data.screenshotBase64}`;
  }, [data]);

  const naturalSize = useMemo(
    () => ({
      width: imgEl?.naturalWidth || data?.width || 0,
      height: imgEl?.naturalHeight || data?.height || 0,
    }),
    [imgEl, data],
  );

  const runCapture = useCallback(
    async (reqSource = source) => {
      if (!deviceId) return;
      setLoading(true);
      setError(null);
      setSelectedIdx(null);
      setSelection(null);
      try {
        const res = await api.inspectDevice(deviceId, {
          source: reqSource,
          includeScreenshot: true,
        });
        setData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [deviceId, source],
  );

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      void runCapture(source);
    }
  }, [open, initialTab, runCapture, source]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  // Decode shared image element once per capture so switching to crop tab is instant
  useEffect(() => {
    if (!imgSrc) {
      setImgEl(null);
      return;
    }
    let cancelled = false;
    const el = new Image();
    el.onload = () => {
      if (!cancelled) setImgEl(el);
    };
    el.onerror = () => {
      if (!cancelled) setImgEl(null);
    };
    el.src = imgSrc;
    return () => {
      cancelled = true;
    };
  }, [imgSrc]);

  // Draw crop stage canvas whenever on crop tab
  useEffect(() => {
    if (tab !== "crop") return;
    const canvas = stageCanvasRef.current;
    if (!canvas || !imgEl || naturalSize.width === 0) return;
    canvas.width = naturalSize.width;
    canvas.height = naturalSize.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imgEl, 0, 0);

    if (selection) {
      const sx = Math.min(selection.x1, selection.x2);
      const sy = Math.min(selection.y1, selection.y2);
      const sw = Math.abs(selection.x2 - selection.x1);
      const sh = Math.abs(selection.y2 - selection.y1);

      ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
      ctx.fillRect(0, 0, canvas.width, sy);
      ctx.fillRect(0, sy + sh, canvas.width, canvas.height - (sy + sh));
      ctx.fillRect(0, sy, sx, sh);
      ctx.fillRect(sx + sw, sy, canvas.width - (sx + sw), sh);

      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 360));
      ctx.strokeRect(sx, sy, sw, sh);
    }
  }, [tab, imgEl, naturalSize, selection]);

  const normalizedSelection = useMemo(() => {
    if (!selection || naturalSize.width === 0 || naturalSize.height === 0) return null;
    const x = Math.max(0, Math.round(Math.min(selection.x1, selection.x2)));
    const y = Math.max(0, Math.round(Math.min(selection.y1, selection.y2)));
    const w = Math.min(naturalSize.width - x, Math.round(Math.abs(selection.x2 - selection.x1)));
    const h = Math.min(naturalSize.height - y, Math.round(Math.abs(selection.y2 - selection.y1)));
    if (w < 6 || h < 6) return null;
    return { x, y, w, h };
  }, [selection, naturalSize]);

  // Render cropped preview (with optional foreground alpha mask extraction)
  useEffect(() => {
    if (tab !== "crop") return;
    const preview = previewCanvasRef.current;
    if (!preview || !imgEl || !normalizedSelection) return;
    const { x, y, w, h } = normalizedSelection;
    preview.width = w;
    preview.height = h;
    const ctx = preview.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(imgEl, x, y, w, h, 0, 0, w, h);

    if (maskEnabled) {
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0);
        const keep = maskPolarity === "bright" ? lum >= maskThreshold : lum <= 255 - maskThreshold;
        if (!keep) {
          d[i + 3] = 0;
        }
      }
      ctx.putImageData(imgData, 0, 0);
    }
  }, [tab, imgEl, normalizedSelection, maskEnabled, maskPolarity, maskThreshold]);

  const filteredNodes = useMemo(() => {
    const nodes = data?.nodes ?? [];
    const q = filterText.trim().toLowerCase();
    return nodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => {
        if (!q) return true;
        const hay =
          `${node.text} ${node.resourceId ?? ""} ${node.contentDesc ?? ""} ${node.className ?? ""}`.toLowerCase();
        return hay.includes(q);
      });
  }, [data, filterText]);

  const selectedNode =
    selectedIdx !== null && data?.nodes[selectedIdx] ? data.nodes[selectedIdx] : null;

  const paddedRegion = useMemo(() => {
    if (!normalizedSelection || naturalSize.width === 0 || naturalSize.height === 0) return null;
    const pad = 0.06;
    const rx1 = Math.max(0, normalizedSelection.x / naturalSize.width - pad);
    const ry1 = Math.max(0, normalizedSelection.y / naturalSize.height - pad);
    const rx2 = Math.min(
      1,
      (normalizedSelection.x + normalizedSelection.w) / naturalSize.width + pad,
    );
    const ry2 = Math.min(
      1,
      (normalizedSelection.y + normalizedSelection.h) / naturalSize.height + pad,
    );
    return [
      Number(rx1.toFixed(3)),
      Number(ry1.toFixed(3)),
      Number(rx2.toFixed(3)),
      Number(ry2.toFixed(3)),
    ] as const;
  }, [normalizedSelection, naturalSize]);

  const cropCodeSnippet = useMemo(() => {
    const cleanName = (filename.trim() || "icon.png").replace(/^assets\//, "");
    const regionLine = paddedRegion ? `  region: [${paddedRegion.join(", ")}],\n` : "";
    const mode = maskEnabled ? "mask" : "edge";
    const threshold = maskEnabled ? 0.82 : 0.68;
    return `const hit = await ctx.screen.findImage("assets/${cleanName}", {
  mode: "${mode}",
  threshold: ${threshold},
${regionLine}  templateBaseWidth: ${naturalSize.width || 1080},
});
if (hit) {
  await ctx.device.click(hit.center.x, hit.center.y);
}`;
  }, [filename, maskEnabled, paddedRegion, naturalSize.width]);

  const copyText = (key: string, text: string, label = "已复制到剪贴板") => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    onNotify?.(label, { tone: "success" });
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
  };

  const handleDownloadFullScreenshot = () => {
    if (!imgSrc) return;
    const ext = data?.screenshotMime?.includes("png") ? "png" : "jpg";
    const safeId = deviceId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const a = document.createElement("a");
    a.href = imgSrc;
    a.download = `pilotlight-${safeId}-${stamp}.${ext}`;
    a.click();
    onNotify?.("已保存原始截图", { tone: "success", detail: a.download });
  };

  const handleDownloadCropPng = () => {
    const preview = previewCanvasRef.current;
    if (!preview || !normalizedSelection) return;
    preview.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.trim().endsWith(".png")
        ? filename.trim()
        : `${filename.trim() || "icon"}.png`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify?.("已下载图标模板 PNG", { tone: "success", detail: a.download });
    }, "image/png");
  };

  const mapPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x: rx * canvas.width, y: ry * canvas.height };
  };

  if (!open) return null;

  return (
    <dialog
      open
      aria-label="画面工具"
      style={{
        position: "fixed",
        inset: 0,
        width: "100vw",
        height: "100vh",
        maxWidth: "none",
        maxHeight: "none",
        margin: 0,
        border: "none",
        zIndex: 90,
        background: "rgba(15, 23, 42, 0.62)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div
        style={{
          width: "min(1120px, 96vw)",
          maxHeight: "92vh",
          overflow: "auto",
          borderRadius: 14,
          background: "var(--bg-surface, #fff)",
          border: "1px solid var(--border-subtle, #e2e8f0)",
          boxShadow: "0 20px 50px rgba(0,0,0,0.28)",
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {/* 顶栏：双模式 Tab + 统一高度操作按钮 */}
        <div className="pl-between" style={{ gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div className="pl-tabs" style={{ padding: 3 }}>
              <button
                type="button"
                className="pl-tab"
                data-active={tab === "inspect"}
                style={{
                  minHeight: 28,
                  padding: "3px 10px",
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
                onClick={() => setTab("inspect")}
              >
                <Crosshair size={13} /> 元素拾取
              </button>
              <button
                type="button"
                className="pl-tab"
                data-active={tab === "crop"}
                style={{
                  minHeight: 28,
                  padding: "3px 10px",
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
                onClick={() => setTab("crop")}
              >
                <Crop size={13} /> 图标切图
              </button>
            </div>
            {data && (
              <Badge tone="info">
                {data.width}×{data.height} · {data.nodeCount} 节点 · {data.latencyMs}ms
              </Badge>
            )}
            {data?.packageName && (
              <span className="muted mono" style={{ fontSize: 12 }}>
                {data.packageName}
              </span>
            )}
          </div>

          <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
            {tab === "inspect" && (
              <select
                className="pl-select"
                style={{
                  width: "auto",
                  minWidth: 168,
                  minHeight: 30,
                  height: 30,
                  padding: "0 10px",
                  fontSize: 12,
                  lineHeight: 1,
                }}
                value={source}
                onChange={(e) => setSource(e.target.value as "auto" | "full" | "ocr" | "tree")}
              >
                <option value="full">来源：full（最全）</option>
                <option value="auto">来源：auto（自动）</option>
                <option value="ocr">来源：ocr（纯识别）</option>
                <option value="tree">来源：tree（控件树）</option>
              </select>
            )}
            <Button
              size="sm"
              disabled={!imgSrc || loading}
              title="下载当前采集的完整原始截图"
              onClick={handleDownloadFullScreenshot}
            >
              <Download size={12} /> 保存原图
            </Button>
            <Button size="sm" onClick={() => void runCapture(source)} disabled={loading}>
              <RefreshCw size={12} /> {loading ? "采集中…" : "重新采集"}
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose} aria-label="关闭画面工具">
              <X size={14} />
            </Button>
          </div>
        </div>

        {error && <div style={{ color: "var(--status-danger)", fontSize: 13 }}>{error}</div>}

        {tab === "inspect" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(260px, 1fr) minmax(340px, 420px)",
              gap: 16,
              alignItems: "start",
            }}
          >
            {/* 左侧：截图 + 可点击节点叠加框 */}
            <div
              style={{
                background: "var(--bg-elevated, #f8fafc)",
                borderRadius: 10,
                padding: 12,
                border: "1px solid var(--border-subtle, #e2e8f0)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
              }}
            >
              <div className="pl-between" style={{ width: "100%", fontSize: 12 }}>
                <span className="muted">点击画面中任意框查看属性并一键复制选择器代码</span>
                <span className="pl-row" style={{ gap: 8 }}>
                  <Badge tone="info">蓝框: UI 控件</Badge>
                  <Badge tone="amber">橙框: OCR 文本</Badge>
                </span>
              </div>

              {loading ? (
                <div className="muted" style={{ padding: "100px 0", fontSize: 13 }}>
                  正在采集设备画面与控件节点…
                </div>
              ) : imgSrc && data ? (
                <div style={{ position: "relative", display: "inline-block", maxHeight: "68vh" }}>
                  <img
                    src={imgSrc}
                    alt="设备拾取画面"
                    style={{
                      display: "block",
                      maxHeight: "68vh",
                      maxWidth: "100%",
                      borderRadius: 6,
                      userSelect: "none",
                    }}
                  />
                  <svg
                    viewBox={`0 0 ${data.width} ${data.height}`}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                    }}
                  >
                    <title>屏幕元素叠加框</title>
                    {filteredNodes.map(({ node, index }) => {
                      const [l, t, r, b] = node.bounds;
                      const w = Math.max(2, r - l);
                      const h = Math.max(2, b - t);
                      const isSelected = selectedIdx === index;
                      const isHovered = hoveredIdx === index;
                      const stroke = isSelected
                        ? "#10b981"
                        : node.source === "ocr"
                          ? "#f59e0b"
                          : "#3b82f6";
                      return (
                        <rect
                          key={`${index}-${l}-${t}`}
                          x={l}
                          y={t}
                          width={w}
                          height={h}
                          fill={
                            isSelected
                              ? "rgba(16, 185, 129, 0.24)"
                              : isHovered
                                ? "rgba(59, 130, 246, 0.18)"
                                : "transparent"
                          }
                          stroke={stroke}
                          strokeWidth={isSelected ? 5 : isHovered ? 3.5 : 2}
                          style={{ cursor: "pointer" }}
                          onMouseEnter={() => setHoveredIdx(index)}
                          onMouseLeave={() => setHoveredIdx((cur) => (cur === index ? null : cur))}
                          onClick={() => setSelectedIdx(index)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") setSelectedIdx(index);
                          }}
                        />
                      );
                    })}
                  </svg>
                </div>
              ) : (
                <div className="muted" style={{ padding: "80px 0", fontSize: 13 }}>
                  暂无画面数据
                </div>
              )}
            </div>

            {/* 右侧：节点详情 + 过滤列表 */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ position: "relative" }}>
                <Search
                  size={14}
                  className="muted"
                  style={{
                    position: "absolute",
                    left: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    pointerEvents: "none",
                  }}
                />
                <input
                  className="pl-input"
                  style={{ paddingLeft: 32 }}
                  placeholder="筛选文本、resourceId 或 contentDesc…"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                />
              </div>

              {selectedNode && data ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "var(--bg-elevated, #f8fafc)",
                    border: "1px solid var(--border-subtle, #e2e8f0)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <div className="pl-between">
                    <strong>已选中元素 #{selectedIdx}</strong>
                    <Badge tone={selectedNode.source === "ocr" ? "amber" : "info"}>
                      {selectedNode.source}
                      {selectedNode.score !== undefined
                        ? ` · ${selectedNode.score.toFixed(2)}`
                        : ""}
                    </Badge>
                  </div>
                  <div>
                    <span className="muted">文本：</span>
                    <span className="mono">{selectedNode.text || "（空）"}</span>
                  </div>
                  <div className="mono" style={{ fontSize: 11.5 }}>
                    center: ({selectedNode.center.x}, {selectedNode.center.y}) · bounds: [
                    {selectedNode.bounds.join(", ")}]
                  </div>
                  {selectedNode.resourceId && (
                    <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-all" }}>
                      resourceId: {selectedNode.resourceId}
                    </div>
                  )}
                  {selectedNode.contentDesc && (
                    <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-all" }}>
                      contentDesc: {selectedNode.contentDesc}
                    </div>
                  )}
                  <div className="pl-row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        copyText(
                          "click",
                          buildMatcherSnippet(selectedNode, data.width, data.height, "click"),
                        )
                      }
                    >
                      {copiedKey === "click" ? <Check size={12} /> : <Copy size={12} />} 复制 click
                      代码
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        copyText(
                          "find",
                          buildMatcherSnippet(selectedNode, data.width, data.height, "find"),
                        )
                      }
                    >
                      {copiedKey === "find" ? <Check size={12} /> : <Copy size={12} />} 复制 find
                      代码
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  className="muted"
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "var(--bg-elevated, #f8fafc)",
                    fontSize: 12.5,
                  }}
                >
                  点击左侧画面框或下方节点条目即可查看详情并复制选择器代码。
                </div>
              )}

              <div
                style={{
                  maxHeight: "38vh",
                  overflow: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                {filteredNodes.slice(0, 120).map(({ node, index }) => {
                  const isSelected = selectedIdx === index;
                  return (
                    <button
                      key={`${index}-${node.text}`}
                      type="button"
                      onClick={() => setSelectedIdx(index)}
                      onMouseEnter={() => setHoveredIdx(index)}
                      onMouseLeave={() => setHoveredIdx((cur) => (cur === index ? null : cur))}
                      style={{
                        textAlign: "left",
                        padding: "6px 8px",
                        borderRadius: 7,
                        border: isSelected
                          ? "1px solid #10b981"
                          : "1px solid var(--border-subtle, #e2e8f0)",
                        background: isSelected
                          ? "rgba(16, 185, 129, 0.1)"
                          : "var(--bg-surface, #fff)",
                        cursor: "pointer",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 12,
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {node.text || node.contentDesc || node.resourceId || "(无文本控件)"}
                      </span>
                      <span className="muted mono" style={{ fontSize: 11, flexShrink: 0 }}>
                        ({node.center.x},{node.center.y})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* 图标切图模式（复用同一张已采集截图，零额外截屏耗时） */
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(260px, 1fr) minmax(320px, 400px)",
              gap: 16,
              alignItems: "start",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                alignItems: "center",
                background: "var(--bg-elevated, #f8fafc)",
                borderRadius: 10,
                padding: 12,
                border: "1px solid var(--border-subtle, #e2e8f0)",
              }}
            >
              <div className="muted" style={{ fontSize: 12, alignSelf: "flex-start" }}>
                在截图中按住鼠标拖拽框选目标图标（建议紧贴图标边缘）
              </div>
              {loading ? (
                <div className="muted" style={{ padding: "100px 0", fontSize: 13 }}>
                  正在采集设备原图…
                </div>
              ) : imgEl ? (
                <canvas
                  ref={stageCanvasRef}
                  style={{
                    maxHeight: "66vh",
                    maxWidth: "100%",
                    cursor: "crosshair",
                    borderRadius: 6,
                    touchAction: "none",
                  }}
                  onPointerDown={(e) => {
                    const pt = mapPointer(e);
                    dragStartRef.current = pt;
                    setDragging(true);
                    setSelection({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
                  }}
                  onPointerMove={(e) => {
                    if (!dragging || !dragStartRef.current) return;
                    const pt = mapPointer(e);
                    setSelection({
                      x1: dragStartRef.current.x,
                      y1: dragStartRef.current.y,
                      x2: pt.x,
                      y2: pt.y,
                    });
                  }}
                  onPointerUp={() => setDragging(false)}
                  onPointerLeave={() => setDragging(false)}
                />
              ) : (
                <div className="muted" style={{ padding: "80px 0", fontSize: 13 }}>
                  暂无画面数据，请点击「重新采集」
                </div>
              )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--bg-elevated, #f8fafc)",
                  border: "1px solid var(--border-subtle, #e2e8f0)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div className="pl-between">
                  <strong style={{ fontSize: 13 }}>裁剪结果预览</strong>
                  {normalizedSelection && (
                    <span className="muted mono" style={{ fontSize: 11.5 }}>
                      {normalizedSelection.w}×{normalizedSelection.h}px
                    </span>
                  )}
                </div>
                <div
                  style={{
                    minHeight: 110,
                    borderRadius: 8,
                    background: CHECKERBOARD_BG,
                    border: "1px dashed var(--border-subtle, #cbd5e1)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 12,
                  }}
                >
                  {normalizedSelection ? (
                    <canvas
                      ref={previewCanvasRef}
                      style={{
                        maxWidth: "100%",
                        maxHeight: 140,
                        imageRendering: "pixelated",
                        transform:
                          normalizedSelection.w < 64 && normalizedSelection.h < 64
                            ? "scale(1.8)"
                            : undefined,
                      }}
                    />
                  ) : (
                    <span className="muted" style={{ fontSize: 12 }}>
                      请先在左侧截图上框选图标
                    </span>
                  )}
                </div>

                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 13,
                    cursor: "pointer",
                    fontWeight: 500,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={maskEnabled}
                    onChange={(e) => setMaskEnabled(e.target.checked)}
                  />
                  <Sparkles size={13} />
                  一键抠前景生成透明 Mask（推荐用于半透明关闭 ×）
                </label>

                {maskEnabled && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 4 }}>
                    <div className="pl-row" style={{ gap: 6 }}>
                      <Button
                        size="sm"
                        variant={maskPolarity === "bright" ? "primary" : "default"}
                        onClick={() => setMaskPolarity("bright")}
                      >
                        保留亮色（白色 ×）
                      </Button>
                      <Button
                        size="sm"
                        variant={maskPolarity === "dark" ? "primary" : "default"}
                        onClick={() => setMaskPolarity("dark")}
                      >
                        保留暗色（深色图标）
                      </Button>
                    </div>
                    <label
                      style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}
                    >
                      <div className="pl-between">
                        <span className="muted">前景提取阈值</span>
                        <span className="mono">{maskThreshold}</span>
                      </div>
                      <input
                        type="range"
                        min={100}
                        max={248}
                        value={maskThreshold}
                        onChange={(e) => setMaskThreshold(Number(e.target.value))}
                      />
                    </label>
                  </div>
                )}

                <label className="pl-field" style={{ margin: 0 }}>
                  <span className="pl-label">模板文件名（放入脚本 ZIP 的 assets/ 目录）</span>
                  <input
                    className="pl-input mono"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder="close-btn.png"
                  />
                </label>

                <div className="pl-row" style={{ gap: 8 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!normalizedSelection}
                    onClick={handleDownloadCropPng}
                    style={{ flex: 1 }}
                  >
                    <Download size={13} /> 下载 PNG 模板
                  </Button>
                  <Button
                    size="sm"
                    disabled={!normalizedSelection}
                    onClick={() => copyText("crop", cropCodeSnippet, "已复制模板匹配代码片段")}
                    style={{ flex: 1 }}
                  >
                    {copiedKey === "crop" ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey === "crop" ? "已复制" : "复制匹配代码"}
                  </Button>
                </div>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  脚本调用代码（已自动附带 region 与基准分辨率）
                </div>
                <pre
                  className="pl-log-box mono"
                  style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11.5, maxHeight: 180 }}
                >
                  {cropCodeSnippet}
                </pre>
              </div>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
