import {
  type DecodedReplayClip,
  type DeviceActionEvent,
  decodeReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
} from "@pilot/contracts";
import {
  AlertCircle,
  Camera,
  Download,
  Eye,
  EyeOff,
  Film,
  Layers,
  Pause,
  Play,
  Share2,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import type { RunFailureSnapshotPayload } from "../../lib/api/types.js";
import { translate, useI18n } from "../../lib/i18n/index.js";
import { canUseWebShare, shareFile } from "../../lib/pwa.js";
import { type ReplayPlaybackSpeed, ScrcpyClipPlayer } from "../../lib/scrcpy-clip-player.js";
import { muxReplayClipToMp4 } from "../../lib/scrcpy-mp4-recorder.js";
import { Badge, Button, EmptyState, ErrorState, SegmentedControl, Skeleton } from "../ui/index.js";

export interface FailureReplayCardProps {
  runId: string;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

function formatActionKind(kind: DeviceActionEvent["kind"]): string {
  switch (kind) {
    case "click":
      return translate("replay.kind.click");
    case "swipe":
      return translate("replay.kind.swipe");
    case "swipe_points":
      return translate("replay.kind.swipe_points");
    case "back":
      return translate("replay.kind.back");
    case "home":
      return translate("replay.kind.home");
    case "key":
      return translate("replay.kind.key");
    case "input_text":
      return translate("replay.kind.input_text");
    case "start_app":
      return translate("replay.kind.start_app");
    default:
      return kind;
  }
}

function formatActionSummary(
  evt: DeviceActionEvent,
  width: number,
  height: number,
): { title: string; detail: string } {
  const kindLabel = formatActionKind(evt.kind);
  const title = evt.label?.trim() ? `${kindLabel} · ${evt.label.trim()}` : kindLabel;
  if (evt.kind === "click" && evt.nx !== undefined && evt.ny !== undefined) {
    const px = Math.round(evt.nx * width);
    const py = Math.round(evt.ny * height);
    return {
      title,
      detail: `(${px}, ${py}) · ${translate("replay.normalized", {
        nx: evt.nx.toFixed(3),
        ny: evt.ny.toFixed(3),
      })}`,
    };
  }
  if (
    evt.kind === "swipe" &&
    evt.nx !== undefined &&
    evt.ny !== undefined &&
    evt.nx2 !== undefined &&
    evt.ny2 !== undefined
  ) {
    const x1 = Math.round(evt.nx * width);
    const y1 = Math.round(evt.ny * height);
    const x2 = Math.round(evt.nx2 * width);
    const y2 = Math.round(evt.ny2 * height);
    const dur = evt.durationMs ? ` · ${evt.durationMs}ms` : "";
    return {
      title,
      detail: `(${x1}, ${y1}) → (${x2}, ${y2})${dur}`,
    };
  }
  if (evt.kind === "swipe_points" && evt.points && evt.points.length >= 2) {
    const dur = evt.durationMs ? ` · ${evt.durationMs}ms` : "";
    return {
      title,
      detail: `${translate("replay.pathPoints", { count: evt.points.length })}${dur}`,
    };
  }
  return { title, detail: evt.label?.trim() || translate("replay.noCoordAction") };
}

function buildArrowHead(x1: number, y1: number, x2: number, y2: number, size: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5.5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

interface ActionOverlaySvgProps {
  actions: DeviceActionEvent[];
  width: number;
  height: number;
  scaleUnit: number;
  filterId: string;
  ariaLabel: string;
  selectedStep: number | null;
  onToggleStep: (idx: number) => void;
  clipPlayheadTs?: number;
}

function ActionOverlaySvg({
  actions,
  width,
  height,
  scaleUnit,
  filterId,
  ariaLabel,
  selectedStep,
  onToggleStep,
  clipPlayheadTs,
}: ActionOverlaySvgProps) {
  return (
    <svg className="pl-failure-svg" viewBox={`0 0 ${width} ${height}`} aria-label={ariaLabel}>
      <title>{ariaLabel}</title>
      <defs>
        <filter id={filterId} x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow
            dx="0"
            dy={1.5 * scaleUnit}
            stdDeviation={2.2 * scaleUnit}
            floodColor="#0f172a"
            floodOpacity="0.55"
          />
        </filter>
      </defs>
      {actions.map((evt, idx) => {
        const isLatest = idx === actions.length - 1;
        let isFocused: boolean;
        let baseOpacity: number;
        if (clipPlayheadTs !== undefined) {
          const timeDelta = clipPlayheadTs - evt.ts;
          const isTimeActive = timeDelta >= -150 && timeDelta <= 900;
          isFocused = selectedStep === idx || (selectedStep === null && isTimeActive);
          const isDimmed =
            selectedStep !== null ? selectedStep !== idx : !isTimeActive && timeDelta < -150;
          baseOpacity = isDimmed ? 0.14 : isFocused ? 1 : 0.35;
        } else {
          isFocused = selectedStep === idx;
          const isDimmed = selectedStep !== null && !isFocused;
          baseOpacity = isDimmed
            ? 0.16
            : isFocused || isLatest
              ? 1
              : 0.45 + (idx / Math.max(1, actions.length - 1)) * 0.45;
        }
        const accent = isLatest ? "#f43f5e" : "#38bdf8";
        const rOuter =
          (isFocused ? 18 : clipPlayheadTs === undefined && isLatest ? 16 : 13) * scaleUnit;
        const rBadge = 9.5 * scaleUnit;
        const fontSize = 10.5 * scaleUnit;
        const strokeW =
          (isFocused ? 3.4 : clipPlayheadTs === undefined && isLatest ? 3 : 2.2) * scaleUnit;

        const toggleStep = () => onToggleStep(idx);
        const onStepKeyDown = (e: React.KeyboardEvent<SVGGElement>) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleStep();
          }
        };

        if (evt.kind === "click" && evt.nx !== undefined && evt.ny !== undefined) {
          const cx = evt.nx * width;
          const cy = evt.ny * height;
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG group cannot be replaced by HTML <button>
            <g
              key={`${evt.ts}-${evt.kind}-${cx}-${cy}`}
              role="button"
              opacity={baseOpacity}
              filter={`url(#${filterId})`}
              style={{ cursor: "pointer" }}
              tabIndex={0}
              onClick={toggleStep}
              onKeyDown={onStepKeyDown}
            >
              <circle
                cx={cx}
                cy={cy}
                r={rOuter}
                fill={isLatest ? "rgba(244, 63, 94, 0.22)" : "rgba(56, 189, 248, 0.22)"}
                stroke={accent}
                strokeWidth={strokeW}
              />
              <circle cx={cx} cy={cy} r={3.5 * scaleUnit} fill="#ffffff" />
              <circle
                cx={cx + rOuter * 0.72}
                cy={cy - rOuter * 0.72}
                r={rBadge}
                fill={accent}
                stroke="#ffffff"
                strokeWidth={1.6 * scaleUnit}
              />
              <text
                x={cx + rOuter * 0.72}
                y={cy - rOuter * 0.72 + fontSize * 0.36}
                textAnchor="middle"
                fill="#ffffff"
                fontSize={fontSize}
                fontWeight="700"
              >
                {idx + 1}
              </text>
            </g>
          );
        }

        if (
          evt.kind === "swipe" &&
          evt.nx !== undefined &&
          evt.ny !== undefined &&
          evt.nx2 !== undefined &&
          evt.ny2 !== undefined
        ) {
          const x1 = evt.nx * width;
          const y1 = evt.ny * height;
          const x2 = evt.nx2 * width;
          const y2 = evt.ny2 * height;
          const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG group cannot be replaced by HTML <button>
            <g
              key={`${evt.ts}-${evt.kind}-${x1}-${y1}-${x2}-${y2}`}
              role="button"
              opacity={baseOpacity}
              filter={`url(#${filterId})`}
              style={{ cursor: "pointer" }}
              tabIndex={0}
              onClick={toggleStep}
              onKeyDown={onStepKeyDown}
            >
              <path
                d={d}
                fill="none"
                stroke={accent}
                strokeWidth={strokeW * 1.15}
                strokeLinecap="round"
              />
              {Math.hypot(x2 - x1, y2 - y1) > 10 && (
                <path
                  d={buildArrowHead(x1, y1, x2, y2, 11 * scaleUnit)}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              <circle
                cx={x1}
                cy={y1}
                r={rBadge}
                fill={accent}
                stroke="#ffffff"
                strokeWidth={1.6 * scaleUnit}
              />
              <text
                x={x1}
                y={y1 + fontSize * 0.36}
                textAnchor="middle"
                fill="#ffffff"
                fontSize={fontSize}
                fontWeight="700"
              >
                {idx + 1}
              </text>
            </g>
          );
        }

        if (evt.kind === "swipe_points" && evt.points && evt.points.length >= 2) {
          const pts: Array<[number, number]> = evt.points.map(([px, py]) => [
            px * width,
            py * height,
          ]);
          const d = pts
            .map(([x, y], pIdx) => `${pIdx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`)
            .join(" ");
          const startPt = pts[0];
          const prevPt = pts[pts.length - 2];
          const endPt = pts[pts.length - 1];
          if (!startPt || !prevPt || !endPt) return null;
          const [sx, sy] = startPt;
          const [pPrevX, pPrevY] = prevPt;
          const [ex, ey] = endPt;
          return (
            // biome-ignore lint/a11y/useSemanticElements: SVG group cannot be replaced by HTML <button>
            <g
              key={`${evt.ts}-${evt.kind}-${sx}-${sy}-${ex}-${ey}`}
              role="button"
              opacity={baseOpacity}
              filter={`url(#${filterId})`}
              style={{ cursor: "pointer" }}
              tabIndex={0}
              onClick={toggleStep}
              onKeyDown={onStepKeyDown}
            >
              <path
                d={d}
                fill="none"
                stroke={accent}
                strokeWidth={strokeW * 1.15}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {Math.hypot(ex - pPrevX, ey - pPrevY) > 10 && (
                <path
                  d={buildArrowHead(pPrevX, pPrevY, ex, ey, 11 * scaleUnit)}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              <circle
                cx={sx}
                cy={sy}
                r={rBadge}
                fill={accent}
                stroke="#ffffff"
                strokeWidth={1.6 * scaleUnit}
              />
              <text
                x={sx}
                y={sy + fontSize * 0.36}
                textAnchor="middle"
                fill="#ffffff"
                fontSize={fontSize}
                fontWeight="700"
              >
                {idx + 1}
              </text>
            </g>
          );
        }

        return null;
      })}
    </svg>
  );
}

export function FailureReplayCard({ runId, onNotify }: FailureReplayCardProps) {
  const { t, formatTime } = useI18n();
  const [snapshot, setSnapshot] = useState<RunFailureSnapshotPayload | null>(null);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<"clip" | "snapshot">("snapshot");
  const [decodedClip, setDecodedClip] = useState<DecodedReplayClip | null>(null);
  const [clipLoading, setClipLoading] = useState(false);
  const [clipError, setClipError] = useState<string | null>(null);
  const [clipRetryNonce, setClipRetryNonce] = useState(0);
  const [clipPlaying, setClipPlaying] = useState(false);
  const [clipTimeMs, setClipTimeMs] = useState(0);
  const [clipSpeed, setClipSpeed] = useState<ReplayPlaybackSpeed>(1);
  const clipSpeedRef = useRef<ReplayPlaybackSpeed>(1);
  const clipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const clipPlayerRef = useRef<ScrcpyClipPlayer | null>(null);
  const svgPrefix = useId().replace(/:/g, "");
  const supportsWebCodecs = typeof VideoDecoder !== "undefined";

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;

    setLoading(true);
    setNotFound(false);
    setError(null);
    setSnapshot(null);
    setImageObjectUrl(null);
    setSelectedStep(null);
    setDecodedClip(null);
    setClipError(null);
    setClipPlaying(false);
    setClipTimeMs(0);

    void (async () => {
      try {
        const meta = await api.getRunFailureSnapshot(runId);
        if (cancelled) return;
        setSnapshot(meta);
        setViewMode(meta.clip && supportsWebCodecs ? "clip" : "snapshot");

        const res = await fetch(meta.imageUrl, { credentials: "same-origin" });
        if (!res.ok) {
          throw new Error(translate("replay.imgLoadFailed", { status: res.status }));
        }
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImageObjectUrl(objectUrl);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [runId, supportsWebCodecs]);

  // 按需拉取并解析 `.plclip` 二进制回放片段
  useEffect(() => {
    const clipUrl = snapshot?.clip?.url;
    if (
      viewMode !== "clip" ||
      !clipUrl ||
      decodedClip ||
      !supportsWebCodecs ||
      clipRetryNonce < 0
    ) {
      return;
    }
    let cancelled = false;
    setClipLoading(true);
    setClipError(null);
    void (async () => {
      try {
        const res = await fetch(clipUrl, { credentials: "same-origin" });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const parsed = decodeReplayClip(new Uint8Array(buf));
        if (!parsed || parsed.frames.length === 0) {
          throw new Error(translate("replay.clipLoadFailed"));
        }
        setDecodedClip(parsed);
      } catch (err) {
        if (cancelled) return;
        setClipError(err instanceof Error ? err.message : translate("replay.clipLoadFailed"));
      } finally {
        if (!cancelled) setClipLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewMode, snapshot?.clip, decodedClip, supportsWebCodecs, clipRetryNonce]);

  // 挂载/释放 WebCodecs 回放控制器
  useEffect(() => {
    if (viewMode !== "clip" || !decodedClip || !clipCanvasRef.current) {
      clipPlayerRef.current?.dispose();
      clipPlayerRef.current = null;
      return;
    }
    let isPlaying = false;
    let lastTimeUpdateAt = 0;
    let latestTimeMs = 0;
    const player = new ScrcpyClipPlayer(decodedClip, clipCanvasRef.current, {
      onTimeUpdate: (timeMs) => {
        latestTimeMs = timeMs;
        if (!isPlaying || timeMs === 0) {
          lastTimeUpdateAt = performance.now();
          setClipTimeMs(timeMs);
          return;
        }
        const now = performance.now();
        if (now - lastTimeUpdateAt >= 80) {
          lastTimeUpdateAt = now;
          setClipTimeMs(timeMs);
        }
      },
      onPlayStateChange: (playing) => {
        isPlaying = playing;
        setClipPlaying(playing);
        if (!playing) {
          setClipTimeMs(latestTimeMs);
        }
      },
      onError: (msg) => setClipError(msg),
    });
    player.setSpeed(clipSpeedRef.current);
    clipPlayerRef.current = player;
    // 默认先渲染首帧并自动播放一遍，直观呈现失败前操作过程
    player.seekTo(0);
    player.play();
    return () => {
      player.dispose();
      if (clipPlayerRef.current === player) {
        clipPlayerRef.current = null;
      }
    };
  }, [viewMode, decodedClip]);

  useEffect(() => {
    clipSpeedRef.current = clipSpeed;
    clipPlayerRef.current?.setSpeed(clipSpeed);
  }, [clipSpeed]);

  const actions = snapshot?.actions ?? [];

  const handleDownload = () => {
    if (!imageObjectUrl || !snapshot) return;
    const ext = snapshot.mime.includes("png") ? "png" : "jpg";
    const a = document.createElement("a");
    a.href = imageObjectUrl;
    a.download = `failure-${snapshot.runId}.${ext}`;
    a.click();
    onNotify?.(t("replay.downloaded"), { tone: "success", detail: a.download });
  };

  const handleExportMp4 = () => {
    if (!decodedClip || !snapshot) return;
    const blob = muxReplayClipToMp4(decodedClip);
    if (!blob) {
      onNotify?.(t("replay.exportMp4Failed"), { tone: "danger" });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `failure-${snapshot.runId}.mp4`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
    onNotify?.(t("replay.exportMp4Success"), { tone: "success", detail: a.download });
  };

  const supportsShare = canUseWebShare();

  const handleShare = async () => {
    if (!snapshot) return;
    if (viewMode === "clip" && decodedClip) {
      const mp4Blob = muxReplayClipToMp4(decodedClip);
      if (mp4Blob) {
        const file = new File([mp4Blob], `failure-${snapshot.runId}.mp4`, { type: "video/mp4" });
        const result = await shareFile(file, `Pilotlight · ${snapshot.runId}`);
        if (result !== "unsupported") return;
      }
    }
    if (!imageObjectUrl) return;
    try {
      const res = await fetch(imageObjectUrl);
      const blob = await res.blob();
      const ext = snapshot.mime.includes("png") ? "png" : "jpg";
      const file = new File([blob], `failure-${snapshot.runId}.${ext}`, {
        type: snapshot.mime || blob.type || "image/png",
      });
      const result = await shareFile(file, `Pilotlight · ${snapshot.runId}`);
      if (result === "unsupported") {
        handleDownload();
      }
    } catch {
      handleDownload();
    }
  };

  const scaleUnit = useMemo(() => {
    const w = snapshot?.width || 1080;
    return Math.max(1, w / 360);
  }, [snapshot?.width]);

  const clipVideoFrameCount = useMemo(() => {
    if (decodedClip) {
      return decodedClip.frames.filter((f) => f.frameType !== REPLAY_CLIP_FRAME_CONFIG).length;
    }
    return snapshot?.clip?.frameCount ?? 0;
  }, [decodedClip, snapshot?.clip?.frameCount]);

  if (loading) {
    return <Skeleton rows={5} />;
  }

  if (notFound) {
    return <EmptyState title={t("replay.notFoundTitle")} detail={t("replay.notFoundDetail")} />;
  }

  if (error || !snapshot) {
    return <EmptyState title={t("replay.errorTitle")} detail={error ?? t("replay.errorDefault")} />;
  }

  const selectedAction =
    selectedStep !== null && actions[selectedStep] ? actions[selectedStep] : null;
  const handleToggleStep = (idx: number) => {
    setSelectedStep((cur) => (cur === idx ? null : idx));
  };

  return (
    <div className="pl-failure-replay">
      {snapshot.errorMessage && (
        <div className="pl-failure-error-banner">
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          <div className="pl-min-w-0 pl-break-words">
            <div style={{ fontWeight: 600, marginBottom: 2 }}>{t("replay.failureReason")}</div>
            <div className="mono" style={{ fontSize: "var(--text-xs)", opacity: 0.92 }}>
              {snapshot.errorMessage}
            </div>
          </div>
        </div>
      )}

      <div className="pl-between pl-flex-wrap pl-gap-2">
        <div className="pl-row pl-gap-1-5 pl-flex-wrap">
          <Badge tone="info">
            <Camera size={11} /> {snapshot.width}×{snapshot.height}
          </Badge>
          {snapshot.clip && (
            <Badge tone="info">
              <Film size={11} />{" "}
              {t("replay.clipBadge", {
                sec: (snapshot.clip.durationMs / 1000).toFixed(1),
                frames: clipVideoFrameCount,
              })}
            </Badge>
          )}
          <Badge tone={actions.length > 0 ? "amber" : "neutral"}>
            <Layers size={11} /> {t("replay.stepsBeforeFailure", { count: actions.length })}
          </Badge>
          <span className="muted tabular pl-text-xs">
            {t("replay.capturedAt", { time: formatTime(snapshot.capturedAt) })}
          </span>
        </div>
        <div className="pl-row pl-gap-1-5 pl-flex-wrap">
          {snapshot.clip && supportsWebCodecs && (
            <SegmentedControl
              compact
              ariaLabel={t("replay.modeSwitchAria")}
              value={viewMode}
              onChange={(next) => setViewMode(next)}
              options={[
                {
                  value: "clip",
                  label: t("replay.modeClip", {
                    sec: (snapshot.clip.durationMs / 1000).toFixed(1),
                  }),
                },
                { value: "snapshot", label: t("replay.modeSnapshot") },
              ]}
            />
          )}
          {actions.length > 0 && (
            <Button size="sm" onClick={() => setShowOverlay((v) => !v)}>
              {showOverlay ? <EyeOff size={12} /> : <Eye size={12} />}
              {showOverlay ? t("replay.hideOverlay") : t("replay.showOverlay")}
            </Button>
          )}
          {decodedClip && (
            <Button size="sm" onClick={handleExportMp4}>
              <Download size={12} /> {t("replay.exportMp4")}
            </Button>
          )}
          <Button size="sm" disabled={!imageObjectUrl} onClick={handleDownload}>
            <Download size={12} /> {t("replay.downloadOriginal")}
          </Button>
          {supportsShare && (
            <Button
              size="sm"
              disabled={!imageObjectUrl && !(viewMode === "clip" && decodedClip)}
              onClick={() => void handleShare()}
            >
              <Share2 size={12} /> {t("common.share")}
            </Button>
          )}
        </div>
      </div>

      {/* 回放画布或静态截图 + SVG 手势轨迹叠加 */}
      <div className="pl-failure-stage">
        {viewMode === "clip" && snapshot.clip && supportsWebCodecs ? (
          clipError ? (
            <ErrorState
              title={t("replay.clipLoadFailed")}
              detail={clipError !== t("replay.clipLoadFailed") ? clipError : undefined}
              onRetry={() => {
                setClipError(null);
                setClipRetryNonce((n) => n + 1);
              }}
            />
          ) : clipLoading && !decodedClip ? (
            <div style={{ width: "100%", maxWidth: 360, padding: "24px 0" }}>
              <Skeleton rows={4} />
            </div>
          ) : (
            <>
              <div className="pl-failure-media-wrap">
                <canvas
                  ref={clipCanvasRef}
                  className="pl-failure-img"
                  width={snapshot.clip.width || snapshot.width}
                  height={snapshot.clip.height || snapshot.height}
                />
                {showOverlay && actions.length > 0 && (
                  <ActionOverlaySvg
                    actions={actions}
                    width={snapshot.width}
                    height={snapshot.height}
                    scaleUnit={scaleUnit}
                    filterId={`${svgPrefix}-clip-shadow`}
                    ariaLabel={t("replay.svgAria")}
                    selectedStep={selectedStep}
                    onToggleStep={handleToggleStep}
                    clipPlayheadTs={snapshot.clip.startTsMs + clipTimeMs}
                  />
                )}
              </div>
              <div className="pl-failure-clip-controls">
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  title={clipPlaying ? t("replay.pause") : t("replay.play")}
                  aria-label={clipPlaying ? t("replay.pause") : t("replay.play")}
                  onClick={() => clipPlayerRef.current?.toggle()}
                >
                  {clipPlaying ? <Pause size={13} /> : <Play size={13} />}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  title={t("replay.stepPrev")}
                  aria-label={t("replay.stepPrev")}
                  onClick={() => clipPlayerRef.current?.stepFrame(-1)}
                >
                  <SkipBack size={13} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  title={t("replay.stepNext")}
                  aria-label={t("replay.stepNext")}
                  onClick={() => clipPlayerRef.current?.stepFrame(1)}
                >
                  <SkipForward size={13} />
                </Button>
                <input
                  type="range"
                  className="pl-failure-clip-scrubber"
                  min={0}
                  max={Math.max(1, snapshot.clip.durationMs)}
                  step={16}
                  value={Math.min(snapshot.clip.durationMs, Math.round(clipTimeMs))}
                  aria-label={t("replay.scrubberAria")}
                  onChange={(e) => {
                    clipPlayerRef.current?.pause();
                    clipPlayerRef.current?.seekTo(Number(e.target.value));
                  }}
                />
                <span className="pl-failure-clip-time mono tabular">
                  {(clipTimeMs / 1000).toFixed(1)}s / {(snapshot.clip.durationMs / 1000).toFixed(1)}
                  s
                </span>
                <SegmentedControl<ReplayPlaybackSpeed>
                  compact
                  ariaLabel={t("replay.speedAria")}
                  value={clipSpeed}
                  onChange={(v) => setClipSpeed(v)}
                  options={[
                    { value: 0.5, label: "0.5x" },
                    { value: 1, label: "1x" },
                    { value: 2, label: "2x" },
                  ]}
                />
              </div>
            </>
          )
        ) : imageObjectUrl ? (
          <div className="pl-failure-media-wrap">
            <img
              src={imageObjectUrl}
              alt={t("replay.imgAlt")}
              className="pl-failure-img"
              draggable={false}
            />
            {showOverlay && actions.length > 0 && (
              <ActionOverlaySvg
                actions={actions}
                width={snapshot.width}
                height={snapshot.height}
                scaleUnit={scaleUnit}
                filterId={`${svgPrefix}-shadow`}
                ariaLabel={t("replay.svgAria")}
                selectedStep={selectedStep}
                onToggleStep={handleToggleStep}
              />
            )}
          </div>
        ) : (
          <div className="muted" style={{ padding: "48px 0", fontSize: "var(--text-sm)" }}>
            {t("replay.imgFailedFallback")}
          </div>
        )}
      </div>

      {/* 时间线步进选择列表 */}
      {actions.length > 0 && (
        <div className="pl-failure-timeline">
          <div className="pl-between pl-mb-1-5">
            <strong className="pl-text-sm">{t("replay.timelineTitle")}</strong>
            {selectedStep !== null && (
              <Button size="sm" variant="ghost" onClick={() => setSelectedStep(null)}>
                {t("replay.showAll")}
              </Button>
            )}
          </div>
          <div className="pl-failure-action-list">
            {actions.map((evt, idx) => {
              const isLatest = idx === actions.length - 1;
              const isSelected = selectedStep === idx;
              const info = formatActionSummary(evt, snapshot.width, snapshot.height);
              const deltaSec = ((snapshot.capturedAt - evt.ts) / 1000).toFixed(1);
              return (
                <button
                  key={`${evt.ts}-${evt.kind}-${evt.nx ?? 0}-${evt.ny ?? 0}-${evt.nx2 ?? 0}`}
                  type="button"
                  className="pl-failure-action-item"
                  data-selected={isSelected ? "true" : undefined}
                  data-latest={isLatest ? "true" : undefined}
                  onClick={() => {
                    setSelectedStep((cur) => (cur === idx ? null : idx));
                    if (viewMode === "clip" && snapshot.clip && clipPlayerRef.current) {
                      clipPlayerRef.current.pause();
                      const offset = Math.max(
                        0,
                        Math.min(snapshot.clip.durationMs, evt.ts - snapshot.clip.startTsMs),
                      );
                      clipPlayerRef.current.seekTo(offset);
                    }
                  }}
                >
                  <span className="pl-failure-step-num" data-latest={isLatest ? "true" : undefined}>
                    {idx + 1}
                  </span>
                  <div className="pl-min-w-0 pl-flex-1">
                    <div className="pl-failure-action-title">{info.title}</div>
                    <div className="pl-failure-action-detail mono">{info.detail}</div>
                  </div>
                  <span className="muted tabular pl-text-2xs pl-shrink-0">-{deltaSec}s</span>
                </button>
              );
            })}
          </div>
          {selectedAction && (
            <div className="muted pl-text-xs pl-mt-1-5">{t("replay.selectedHint")}</div>
          )}
        </div>
      )}
    </div>
  );
}
