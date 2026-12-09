import type { DeviceActionEvent, HumanInterventionEvent } from "@pilot/contracts";
import { AlertTriangle, CheckSquare, ExternalLink, RefreshCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, getStoredToken } from "../../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem } from "../../lib/api/types.js";
import { formatPlatform } from "../../lib/labels.js";
import { Badge, Button, EmptyState } from "../ui/index.js";

export interface DeviceWallViewProps {
  devices: FleetDeviceItem[];
  activeRuns: ActiveRunItem[];
  activeInterventions: HumanInterventionEvent[];
  syncTargetIds: string[];
  onToggleSyncTarget: (deviceId: string) => void;
  onOpenDevice: (device: FleetDeviceItem) => void;
}

interface WallGestureItem {
  id: number;
  event: DeviceActionEvent;
}

interface WallVideoBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function computeWallImageBox(
  container: HTMLElement,
  img: HTMLImageElement,
  naturalWidth: number,
  naturalHeight: number,
): WallVideoBox | null {
  const cRect = container.getBoundingClientRect();
  const iRect = img.getBoundingClientRect();
  if (iRect.width <= 0 || iRect.height <= 0) return null;

  let offsetX = 0;
  let offsetY = 0;
  let width = iRect.width;
  let height = iRect.height;

  if (naturalWidth > 0 && naturalHeight > 0) {
    const boxRatio = iRect.width / iRect.height;
    const imgRatio = naturalWidth / naturalHeight;
    if (imgRatio > boxRatio) {
      width = iRect.width;
      height = iRect.width / imgRatio;
      offsetY = (iRect.height - height) / 2;
    } else {
      height = iRect.height;
      width = iRect.height * imgRatio;
      offsetX = (iRect.width - width) / 2;
    }
  }

  return {
    left: iRect.left - cRect.left + offsetX,
    top: iRect.top - cRect.top + offsetY,
    width,
    height,
  };
}

function buildWallArrow(x1: number, y1: number, x2: number, y2: number, size = 6): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 5;
  const p1x = x2 - size * Math.cos(angle - spread);
  const p1y = y2 - size * Math.sin(angle - spread);
  const p2x = x2 - size * Math.cos(angle + spread);
  const p2y = y2 - size * Math.sin(angle + spread);
  return `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
}

function DeviceWallTile({
  device,
  activeRun,
  intervention,
  synced,
  intervalMs,
  onToggleSync,
  onOpen,
}: {
  device: FleetDeviceItem;
  activeRun?: ActiveRunItem;
  intervention?: HumanInterventionEvent;
  synced: boolean;
  intervalMs: number;
  onToggleSync: () => void;
  onOpen: () => void;
}) {
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [overlayBox, setOverlayBox] = useState<WallVideoBox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gestures, setGestures] = useState<WallGestureItem[]>([]);
  const prevUrlRef = useRef<string | null>(null);
  const screenBtnRef = useRef<HTMLButtonElement | null>(null);
  const imgElRef = useRef<HTMLImageElement | null>(null);
  const seqRef = useRef(0);

  // 同步缩略图 SVG 叠加层位置，精确扣除 object-fit: contain 留黑边
  useEffect(() => {
    const container = screenBtnRef.current;
    const img = imgElRef.current;
    if (!container || !img || !imgSize) {
      setOverlayBox(null);
      return;
    }
    const sync = () => {
      const next = computeWallImageBox(container, img, imgSize.w, imgSize.h);
      setOverlayBox((prev) => {
        if (
          prev &&
          next &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(container);
    ro.observe(img);
    return () => ro.disconnect();
  }, [imgSize]);

  // 低帧率轮询缩略图（页面隐藏时自动暂停，节省带宽与电量）
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;

    const fetchFrame = async () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void fetchFrame(), intervalMs);
        return;
      }
      controller?.abort();
      controller = new AbortController();
      try {
        const headers: Record<string, string> = {};
        const token = getStoredToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const url = api.screenshotUrl(device.deviceId);
        const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, {
          headers,
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (cancelled) return;
        const nextUrl = URL.createObjectURL(blob);
        if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = nextUrl;
        setImgUrl(nextUrl);
        setError(null);
      } catch (err) {
        if (!cancelled && !(err instanceof DOMException && err.name === "AbortError")) {
          setError(err instanceof Error ? err.message : "加载失败");
        }
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(() => void fetchFrame(), intervalMs);
        }
      }
    };

    void fetchFrame();
    return () => {
      cancelled = true;
      controller?.abort();
      if (timer !== null) window.clearTimeout(timer);
      if (prevUrlRef.current) {
        URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = null;
      }
    };
  }, [device.deviceId, intervalMs]);

  // 叠加当前设备的实时脚本手势
  useEffect(() => {
    const timers = new Set<number>();
    const onAction = (rawEvent: Event) => {
      if (document.visibilityState === "hidden") return;
      const evt = (rawEvent as CustomEvent<DeviceActionEvent>).detail;
      if (!evt || evt.deviceId !== device.deviceId) return;
      if (evt.kind !== "click" && evt.kind !== "swipe" && evt.kind !== "swipe_points") return;
      const id = ++seqRef.current;
      setGestures((prev) => [...prev.slice(-4), { id, event: evt }]);
      const t = window.setTimeout(() => {
        timers.delete(t);
        setGestures((prev) => prev.filter((item) => item.id !== id));
      }, 950);
      timers.add(t);
    };
    window.addEventListener("pilot:device-action", onAction);
    return () => {
      window.removeEventListener("pilot:device-action", onAction);
      for (const t of timers) window.clearTimeout(t);
      timers.clear();
    };
  }, [device.deviceId]);

  const runningLabel = activeRun?.label ?? device.lease?.ownerLabel ?? null;

  return (
    <div
      className="pl-wall-tile"
      data-intervention={intervention ? "true" : undefined}
      data-synced={synced ? "true" : undefined}
    >
      <div className="pl-wall-tile-head">
        <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
          <strong className="pl-device-name" title={device.name} style={{ fontSize: 13 }}>
            {device.name}
          </strong>
          <Badge tone={device.platform === "ios" ? "info" : "amber"}>
            {formatPlatform(device.platform)}
          </Badge>
        </div>
        <button
          type="button"
          className="pl-wall-sync-btn"
          data-active={synced ? "true" : undefined}
          title={synced ? "已加入群控同步组（点击移出）" : "加入群控同步组"}
          onClick={onToggleSync}
        >
          {synced ? <CheckSquare size={13} /> : <Square size={13} />}
          <span>群控</span>
        </button>
      </div>

      <button
        ref={screenBtnRef}
        type="button"
        className="pl-wall-screen-btn"
        onClick={onOpen}
        title={`点击进入「${device.name}」高刷主控台`}
      >
        {imgUrl ? (
          <img
            ref={imgElRef}
            src={imgUrl}
            alt={`${device.name} 实时预览`}
            className="pl-wall-img"
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) {
                setImgSize((prev) =>
                  prev && prev.w === naturalWidth && prev.h === naturalHeight
                    ? prev
                    : { w: naturalWidth, h: naturalHeight },
                );
              }
            }}
          />
        ) : (
          <div className="pl-wall-placeholder">
            {error ? `暂无法获取画面 (${error})` : "加载预览中…"}
          </div>
        )}

        {gestures.length > 0 && overlayBox && (
          <svg
            className="pl-wall-gesture-svg"
            style={{
              left: overlayBox.left,
              top: overlayBox.top,
              width: overlayBox.width,
              height: overlayBox.height,
            }}
            viewBox={`0 0 ${overlayBox.width} ${overlayBox.height}`}
            aria-hidden="true"
          >
            {gestures.map(({ id, event }) => {
              if (event.kind === "click" && event.nx !== undefined && event.ny !== undefined) {
                const cx = event.nx * overlayBox.width;
                const cy = event.ny * overlayBox.height;
                return (
                  <g key={id}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={7}
                      fill="rgba(56, 189, 248, 0.32)"
                      stroke="#38bdf8"
                      strokeWidth={1.6}
                    />
                    <circle cx={cx} cy={cy} r={2.6} fill="#ffffff" />
                  </g>
                );
              }
              if (
                event.kind === "swipe" &&
                event.nx !== undefined &&
                event.ny !== undefined &&
                event.nx2 !== undefined &&
                event.ny2 !== undefined
              ) {
                const x1 = event.nx * overlayBox.width;
                const y1 = event.ny * overlayBox.height;
                const x2 = event.nx2 * overlayBox.width;
                const y2 = event.ny2 * overlayBox.height;
                return (
                  <g key={id}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#38bdf8"
                      strokeWidth={2.2}
                      strokeLinecap="round"
                    />
                    <circle cx={x1} cy={y1} r={2.4} fill="#38bdf8" />
                    {Math.hypot(x2 - x1, y2 - y1) > 6 && (
                      <path
                        d={buildWallArrow(x1, y1, x2, y2, 6)}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                  </g>
                );
              }
              if (event.kind === "swipe_points" && event.points && event.points.length >= 2) {
                const pts: Array<[number, number]> = event.points.map(([px, py]) => [
                  px * overlayBox.width,
                  py * overlayBox.height,
                ]);
                const first = pts[0];
                const prev = pts[pts.length - 2];
                const last = pts[pts.length - 1];
                if (!first || !prev || !last) return null;
                const d = pts
                  .map(([x, y], idx) => `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`)
                  .join(" ");
                return (
                  <g key={id}>
                    <path
                      d={d}
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle cx={first[0]} cy={first[1]} r={2.4} fill="#38bdf8" />
                    {Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 6 && (
                      <path
                        d={buildWallArrow(prev[0], prev[1], last[0], last[1], 6)}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                  </g>
                );
              }
              return null;
            })}
          </svg>
        )}

        {intervention && (
          <div className="pl-wall-alert-badge">
            <AlertTriangle size={12} />
            <span>待人工处理</span>
          </div>
        )}

        <div className="pl-wall-hover-hint">
          <ExternalLink size={12} /> 进入高刷主控台
        </div>
      </button>

      <div className="pl-wall-tile-foot">
        {runningLabel ? (
          <Badge tone="amber" dot pulse>
            <span className="pl-wall-run-label" title={runningLabel}>
              {runningLabel}
            </span>
          </Badge>
        ) : device.connectionStatus === "error" ? (
          <Badge tone="danger" dot>
            连接异常
          </Badge>
        ) : (
          <Badge tone="success" dot>
            空闲
          </Badge>
        )}
        <span className="muted mono" style={{ fontSize: 11 }}>
          {device.transportAddr}
        </span>
      </div>
    </div>
  );
}

export function DeviceWallView({
  devices,
  activeRuns,
  activeInterventions,
  syncTargetIds,
  onToggleSyncTarget,
  onOpenDevice,
}: DeviceWallViewProps) {
  const [intervalMs, setIntervalMs] = useState(1500);

  if (devices.length === 0) {
    return (
      <EmptyState title="暂无在线设备" detail="请先在单机工作台中扫描或添加 Android / iOS 设备。" />
    );
  }

  return (
    <div className="pl-wall-container">
      <div className="pl-wall-toolbar">
        <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <span className="muted" style={{ fontSize: 12.5 }}>
            共 {devices.length} 台设备 ·
            点击任意画面进入高刷主控台，勾选「群控」可在主控台一控多同步操作
          </span>
          {syncTargetIds.length > 0 && (
            <Badge tone="info" dot>
              已选群控 {syncTargetIds.length} 台
            </Badge>
          )}
        </div>
        <div className="pl-row" style={{ gap: 6 }}>
          <RefreshCw size={12} className="muted" />
          <span className="muted" style={{ fontSize: 12 }}>
            刷新频率
          </span>
          <Button
            size="sm"
            variant={intervalMs === 1000 ? "primary" : "ghost"}
            onClick={() => setIntervalMs(1000)}
          >
            1 FPS
          </Button>
          <Button
            size="sm"
            variant={intervalMs === 1500 ? "primary" : "ghost"}
            onClick={() => setIntervalMs(1500)}
          >
            0.7 FPS
          </Button>
          <Button
            size="sm"
            variant={intervalMs === 3000 ? "primary" : "ghost"}
            onClick={() => setIntervalMs(3000)}
          >
            省流 (3s)
          </Button>
        </div>
      </div>

      <div className="pl-wall-grid">
        {devices.map((dev) => {
          const activeRun = activeRuns.find((r) => r.deviceId === dev.deviceId);
          const intervention = activeInterventions.find(
            (item) => item.deviceId === dev.deviceId && item.status === "waiting",
          );
          return (
            <DeviceWallTile
              key={dev.deviceId}
              device={dev}
              activeRun={activeRun}
              intervention={intervention}
              synced={syncTargetIds.includes(dev.deviceId)}
              intervalMs={intervalMs}
              onToggleSync={() => onToggleSyncTarget(dev.deviceId)}
              onOpen={() => onOpenDevice(dev)}
            />
          );
        })}
      </div>
    </div>
  );
}
