import type { DeviceActionEvent } from "@pilot/contracts";
import { AlertCircle, Camera, Download, Eye, EyeOff, Layers } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import type { RunFailureSnapshotPayload } from "../../lib/api/types.js";
import { translate, useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, EmptyState, Skeleton } from "../ui/index.js";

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

export function FailureReplayCard({ runId, onNotify }: FailureReplayCardProps) {
  const { t, formatTime } = useI18n();
  const [snapshot, setSnapshot] = useState<RunFailureSnapshotPayload | null>(null);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const svgPrefix = useId().replace(/:/g, "");

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;

    setLoading(true);
    setNotFound(false);
    setError(null);
    setSnapshot(null);
    setImageObjectUrl(null);
    setSelectedStep(null);

    void (async () => {
      try {
        const meta = await api.getRunFailureSnapshot(runId);
        if (cancelled) return;
        setSnapshot(meta);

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
  }, [runId]);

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

  const scaleUnit = useMemo(() => {
    const w = snapshot?.width || 1080;
    return Math.max(1, w / 360);
  }, [snapshot?.width]);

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

  return (
    <div className="pl-failure-replay">
      {snapshot.errorMessage && (
        <div className="pl-failure-error-banner">
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ minWidth: 0, wordBreak: "break-word" }}>
            <div style={{ fontWeight: 600, marginBottom: 2 }}>{t("replay.failureReason")}</div>
            <div className="mono" style={{ fontSize: 12, opacity: 0.92 }}>
              {snapshot.errorMessage}
            </div>
          </div>
        </div>
      )}

      <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
          <Badge tone="info">
            <Camera size={11} /> {snapshot.width}×{snapshot.height}
          </Badge>
          <Badge tone={actions.length > 0 ? "amber" : "neutral"}>
            <Layers size={11} /> {t("replay.stepsBeforeFailure", { count: actions.length })}
          </Badge>
          <span className="muted tabular" style={{ fontSize: 12 }}>
            {t("replay.capturedAt", { time: formatTime(snapshot.capturedAt) })}
          </span>
        </div>
        <div className="pl-row" style={{ gap: 6 }}>
          {actions.length > 0 && (
            <Button size="sm" onClick={() => setShowOverlay((v) => !v)}>
              {showOverlay ? <EyeOff size={12} /> : <Eye size={12} />}
              {showOverlay ? t("replay.hideOverlay") : t("replay.showOverlay")}
            </Button>
          )}
          <Button size="sm" disabled={!imageObjectUrl} onClick={handleDownload}>
            <Download size={12} /> {t("replay.downloadOriginal")}
          </Button>
        </div>
      </div>

      {/* 截图 + SVG 手势轨迹叠加 */}
      <div className="pl-failure-stage">
        {imageObjectUrl ? (
          <div className="pl-failure-media-wrap">
            <img
              src={imageObjectUrl}
              alt={t("replay.imgAlt")}
              className="pl-failure-img"
              draggable={false}
            />
            {showOverlay && actions.length > 0 && (
              <svg
                className="pl-failure-svg"
                viewBox={`0 0 ${snapshot.width} ${snapshot.height}`}
                aria-label={t("replay.svgAria")}
              >
                <title>{t("replay.svgAria")}</title>
                <defs>
                  <filter id={`${svgPrefix}-shadow`} x="-30%" y="-30%" width="160%" height="160%">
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
                  const isFocused = selectedStep === idx;
                  const isDimmed = selectedStep !== null && !isFocused;
                  const baseOpacity = isDimmed
                    ? 0.16
                    : isFocused || isLatest
                      ? 1
                      : 0.45 + (idx / Math.max(1, actions.length - 1)) * 0.45;
                  const accent = isLatest ? "#f43f5e" : "#38bdf8";
                  const rOuter = (isFocused ? 18 : isLatest ? 16 : 13) * scaleUnit;
                  const rBadge = 9.5 * scaleUnit;
                  const fontSize = 10.5 * scaleUnit;
                  const strokeW = (isFocused ? 3.4 : isLatest ? 3 : 2.2) * scaleUnit;

                  const toggleStep = () => setSelectedStep((cur) => (cur === idx ? null : idx));
                  const onStepKeyDown = (e: React.KeyboardEvent<SVGGElement>) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleStep();
                    }
                  };

                  if (evt.kind === "click" && evt.nx !== undefined && evt.ny !== undefined) {
                    const cx = evt.nx * snapshot.width;
                    const cy = evt.ny * snapshot.height;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: SVG group cannot be replaced by HTML <button>
                      <g
                        key={`${evt.ts}-${evt.kind}-${cx}-${cy}`}
                        role="button"
                        opacity={baseOpacity}
                        filter={`url(#${svgPrefix}-shadow)`}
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
                    const x1 = evt.nx * snapshot.width;
                    const y1 = evt.ny * snapshot.height;
                    const x2 = evt.nx2 * snapshot.width;
                    const y2 = evt.ny2 * snapshot.height;
                    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: SVG group cannot be replaced by HTML <button>
                      <g
                        key={`${evt.ts}-${evt.kind}-${x1}-${y1}-${x2}-${y2}`}
                        role="button"
                        opacity={baseOpacity}
                        filter={`url(#${svgPrefix}-shadow)`}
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
                      px * snapshot.width,
                      py * snapshot.height,
                    ]);
                    const d = pts
                      .map(
                        ([x, y], pIdx) =>
                          `${pIdx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`,
                      )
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
                        filter={`url(#${svgPrefix}-shadow)`}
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
            )}
          </div>
        ) : (
          <div className="muted" style={{ padding: "48px 0", fontSize: 13 }}>
            {t("replay.imgFailedFallback")}
          </div>
        )}
      </div>

      {/* 时间线步进选择列表 */}
      {actions.length > 0 && (
        <div className="pl-failure-timeline">
          <div className="pl-between" style={{ marginBottom: 6 }}>
            <strong style={{ fontSize: 12.5 }}>{t("replay.timelineTitle")}</strong>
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
                  onClick={() => setSelectedStep((cur) => (cur === idx ? null : idx))}
                >
                  <span className="pl-failure-step-num" data-latest={isLatest ? "true" : undefined}>
                    {idx + 1}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="pl-failure-action-title">{info.title}</div>
                    <div className="pl-failure-action-detail mono">{info.detail}</div>
                  </div>
                  <span className="muted tabular" style={{ fontSize: 11, flexShrink: 0 }}>
                    -{deltaSec}s
                  </span>
                </button>
              );
            })}
          </div>
          {selectedAction && (
            <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              {t("replay.selectedHint")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
