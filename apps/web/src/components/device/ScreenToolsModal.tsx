import {
  Check,
  CheckCircle2,
  Copy,
  Crop,
  Crosshair,
  Download,
  Image as ImageIcon,
  MousePointerClick,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ScriptListItem, api } from "../../lib/api/client.js";
import type {
  DeviceInspectPayload,
  DeviceTemplateMatchPayload,
  InspectNodeItem,
  ScriptAssetItem,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { AssetThumbPreview } from "../ui/AssetThumbPreview.js";
import { Badge, Button, FilterChip, useDialogLayer } from "../ui/index.js";

export type ScreenToolsMode = "elements" | "coords" | "template";

export interface ScreenToolsModalProps {
  deviceId: string;
  open: boolean;
  initialMode?: ScreenToolsMode;
  defaultScriptId?: string;
  onInsertCode?: (snippet: string, label?: string) => void;
  onAssetsChanged?: (scriptId: string, assets: ScriptAssetItem[]) => void;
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

type PickedTarget = { kind: "node"; index: number; node: InspectNodeItem };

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

function buildSwipeArrow(x1: number, y1: number, x2: number, y2: number, size: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5.5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function suggestAssetFilename(raw?: string): string {
  const slug = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
  return `${slug || "template_icon"}.png`;
}

export function ScreenToolsModal({
  deviceId,
  open,
  initialMode = "elements",
  defaultScriptId,
  onInsertCode,
  onAssetsChanged,
  onClose,
  onNotify,
}: ScreenToolsModalProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLayer(open, dialogRef, onClose);

  const [mode, setMode] = useState<ScreenToolsMode>(initialMode);
  const [source, setSource] = useState<"auto" | "full" | "ocr" | "tree">("full");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DeviceInspectPayload | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);

  // Element inspector state
  const [pickedTarget, setPickedTarget] = useState<PickedTarget | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [showUiLayer, setShowUiLayer] = useState(true);
  const [showOcrLayer, setShowOcrLayer] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Coordinate / swipe picker state
  const [coordPick, setCoordPick] = useState<CoordPick | null>(null);
  const [coordDraft, setCoordDraft] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const inspectSvgRef = useRef<SVGSVGElement | null>(null);
  const coordDraggingRef = useRef(false);

  // Unified template crop & asset state
  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [assetName, setAssetName] = useState("close_ad.png");
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [maskPolarity, setMaskPolarity] = useState<"bright" | "dark">("bright");
  const [maskThreshold, setMaskThreshold] = useState(205);
  const [threshold, setThreshold] = useState(0.85);
  const [matchMode, setMatchMode] = useState<"auto" | "pixel" | "edge" | "mask">("auto");
  const [useRoi, setUseRoi] = useState(false);
  const [matchResult, setMatchResult] = useState<DeviceTemplateMatchPayload | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  // Script asset management
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState(defaultScriptId || "");
  const [assets, setAssets] = useState<ScriptAssetItem[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetNonce, setAssetNonce] = useState(0);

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
      setMatchResult(null);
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

  // Capture once when modal opens; sync initialMode without re-capturing on mode switches
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setMode(initialMode);
      void runCapture(source);
    } else if (!open) {
      wasOpenRef.current = false;
    }
  }, [open, initialMode, runCapture, source]);

  // Load scripts list when modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .listScripts()
      .then((res) => {
        if (cancelled) return;
        setScripts(res.items);
        setSelectedScriptId((prev) => defaultScriptId || prev || res.items[0]?.scriptId || "");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, defaultScriptId]);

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
    if (!open) return;
    void refreshAssets(selectedScriptId);
  }, [open, selectedScriptId, refreshAssets]);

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
    if (mode !== "template") return;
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
  }, [mode, imgEl, naturalSize, selection]);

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
    if (mode !== "template") return;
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
  }, [mode, imgEl, normalizedSelection, maskEnabled, maskPolarity, maskThreshold]);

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

  const normalizedAssetPath = useMemo(() => {
    const clean = assetName.trim().replace(/^\/+/, "");
    if (!clean) return "assets/icon.png";
    const withExt = /\.(?:png|jpe?g|webp)$/i.test(clean) ? clean : `${clean}.png`;
    return withExt.includes("/") ? withExt : `assets/${withExt}`;
  }, [assetName]);

  const paddedRegion = useMemo<[number, number, number, number] | undefined>(() => {
    if (!normalizedSelection || naturalSize.width === 0 || naturalSize.height === 0) {
      return undefined;
    }
    const pad = 0.08;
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
    ];
  }, [normalizedSelection, naturalSize]);

  const activeRegion = useRoi ? paddedRegion : undefined;

  const buildTemplateSnippet = useCallback(
    (relPath: string, opts?: { region?: [number, number, number, number] }) => {
      const lines: string[] = [`  threshold: ${threshold},`];
      if (matchMode !== "auto") {
        lines.push(`  mode: ${JSON.stringify(matchMode)},`);
      }
      if (opts?.region) {
        lines.push(`  region: [${opts.region.join(", ")}],`);
      }
      if (naturalSize.width > 0) {
        lines.push(`  templateBaseWidth: ${naturalSize.width},`);
      }
      return `const hit = await ctx.screen.findImage(${JSON.stringify(relPath)}, {\n${lines.join("\n")}\n});\nif (hit) {\n  await ctx.device.click(hit.center.x, hit.center.y);\n}`;
    },
    [matchMode, threshold, naturalSize.width],
  );

  const cropCodeSnippet = useMemo(
    () => buildTemplateSnippet(normalizedAssetPath, { region: activeRegion }),
    [buildTemplateSnippet, normalizedAssetPath, activeRegion],
  );

  const deliverCode = useCallback(
    (key: string, text: string, opts?: { label?: string; toast?: string }) => {
      void navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      if (onInsertCode) {
        onInsertCode(text, opts?.label);
      } else {
        onNotify?.(opts?.toast ?? t("devices.tools.copiedDefault"), { tone: "success" });
      }
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
    },
    [onInsertCode, onNotify, t],
  );

  const handleCutTemplateFromBounds = useCallback(
    (bounds: [number, number, number, number], rawLabel?: string) => {
      setSelection({
        x1: bounds[0],
        y1: bounds[1],
        x2: bounds[2],
        y2: bounds[3],
      });
      setAssetName(suggestAssetFilename(rawLabel));
      setMatchResult(null);
      setMode("template");
    },
    [],
  );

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
      const base = assetName.trim().split("/").pop() || "icon.png";
      a.download = base.endsWith(".png") ? base : `${base}.png`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify?.(t("devices.tools.savedCropToast"), { tone: "success", detail: a.download });
    }, "image/png");
  };

  const getCropDataUrl = (): string | null => {
    const preview = previewCanvasRef.current;
    if (!preview || !normalizedSelection) return null;
    return preview.toDataURL("image/png");
  };

  const handleTestCrop = async () => {
    const dataUrl = getCropDataUrl();
    if (!dataUrl || testing) return;
    setTesting(true);
    try {
      const res = await api.matchDeviceTemplate(deviceId, {
        imageBase64: dataUrl,
        threshold,
        mode: matchMode,
        region: activeRegion,
      });
      setMatchResult(res);
      const topScore = res.hits[0]?.score ?? 0;
      onNotify?.(
        res.hits.length > 0
          ? t("devices.template.testHit", {
              count: res.hits.length,
              score: (topScore * 100).toFixed(1),
              ms: res.elapsedMs,
            })
          : t("devices.template.testMiss", { ms: res.elapsedMs }),
        { tone: res.hits.length > 0 ? "success" : "info" },
      );
    } catch (err) {
      onNotify?.(t("devices.template.testFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAsset = async () => {
    const dataUrl = getCropDataUrl();
    if (!dataUrl || !selectedScriptId || saving) return;
    setSaving(true);
    try {
      const res = await api.uploadScriptAsset(selectedScriptId, {
        assetPath: normalizedAssetPath,
        imageBase64: dataUrl,
      });
      setAssets(res.assets);
      setAssetNonce((n) => n + 1);
      onAssetsChanged?.(selectedScriptId, res.assets);
      const snippet = buildTemplateSnippet(res.path, { region: activeRegion });
      void navigator.clipboard?.writeText(snippet);
      if (onInsertCode) {
        onInsertCode(snippet, res.path);
      } else {
        onNotify?.(t("devices.template.savedToast", { path: res.path }), {
          tone: "success",
          detail: snippet,
        });
      }
    } catch (err) {
      onNotify?.(t("devices.template.saveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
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
        mode: matchMode,
      });
      setMatchResult(res);
      const topScore = res.hits[0]?.score ?? 0;
      onNotify?.(
        res.hits.length > 0
          ? t("devices.template.assetHit", {
              path: assetPath,
              count: res.hits.length,
              score: (topScore * 100).toFixed(1),
              ms: res.elapsedMs,
            })
          : t("devices.template.assetMiss", { path: assetPath, ms: res.elapsedMs }),
        { tone: res.hits.length > 0 ? "success" : "info" },
      );
    } catch (err) {
      onNotify?.(t("devices.template.assetTestFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDeleteAsset = async (assetPath: string) => {
    if (!selectedScriptId) return;
    try {
      const res = await api.deleteScriptAsset(selectedScriptId, assetPath);
      setAssets(res.assets);
      onAssetsChanged?.(selectedScriptId, res.assets);
      onNotify?.(t("devices.template.deletedToast", { path: assetPath }), { tone: "info" });
    } catch (err) {
      onNotify?.(t("devices.template.deleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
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
    const svg = e.currentTarget;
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
      ref={dialogRef}
      open
      tabIndex={-1}
      aria-modal="true"
      className="pl-screen-tools-dialog"
      aria-label={t("devices.tools.dialogAria")}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="pl-screen-tools-card">
        {/* 顶栏：统一三模式切换（元素拾取 / 坐标滑动 / 模板切图与资产）+ 包名 + 采集控制 */}
        <div className="pl-screen-tools-header">
          <div className="pl-screen-tools-meta">
            <div className="pl-tabs" style={{ padding: 3 }}>
              <button
                type="button"
                className="pl-tab"
                data-active={mode === "elements"}
                style={{
                  minHeight: 28,
                  padding: "3px 10px",
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
                onClick={() => setMode("elements")}
              >
                <Crosshair size={13} /> {t("devices.tools.tabInspect")}
              </button>
              <button
                type="button"
                className="pl-tab"
                data-active={mode === "coords"}
                style={{
                  minHeight: 28,
                  padding: "3px 10px",
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
                onClick={() => setMode("coords")}
              >
                <MousePointerClick size={13} /> {t("devices.tools.tabCoords")}
              </button>
              <button
                type="button"
                className="pl-tab"
                data-active={mode === "template"}
                style={{
                  minHeight: 28,
                  padding: "3px 10px",
                  fontSize: 12.5,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
                onClick={() => setMode("template")}
              >
                <Crop size={13} /> {t("devices.tools.tabTemplate")}
              </button>
            </div>
            {data && (
              <Badge tone="info">
                {t("devices.tools.statsBadge", {
                  width: data.width,
                  height: data.height,
                  nodes: data.nodeCount,
                })}{" "}
                · {data.latencyMs}ms
              </Badge>
            )}
            {data?.packageName && (
              <button
                type="button"
                className="pl-chip mono pl-screen-tools-pkg"
                style={{ fontSize: 11.5, padding: "3px 8px", cursor: "pointer" }}
                title={t("devices.tools.copyStartAppTitle")}
                onClick={() =>
                  deliverCode(
                    "pkg",
                    `await ctx.device.app.start(${JSON.stringify(data.packageName)});`,
                    { label: data.packageName, toast: t("devices.tools.copiedStartApp") },
                  )
                }
              >
                {copiedKey === "pkg" ? <Check size={11} /> : <Copy size={11} />}
                <span>{data.packageName}</span>
              </button>
            )}
          </div>

          <div className="pl-screen-tools-actions">
            {mode === "elements" && (
              <select
                className="pl-select pl-screen-tools-select"
                value={source}
                onChange={(e) => {
                  const next = e.target.value as "auto" | "full" | "ocr" | "tree";
                  setSource(next);
                  void runCapture(next);
                }}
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
          </div>

          <Button
            size="sm"
            variant="ghost"
            className="pl-screen-tools-close"
            onClick={onClose}
            aria-label={t("devices.tools.closeAria")}
          >
            <X size={14} />
          </Button>
        </div>

        {error && <div style={{ color: "var(--status-danger)", fontSize: 13 }}>{error}</div>}

        {mode === "elements" || mode === "coords" ? (
          <div className="pl-screen-tools-grid">
            {/* 左侧：原分辨率截图 + 元素叠加层 / 坐标取点层 */}
            <div className="pl-screen-tools-stage">
              <div
                className="pl-between"
                style={{ width: "100%", fontSize: 12, flexWrap: "wrap", gap: 6 }}
              >
                {mode === "elements" ? (
                  <span className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <FilterChip active={showUiLayer} onClick={() => setShowUiLayer((v) => !v)}>
                      {t("devices.tools.layerUi")}
                    </FilterChip>
                    <FilterChip active={showOcrLayer} onClick={() => setShowOcrLayer((v) => !v)}>
                      {t("devices.tools.layerOcr")}
                    </FilterChip>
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
                <div className="pl-screen-tools-media-wrap">
                  <img
                    src={imgSrc}
                    alt={t("devices.tools.screenAlt")}
                    className="pl-screen-tools-media"
                  />
                  <svg
                    ref={inspectSvgRef}
                    viewBox={`0 0 ${data.width} ${data.height}`}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      cursor: mode === "coords" ? "crosshair" : "default",
                      touchAction: mode === "coords" ? "none" : undefined,
                    }}
                    onPointerDown={(e) => {
                      if (mode !== "coords") return;
                      e.preventDefault();
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                      const pt = mapSvgPointer(e);
                      coordDraggingRef.current = true;
                      setCoordDraft({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
                    }}
                    onPointerMove={(e) => {
                      if (mode !== "coords" || !coordDraggingRef.current) return;
                      const pt = mapSvgPointer(e);
                      setCoordDraft((prev) => (prev ? { ...prev, x2: pt.x, y2: pt.y } : null));
                    }}
                    onPointerUp={(e) => {
                      if (mode !== "coords" || !coordDraggingRef.current) return;
                      coordDraggingRef.current = false;
                      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                        try {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                      }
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
                    onPointerCancel={() => {
                      if (coordDraggingRef.current) {
                        coordDraggingRef.current = false;
                        setCoordDraft(null);
                      }
                    }}
                  >
                    <title>{t("devices.tools.svgTitle")}</title>
                    {mode === "elements" &&
                      filteredNodes.map(({ node, index }) => {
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
                            onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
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

                    {mode === "coords" && (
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
            <div className="pl-screen-tools-panel">
              {mode === "coords" && data ? (
                <div className="pl-studio-card">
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
                            deliverCode(
                              "coord-click",
                              `await ctx.device.click(${coordPick.x}, ${coordPick.y});`,
                              { toast: t("devices.tools.copiedClick") },
                            )
                          }
                        >
                          {copiedKey === "coord-click" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyClickBtn")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            deliverCode(
                              "coord-ratio",
                              `const { width, height } = await ctx.device.size();\nawait ctx.device.click(Math.round(width * ${(coordPick.x / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y / Math.max(1, data.height)).toFixed(3)}));`,
                              { toast: t("devices.tools.copiedRatioClick") },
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
                            deliverCode(
                              "coord-swipe",
                              `await ctx.device.swipe(${coordPick.x1}, ${coordPick.y1}, ${coordPick.x2}, ${coordPick.y2}, 0.4);`,
                              { toast: t("devices.tools.copiedSwipe") },
                            )
                          }
                        >
                          {copiedKey === "coord-swipe" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copySwipeBtn")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            deliverCode(
                              "coord-swipe-ratio",
                              `const { width, height } = await ctx.device.size();\nawait ctx.device.swipe(Math.round(width * ${(coordPick.x1 / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y1 / Math.max(1, data.height)).toFixed(3)}), Math.round(width * ${(coordPick.x2 / Math.max(1, data.width)).toFixed(3)}), Math.round(height * ${(coordPick.y2 / Math.max(1, data.height)).toFixed(3)}), 0.4);`,
                              { toast: t("devices.tools.copiedRatioSwipe") },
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
                    <div className="pl-studio-card">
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
                            deliverCode(
                              "click",
                              buildMatcherSnippet(
                                pickedTarget.node,
                                data.width,
                                data.height,
                                "click",
                              ),
                              {
                                label:
                                  pickedTarget.node.text ||
                                  pickedTarget.node.contentDesc ||
                                  pickedTarget.node.resourceId,
                              },
                            )
                          }
                        >
                          {copiedKey === "click" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyClick")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            deliverCode(
                              "find",
                              buildMatcherSnippet(
                                pickedTarget.node,
                                data.width,
                                data.height,
                                "find",
                              ),
                              {
                                label:
                                  pickedTarget.node.text ||
                                  pickedTarget.node.contentDesc ||
                                  pickedTarget.node.resourceId,
                              },
                            )
                          }
                        >
                          {copiedKey === "find" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyFind")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            deliverCode(
                              "xy",
                              `await ctx.device.click(${pickedTarget.node.center.x}, ${pickedTarget.node.center.y});`,
                            )
                          }
                        >
                          {copiedKey === "xy" ? <Check size={12} /> : <Copy size={12} />}{" "}
                          {t("devices.tools.copyXY")}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            handleCutTemplateFromBounds(
                              pickedTarget.node.bounds,
                              pickedTarget.node.text ||
                                pickedTarget.node.contentDesc ||
                                pickedTarget.node.resourceId?.split("/").pop(),
                            )
                          }
                        >
                          <Crop size={12} /> {t("devices.tools.cutTemplateFromSelection")}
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
                      {t("devices.tools.pickHint")}
                    </div>
                  )}

                  <div
                    style={{
                      flex: 1,
                      minHeight: 160,
                      maxHeight: "42vh",
                      overflow: "auto",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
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
          /* 统一模板切图与脚本资产模式（与元素拾取共享同一张原分辨率定格图） */
          <div className="pl-screen-tools-grid pl-screen-tools-grid--crop">
            <div className="pl-screen-tools-stage">
              <div
                className="pl-between"
                style={{ width: "100%", fontSize: 12, flexWrap: "wrap", gap: 6 }}
              >
                <span className="muted">{t("devices.tools.cropGuide")}</span>
                {matchResult && (
                  <div className="pl-row" style={{ gap: 6 }}>
                    <Badge tone={matchResult.hits.length > 0 ? "success" : "neutral"}>
                      {t("devices.template.matchBadge", {
                        count: matchResult.hits.length,
                        ms: matchResult.elapsedMs,
                      })}
                    </Badge>
                    <Button size="sm" variant="ghost" onClick={() => setMatchResult(null)}>
                      {t("devices.template.clearOverlay")}
                    </Button>
                  </div>
                )}
              </div>

              {loading ? (
                <div className="muted" style={{ padding: "100px 0", fontSize: 13 }}>
                  {t("devices.tools.loadingCrop")}
                </div>
              ) : imgEl ? (
                <div className="pl-screen-tools-media-wrap">
                  <canvas
                    ref={stageCanvasRef}
                    className="pl-screen-tools-media pl-screen-tools-media--crop"
                    onPointerDown={(e) => {
                      if (e.pointerType === "mouse" && e.button !== 0) return;
                      e.preventDefault();
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                      const pt = mapPointer(e);
                      dragStartRef.current = pt;
                      setDragging(true);
                      setMatchResult(null);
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
                    onPointerUp={(e) => {
                      setDragging(false);
                      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                        try {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    onPointerCancel={() => setDragging(false)}
                  />
                  {matchResult && matchResult.hits.length > 0 && (
                    <svg
                      className="pl-studio-match-overlay"
                      viewBox={`0 0 ${matchResult.width} ${matchResult.height}`}
                      aria-hidden="true"
                    >
                      {matchResult.hits.map((hit, idx) => {
                        const [l, top, r, b] = hit.bounds;
                        const w = Math.max(4, r - l);
                        const h = Math.max(4, b - top);
                        const unit = Math.max(1, matchResult.width / 360);
                        const labelText = `#${idx + 1} ${(hit.score * 100).toFixed(1)}%`;
                        const badgeH = 16 * unit;
                        const badgeW = Math.max(54 * unit, labelText.length * 7.2 * unit);
                        const badgeY =
                          top > badgeH + 4 * unit ? top - badgeH - 2 * unit : b + 2 * unit;
                        return (
                          <g key={`${l}-${top}-${r}-${b}-${hit.score.toFixed(4)}`}>
                            <rect
                              x={l}
                              y={top}
                              width={w}
                              height={h}
                              fill="rgba(16, 185, 129, 0.18)"
                              stroke="#10b981"
                              strokeWidth={2.4 * unit}
                              strokeDasharray={`${5 * unit} ${3 * unit}`}
                            />
                            <circle
                              cx={hit.center.x}
                              cy={hit.center.y}
                              r={3.5 * unit}
                              fill="#10b981"
                              stroke="#ffffff"
                              strokeWidth={1.2 * unit}
                            />
                            <rect
                              x={l}
                              y={badgeY}
                              width={badgeW}
                              height={badgeH}
                              rx={3 * unit}
                              fill="rgba(15, 23, 42, 0.88)"
                              stroke="#10b981"
                              strokeWidth={1 * unit}
                            />
                            <text
                              x={l + 5 * unit}
                              y={badgeY + badgeH * 0.72}
                              fill="#34d399"
                              fontSize={10 * unit}
                              fontWeight={700}
                              fontFamily="monospace"
                            >
                              {labelText}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              ) : (
                <div className="muted" style={{ padding: "80px 0", fontSize: 13 }}>
                  {t("devices.tools.noCropFrame")}
                </div>
              )}
            </div>

            <div className="pl-screen-tools-panel" style={{ gap: 10 }}>
              {/* 目标脚本与匹配参数 */}
              <div className="pl-studio-card">
                <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <label className="pl-row" style={{ gap: 6, fontSize: 12, flex: "1 1 200px" }}>
                    <span className="muted" style={{ flexShrink: 0 }}>
                      {t("devices.template.targetScript")}
                    </span>
                    <select
                      className="pl-select"
                      style={{ height: 28, fontSize: 12, flex: 1, minWidth: 130 }}
                      value={selectedScriptId}
                      onChange={(e) => setSelectedScriptId(e.target.value)}
                    >
                      {scripts.length === 0 ? (
                        <option value="">{t("devices.template.noScripts")}</option>
                      ) : (
                        scripts.map((s) => (
                          <option key={s.scriptId} value={s.scriptId}>
                            {s.name} ({s.scriptId})
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <select
                    className="pl-select"
                    style={{ height: 28, fontSize: 12, width: 104 }}
                    value={matchMode}
                    onChange={(e) =>
                      setMatchMode(e.target.value as "auto" | "pixel" | "edge" | "mask")
                    }
                    title={t("devices.template.modeTitle")}
                  >
                    <option value="auto">{t("devices.template.modeAuto")}</option>
                    <option value="pixel">{t("devices.template.modePixel")}</option>
                    <option value="edge">{t("devices.template.modeEdge")}</option>
                    <option value="mask">{t("devices.template.modeMask")}</option>
                  </select>
                </div>

                <label className="pl-row" style={{ gap: 8, fontSize: 12 }}>
                  <span className="muted" style={{ flexShrink: 0 }}>
                    {t("devices.template.threshold")}
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={0.98}
                    step={0.01}
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span className="mono tabular" style={{ width: 34, textAlign: "right" }}>
                    {threshold.toFixed(2)}
                  </span>
                </label>
              </div>

              {/* 裁剪预览 + 透明遮罩 + 实测与保存 */}
              <div className="pl-studio-card">
                <div className="pl-between">
                  <strong style={{ fontSize: 13 }}>{t("devices.tools.cropPreviewTitle")}</strong>
                  <div className="pl-row" style={{ gap: 6 }}>
                    {normalizedSelection && (
                      <span className="muted mono tabular" style={{ fontSize: 11.5 }}>
                        {normalizedSelection.w}×{normalizedSelection.h}px
                      </span>
                    )}
                    {normalizedSelection && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSelection(null);
                          setMatchResult(null);
                        }}
                      >
                        {t("devices.template.reselect")}
                      </Button>
                    )}
                  </div>
                </div>
                <div
                  style={{
                    minHeight: 96,
                    borderRadius: 8,
                    background: CHECKERBOARD_BG,
                    border: "1px dashed var(--border-subtle, #cbd5e1)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 10,
                  }}
                >
                  {normalizedSelection ? (
                    <canvas
                      ref={previewCanvasRef}
                      style={{
                        maxWidth: "100%",
                        maxHeight: 120,
                        imageRendering: "pixelated",
                        transform:
                          normalizedSelection.w < 56 && normalizedSelection.h < 56
                            ? "scale(1.6)"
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
                    fontSize: 12.5,
                    cursor: "pointer",
                    fontWeight: 500,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={maskEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setMaskEnabled(next);
                      if (next && matchMode === "auto") {
                        setMatchMode("mask");
                      } else if (!next && matchMode === "mask") {
                        setMatchMode("auto");
                      }
                    }}
                  />
                  <Sparkles size={13} />
                  {t("devices.tools.maskToggle")}
                </label>

                {maskEnabled && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingLeft: 4 }}>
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
                      style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}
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

                <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <input
                    className="pl-input mono"
                    style={{ flex: "1 1 150px", height: 28, fontSize: 12 }}
                    value={assetName}
                    onChange={(e) => setAssetName(e.target.value)}
                    placeholder={t("devices.template.filenamePlaceholder")}
                    aria-label={t("devices.template.filenameAria")}
                  />
                  <label className="pl-row" style={{ gap: 4, fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={useRoi}
                      onChange={(e) => setUseRoi(e.target.checked)}
                    />
                    <span>{t("devices.template.useRoi")}</span>
                  </label>
                </div>

                <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    disabled={!normalizedSelection || testing}
                    onClick={() => void handleTestCrop()}
                  >
                    <Search size={12} />{" "}
                    {testing ? t("devices.template.matching") : t("devices.template.testMatch")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!normalizedSelection || !selectedScriptId || saving}
                    onClick={() => void handleSaveAsset()}
                  >
                    <Save size={12} />{" "}
                    {saving
                      ? t("devices.template.saving")
                      : t("devices.template.saveAs", { path: normalizedAssetPath })}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!normalizedSelection}
                    title={t("devices.tools.downloadPng")}
                    onClick={handleDownloadCropPng}
                  >
                    <Download size={12} />
                  </Button>
                  <Button
                    size="sm"
                    disabled={!normalizedSelection}
                    onClick={() =>
                      deliverCode("crop", cropCodeSnippet, {
                        label: normalizedAssetPath,
                        toast: t("devices.tools.copiedCropCode"),
                      })
                    }
                  >
                    {copiedKey === "crop" ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey === "crop"
                      ? t("devices.tools.copied")
                      : t("devices.tools.copyMatchCode")}
                  </Button>
                </div>

                {normalizedSelection && (
                  <pre
                    className="pl-log-box mono"
                    style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11, maxHeight: 110 }}
                  >
                    {cropCodeSnippet}
                  </pre>
                )}
              </div>

              {/* 已有脚本图片资产列表 */}
              {selectedScriptId && (
                <div className="pl-studio-card">
                  <div className="pl-between" style={{ gap: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>
                      {t("devices.template.assetsHeader", { count: assets.length })}
                    </strong>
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
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {t("devices.template.noAssets")}
                    </div>
                  ) : (
                    <div className="pl-template-asset-grid pl-studio-asset-grid">
                      {assets.map((asset) => {
                        const isImage = /\.(?:png|jpe?g|webp)$/i.test(asset.path);
                        const imgUrl = `${api.getScriptAssetUrl(selectedScriptId, asset.path)}&v=${assetNonce}`;
                        return (
                          <div key={asset.path} className="pl-template-asset-item">
                            {isImage ? (
                              <AssetThumbPreview
                                className="pl-template-asset-thumb"
                                src={imgUrl}
                                alt={asset.path}
                                label={asset.path}
                                sizeText={formatSize(asset.sizeBytes)}
                              />
                            ) : (
                              <div
                                className="pl-template-asset-thumb"
                                style={{ cursor: "default" }}
                              >
                                <ImageIcon size={14} className="muted" />
                              </div>
                            )}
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
                                  title={t("devices.template.testAssetTitle")}
                                  aria-label={t("devices.template.testAssetAria", {
                                    path: asset.path,
                                  })}
                                  disabled={testing}
                                  onClick={() => void handleTestAsset(asset.path)}
                                >
                                  <CheckCircle2 size={13} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="pl-console-mini-icon"
                                title={t("devices.template.copyCodeTitle")}
                                aria-label={t("devices.template.copyCodeAria", {
                                  path: asset.path,
                                })}
                                onClick={() => {
                                  const code = buildTemplateSnippet(asset.path);
                                  deliverCode(`asset-${asset.path}`, code, {
                                    label: asset.path,
                                    toast: t("devices.template.copiedCodeToast", {
                                      path: asset.path,
                                    }),
                                  });
                                }}
                              >
                                {copiedKey === `asset-${asset.path}` ? (
                                  <Check size={13} />
                                ) : (
                                  <Copy size={13} />
                                )}
                              </button>
                              <button
                                type="button"
                                className="pl-console-mini-icon"
                                title={t("devices.template.deleteAssetTitle")}
                                aria-label={t("devices.template.deleteAssetAria", {
                                  path: asset.path,
                                })}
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
          </div>
        )}
      </div>
    </dialog>
  );
}
