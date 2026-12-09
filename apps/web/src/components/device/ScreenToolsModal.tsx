import {
  Check,
  Copy,
  Crop,
  Crosshair,
  Download,
  MousePointerClick,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type {
  DeviceInspectPayload,
  InspectNodeItem,
  InspectVisionIconItem,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, FilterChip } from "../ui/index.js";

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

interface SelectionRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

type InspectSubMode = "elements" | "coords";

type PickedTarget =
  | { kind: "node"; index: number; node: InspectNodeItem }
  | { kind: "vision"; index: number; icon: InspectVisionIconItem };

type CoordPick =
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; x1: number; y1: number; x2: number; y2: number };

const CHECKERBOARD_BG =
  "repeating-conic-gradient(rgba(128,128,128,0.22) 0% 25%, transparent 0% 50%) 50% / 14px 14px";

export function buildMatcherSnippet(
  node: InspectNodeItem,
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

export function buildVisionSnippet(
  icon: InspectVisionIconItem,
  width: number,
  height: number,
): string {
  const [l, t, r, b] = icon.bounds;
  const pad = 0.06;
  const region =
    width > 0 && height > 0
      ? [
          Number(Math.max(0, l / width - pad).toFixed(3)),
          Number(Math.max(0, t / height - pad).toFixed(3)),
          Number(Math.min(1, r / width + pad).toFixed(3)),
          Number(Math.min(1, b / height + pad).toFixed(3)),
        ]
      : null;
  const regionArg = region ? `, { region: [${region.join(", ")}] }` : "";
  return `const hit = await ctx.screen.findIcon(${JSON.stringify(icon.label)}${regionArg});
if (hit) {
  await ctx.device.click(hit.center.x, hit.center.y);
}`;
}

function buildSwipeArrow(x1: number, y1: number, x2: number, y2: number, size: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5.5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

export function ScreenToolsModal({
  deviceId,
  open,
  initialTab = "inspect",
  onClose,
  onNotify,
}: ScreenToolsModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"inspect" | "crop">(initialTab);
  const [inspectMode, setInspectMode] = useState<InspectSubMode>("elements");
  const [source, setSource] = useState<"auto" | "full" | "ocr" | "tree">("full");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DeviceInspectPayload | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);

  // Inspector state
  const [pickedTarget, setPickedTarget] = useState<PickedTarget | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [showUiLayer, setShowUiLayer] = useState(true);
  const [showOcrLayer, setShowOcrLayer] = useState(true);
  const [showVisionLayer, setShowVisionLayer] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Raw coordinate / swipe picker state
  const [coordPick, setCoordPick] = useState<CoordPick | null>(null);
  const [coordDraft, setCoordDraft] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const inspectSvgRef = useRef<SVGSVGElement | null>(null);
  const coordDraggingRef = useRef(false);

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
      setPickedTarget(null);
      setCoordPick(null);
      setCoordDraft(null);
      setSelection(null);
      try {
        const res = await api.inspectDevice(deviceId, {
          source: reqSource,
          includeScreenshot: true,
          includeVision: true,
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
        if (node.source === "ui" && !showUiLayer) return false;
        if (node.source === "ocr" && !showOcrLayer) return false;
        if (!q) return true;
        const hay =
          `${node.text} ${node.resourceId ?? ""} ${node.contentDesc ?? ""} ${node.className ?? ""}`.toLowerCase();
        return hay.includes(q);
      });
  }, [data, filterText, showUiLayer, showOcrLayer]);

  const filteredVisionIcons = useMemo(() => {
    if (!showVisionLayer) return [];
    const icons = data?.visionIcons ?? [];
    const q = filterText.trim().toLowerCase();
    return icons
      .map((icon, index) => ({ icon, index }))
      .filter(({ icon }) => {
        if (!q) return true;
        return icon.label.toLowerCase().includes(q) || "icon".includes(q);
      });
  }, [data, filterText, showVisionLayer]);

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

  const copyText = (key: string, text: string, label?: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    onNotify?.(label ?? t("devices.tools.copiedDefault"), { tone: "success" });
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
    onNotify?.(t("devices.tools.savedFullToast"), { tone: "success", detail: a.download });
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
      onNotify?.(t("devices.tools.savedCropToast"), { tone: "success", detail: a.download });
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

  const mapSvgPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = inspectSvgRef.current;
    if (!svg || !data) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x: Math.round(rx * data.width), y: Math.round(ry * data.height) };
  };

  const svgUnit = Math.max(1, (data?.width || 1080) / 360);

  if (!open) return null;

  return (
    <dialog
      open
      aria-label={t("devices.tools.dialogAria")}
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
          width: "min(1140px, 96vw)",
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
        {/* 顶栏：双模式 Tab + 包名快捷复制 + 统一高度操作按钮 */}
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
                <Crosshair size={13} /> {t("devices.tools.tabInspect")}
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
                <Crop size={13} /> {t("devices.tools.tabCrop")}
              </button>
            </div>
            {data && (
              <Badge tone="info">
                {t("devices.tools.statsBadge", {
                  width: data.width,
                  height: data.height,
                  nodes: data.nodeCount,
                })}
                {data.visionIcons && data.visionIcons.length > 0
                  ? t("devices.tools.statsIcons", { count: data.visionIcons.length })
                  : ""}{" "}
                · {data.latencyMs}ms
              </Badge>
            )}
            {data?.packageName && (
              <button
                type="button"
                className="pl-chip mono"
                style={{ fontSize: 11.5, padding: "3px 8px", cursor: "pointer" }}
                title={t("devices.tools.copyStartAppTitle")}
                onClick={() =>
                  copyText(
                    "pkg",
                    `await ctx.device.app.start(${JSON.stringify(data.packageName)});`,
                    t("devices.tools.copiedStartApp"),
                  )
                }
              >
                {copiedKey === "pkg" ? <Check size={11} /> : <Copy size={11} />}
                <span>{data.packageName}</span>
              </button>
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
                <option value="full">{t("devices.tools.sourceFull")}</option>
                <option value="auto">{t("devices.tools.sourceAuto")}</option>
                <option value="ocr">{t("devices.tools.sourceOcr")}</option>
                <option value="tree">{t("devices.tools.sourceTree")}</option>
              </select>
            )}
            <Button
              size="sm"
              disabled={!imgSrc || loading}
              title={t("devices.tools.saveFullTitle")}
              onClick={handleDownloadFullScreenshot}
            >
              <Download size={12} /> {t("devices.tools.saveFullBtn")}
            </Button>
            <Button size="sm" onClick={() => void runCapture(source)} disabled={loading}>
              <RefreshCw size={12} />{" "}
              {loading ? t("devices.tools.capturing") : t("devices.tools.recapture")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onClose}
              aria-label={t("devices.tools.closeAria")}
            >
              <X size={14} />
            </Button>
          </div>
        </div>

        {error && <div style={{ color: "var(--status-danger)", fontSize: 13 }}>{error}</div>}

        {tab === "inspect" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(260px, 1fr) minmax(350px, 430px)",
              gap: 16,
              alignItems: "start",
            }}
          >
            {/* 左侧：截图 + 可点击节点叠加框 / 坐标滑动取点画布 */}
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
              <div
                className="pl-between"
                style={{ width: "100%", fontSize: 12, flexWrap: "wrap", gap: 6 }}
              >
                <div className="pl-row" style={{ gap: 6 }}>
                  <Button
                    size="sm"
                    variant={inspectMode === "elements" ? "primary" : "default"}
                    onClick={() => setInspectMode("elements")}
                  >
                    <Crosshair size={12} /> {t("devices.tools.modeElements")}
                  </Button>
                  <Button
                    size="sm"
                    variant={inspectMode === "coords" ? "primary" : "default"}
                    onClick={() => setInspectMode("coords")}
                  >
                    <MousePointerClick size={12} /> {t("devices.tools.modeCoords")}
                  </Button>
                </div>
                {inspectMode === "elements" ? (
                  <span className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <FilterChip active={showUiLayer} onClick={() => setShowUiLayer((v) => !v)}>
                      {t("devices.tools.layerUi")}
                    </FilterChip>
                    <FilterChip active={showOcrLayer} onClick={() => setShowOcrLayer((v) => !v)}>
                      {t("devices.tools.layerOcr")}
                    </FilterChip>
                    {(data?.visionIcons?.length ?? 0) > 0 && (
                      <FilterChip
                        active={showVisionLayer}
                        onClick={() => setShowVisionLayer((v) => !v)}
                      >
                        {t("devices.tools.layerVision", { count: data?.visionIcons?.length ?? 0 })}
                      </FilterChip>
                    )}
                  </span>
                ) : (
                  <span className="muted">{t("devices.tools.coordsHint")}</span>
                )}
              </div>

              {loading ? (
                <div className="muted" style={{ padding: "100px 0", fontSize: 13 }}>
                  {t("devices.tools.loadingInspect")}
                </div>
              ) : imgSrc && data ? (
                <div style={{ position: "relative", display: "inline-block", maxHeight: "68vh" }}>
                  <img
                    src={imgSrc}
                    alt={t("devices.tools.screenAlt")}
                    style={{
                      display: "block",
                      maxHeight: "68vh",
                      maxWidth: "100%",
                      borderRadius: 6,
                      userSelect: "none",
                    }}
                  />
                  <svg
                    ref={inspectSvgRef}
                    viewBox={`0 0 ${data.width} ${data.height}`}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      cursor: inspectMode === "coords" ? "crosshair" : "default",
                      touchAction: inspectMode === "coords" ? "none" : undefined,
                    }}
                    onPointerDown={(e) => {
                      if (inspectMode !== "coords") return;
                      e.preventDefault();
                      const pt = mapSvgPointer(e);
                      coordDraggingRef.current = true;
                      setCoordDraft({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
                    }}
                    onPointerMove={(e) => {
                      if (inspectMode !== "coords" || !coordDraggingRef.current) return;
                      const pt = mapSvgPointer(e);
                      setCoordDraft((prev) => (prev ? { ...prev, x2: pt.x, y2: pt.y } : null));
                    }}
                    onPointerUp={(e) => {
                      if (inspectMode !== "coords" || !coordDraggingRef.current) return;
                      coordDraggingRef.current = false;
                      const pt = mapSvgPointer(e);
                      setCoordDraft((prev) => {
                        if (!prev) return null;
                        const dist = Math.hypot(pt.x - prev.x1, pt.y - prev.y1);
                        if (dist > 18) {
                          setCoordPick({
                            kind: "swipe",
                            x1: prev.x1,
                            y1: prev.y1,
                            x2: pt.x,
                            y2: pt.y,
                          });
                        } else {
                          setCoordPick({ kind: "tap", x: pt.x, y: pt.y });
                        }
                        return null;
                      });
                    }}
                    onPointerLeave={() => {
                      if (coordDraggingRef.current) {
                        coordDraggingRef.current = false;
                        setCoordDraft(null);
                      }
                    }}
                  >
                    <title>{t("devices.tools.svgTitle")}</title>
                    {inspectMode === "elements" && (
                      <>
                        {filteredNodes.map(({ node, index }) => {
                          const [l, top, r, b] = node.bounds;
                          const w = Math.max(2, r - l);
                          const h = Math.max(2, b - top);
                          const key = `node-${index}`;
                          const isSelected =
                            pickedTarget?.kind === "node" && pickedTarget.index === index;
                          const isHovered = hoveredKey === key;
                          const stroke = isSelected
                            ? "#10b981"
                            : node.source === "ocr"
                              ? "#f59e0b"
                              : "#3b82f6";
                          return (
                            <rect
                              key={`${key}-${l}-${top}`}
                              x={l}
                              y={top}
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
                              tabIndex={0}
                              onMouseEnter={() => setHoveredKey(key)}
                              onMouseLeave={() =>
                                setHoveredKey((cur) => (cur === key ? null : cur))
                              }
                              onClick={() => setPickedTarget({ kind: "node", index, node })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setPickedTarget({ kind: "node", index, node });
                                }
                              }}
                            />
                          );
                        })}
                        {filteredVisionIcons.map(({ icon, index }) => {
                          const [l, top, r, b] = icon.bounds;
                          const w = Math.max(2, r - l);
                          const h = Math.max(2, b - top);
                          const key = `vision-${index}`;
                          const isSelected =
                            pickedTarget?.kind === "vision" && pickedTarget.index === index;
                          const isHovered = hoveredKey === key;
                          return (
                            <rect
                              key={`${key}-${l}-${top}`}
                              x={l}
                              y={top}
                              width={w}
                              height={h}
                              fill={
                                isSelected
                                  ? "rgba(168, 85, 247, 0.28)"
                                  : isHovered
                                    ? "rgba(168, 85, 247, 0.18)"
                                    : "rgba(168, 85, 247, 0.06)"
                              }
                              stroke={isSelected ? "#10b981" : "#a855f7"}
                              strokeDasharray={isSelected ? undefined : "8 4"}
                              strokeWidth={isSelected ? 5 : isHovered ? 3.5 : 2.2}
                              style={{ cursor: "pointer" }}
                              tabIndex={0}
                              onMouseEnter={() => setHoveredKey(key)}
                              onMouseLeave={() =>
                                setHoveredKey((cur) => (cur === key ? null : cur))
                              }
                              onClick={() => setPickedTarget({ kind: "vision", index, icon })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setPickedTarget({ kind: "vision", index, icon });
                                }
                              }}
                            />
                          );
                        })}
                      </>
                    )}

                    {inspectMode === "coords" && (
                      <>
                        {coordDraft && (
                          <g>
                            <line
                              x1={coordDraft.x1}
                              y1={coordDraft.y1}
                              x2={coordDraft.x2}
                              y2={coordDraft.y2}
                              stroke="#38bdf8"
                              strokeWidth={3 * svgUnit}
                              strokeDasharray={`${6 * svgUnit} ${4 * svgUnit}`}
                              strokeLinecap="round"
                            />
                            <circle
                              cx={coordDraft.x1}
                              cy={coordDraft.y1}
                              r={6 * svgUnit}
                              fill="#38bdf8"
                              stroke="#ffffff"
                              strokeWidth={1.8 * svgUnit}
                            />
                          </g>
                        )}
                        {!coordDraft && coordPick?.kind === "tap" && (
                          <g>
                            <circle
                              cx={coordPick.x}
                              cy={coordPick.y}
                              r={14 * svgUnit}
                              fill="rgba(16, 185, 129, 0.22)"
                              stroke="#10b981"
                              strokeWidth={2.6 * svgUnit}
                            />
                            <line
                              x1={coordPick.x - 20 * svgUnit}
                              y1={coordPick.y}
                              x2={coordPick.x + 20 * svgUnit}
                              y2={coordPick.y}
                              stroke="#10b981"
                              strokeWidth={1.6 * svgUnit}
                            />
                            <line
                              x1={coordPick.x}
                              y1={coordPick.y - 20 * svgUnit}
                              x2={coordPick.x}
                              y2={coordPick.y + 20 * svgUnit}
                              stroke="#10b981"
                              strokeWidth={1.6 * svgUnit}
                            />
                            <circle
                              cx={coordPick.x}
                              cy={coordPick.y}
                              r={3.5 * svgUnit}
                              fill="#ffffff"
                            />
                          </g>
                        )}
                        {!coordDraft && coordPick?.kind === "swipe" && (
                          <g>
                            <line
                              x1={coordPick.x1}
                              y1={coordPick.y1}
                              x2={coordPick.x2}
                              y2={coordPick.y2}
                              stroke="#10b981"
                              strokeWidth={3.4 * svgUnit}
                              strokeLinecap="round"
                            />
                            <path
                              d={buildSwipeArrow(
                                coordPick.x1,
                                coordPick.y1,
                                coordPick.x2,
                                coordPick.y2,
                                12 * svgUnit,
                              )}
                              fill="none"
                              stroke="#ffffff"
                              strokeWidth={2.8 * svgUnit}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                            <circle
                              cx={coordPick.x1}
                              cy={coordPick.y1}
                              r={6 * svgUnit}
                              fill="#10b981"
                              stroke="#ffffff"
                              strokeWidth={1.8 * svgUnit}
                            />
                          </g>
                        )}
                      </>
                    )}
                  </svg>
                </div>
              ) : (
                <div className="muted" style={{ padding: "80px 0", fontSize: 13 }}>
                  {t("devices.tools.noFrame")}
                </div>
              )}
            </div>

            {/* 右侧：节点/图标详情或坐标滑动代码生成器 */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {inspectMode === "coords" && data ? (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: "var(--bg-elevated, #f8fafc)",
                    border: "1px solid var(--border-subtle, #e2e8f0)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    fontSize: 12.5,
                  }}
                >
                  <div className="pl-between">
                    <strong>{t("devices.tools.coordsPanelTitle")}</strong>
                    <Badge tone="info">
                      {data.width}×{data.height}
                    </Badge>
                  </div>
                  {!coordPick ? (
                    <div className="muted" style={{ lineHeight: 1.55 }}>
                      {t("devices.tools.coordsEmptyPrefix")}
                      <strong>{t("devices.tools.coordsEmptyClick")}</strong>
                      {t("devices.tools.coordsEmptyMid")}
                      <strong>{t("devices.tools.coordsEmptyDrag")}</strong>
                      {t("devices.tools.coordsEmptySuffix")}
                    </div>
                  ) : coordPick.kind === "tap" ? (
                    <>
                      <div className="mono" style={{ fontSize: 12 }}>
                        {t("devices.tools.pixelCoords", { x: coordPick.x, y: coordPick.y })}
                        <br />
                        {t("devices.tools.normCoords", {
                          nx: (coordPick.x / Math.max(1, data.width)).toFixed(3),
                          ny: (coordPick.y / Math.max(1, data.height)).toFixed(3),
                        })}
                      </div>
                      <pre
                        className="pl-log-box mono"
                        style={{ margin: 0, fontSize: 11.5, whiteSpace: "pre-wrap" }}
                      >
                        {`await ctx.device.click(${coordPick.x}, ${coordPick.y});`}
                      </pre>
                      <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() =>
                            copyText(
                              "coord-click",
                              `await ctx.device.click(${coordPick.x}, ${coordPick.y});`,
                              t("devices.tools.copiedClick"),
                            )
                          }
                        >
                          {copiedKey === "coord-click" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyClickBtn")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            copyText(
                              "coord-ratio",
                              `const { width, height } = await ctx.device.size();\nawait ctx.device.click(Math.round(width * ${(coordPick.x / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y / Math.max(1, data.height)).toFixed(3)}));`,
                              t("devices.tools.copiedRatioClick"),
                            )
                          }
                        >
                          {copiedKey === "coord-ratio" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyRatioBtn")}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="mono" style={{ fontSize: 12 }}>
                        {t("devices.tools.swipeEndpoints", {
                          x1: coordPick.x1,
                          y1: coordPick.y1,
                          x2: coordPick.x2,
                          y2: coordPick.y2,
                        })}
                        <br />
                        {t("devices.tools.swipeDistance", {
                          dist: Math.round(
                            Math.hypot(coordPick.x2 - coordPick.x1, coordPick.y2 - coordPick.y1),
                          ),
                        })}
                      </div>
                      <pre
                        className="pl-log-box mono"
                        style={{ margin: 0, fontSize: 11.5, whiteSpace: "pre-wrap" }}
                      >
                        {`await ctx.device.swipe(${coordPick.x1}, ${coordPick.y1}, ${coordPick.x2}, ${coordPick.y2}, 0.4);`}
                      </pre>
                      <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() =>
                            copyText(
                              "coord-swipe",
                              `await ctx.device.swipe(${coordPick.x1}, ${coordPick.y1}, ${coordPick.x2}, ${coordPick.y2}, 0.4);`,
                              t("devices.tools.copiedSwipe"),
                            )
                          }
                        >
                          {copiedKey === "coord-swipe" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copySwipeBtn")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            copyText(
                              "coord-swipe-ratio",
                              `const { width, height } = await ctx.device.size();\nawait ctx.device.swipe(Math.round(width * ${(coordPick.x1 / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y1 / Math.max(1, data.height)).toFixed(3)}), Math.round(width * ${(coordPick.x2 / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y2 / Math.max(1, data.height)).toFixed(3)}), 0.4);`,
                              t("devices.tools.copiedRatioSwipe"),
                            )
                          }
                        >
                          {copiedKey === "coord-swipe-ratio" ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}{" "}
                          {t("devices.tools.copyRatioSwipeBtn")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <>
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
                      placeholder={t("devices.tools.filterPlaceholder")}
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                    />
                  </div>

                  {pickedTarget && data ? (
                    pickedTarget.kind === "node" ? (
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
                          <strong>
                            {t("devices.tools.selectedNode", { index: pickedTarget.index })}
                          </strong>
                          <Badge tone={pickedTarget.node.source === "ocr" ? "amber" : "info"}>
                            {pickedTarget.node.source}
                            {pickedTarget.node.score !== undefined
                              ? ` · ${pickedTarget.node.score.toFixed(2)}`
                              : ""}
                          </Badge>
                        </div>
                        <div>
                          <span className="muted">{t("devices.tools.textLabel")}</span>
                          <span className="mono">
                            {pickedTarget.node.text || t("devices.tools.emptyText")}
                          </span>
                        </div>
                        <div className="mono" style={{ fontSize: 11.5 }}>
                          center: ({pickedTarget.node.center.x}, {pickedTarget.node.center.y}) ·
                          bounds: [{pickedTarget.node.bounds.join(", ")}]
                        </div>
                        {pickedTarget.node.resourceId && (
                          <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-all" }}>
                            resourceId: {pickedTarget.node.resourceId}
                          </div>
                        )}
                        {pickedTarget.node.contentDesc && (
                          <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-all" }}>
                            contentDesc: {pickedTarget.node.contentDesc}
                          </div>
                        )}
                        <div className="pl-row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              copyText(
                                "click",
                                buildMatcherSnippet(
                                  pickedTarget.node,
                                  data.width,
                                  data.height,
                                  "click",
                                ),
                              )
                            }
                          >
                            {copiedKey === "click" ? <Check size={12} /> : <Copy size={12} />}{" "}
                            {t("devices.tools.copyClick")}
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              copyText(
                                "find",
                                buildMatcherSnippet(
                                  pickedTarget.node,
                                  data.width,
                                  data.height,
                                  "find",
                                ),
                              )
                            }
                          >
                            {copiedKey === "find" ? <Check size={12} /> : <Copy size={12} />}{" "}
                            {t("devices.tools.copyFind")}
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              copyText(
                                "xy",
                                `await ctx.device.click(${pickedTarget.node.center.x}, ${pickedTarget.node.center.y});`,
                              )
                            }
                          >
                            {copiedKey === "xy" ? <Check size={12} /> : <Copy size={12} />}{" "}
                            {t("devices.tools.copyXY")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          background: "var(--bg-elevated, #f8fafc)",
                          border: "1px solid rgba(168, 85, 247, 0.4)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          fontSize: 12.5,
                        }}
                      >
                        <div className="pl-between">
                          <strong>
                            {t("devices.tools.selectedVision", { index: pickedTarget.index })}
                          </strong>
                          <Badge tone="info">ONNX · {pickedTarget.icon.score.toFixed(2)}</Badge>
                        </div>
                        <div>
                          <span className="muted">{t("devices.tools.categoryLabel")}</span>
                          <span className="mono">{pickedTarget.icon.label}</span>
                        </div>
                        <div className="mono" style={{ fontSize: 11.5 }}>
                          center: ({pickedTarget.icon.center.x}, {pickedTarget.icon.center.y}) ·
                          bounds: [{pickedTarget.icon.bounds.join(", ")}]
                        </div>
                        <div className="pl-row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              copyText(
                                "vision-find",
                                buildVisionSnippet(pickedTarget.icon, data.width, data.height),
                                t("devices.tools.copiedFindIcon"),
                              )
                            }
                          >
                            {copiedKey === "vision-find" ? <Check size={12} /> : <Copy size={12} />}{" "}
                            {t("devices.tools.copyFindIcon")}
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              copyText(
                                "vision-xy",
                                `await ctx.device.click(${pickedTarget.icon.center.x}, ${pickedTarget.icon.center.y});`,
                                t("devices.tools.copiedIconXY"),
                              )
                            }
                          >
                            {copiedKey === "vision-xy" ? <Check size={12} /> : <Copy size={12} />}{" "}
                            {t("devices.tools.copyIconXY")}
                          </Button>
                        </div>
                      </div>
                    )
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
                      {t("devices.tools.pickHint")}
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
                    {filteredVisionIcons.map(({ icon, index }) => {
                      const key = `vision-${index}`;
                      const isSelected =
                        pickedTarget?.kind === "vision" && pickedTarget.index === index;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setPickedTarget({ kind: "vision", index, icon })}
                          onMouseEnter={() => setHoveredKey(key)}
                          onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                          style={{
                            textAlign: "left",
                            padding: "6px 8px",
                            borderRadius: 7,
                            border: isSelected
                              ? "1px solid #10b981"
                              : "1px solid rgba(168, 85, 247, 0.35)",
                            background: isSelected
                              ? "rgba(16, 185, 129, 0.1)"
                              : "rgba(168, 85, 247, 0.05)",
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
                            {t("devices.tools.iconBadge")} {icon.label} ({icon.score.toFixed(2)})
                          </span>
                          <span className="muted mono" style={{ fontSize: 11, flexShrink: 0 }}>
                            ({icon.center.x},{icon.center.y})
                          </span>
                        </button>
                      );
                    })}
                    {filteredNodes.slice(0, 120).map(({ node, index }) => {
                      const key = `node-${index}`;
                      const isSelected =
                        pickedTarget?.kind === "node" && pickedTarget.index === index;
                      return (
                        <button
                          key={`${key}-${node.text}`}
                          type="button"
                          onClick={() => setPickedTarget({ kind: "node", index, node })}
                          onMouseEnter={() => setHoveredKey(key)}
                          onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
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
                            {node.text ||
                              node.contentDesc ||
                              node.resourceId ||
                              t("devices.tools.noTextNode")}
                          </span>
                          <span className="muted mono" style={{ fontSize: 11, flexShrink: 0 }}>
                            ({node.center.x},{node.center.y})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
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
                {t("devices.tools.cropGuide")}
              </div>
              {loading ? (
                <div className="muted" style={{ padding: "100px 0", fontSize: 13 }}>
                  {t("devices.tools.loadingCrop")}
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
                  {t("devices.tools.noCropFrame")}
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
                  <strong style={{ fontSize: 13 }}>{t("devices.tools.cropPreviewTitle")}</strong>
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
                      {t("devices.tools.cropEmptyHint")}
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
                  {t("devices.tools.maskToggle")}
                </label>

                {maskEnabled && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 4 }}>
                    <div className="pl-row" style={{ gap: 6 }}>
                      <Button
                        size="sm"
                        variant={maskPolarity === "bright" ? "primary" : "default"}
                        onClick={() => setMaskPolarity("bright")}
                      >
                        {t("devices.tools.maskBright")}
                      </Button>
                      <Button
                        size="sm"
                        variant={maskPolarity === "dark" ? "primary" : "default"}
                        onClick={() => setMaskPolarity("dark")}
                      >
                        {t("devices.tools.maskDark")}
                      </Button>
                    </div>
                    <label
                      style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}
                    >
                      <div className="pl-between">
                        <span className="muted">{t("devices.tools.maskThreshold")}</span>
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
                  <span className="pl-label">{t("devices.tools.templateFilenameLabel")}</span>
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
                    <Download size={13} /> {t("devices.tools.downloadPng")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!normalizedSelection}
                    onClick={() =>
                      copyText("crop", cropCodeSnippet, t("devices.tools.copiedCropCode"))
                    }
                    style={{ flex: 1 }}
                  >
                    {copiedKey === "crop" ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey === "crop"
                      ? t("devices.tools.copied")
                      : t("devices.tools.copyMatchCode")}
                  </Button>
                </div>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  {t("devices.tools.cropSnippetHeader")}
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
