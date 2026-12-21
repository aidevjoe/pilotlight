import {
  Check,
  Copy,
  Crosshair,
  Link2,
  RefreshCw,
  ScanText,
  Search,
  Sparkles,
  Wifi,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  CopyButton,
  Drawer,
  EmptyState,
  FormErrorBanner,
  SearchInput,
  Skeleton,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type {
  DeviceHealthPayload,
  FleetDeviceItem,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import type { ScrcpyTelemetry } from "../../lib/scrcpy-player.js";
import { useAppStore } from "../../lib/store.js";

interface OcrTextEntry {
  id: string;
  text: string;
}

interface OcrTestSnapshot {
  engine: string;
  latencyMs: number;
  nodeCount: number;
  noCoordinates: boolean;
  nodes: OcrTextEntry[];
  unpositionedText: OcrTextEntry[];
  testedAt: number;
}

interface HealthEntry {
  payload: DeviceHealthPayload;
  checkedAt: number;
}

type DiagBusyAction = "health" | "reconnect" | "ocrTest" | "ensureOcr" | "updateOcr" | null;

export interface DeviceDiagnosticsDrawerProps {
  open: boolean;
  device: FleetDeviceItem;
  streamStatus: string;
  telemetry?: ScrcpyTelemetry | null;
  screenSummary?: ScrcpyScreenSummary | null;
  ocrTriggerSeq?: number;
  onClose: () => void;
  onOpenInspector: () => void;
}

function formatClockTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function DeviceDiagnosticsDrawer({
  open,
  device,
  streamStatus,
  telemetry = null,
  screenSummary = null,
  ocrTriggerSeq = 0,
  onClose,
  onOpenInspector,
}: DeviceDiagnosticsDrawerProps) {
  const { t } = useI18n();
  const { refreshDevices, pushToast } = useAppStore();

  const [busyAction, setBusyAction] = useState<DiagBusyAction>(null);
  const [healthMap, setHealthMap] = useState<Record<string, HealthEntry>>({});
  const [healthErrorMap, setHealthErrorMap] = useState<Record<string, string>>({});
  const [ocrResultMap, setOcrResultMap] = useState<Record<string, OcrTestSnapshot>>({});
  const [ocrErrorMap, setOcrErrorMap] = useState<Record<string, string>>({});
  const [textFilter, setTextFilter] = useState("");
  const [copiedEntryId, setCopiedEntryId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const busyTokenRef = useRef(0);
  const lastOcrTriggerRef = useRef(ocrTriggerSeq);
  const deviceId = device.deviceId;

  const beginAction = useCallback((action: Exclude<DiagBusyAction, null>) => {
    busyTokenRef.current += 1;
    setBusyAction(action);
    return busyTokenRef.current;
  }, []);

  const endAction = useCallback((token: number) => {
    if (busyTokenRef.current === token) {
      setBusyAction(null);
    }
  }, []);

  const runHealthCheck = useCallback(
    async (targetId: string, opts?: { silent?: boolean }) => {
      const token = beginAction("health");
      try {
        const payload = await api.getDeviceHealth(targetId);
        setHealthMap((prev) => ({
          ...prev,
          [targetId]: { payload, checkedAt: Date.now() },
        }));
        setHealthErrorMap((prev) => {
          if (!(targetId in prev)) return prev;
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
        void refreshDevices();
        if (!opts?.silent) {
          if (payload.adbState === "unauthorized") {
            pushToast(t("devices.diag.healthUnauthorized"), { tone: "warn" });
          } else {
            pushToast(
              t("devices.diag.healthStatus", {
                state:
                  payload.adbState === "online"
                    ? t("devices.diag.online")
                    : payload.adbState === "offline"
                      ? t("devices.diag.offline")
                      : payload.adbState,
              }),
              {
                tone: payload.adbState === "online" ? "success" : "danger",
              },
            );
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setHealthErrorMap((prev) => ({ ...prev, [targetId]: message }));
        if (!opts?.silent) {
          pushToast(t("devices.diag.healthFailed"), {
            tone: "danger",
            detail: message,
          });
        }
      } finally {
        endAction(token);
      }
    },
    [beginAction, endAction, pushToast, refreshDevices, t],
  );

  const runOcrTest = useCallback(
    async (targetId: string) => {
      const token = beginAction("ocrTest");
      setOcrErrorMap((prev) => {
        if (!(targetId in prev)) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
      try {
        const res = await api.testDeviceOcr(targetId);
        const degraded = Boolean(res.warnings?.find((w) => w.code === "NO_COORDINATES"));
        const engine = res.engine ? `${res.engine.provider}/${res.engine.name}` : res.backend;
        const stamp = Date.now();
        const nodes: OcrTextEntry[] = res.nodes
          .map((n) => n.text.trim())
          .filter(Boolean)
          .map((text, idx) => ({ id: `node-${stamp}-${idx}`, text }));
        const unpositionedText: OcrTextEntry[] = (res.unpositionedText ?? [])
          .map((s) => s.trim())
          .filter(Boolean)
          .map((text, idx) => ({ id: `plain-${stamp}-${idx}`, text }));

        setOcrResultMap((prev) => ({
          ...prev,
          [targetId]: {
            engine,
            latencyMs: res.latencyMs,
            nodeCount: res.nodeCount,
            noCoordinates: degraded,
            nodes,
            unpositionedText,
            testedAt: stamp,
          },
        }));
        setTextFilter("");
        if (degraded) {
          pushToast(t("devices.diag.ocrNoCoordsToast"), { tone: "warn" });
        } else {
          pushToast(t("devices.diag.ocrSuccessToast", { count: res.nodeCount }), {
            tone: "success",
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setOcrErrorMap((prev) => ({ ...prev, [targetId]: message }));
        pushToast(t("devices.diag.ocrFailedToast"), {
          tone: "danger",
          detail: message,
        });
      } finally {
        endAction(token);
      }
    },
    [beginAction, endAction, pushToast, t],
  );

  const handleReconnect = async () => {
    if (busyAction !== null) return;
    const token = beginAction("reconnect");
    try {
      await api.connectDevice(deviceId);
      pushToast(t("devices.diag.reconnectSuccess"), { tone: "success" });
      endAction(token);
      await runHealthCheck(deviceId, { silent: true });
    } catch (err) {
      pushToast(t("devices.diag.reconnectFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
      endAction(token);
    }
  };

  const handleEnsureOcr = async (forceRestart: boolean) => {
    if (busyAction !== null) return;
    const token = beginAction(forceRestart ? "updateOcr" : "ensureOcr");
    try {
      const res = await api.ensureDeviceOcr(deviceId, forceRestart);
      if (forceRestart) {
        pushToast(t("devices.diag.ocrUpdated"), { tone: "success", detail: res.host });
      } else {
        pushToast(t("devices.diag.ocrReady"), { tone: "success" });
      }
      endAction(token);
      await runHealthCheck(deviceId, { silent: true });
    } catch (err) {
      pushToast(
        forceRestart ? t("devices.diag.ocrRestartFailed") : t("devices.diag.ocrStartFailed"),
        {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        },
      );
      endAction(token);
    }
  };

  useEffect(() => {
    if (!open || !deviceId) return;
    setTextFilter("");
    void runHealthCheck(deviceId, { silent: true });
  }, [open, deviceId, runHealthCheck]);

  useEffect(() => {
    if (ocrTriggerSeq === lastOcrTriggerRef.current) return;
    lastOcrTriggerRef.current = ocrTriggerSeq;
    if (open && deviceId) {
      void runOcrTest(deviceId);
    }
  }, [ocrTriggerSeq, open, deviceId, runOcrTest]);

  const healthEntry = healthMap[deviceId];
  const health = healthEntry?.payload ?? null;
  const policyReleaseAt = health?.scrcpy?.policy.releaseAt ?? 0;

  // 仅当抽屉打开且策略处于空闲释放倒计时时按秒刷新，避免静态抽屉无效重渲染
  useEffect(() => {
    if (!open || policyReleaseAt <= Date.now()) {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= policyReleaseAt) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, policyReleaseAt]);
  const healthError = healthErrorMap[deviceId];
  const ocrResult = ocrResultMap[deviceId] ?? null;
  const ocrError = ocrErrorMap[deviceId];

  const resolvedConnState: "online" | "unauthorized" | "offline" | "unknown" = health
    ? health.adbState === "online" ||
      health.adbState === "unauthorized" ||
      health.adbState === "offline"
      ? health.adbState
      : "unknown"
    : device.connectionStatus === "online"
      ? "online"
      : device.connectionStatus === "error"
        ? "offline"
        : "unknown";

  const connTone =
    resolvedConnState === "online"
      ? "success"
      : resolvedConnState === "unauthorized"
        ? "warn"
        : resolvedConnState === "offline"
          ? "danger"
          : "neutral";

  const connStatusLabel =
    busyAction === "health" && !health
      ? t("devices.diag.checking")
      : resolvedConnState === "online"
        ? t("devices.diag.online")
        : resolvedConnState === "unauthorized"
          ? t("devices.diag.unauthorized")
          : resolvedConnState === "offline"
            ? t("devices.diag.offline")
            : t("devices.diag.unchecked");

  const activeLease = health ? health.lease : device.lease;
  const scrcpyRunning = health ? health.scrcpyRunning : device.scrcpyRunning;
  const castValue =
    device.platform === "android"
      ? scrcpyRunning
        ? t("devices.diag.castRunning")
        : t("devices.diag.castIdle")
      : streamStatus;

  const connErrorDetail =
    resolvedConnState !== "online"
      ? (healthError ??
        (device.platform === "ios" ? health?.ocrError : undefined) ??
        device.lastError)
      : healthError;

  const ocrReady = health ? health.ocrOk : null;
  const ocrTone = ocrReady === true ? "success" : ocrReady === false ? "danger" : "neutral";
  const ocrStatusLabel =
    busyAction === "health" && !health
      ? t("devices.diag.checking")
      : ocrReady === true
        ? health?.ocrLatencyMs !== undefined
          ? t("devices.diag.ocrReadyBadge", { ms: health.ocrLatencyMs })
          : t("devices.diag.online")
        : ocrReady === false
          ? t("devices.diag.ocrNotReady")
          : t("devices.diag.unchecked");

  const ocrEndpointDisplay = health
    ? device.platform === "ios"
      ? "Swipt Vision"
      : `${health.ocrHost}:${health.ocrPort}`
    : "—";

  const ocrLatencyDisplay =
    health?.ocrOk && health.ocrLatencyMs !== undefined ? `${health.ocrLatencyMs} ms` : "—";

  const filteredNodes = useMemo(() => {
    if (!ocrResult) return [];
    const q = textFilter.trim().toLowerCase();
    if (!q) return ocrResult.nodes;
    return ocrResult.nodes.filter((item) => item.text.toLowerCase().includes(q));
  }, [ocrResult, textFilter]);

  const filteredUnpositioned = useMemo(() => {
    if (!ocrResult) return [];
    const q = textFilter.trim().toLowerCase();
    if (!q) return ocrResult.unpositionedText;
    return ocrResult.unpositionedText.filter((item) => item.text.toLowerCase().includes(q));
  }, [ocrResult, textFilter]);

  const totalTextCount = ocrResult ? ocrResult.nodes.length + ocrResult.unpositionedText.length : 0;

  const handleCopyTextEntry = (entry: OcrTextEntry) => {
    void navigator.clipboard?.writeText(entry.text).then(() => {
      setCopiedEntryId(entry.id);
      const preview = entry.text.length > 24 ? `${entry.text.slice(0, 24)}…` : entry.text;
      pushToast(t("devices.diag.copiedTextToast", { text: preview }), { tone: "success" });
      window.setTimeout(() => {
        setCopiedEntryId((prev) => (prev === entry.id ? null : prev));
      }, 1200);
    });
  };

  const handleCopyAllText = () => {
    if (!ocrResult) return;
    const allTexts = [
      ...ocrResult.nodes.map((n) => n.text),
      ...ocrResult.unpositionedText.map((n) => n.text),
    ];
    if (allTexts.length === 0) return;
    void navigator.clipboard?.writeText(allTexts.join("\n")).then(() => {
      pushToast(t("devices.diag.copiedAllToast", { count: allTexts.length }), { tone: "success" });
    });
  };

  const shouldPrioritizeStartOcr = device.platform === "android" && ocrReady === false;

  return (
    <Drawer
      open={open}
      title={t("devices.stage.diagExpandTitle")}
      subtitle={
        <div className="pl-diag-header-sub">
          <div className="pl-diag-summary-identity">
            <strong className="pl-diag-summary-name">{device.name}</strong>
            <Badge tone={device.platform === "android" ? "success" : "info"}>
              {device.platform === "android"
                ? t("devices.diag.platformAndroid")
                : t("devices.diag.platformIos")}
            </Badge>
          </div>
          <div className="pl-diag-summary-meta">
            <span
              className="pl-diag-addr mono"
              title={`${device.deviceId} · ${health?.transportAddr || device.transportAddr}`}
            >
              {device.deviceId} · {health?.transportAddr || device.transportAddr}
            </span>
            <CopyButton
              variant="ghost"
              size="sm"
              iconSize={12}
              value={health?.transportAddr || device.transportAddr}
              label={t("devices.diag.copyAddr")}
              onCopied={(addr) =>
                pushToast(t("devices.diag.copiedAddr"), { tone: "success", detail: addr })
              }
            />
            {healthEntry && (
              <span className="pl-diag-checked-at tabular">
                {t("devices.diag.lastChecked", { time: formatClockTime(healthEntry.checkedAt) })}
              </span>
            )}
          </div>
        </div>
      }
      headerActions={
        <Button
          size="sm"
          disabled={busyAction !== null}
          onClick={() => void runHealthCheck(deviceId)}
        >
          <RefreshCw size={12} className={busyAction === "health" ? "pl-spin" : undefined} />
          {busyAction === "health" ? t("devices.diag.checking") : t("devices.diag.recheckAll")}
        </Button>
      }
      elevated
      onClose={onClose}
    >
      <div className="pl-diag-drawer-body">
        {/* 卡片一：连接与投屏通道 */}
        <section
          className="pl-diag-card"
          data-tone={
            resolvedConnState === "offline"
              ? "danger"
              : resolvedConnState === "unauthorized"
                ? "warn"
                : undefined
          }
        >
          <header className="pl-diag-card-head">
            <div className="pl-diag-card-title-group">
              <span className="pl-diag-card-icon" data-tone={connTone} aria-hidden="true">
                <Wifi size={14} />
              </span>
              <h4 className="pl-diag-card-title">{t("devices.diag.sectionConnTitle")}</h4>
            </div>
            <Badge tone={connTone} dot pulse={busyAction === "health"}>
              {connStatusLabel}
            </Badge>
          </header>

          <div className="pl-diag-kv-grid">
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldTransport")}</span>
              <span className="pl-diag-kv-value">{connStatusLabel}</span>
            </div>
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldCast")}</span>
              <span className="pl-diag-kv-value" title={castValue}>
                {castValue}
              </span>
            </div>
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldLease")}</span>
              <span
                className="pl-diag-kv-value"
                title={
                  activeLease
                    ? t("devices.diag.leaseBusy", { owner: activeLease.ownerLabel })
                    : t("devices.diag.leaseIdle")
                }
              >
                {activeLease
                  ? t("devices.diag.leaseBusy", { owner: activeLease.ownerLabel })
                  : t("devices.diag.leaseIdle")}
              </span>
            </div>
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldAddr")}</span>
              <span
                className="pl-diag-kv-value mono"
                title={health?.transportAddr || device.transportAddr}
              >
                {health?.transportAddr || device.transportAddr}
              </span>
            </div>
            {device.platform === "android" && telemetry && (
              <>
                <div className="pl-diag-kv-cell">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldCodec")}</span>
                  <span className="pl-diag-kv-value mono">
                    {telemetry.codec.toUpperCase()} · {telemetry.hwAccel}
                  </span>
                </div>
                <div className="pl-diag-kv-cell">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldFps")}</span>
                  <span className="pl-diag-kv-value tabular">
                    {telemetry.renderedFps} FPS
                    {telemetry.decodedFps !== telemetry.renderedFps
                      ? ` (${t("devices.diag.fpsDecoded", { fps: telemetry.decodedFps })})`
                      : ""}
                  </span>
                </div>
                <div className="pl-diag-kv-cell">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldDecodeLatency")}</span>
                  <span className="pl-diag-kv-value tabular">
                    {t("devices.diag.latencyQueue", {
                      ms: telemetry.decodeLatencyMs,
                      queue: telemetry.decodeQueueSize,
                    })}
                  </span>
                </div>
                <div className="pl-diag-kv-cell">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldDrops")}</span>
                  <span className="pl-diag-kv-value tabular">
                    {t("devices.diag.dropsResets", {
                      drops: telemetry.droppedQueue + telemetry.droppedRender,
                      queue: telemetry.droppedQueue,
                      render: telemetry.droppedRender,
                      resets: telemetry.decoderResets,
                    })}
                  </span>
                </div>
                <div className="pl-diag-kv-cell">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldRenderCadence")}</span>
                  <span className="pl-diag-kv-value tabular">
                    {t("devices.diag.renderCadence", {
                      avg: telemetry.renderIntervalMs,
                      max: telemetry.renderIntervalMaxMs,
                      cost: telemetry.drawCostMs,
                    })}
                  </span>
                </div>
              </>
            )}
            {device.platform === "android" && health?.scrcpy && (
              <>
                <div className="pl-diag-kv-cell pl-diag-kv-cell--full">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldServerEncoding")}</span>
                  <span
                    className="pl-diag-kv-value mono tabular"
                    title={`${health.scrcpy.params.maxSize}p · ${health.scrcpy.params.maxFps}fps · ${(health.scrcpy.params.videoBitRate / 1_000_000).toFixed(1)}M · GOP ${health.scrcpy.params.iFrameInterval}s`}
                  >
                    {health.scrcpy.params.maxSize}p · {health.scrcpy.params.maxFps}fps ·{" "}
                    {(health.scrcpy.params.videoBitRate / 1_000_000).toFixed(1)}M · GOP{" "}
                    {health.scrcpy.params.iFrameInterval}s (
                    {health.scrcpy.params.source === "override"
                      ? t("devices.diag.paramSourceOverride")
                      : t("devices.diag.paramSourceGlobal")}
                    )
                  </span>
                </div>
                <div className="pl-diag-kv-cell pl-diag-kv-cell--full">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldPolicy")}</span>
                  <span
                    className="pl-diag-kv-value mono tabular"
                    title={health.scrcpy.policy.reason}
                  >
                    {health.scrcpy.policy.mode}
                    {health.scrcpy.policy.holds.length > 0
                      ? ` · ${t("devices.diag.policyHolds", { count: health.scrcpy.policy.holds.length })}`
                      : health.scrcpy.policy.releaseAt > nowMs
                        ? ` · ${t("devices.diag.policyReleaseIn", { sec: Math.max(1, Math.ceil((health.scrcpy.policy.releaseAt - nowMs) / 1000)) })}`
                        : ""}
                  </span>
                </div>
                <div className="pl-diag-kv-cell pl-diag-kv-cell--full">
                  <span className="pl-diag-kv-label">{t("devices.diag.fieldChannel")}</span>
                  <span className="pl-diag-kv-value mono tabular">
                    {t("devices.diag.channelSummary", {
                      viewers: health.scrcpy.channel.viewerCount,
                      gop: health.scrcpy.channel.gopFrames,
                      drops: health.scrcpy.channel.backpressureDrops,
                    })}
                    {health.scrcpy.channel.wsBufferedBytes > 0
                      ? ` · ${t("devices.diag.channelBuffered", { kb: Math.round(health.scrcpy.channel.wsBufferedBytes / 1024) })}`
                      : ""}
                  </span>
                </div>
              </>
            )}
          </div>

          {device.platform === "android" &&
            (screenSummary?.note || health?.scrcpy?.channel.screenSummary.note) && (
              <FormErrorBanner
                tone="warn"
                scrollIntoView={false}
                message={`${t("devices.diag.fieldScreenGuard")}: ${screenSummary?.note || health?.scrcpy?.channel.screenSummary.note}`}
              />
            )}

          {resolvedConnState === "unauthorized" && (
            <FormErrorBanner
              tone="warn"
              scrollIntoView={false}
              message={
                device.platform === "ios"
                  ? t("devices.diag.unauthHintIos")
                  : t("devices.diag.unauthHintAndroid")
              }
            />
          )}

          {connErrorDetail && resolvedConnState !== "unauthorized" && (
            <FormErrorBanner scrollIntoView={false}>
              <span className="mono">{connErrorDetail}</span>
            </FormErrorBanner>
          )}

          <div className="pl-diag-actions">
            <Button
              size="sm"
              variant={resolvedConnState === "offline" ? "primary" : "default"}
              disabled={busyAction !== null}
              onClick={() => void handleReconnect()}
            >
              <Link2 size={12} />
              {busyAction === "reconnect"
                ? t("devices.diag.reconnecting")
                : t("devices.diag.reconnectBtn")}
            </Button>
          </div>
        </section>

        {/* 卡片二：OCR 文字识别服务 */}
        <section className="pl-diag-card" data-tone={ocrReady === false ? "danger" : undefined}>
          <header className="pl-diag-card-head">
            <div className="pl-diag-card-title-group">
              <span className="pl-diag-card-icon" data-tone={ocrTone} aria-hidden="true">
                <ScanText size={14} />
              </span>
              <h4 className="pl-diag-card-title">{t("devices.diag.sectionOcrTitle")}</h4>
            </div>
            <Badge tone={ocrTone} dot pulse={busyAction === "health"}>
              {ocrStatusLabel}
            </Badge>
          </header>

          <div className="pl-diag-kv-grid">
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldOcrEndpoint")}</span>
              <span className="pl-diag-kv-value mono" title={ocrEndpointDisplay}>
                {ocrEndpointDisplay}
              </span>
            </div>
            <div className="pl-diag-kv-cell">
              <span className="pl-diag-kv-label">{t("devices.diag.fieldOcrLatency")}</span>
              <span className="pl-diag-kv-value tabular">{ocrLatencyDisplay}</span>
            </div>
          </div>

          {ocrReady === false && (
            <FormErrorBanner scrollIntoView={false}>
              <div className="pl-diag-alert-stack">
                {health?.ocrError && <span className="mono">{health.ocrError}</span>}
                {device.platform === "android" && (
                  <span>{t("devices.diag.ocrStartHintAndroid")}</span>
                )}
              </div>
            </FormErrorBanner>
          )}

          <div className="pl-diag-actions">
            {shouldPrioritizeStartOcr ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleEnsureOcr(false)}
                >
                  <Sparkles size={12} />
                  {busyAction === "ensureOcr"
                    ? t("common.processing")
                    : t("devices.diag.ensureOcr")}
                </Button>
                <Button
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runOcrTest(deviceId)}
                >
                  <Search size={12} />
                  {busyAction === "ocrTest" ? t("common.processing") : t("devices.diag.testOcr")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busyAction !== null}
                  onClick={() => void handleEnsureOcr(true)}
                >
                  <RefreshCw size={12} />
                  {busyAction === "updateOcr"
                    ? t("common.processing")
                    : t("devices.diag.updateOcr")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busyAction !== null}
                  onClick={() => void runOcrTest(deviceId)}
                >
                  <Search size={12} />
                  {busyAction === "ocrTest" ? t("common.processing") : t("devices.diag.testOcr")}
                </Button>
                {device.platform === "android" && (
                  <>
                    <Button
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleEnsureOcr(false)}
                    >
                      <Sparkles size={12} />
                      {busyAction === "ensureOcr"
                        ? t("common.processing")
                        : t("devices.diag.ensureOcr")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyAction !== null}
                      onClick={() => void handleEnsureOcr(true)}
                    >
                      <RefreshCw size={12} />
                      {busyAction === "updateOcr"
                        ? t("common.processing")
                        : t("devices.diag.updateOcr")}
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </section>

        {/* 区块三：文字识别测试结果 */}
        <section className="pl-diag-card pl-diag-result-card">
          <header className="pl-diag-card-head">
            <div className="pl-diag-card-title-group">
              <h4 className="pl-diag-card-title">{t("devices.diag.sectionResultTitle")}</h4>
              {ocrResult && (
                <span className="muted tabular pl-text-xs">
                  {formatClockTime(ocrResult.testedAt)}
                </span>
              )}
            </div>
            {ocrResult && (
              <div className="pl-row pl-gap-1">
                {totalTextCount > 0 && (
                  <Button size="sm" variant="ghost" onClick={handleCopyAllText}>
                    <Copy size={12} />
                    {t("devices.diag.copyAllText")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onClose();
                    onOpenInspector();
                  }}
                >
                  <Crosshair size={12} />
                  {t("devices.diag.openInspector")}
                </Button>
              </div>
            )}
          </header>

          {busyAction === "ocrTest" ? (
            <div className="pl-diag-ocr-loading">
              <div className="pl-row pl-gap-2 pl-text-sm">
                <RefreshCw size={13} className="pl-spin" />
                <span className="secondary">{t("devices.diag.runningOcr")}</span>
              </div>
              <Skeleton rows={4} />
            </div>
          ) : ocrError ? (
            <FormErrorBanner scrollIntoView={false}>
              <span className="mono">{ocrError}</span>
            </FormErrorBanner>
          ) : ocrResult ? (
            <div className="pl-diag-result-body">
              <div className="pl-diag-metrics-strip">
                <div className="pl-diag-metric">
                  <span className="pl-diag-metric-label">{t("devices.diag.metricEngine")}</span>
                  <span className="pl-diag-metric-val mono" title={ocrResult.engine}>
                    {ocrResult.engine}
                  </span>
                </div>
                <div className="pl-diag-metric">
                  <span className="pl-diag-metric-label">{t("devices.diag.metricLatency")}</span>
                  <span className="pl-diag-metric-val tabular">{ocrResult.latencyMs} ms</span>
                </div>
                <div className="pl-diag-metric">
                  <span className="pl-diag-metric-label">{t("devices.diag.metricNodes")}</span>
                  <span className="pl-diag-metric-val tabular">{ocrResult.nodeCount}</span>
                </div>
              </div>

              {ocrResult.noCoordinates && (
                <FormErrorBanner
                  tone="warn"
                  scrollIntoView={false}
                  message={t("devices.diag.ocrNoCoordsToast")}
                />
              )}

              {totalTextCount > 6 && (
                <SearchInput
                  size="sm"
                  value={textFilter}
                  placeholder={t("devices.diag.filterPlaceholder")}
                  ariaLabel={t("devices.diag.filterPlaceholder")}
                  onChange={setTextFilter}
                />
              )}

              {totalTextCount === 0 ? (
                <div className="pl-diag-ocr-none muted">{t("devices.diag.noTextDetected")}</div>
              ) : filteredNodes.length === 0 && filteredUnpositioned.length === 0 ? (
                <div className="pl-diag-ocr-none muted">{t("devices.diag.filterEmpty")}</div>
              ) : (
                <div className="pl-diag-ocr-scroll">
                  {filteredNodes.length > 0 && (
                    <div className="pl-diag-ocr-chips">
                      {filteredNodes.map((entry) => {
                        const copied = copiedEntryId === entry.id;
                        return (
                          <Button
                            key={entry.id}
                            variant="ghost"
                            size="sm"
                            className="pl-diag-text-chip"
                            data-copied={copied ? "true" : undefined}
                            title={t("devices.diag.clickToCopyHint")}
                            onClick={() => handleCopyTextEntry(entry)}
                          >
                            <span className="pl-diag-text-chip-label">{entry.text}</span>
                            {copied ? (
                              <Check size={11} className="pl-diag-text-chip-icon" />
                            ) : (
                              <Copy size={11} className="pl-diag-text-chip-icon" />
                            )}
                          </Button>
                        );
                      })}
                    </div>
                  )}

                  {filteredUnpositioned.length > 0 && (
                    <div className="pl-diag-unpositioned">
                      <div className="pl-diag-unpositioned-head">
                        {t("devices.diag.unpositionedLabel", {
                          count: filteredUnpositioned.length,
                        })}
                      </div>
                      <div className="pl-diag-ocr-chips">
                        {filteredUnpositioned.map((entry) => {
                          const copied = copiedEntryId === entry.id;
                          return (
                            <Button
                              key={entry.id}
                              variant="ghost"
                              size="sm"
                              className="pl-diag-text-chip pl-diag-text-chip--muted"
                              data-copied={copied ? "true" : undefined}
                              title={t("devices.diag.clickToCopyHint")}
                              onClick={() => handleCopyTextEntry(entry)}
                            >
                              <span className="pl-diag-text-chip-label">{entry.text}</span>
                              {copied ? (
                                <Check size={11} className="pl-diag-text-chip-icon" />
                              ) : (
                                <Copy size={11} className="pl-diag-text-chip-icon" />
                              )}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {totalTextCount > 0 && (
                <div className="pl-diag-result-foot muted">{t("devices.diag.clickToCopyHint")}</div>
              )}
            </div>
          ) : (
            <EmptyState
              surface="dashed"
              iconTone="accent"
              icon={<ScanText size={18} />}
              title={t("devices.diag.resultEmptyTitle")}
              detail={t("devices.diag.resultEmptyDetail")}
              action={
                <Button
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runOcrTest(deviceId)}
                >
                  <Search size={12} />
                  {t("devices.diag.runOcrNow")}
                </Button>
              }
            />
          )}
        </section>
      </div>
    </Drawer>
  );
}
