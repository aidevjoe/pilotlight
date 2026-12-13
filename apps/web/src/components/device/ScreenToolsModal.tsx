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
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type {
  DeviceInspectPayload,
  DeviceTemplateMatchPayload,
  InspectNodeItem,
  ScriptAssetItem,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import {
  formatSelectorSnippet,
  recommendSelectors,
  type SelectorCandidate,
} from "../../lib/smart-selector.js";
import { AssetThumbPreview } from "../ui/AssetThumbPreview.js";
import { Badge, Button, FilterChip, ToggleSwitch, useDialogLayer } from "../ui/index.js";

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

interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type CropHit = CropHandle | "move" | null;

type CropDragOp =
  | { kind: "new"; startX: number; startY: number }
  | { kind: "move"; startX: number; startY: number; orig: NormalizedRect }
  | { kind: "resize"; handle: CropHandle; orig: NormalizedRect };

type PickedTarget = { kind: "node"; index: number; node: InspectNodeItem };

type CoordPick =
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; x1: number; y1: number; x2: number; y2: number };

const ZOOM_STEPS = [1, 1.5, 2, 3] as const;
const MIN_CROP_SIZE = 6;
const LOUPE_SIZE = 112;
const LOUPE_SCALE = 4;

function isDeviceCompatibleScript(script: ScriptListItem): boolean {
  const plats = script.platforms;
  if (!Array.isArray(plats) || plats.length === 0) return true;
  return plats.some((p) => p !== "headless");
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function getHandlePoints(rect: NormalizedRect): Array<{ id: CropHandle; x: number; y: number }> {
  const mx = rect.x + rect.w / 2;
  const my = rect.y + rect.h / 2;
  const x2 = rect.x + rect.w;
  const y2 = rect.y + rect.h;
  return [
    { id: "nw", x: rect.x, y: rect.y },
    { id: "n", x: mx, y: rect.y },
    { id: "ne", x: x2, y: rect.y },
    { id: "e", x: x2, y: my },
    { id: "se", x: x2, y: y2 },
    { id: "s", x: mx, y: y2 },
    { id: "sw", x: rect.x, y: y2 },
    { id: "w", x: rect.x, y: my },
  ];
}

function hitTestSelection(
  pt: { x: number; y: number },
  rect: NormalizedRect | null,
  radius: number,
): CropHit {
  if (!rect) return null;
  for (const h of getHandlePoints(rect)) {
    if (Math.abs(pt.x - h.x) <= radius && Math.abs(pt.y - h.y) <= radius) {
      return h.id;
    }
  }
  if (pt.x >= rect.x && pt.x <= rect.x + rect.w && pt.y >= rect.y && pt.y <= rect.y + rect.h) {
    return "move";
  }
  return null;
}

function cursorForCropHit(hit: CropHit): string {
  switch (hit) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "move":
      return "move";
    default:
      return "crosshair";
  }
}

function computeResizedSelection(
  orig: NormalizedRect,
  handle: CropHandle,
  pt: { x: number; y: number },
  maxW: number,
  maxH: number,
): SelectionRect {
  let x1 = orig.x;
  let y1 = orig.y;
  let x2 = orig.x + orig.w;
  let y2 = orig.y + orig.h;

  if (handle.includes("w")) {
    x1 = clamp(pt.x, 0, x2 - MIN_CROP_SIZE);
  }
  if (handle.includes("e")) {
    x2 = clamp(pt.x, x1 + MIN_CROP_SIZE, maxW);
  }
  if (handle.includes("n")) {
    y1 = clamp(pt.y, 0, y2 - MIN_CROP_SIZE);
  }
  if (handle.includes("s")) {
    y2 = clamp(pt.y, y1 + MIN_CROP_SIZE, maxH);
  }

  return { x1, y1, x2, y2 };
}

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

  // Stage zoom state
  const [zoom, setZoom] = useState<number>(1);
  const [baseMediaWidth, setBaseMediaWidth] = useState<number | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaWrapRef = useRef<HTMLDivElement | null>(null);

  // Element inspector state
  const [pickedTarget, setPickedTarget] = useState<PickedTarget | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [showUiLayer, setShowUiLayer] = useState(true);
  const [showOcrLayer, setShowOcrLayer] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const pickedCandidates = useMemo<SelectorCandidate[]>(() => {
    if (!pickedTarget || !data) return [];
    return recommendSelectors(pickedTarget.node, data.nodes, data.width, data.height);
  }, [pickedTarget, data]);

  useEffect(() => {
    setSelectedCandidateId(pickedCandidates[0]?.id ?? null);
  }, [pickedCandidates]);

  const activeCandidate = useMemo(
    () => pickedCandidates.find((c) => c.id === selectedCandidateId) ?? pickedCandidates[0] ?? null,
    [pickedCandidates, selectedCandidateId],
  );

  const matchedIndexSet = useMemo(
    () => new Set(activeCandidate?.matchIndices ?? []),
    [activeCandidate],
  );

  // Coordinate / swipe picker state
  const [coordPick, setCoordPick] = useState<CoordPick | null>(null);
  const [coordDraft, setCoordDraft] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; y: number } | null>(null);
  const inspectSvgRef = useRef<SVGSVGElement | null>(null);
  const coordDraggingRef = useRef(false);

  // Unified template crop & asset state
  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const [cropCursor, setCropCursor] = useState<string>("crosshair");
  const [loupeState, setLoupeState] = useState<{
    x: number;
    y: number;
    side: "left" | "right";
  } | null>(null);
  const dragOpRef = useRef<CropDragOp | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [assetName, setAssetName] = useState("close_ad.png");
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [maskPolarity, setMaskPolarity] = useState<"bright" | "dark">("bright");
  const [maskThreshold, setMaskThreshold] = useState(205);
  const [threshold, setThreshold] = useState(0.85);
  const [matchMode, setMatchMode] = useState<"auto" | "pixel" | "edge" | "mask">("auto");
  const [matchTarget, setMatchTarget] = useState<"snapshot" | "live">("snapshot");
  const [useRoi, setUseRoi] = useState(false);
  const [matchResult, setMatchResult] = useState<DeviceTemplateMatchPayload | null>(null);
  const [matchedImgEl, setMatchedImgEl] = useState<HTMLImageElement | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  // Script asset management (filtered to device-compatible scripts)
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState(defaultScriptId || "");
  const [assets, setAssets] = useState<ScriptAssetItem[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetNonce, setAssetNonce] = useState(0);

  const deviceScripts = useMemo(() => scripts.filter(isDeviceCompatibleScript), [scripts]);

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

  const switchMode = useCallback((nextMode: ScreenToolsMode) => {
    setMode(nextMode);
    setZoom(1);
    setBaseMediaWidth(null);
    setHoverCoord(null);
    setLoupeState(null);
  }, []);

  const stepZoom = useCallback(
    (delta: -1 | 1) => {
      if (zoom === 1 && delta > 0 && mediaWrapRef.current) {
        const w = mediaWrapRef.current.getBoundingClientRect().width;
        if (w > 0) setBaseMediaWidth(w);
      }
      const idx = ZOOM_STEPS.findIndex((z) => z >= zoom);
      const curIdx = idx === -1 ? 0 : idx;
      const nextIdx = clamp(curIdx + delta, 0, ZOOM_STEPS.length - 1);
      const nextZoom = ZOOM_STEPS[nextIdx] ?? 1;
      setZoom(nextZoom);
      if (nextZoom === 1) {
        setBaseMediaWidth(null);
      }
    },
    [zoom],
  );

  const resetZoom = useCallback(() => {
    setZoom(1);
    setBaseMediaWidth(null);
  }, []);

  const runCapture = useCallback(
    async (reqSource = source) => {
      if (!deviceId) return;
      setLoading(true);
      setError(null);
      setPickedTarget(null);
      setCoordPick(null);
      setCoordDraft(null);
      setHoverCoord(null);
      setSelection(null);
      setMatchResult(null);
      setLoupeState(null);
      setZoom(1);
      setBaseMediaWidth(null);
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
      setZoom(1);
      setBaseMediaWidth(null);
      void runCapture(source);
    } else if (!open) {
      wasOpenRef.current = false;
    }
  }, [open, initialMode, runCapture, source]);

  // Load scripts list when modal opens and select a device-compatible default
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .listScripts()
      .then((res) => {
        if (cancelled) return;
        setScripts(res.items);
        const eligible = res.items.filter(isDeviceCompatibleScript);
        setSelectedScriptId((prev) => {
          if (defaultScriptId && eligible.some((s) => s.scriptId === defaultScriptId)) {
            return defaultScriptId;
          }
          if (prev && eligible.some((s) => s.scriptId === prev)) {
            return prev;
          }
          return eligible[0]?.scriptId || "";
        });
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

  // 解码实测找图返回的实时截图帧（仅「真机实时」模式或兼容旧版返回 screenshotBase64 时启用）
  useEffect(() => {
    if (
      matchResult?.source === "snapshot" ||
      !matchResult?.screenshotBase64 ||
      !matchResult.screenshotMime
    ) {
      setMatchedImgEl(null);
      return;
    }
    let cancelled = false;
    const el = new Image();
    el.onload = () => {
      if (!cancelled) setMatchedImgEl(el);
    };
    el.onerror = () => {
      if (!cancelled) setMatchedImgEl(null);
    };
    el.src = `data:${matchResult.screenshotMime};base64,${matchResult.screenshotBase64}`;
    return () => {
      cancelled = true;
    };
  }, [matchResult]);

  const isLiveMatchFrame = Boolean(
    matchResult &&
      matchedImgEl &&
      (matchResult.source ? matchResult.source === "live" : Boolean(matchResult.screenshotBase64)),
  );

  const normalizedSelection = useMemo<NormalizedRect | null>(() => {
    if (!selection || naturalSize.width === 0 || naturalSize.height === 0) return null;
    const x = Math.max(0, Math.round(Math.min(selection.x1, selection.x2)));
    const y = Math.max(0, Math.round(Math.min(selection.y1, selection.y2)));
    const w = Math.min(naturalSize.width - x, Math.round(Math.abs(selection.x2 - selection.x1)));
    const h = Math.min(naturalSize.height - y, Math.round(Math.abs(selection.y2 - selection.y1)));
    if (w < MIN_CROP_SIZE || h < MIN_CROP_SIZE) return null;
    return { x, y, w, h };
  }, [selection, naturalSize]);

  // Draw template stage canvas:
  // - In live match mode, render matchedImgEl at full brightness without dimmed crop mask.
  // - In snapshot match mode, keep rendering imgEl at full brightness without dimmed crop mask (no frame jump).
  // - Otherwise draw the captured crop frame with dimmed exterior, double-stroke frame, 8 handles, and W×H badge.
  useEffect(() => {
    if (mode !== "template") return;
    const canvas = stageCanvasRef.current;
    const activeImg = isLiveMatchFrame && matchedImgEl ? matchedImgEl : imgEl;
    const drawW = activeImg?.naturalWidth || naturalSize.width;
    const drawH = activeImg?.naturalHeight || naturalSize.height;
    if (!canvas || !activeImg || drawW === 0 || drawH === 0) return;
    canvas.width = drawW;
    canvas.height = drawH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(activeImg, 0, 0);

    if (selection && !matchResult) {
      const sx = Math.min(selection.x1, selection.x2);
      const sy = Math.min(selection.y1, selection.y2);
      const sw = Math.abs(selection.x2 - selection.x1);
      const sh = Math.abs(selection.y2 - selection.y1);

      if (sw >= 2 && sh >= 2) {
        const displayW = canvas.getBoundingClientRect().width || Math.min(480, canvas.width) * zoom;
        const pxScale = Math.max(1, canvas.width / Math.max(1, displayW));

        ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
        ctx.fillRect(0, 0, canvas.width, sy);
        ctx.fillRect(0, sy + sh, canvas.width, canvas.height - (sy + sh));
        ctx.fillRect(0, sy, sx, sh);
        ctx.fillRect(sx + sw, sy, canvas.width - (sx + sw), sh);

        // Outer white + inner amber double stroke for clear contrast on any UI
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.lineWidth = Math.max(2, 2.8 * pxScale);
        ctx.strokeRect(sx, sy, sw, sh);

        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = Math.max(1.5, 1.8 * pxScale);
        ctx.strokeRect(sx, sy, sw, sh);

        // 8 resize handles
        const handleSize = Math.max(6, 7.5 * pxScale);
        const half = handleSize / 2;
        const rectObj: NormalizedRect = { x: sx, y: sy, w: sw, h: sh };
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = Math.max(1.2, 1.5 * pxScale);
        for (const h of getHandlePoints(rectObj)) {
          ctx.fillRect(h.x - half, h.y - half, handleSize, handleSize);
          ctx.strokeRect(h.x - half, h.y - half, handleSize, handleSize);
        }

        // Live on-canvas W×H px badge
        const badgeText = `${Math.round(sw)}×${Math.round(sh)} px`;
        const fontSize = Math.round(Math.max(11, 11.5 * pxScale));
        ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const padX = Math.round(6 * pxScale);
        const badgeH = Math.round(20 * pxScale);
        const badgeW = Math.ceil(ctx.measureText(badgeText).width + padX * 2);
        const badgeX = clamp(
          sx,
          4 * pxScale,
          Math.max(4 * pxScale, canvas.width - badgeW - 4 * pxScale),
        );
        const badgeY =
          sy >= badgeH + 8 * pxScale
            ? sy - badgeH - 6 * pxScale
            : Math.min(canvas.height - badgeH - 4 * pxScale, sy + sh + 6 * pxScale);

        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
        ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
        ctx.lineWidth = Math.max(1, pxScale);
        ctx.strokeRect(badgeX, badgeY, badgeW, badgeH);
        ctx.fillStyle = "#fcd34d";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, badgeX + padX, badgeY + badgeH / 2);
      }
    }
  }, [mode, imgEl, matchedImgEl, matchResult, isLiveMatchFrame, naturalSize, selection, zoom]);

  // Render real-time 4× pixel magnifier loupe while dragging/resizing/moving
  useEffect(() => {
    if (mode !== "template" || !dragging || !loupeState || !imgEl) return;
    const loupeCanvas = loupeCanvasRef.current;
    if (!loupeCanvas) return;
    loupeCanvas.width = LOUPE_SIZE;
    loupeCanvas.height = LOUPE_SIZE;
    const ctx = loupeCanvas.getContext("2d");
    if (!ctx) return;

    const sampleSize = LOUPE_SIZE / LOUPE_SCALE;
    const sx = loupeState.x - sampleSize / 2;
    const sy = loupeState.y - sampleSize / 2;
    ctx.fillStyle = "#090b10";
    ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(imgEl, sx, sy, sampleSize, sampleSize, 0, 0, LOUPE_SIZE, LOUPE_SIZE);
  }, [mode, dragging, loupeState, imgEl]);

  // Keyboard arrow nudging (1px / Shift+10px) for template selection
  useEffect(() => {
    if (!open || mode !== "template" || !normalizedSelection || naturalSize.width === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;
      else return;

      e.preventDefault();
      const nx = clamp(normalizedSelection.x + dx, 0, naturalSize.width - normalizedSelection.w);
      const ny = clamp(normalizedSelection.y + dy, 0, naturalSize.height - normalizedSelection.h);
      setMatchResult(null);
      setSelection({
        x1: nx,
        y1: ny,
        x2: nx + normalizedSelection.w,
        y2: ny + normalizedSelection.h,
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, mode, normalizedSelection, naturalSize]);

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

  const displayFilename = useMemo(
    () => assetName.replace(/^\/+/, "").replace(/^assets\//, ""),
    [assetName],
  );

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
      switchMode("template");
    },
    [switchMode],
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
      const useSnapshot = matchTarget === "snapshot" && Boolean(data?.screenshotBase64);
      const res = await api.matchDeviceTemplate(deviceId, {
        imageBase64: dataUrl,
        threshold,
        mode: matchMode,
        region: activeRegion,
        ...(useSnapshot && data?.screenshotBase64
          ? {
              screenshotBase64: data.screenshotBase64,
              logicalSize: { width: data.width, height: data.height },
            }
          : {}),
      });
      setMatchResult(res);
      const topScore = res.hits[0]?.score ?? 0;
      const isSelfMatchHint =
        (res.source === "snapshot" || useSnapshot) &&
        !maskEnabled &&
        res.hits.length === 1 &&
        topScore >= 0.995;
      onNotify?.(
        res.hits.length > 0
          ? t("devices.template.testHit", {
              count: res.hits.length,
              score: (topScore * 100).toFixed(1),
              ms: res.elapsedMs,
            })
          : t("devices.template.testMiss", { ms: res.elapsedMs }),
        {
          tone: res.hits.length > 0 ? "success" : "info",
          ...(isSelfMatchHint ? { detail: t("devices.template.selfMatchHint") } : {}),
        },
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
      const useSnapshot = matchTarget === "snapshot" && Boolean(data?.screenshotBase64);
      const res = await api.matchDeviceTemplate(deviceId, {
        scriptId: selectedScriptId,
        assetPath,
        threshold,
        mode: matchMode,
        ...(useSnapshot && data?.screenshotBase64
          ? {
              screenshotBase64: data.screenshotBase64,
              logicalSize: { width: data.width, height: data.height },
            }
          : {}),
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
    if (!canvas) return { x: 0, y: 0, hitRadius: 12 };
    const rect = canvas.getBoundingClientRect();
    const rx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const ry = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const hitRadius = Math.max(10, (canvas.width / Math.max(1, rect.width)) * 10);
    return { x: rx * canvas.width, y: ry * canvas.height, hitRadius };
  };

  const computeLoupeSide = (clientX: number, clientY: number): "left" | "right" => {
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (!stageRect) return "right";
    const inRightHalf = clientX > stageRect.left + stageRect.width * 0.55;
    const inBottomHalf = clientY > stageRect.top + stageRect.height * 0.55;
    return inRightHalf && inBottomHalf ? "left" : "right";
  };

  const mapSvgPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = e.currentTarget;
    if (!svg || !data) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const rx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const ry = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    return { x: Math.round(rx * data.width), y: Math.round(ry * data.height) };
  };

  const zoomedMediaStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (zoom <= 1) return undefined;
    const fallbackBase =
      naturalSize.width > 0 && naturalSize.height > 0
        ? Math.min(480, Math.round((naturalSize.width / naturalSize.height) * 620))
        : 360;
    const width = Math.round((baseMediaWidth ?? fallbackBase) * zoom);
    return {
      width: `${width}px`,
      height: "auto",
      maxWidth: "none",
      maxHeight: "none",
    };
  }, [zoom, baseMediaWidth, naturalSize]);

  const svgUnit = Math.max(1, (data?.width || 1080) / 360);

  if (!open) return null;

  const zoomControls = (
    <div className="pl-screen-tools-zoom">
      <button
        type="button"
        className="pl-screen-tools-zoom-btn"
        disabled={zoom <= ZOOM_STEPS[0] || !imgSrc}
        title={t("devices.tools.zoomOut")}
        aria-label={t("devices.tools.zoomOut")}
        onClick={() => stepZoom(-1)}
      >
        <ZoomOut size={13} />
      </button>
      <button
        type="button"
        className="pl-screen-tools-zoom-btn mono tabular"
        disabled={!imgSrc}
        title={t("devices.tools.zoomFit")}
        onClick={resetZoom}
      >
        {zoom === 1 ? t("devices.tools.zoomFit") : `${Math.round(zoom * 100)}%`}
      </button>
      <button
        type="button"
        className="pl-screen-tools-zoom-btn"
        disabled={zoom >= (ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? 3) || !imgSrc}
        title={t("devices.tools.zoomIn")}
        aria-label={t("devices.tools.zoomIn")}
        onClick={() => stepZoom(1)}
      >
        <ZoomIn size={13} />
      </button>
    </div>
  );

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
        {/* 顶栏：三模式切换 + 按模式自适应信息徽章 + 前台包名胶囊 + 采集控制 */}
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
                onClick={() => switchMode("elements")}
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
                onClick={() => switchMode("coords")}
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
                onClick={() => switchMode("template")}
              >
                <Crop size={13} /> {t("devices.tools.tabTemplate")}
              </button>
            </div>
            {data && (
              <Badge tone="info">
                {mode === "elements"
                  ? `${t("devices.tools.statsBadge", {
                      width: data.width,
                      height: data.height,
                      nodes: data.nodeCount,
                    })} · ${data.latencyMs}ms`
                  : `${data.width}×${data.height}`}
              </Badge>
            )}
            {data?.packageName && (
              <button
                type="button"
                className="pl-screen-tools-pkg mono"
                data-copied={copiedKey === "pkg" || undefined}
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
            iconOnly
            className="pl-screen-tools-close"
            onClick={onClose}
            aria-label={t("devices.tools.closeAria")}
          >
            <X size={15} />
          </Button>
        </div>

        {error && <div className="pl-screen-tools-error">{error}</div>}

        {mode === "elements" || mode === "coords" ? (
          <div className="pl-screen-tools-grid">
            {/* 左侧暗色工作室画布：原分辨率截图 + 元素叠加层 / 坐标取点层 */}
            <div ref={stageRef} className="pl-screen-tools-stage">
              <div className="pl-screen-tools-stage-bar">
                {mode === "elements" ? (
                  <span className="pl-row" style={{ gap: 6 }}>
                    <FilterChip active={showUiLayer} onClick={() => setShowUiLayer((v) => !v)}>
                      {t("devices.tools.layerUi")}
                    </FilterChip>
                    <FilterChip active={showOcrLayer} onClick={() => setShowOcrLayer((v) => !v)}>
                      {t("devices.tools.layerOcr")}
                    </FilterChip>
                  </span>
                ) : hoverCoord && data ? (
                  <span className="mono tabular" style={{ color: "#fcd34d", fontSize: 11.5 }}>
                    {t("devices.tools.coordsHover", {
                      x: hoverCoord.x,
                      y: hoverCoord.y,
                      nx: (hoverCoord.x / Math.max(1, data.width)).toFixed(3),
                      ny: (hoverCoord.y / Math.max(1, data.height)).toFixed(3),
                    })}
                  </span>
                ) : (
                  <span className="muted">{t("devices.tools.coordsHint")}</span>
                )}
                {zoomControls}
              </div>

              <div className="pl-screen-tools-stage-viewport">
                {loading ? (
                  <div className="pl-screen-tools-stage-empty">
                    {t("devices.tools.loadingInspect")}
                  </div>
                ) : imgSrc && data ? (
                  <div ref={mediaWrapRef} className="pl-screen-tools-media-wrap">
                    <img
                      src={imgSrc}
                      alt={t("devices.tools.screenAlt")}
                      className="pl-screen-tools-media"
                      style={zoomedMediaStyle}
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
                        setHoverCoord(pt);
                        setCoordDraft({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
                      }}
                      onPointerMove={(e) => {
                        if (mode !== "coords") return;
                        const pt = mapSvgPointer(e);
                        setHoverCoord(pt);
                        if (!coordDraggingRef.current) return;
                        setCoordDraft((prev) => (prev ? { ...prev, x2: pt.x, y2: pt.y } : null));
                      }}
                      onPointerLeave={() => {
                        if (mode === "coords" && !coordDraggingRef.current) {
                          setHoverCoord(null);
                        }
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
                        activeCandidate?.matcher.region &&
                        data &&
                        (() => {
                          const [rx1, ry1, rx2, ry2] = activeCandidate.matcher.region;
                          return (
                            <rect
                              x={rx1 * data.width}
                              y={ry1 * data.height}
                              width={Math.max(2, (rx2 - rx1) * data.width)}
                              height={Math.max(2, (ry2 - ry1) * data.height)}
                              fill="rgba(16, 185, 129, 0.06)"
                              stroke="#10b981"
                              strokeWidth={2.5}
                              strokeDasharray="10 6"
                              pointerEvents="none"
                            />
                          );
                        })()}
                      {mode === "elements" &&
                        filteredNodes.map(({ node, index }) => {
                          const [l, top, r, b] = node.bounds;
                          const w = Math.max(2, r - l);
                          const h = Math.max(2, b - top);
                          const key = `node-${index}`;
                          const isSelected =
                            pickedTarget?.kind === "node" && pickedTarget.index === index;
                          const isSelectorHit = !isSelected && matchedIndexSet.has(index);
                          const isHovered = hoveredKey === key;
                          const stroke = isSelected
                            ? "#10b981"
                            : isSelectorHit
                              ? "#f59e0b"
                              : node.source === "ocr"
                                ? "#f59e0b"
                                : "#3b82f6";
                          return (
                            // biome-ignore lint/a11y/useSemanticElements: SVG rect cannot be replaced by HTML <button>
                            <rect
                              key={`${key}-${l}-${top}`}
                              x={l}
                              y={top}
                              width={w}
                              height={h}
                              fill={
                                isSelected
                                  ? "rgba(16, 185, 129, 0.24)"
                                  : isSelectorHit
                                    ? "rgba(245, 158, 11, 0.22)"
                                    : isHovered
                                      ? "rgba(59, 130, 246, 0.18)"
                                      : "transparent"
                              }
                              stroke={stroke}
                              strokeWidth={isSelected ? 5 : isSelectorHit ? 4 : isHovered ? 3.5 : 2}
                              strokeDasharray={isSelectorHit ? "8 5" : undefined}
                              style={{ cursor: "pointer" }}
                              role="button"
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
                  <div className="pl-screen-tools-stage-empty">{t("devices.tools.noFrame")}</div>
                )}
              </div>
            </div>

            {/* 右侧面板：节点详情列表 或 坐标滑动代码生成器 */}
            <div className="pl-screen-tools-panel">
              <div
                className={
                  mode === "elements"
                    ? "pl-screen-tools-panel-body pl-screen-tools-panel-body--elements"
                    : "pl-screen-tools-panel-body"
                }
              >
                {mode === "coords" && data ? (
                  <div className="pl-studio-card">
                    <div className="pl-between">
                      <strong>{t("devices.tools.coordsPanelTitle")}</strong>
                      <Badge tone="info">
                        {data.width}×{data.height}
                      </Badge>
                    </div>
                    {!coordPick ? (
                      <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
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
                        <div className="pl-row" style={{ gap: 6 }}>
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
                        <div className="pl-row" style={{ gap: 6 }}>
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
                    <div style={{ position: "relative", flexShrink: 0 }}>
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
                      <div className="pl-studio-card" style={{ flexShrink: 0 }}>
                        <div className="pl-between">
                          <strong style={{ fontSize: 13 }}>
                            {t("devices.tools.selectedNode", { index: pickedTarget.index })}
                          </strong>
                          <Badge tone={pickedTarget.node.source === "ocr" ? "amber" : "info"}>
                            {pickedTarget.node.source}
                            {pickedTarget.node.score !== undefined
                              ? ` · ${pickedTarget.node.score.toFixed(2)}`
                              : ""}
                          </Badge>
                        </div>
                        <div style={{ fontSize: 12.5 }}>
                          <span className="muted">{t("devices.tools.textLabel")}</span>
                          <span className="mono">
                            {pickedTarget.node.text || t("devices.tools.emptyText")}
                          </span>
                        </div>
                        <div className="mono muted" style={{ fontSize: 11.5 }}>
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
                        {pickedCandidates.length > 0 && (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                              paddingTop: 4,
                              borderTop: "1px dashed var(--border-subtle)",
                            }}
                          >
                            <div className="pl-between" style={{ gap: 6 }}>
                              <span
                                className="pl-row muted"
                                style={{ gap: 4, fontSize: 11.5, fontWeight: 600 }}
                              >
                                <Sparkles size={11} /> {t("devices.tools.selectorStrategies")}
                              </span>
                              {activeCandidate && (
                                <Badge tone={activeCandidate.unique ? "success" : "warn"}>
                                  {activeCandidate.unique
                                    ? t("devices.tools.selectorUniqueHit")
                                    : t("devices.tools.selectorMultiHit", {
                                        count: activeCandidate.matchIndices.length,
                                      })}
                                </Badge>
                              )}
                            </div>
                            <div className="pl-row" style={{ gap: 4, flexWrap: "wrap" }}>
                              {pickedCandidates.map((cand) => {
                                const kindLabel =
                                  cand.kind === "resourceId"
                                    ? "resourceId"
                                    : cand.kind === "contentDesc"
                                      ? "contentDesc"
                                      : cand.kind === "ocr"
                                        ? "OCR"
                                        : "text";
                                return (
                                  <FilterChip
                                    key={cand.id}
                                    active={activeCandidate?.id === cand.id}
                                    onClick={() => setSelectedCandidateId(cand.id)}
                                  >
                                    <span>
                                      {kindLabel}
                                      {cand.withRegion
                                        ? ` + ${t("devices.tools.selectorRegionTag")}`
                                        : ""}
                                    </span>
                                    <span style={{ opacity: 0.75, marginLeft: 4 }}>
                                      {cand.unique ? "✓" : `×${cand.matchIndices.length}`}
                                    </span>
                                  </FilterChip>
                                );
                              })}
                            </div>
                            {activeCandidate && (
                              <code
                                className="mono"
                                style={{
                                  fontSize: 11,
                                  padding: "4px 6px",
                                  borderRadius: 6,
                                  background: "var(--bg-sunken)",
                                  border: "1px solid var(--border-subtle)",
                                  overflowX: "auto",
                                  whiteSpace: "nowrap",
                                  display: "block",
                                }}
                              >
                                {formatSelectorSnippet(activeCandidate.matcher, "click")}
                              </code>
                            )}
                          </div>
                        )}
                        <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              deliverCode(
                                "click",
                                activeCandidate
                                  ? formatSelectorSnippet(activeCandidate.matcher, "click")
                                  : buildMatcherSnippet(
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
                                "waitAndClick",
                                activeCandidate
                                  ? formatSelectorSnippet(activeCandidate.matcher, "waitAndClick")
                                  : buildMatcherSnippet(
                                      pickedTarget.node,
                                      data.width,
                                      data.height,
                                      "click",
                                    ).replace("ctx.screen.click(", "ctx.screen.waitAndClick("),
                                {
                                  label:
                                    pickedTarget.node.text ||
                                    pickedTarget.node.contentDesc ||
                                    pickedTarget.node.resourceId,
                                },
                              )
                            }
                          >
                            {copiedKey === "waitAndClick" ? (
                              <Check size={12} />
                            ) : (
                              <Copy size={12} />
                            )}{" "}
                            {t("devices.tools.copyWaitAndClick")}
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              deliverCode(
                                "find",
                                activeCandidate
                                  ? formatSelectorSnippet(activeCandidate.matcher, "find")
                                  : buildMatcherSnippet(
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
                        className="pl-studio-card muted"
                        style={{ fontSize: 12.5, flexShrink: 0 }}
                      >
                        {t("devices.tools.pickHint")}
                      </div>
                    )}

                    <div className="pl-inspect-node-list">
                      {filteredNodes.slice(0, 120).map(({ node, index }) => {
                        const key = `node-${index}`;
                        const isSelected =
                          pickedTarget?.kind === "node" && pickedTarget.index === index;
                        return (
                          <button
                            key={`${key}-${node.text}`}
                            type="button"
                            className="pl-inspect-node-row"
                            data-selected={isSelected || undefined}
                            onClick={() => setPickedTarget({ kind: "node", index, node })}
                            onMouseEnter={() => setHoveredKey(key)}
                            onMouseLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                          >
                            <span className="truncate">
                              {node.text ||
                                node.contentDesc ||
                                node.resourceId ||
                                t("devices.tools.noTextNode")}
                            </span>
                            <span
                              className="muted mono tabular"
                              style={{ fontSize: 11, flexShrink: 0 }}
                            >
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
          </div>
        ) : (
          /* 模板切图与脚本资产模式（暗色工作室画布 + 缩放/拖拽/8手柄/放大镜 + 结构化右侧栏 + 吸底操作栏） */
          <div className="pl-screen-tools-grid pl-screen-tools-grid--crop">
            <div ref={stageRef} className="pl-screen-tools-stage">
              <div className="pl-screen-tools-stage-bar">
                <span className="muted">{t("devices.tools.cropGuidePro")}</span>
                <div className="pl-row" style={{ gap: 6 }}>
                  {matchResult && (
                    <>
                      <Badge tone={matchResult.hits.length > 0 ? "success" : "neutral"}>
                        {isLiveMatchFrame || matchResult.source === "live"
                          ? t("devices.template.matchBadgeLive", {
                              count: matchResult.hits.length,
                              ms: matchResult.elapsedMs,
                            })
                          : t("devices.template.matchBadgeSnapshot", {
                              count: matchResult.hits.length,
                              ms: matchResult.elapsedMs,
                            })}
                      </Badge>
                      <Button size="sm" variant="ghost" onClick={() => setMatchResult(null)}>
                        {isLiveMatchFrame
                          ? t("devices.template.backToCropFrame")
                          : t("devices.template.clearOverlay")}
                      </Button>
                    </>
                  )}
                  {zoomControls}
                </div>
              </div>

              <div className="pl-screen-tools-stage-viewport">
                {loading ? (
                  <div className="pl-screen-tools-stage-empty">
                    {t("devices.tools.loadingCrop")}
                  </div>
                ) : imgEl ? (
                  <div ref={mediaWrapRef} className="pl-screen-tools-media-wrap">
                    <canvas
                      ref={stageCanvasRef}
                      className="pl-screen-tools-media pl-screen-tools-media--crop"
                      data-live-match-frame={isLiveMatchFrame ? "true" : undefined}
                      style={{ ...zoomedMediaStyle, cursor: cropCursor }}
                      onPointerDown={(e) => {
                        if (e.pointerType === "mouse" && e.button !== 0) return;
                        e.preventDefault();
                        try {
                          e.currentTarget.setPointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                        const pt = mapPointer(e);
                        const hit = hitTestSelection(pt, normalizedSelection, pt.hitRadius);
                        setMatchResult(null);
                        setDragging(true);
                        if (hit === "move" && normalizedSelection) {
                          dragOpRef.current = {
                            kind: "move",
                            startX: pt.x,
                            startY: pt.y,
                            orig: normalizedSelection,
                          };
                          setCropCursor("grabbing");
                        } else if (hit && hit !== "move" && normalizedSelection) {
                          dragOpRef.current = {
                            kind: "resize",
                            handle: hit,
                            orig: normalizedSelection,
                          };
                          setCropCursor(cursorForCropHit(hit));
                        } else {
                          dragOpRef.current = { kind: "new", startX: pt.x, startY: pt.y };
                          setCropCursor("crosshair");
                          setSelection({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
                        }
                        setLoupeState({
                          x: Math.round(pt.x),
                          y: Math.round(pt.y),
                          side: computeLoupeSide(e.clientX, e.clientY),
                        });
                      }}
                      onPointerMove={(e) => {
                        const pt = mapPointer(e);
                        const op = dragOpRef.current;
                        if (!dragging || !op) {
                          const hit = hitTestSelection(pt, normalizedSelection, pt.hitRadius);
                          setCropCursor(cursorForCropHit(hit));
                          return;
                        }
                        setLoupeState({
                          x: Math.round(pt.x),
                          y: Math.round(pt.y),
                          side: computeLoupeSide(e.clientX, e.clientY),
                        });
                        if (op.kind === "new") {
                          setSelection({
                            x1: op.startX,
                            y1: op.startY,
                            x2: pt.x,
                            y2: pt.y,
                          });
                        } else if (op.kind === "move") {
                          const dx = pt.x - op.startX;
                          const dy = pt.y - op.startY;
                          const nx = clamp(op.orig.x + dx, 0, naturalSize.width - op.orig.w);
                          const ny = clamp(op.orig.y + dy, 0, naturalSize.height - op.orig.h);
                          setSelection({
                            x1: nx,
                            y1: ny,
                            x2: nx + op.orig.w,
                            y2: ny + op.orig.h,
                          });
                        } else {
                          setSelection(
                            computeResizedSelection(
                              op.orig,
                              op.handle,
                              pt,
                              naturalSize.width,
                              naturalSize.height,
                            ),
                          );
                        }
                      }}
                      onPointerUp={(e) => {
                        setDragging(false);
                        dragOpRef.current = null;
                        setLoupeState(null);
                        const pt = mapPointer(e);
                        setCropCursor(
                          cursorForCropHit(hitTestSelection(pt, normalizedSelection, pt.hitRadius)),
                        );
                        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                          try {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                          } catch {
                            // ignore
                          }
                        }
                      }}
                      onPointerCancel={() => {
                        setDragging(false);
                        dragOpRef.current = null;
                        setLoupeState(null);
                        setCropCursor("crosshair");
                      }}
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
                  <div className="pl-screen-tools-stage-empty">
                    {t("devices.tools.noCropFrame")}
                  </div>
                )}
              </div>

              {/* 实时 4× 像素放大镜 */}
              {dragging && loupeState && imgEl && (
                <div className="pl-screen-tools-loupe" data-side={loupeState.side}>
                  <div className="pl-screen-tools-loupe-view">
                    <canvas ref={loupeCanvasRef} className="pl-screen-tools-loupe-canvas" />
                    <div className="pl-screen-tools-loupe-crosshair" aria-hidden="true" />
                  </div>
                  <div className="pl-screen-tools-loupe-coords mono tabular">
                    ({loupeState.x}, {loupeState.y})
                  </div>
                </div>
              )}
            </div>

            <div className="pl-screen-tools-panel">
              <div className="pl-screen-tools-panel-body">
                {/* 区块 1：裁剪结果预览 + 前景透明 Mask */}
                <div className="pl-studio-card">
                  <div className="pl-between">
                    <strong style={{ fontSize: 13 }}>{t("devices.tools.cropPreviewTitle")}</strong>
                    <div className="pl-row" style={{ gap: 6 }}>
                      {normalizedSelection && (
                        <Badge tone="amber">
                          <span className="mono tabular">
                            {normalizedSelection.w}×{normalizedSelection.h}px
                          </span>
                        </Badge>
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
                  <div className="pl-studio-preview-box">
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

                  <div className="pl-studio-toggle-row">
                    <div className="pl-studio-toggle-info">
                      <span className="pl-studio-toggle-title">
                        <Sparkles size={13} style={{ color: "var(--accent-primary)" }} />
                        {t("devices.tools.maskTitle")}
                      </span>
                      <span className="pl-studio-toggle-sub">
                        {t("devices.tools.maskSubtitle")}
                      </span>
                    </div>
                    <ToggleSwitch
                      checked={maskEnabled}
                      ariaLabel={t("devices.tools.maskTitle")}
                      onChange={(next) => {
                        setMaskEnabled(next);
                        if (next && matchMode === "auto") {
                          setMatchMode("mask");
                        } else if (!next && matchMode === "mask") {
                          setMatchMode("auto");
                        }
                      }}
                    />
                  </div>

                  {maskEnabled && (
                    <div className="pl-studio-subpanel">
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
                      <label className="pl-field" style={{ gap: 4 }}>
                        <div className="pl-between">
                          <span className="pl-label">{t("devices.tools.maskThreshold")}</span>
                          <span className="mono tabular" style={{ fontSize: 12, fontWeight: 600 }}>
                            {maskThreshold}
                          </span>
                        </div>
                        <input
                          type="range"
                          className="pl-range"
                          min={100}
                          max={248}
                          value={maskThreshold}
                          onChange={(e) => setMaskThreshold(Number(e.target.value))}
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* 区块 2：保存与匹配配置 */}
                <div className="pl-studio-card">
                  <strong style={{ fontSize: 13 }}>{t("devices.tools.sectionMatching")}</strong>

                  <label className="pl-field">
                    <span className="pl-label">{t("devices.template.targetScript")}</span>
                    <select
                      className="pl-select"
                      value={selectedScriptId}
                      disabled={deviceScripts.length === 0}
                      onChange={(e) => setSelectedScriptId(e.target.value)}
                    >
                      {deviceScripts.length === 0 ? (
                        <option value="">{t("devices.tools.noDeviceScripts")}</option>
                      ) : (
                        deviceScripts.map((s) => (
                          <option key={s.scriptId} value={s.scriptId}>
                            {s.name} ({s.scriptId})
                          </option>
                        ))
                      )}
                    </select>
                    {deviceScripts.length === 0 && (
                      <span className="pl-help-text">{t("devices.tools.noDeviceScriptsHint")}</span>
                    )}
                  </label>

                  <label className="pl-field">
                    <span className="pl-label">{t("devices.tools.assetPathLabel")}</span>
                    <div className="pl-input-prefix-group">
                      <span className="pl-input-prefix">assets/</span>
                      <input
                        className="pl-input mono"
                        value={displayFilename}
                        onChange={(e) => setAssetName(e.target.value)}
                        placeholder={t("devices.template.filenamePlaceholder")}
                        aria-label={t("devices.template.filenameAria")}
                      />
                    </div>
                  </label>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(0, 1fr) auto",
                      gap: 10,
                      alignItems: "end",
                    }}
                  >
                    <label className="pl-field">
                      <span className="pl-label">{t("devices.template.modeTitle")}</span>
                      <select
                        className="pl-select"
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
                    </label>

                    <div
                      className="pl-row"
                      style={{
                        gap: 7,
                        height: 30,
                        padding: "0 2px",
                        flexWrap: "nowrap",
                      }}
                    >
                      <span className="pl-label" style={{ whiteSpace: "nowrap" }}>
                        {t("devices.template.useRoi")}
                      </span>
                      <ToggleSwitch
                        checked={useRoi}
                        ariaLabel={t("devices.template.useRoi")}
                        onChange={setUseRoi}
                      />
                    </div>
                  </div>

                  <label className="pl-field" style={{ gap: 6 }}>
                    <div className="pl-between">
                      <span className="pl-label">{t("devices.template.threshold")}</span>
                      <span
                        className="mono tabular"
                        style={{ fontSize: 12.5, fontWeight: 700, color: "var(--accent-primary)" }}
                      >
                        {threshold.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      className="pl-range"
                      min={0.5}
                      max={0.98}
                      step={0.01}
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                    />
                  </label>
                </div>

                {/* 区块 3：找图代码预览（有选区时展开） */}
                {normalizedSelection && (
                  <div className="pl-studio-card">
                    <div className="pl-between">
                      <strong style={{ fontSize: 12.5 }}>
                        {t("devices.tools.codeSnippetTitle")}
                      </strong>
                      <span className="muted mono" style={{ fontSize: 11 }}>
                        {normalizedAssetPath}
                      </span>
                    </div>
                    <pre
                      className="pl-log-box mono"
                      style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11, maxHeight: 116 }}
                    >
                      {cropCodeSnippet}
                    </pre>
                  </div>
                )}

                {/* 区块 4：已有脚本图片资产列表 */}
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

              {/* 吸底操作栏：按钮分组对齐、永不换行错位 */}
              <div className="pl-screen-tools-panel-foot">
                <div className="pl-screen-tools-match-target">
                  <span className="muted">{t("devices.template.matchTargetLabel")}</span>
                  <div
                    role="toolbar"
                    className="pl-segmented"
                    aria-label={t("devices.template.matchTargetLabel")}
                  >
                    <button
                      type="button"
                      aria-pressed={matchTarget === "snapshot"}
                      className="pl-segmented-btn"
                      data-active={matchTarget === "snapshot" ? "true" : undefined}
                      onClick={() => setMatchTarget("snapshot")}
                    >
                      {t("devices.template.matchTargetSnapshot")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={matchTarget === "live"}
                      className="pl-segmented-btn"
                      data-active={matchTarget === "live" ? "true" : undefined}
                      onClick={() => setMatchTarget("live")}
                    >
                      {t("devices.template.matchTargetLive")}
                    </button>
                  </div>
                </div>
                <div className="pl-screen-tools-foot-row">
                  <Button
                    size="sm"
                    disabled={!normalizedSelection || testing}
                    onClick={() => void handleTestCrop()}
                  >
                    <Search size={12} />{" "}
                    {testing
                      ? t("devices.template.matching")
                      : matchTarget === "snapshot"
                        ? t("devices.template.testMatchSnapshot")
                        : t("devices.template.testMatchLive")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    title={normalizedAssetPath}
                    disabled={!normalizedSelection || !selectedScriptId || saving}
                    onClick={() => void handleSaveAsset()}
                  >
                    <Save size={12} />{" "}
                    {saving ? t("devices.template.saving") : t("devices.tools.saveAssetBtn")}
                  </Button>
                </div>
                <div className="pl-screen-tools-foot-row">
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
                    {copiedKey === "crop" ? <Check size={12} /> : <Copy size={12} />}{" "}
                    {copiedKey === "crop"
                      ? t("devices.tools.copied")
                      : t("devices.tools.copyMatchCode")}
                  </Button>
                  <Button size="sm" disabled={!normalizedSelection} onClick={handleDownloadCropPng}>
                    <Download size={12} /> {t("devices.tools.downloadPng")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
