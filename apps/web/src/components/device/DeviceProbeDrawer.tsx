import type { DevicePlatform } from "@pilot/contracts";
import {
  AlertTriangle,
  AppWindow,
  Check,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  Link2,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { DeviceForegroundPayload } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import { Badge, Button, Drawer, Skeleton } from "../ui/index.js";

const RECENT_URLS_STORAGE_KEY = "pilotlight.probe.recentUrls";
const MAX_RECENT_URLS = 6;

function loadRecentUrls(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_URLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .slice(0, MAX_RECENT_URLS);
  } catch {
    return [];
  }
}

function saveRecentUrls(urls: string[]): void {
  try {
    window.localStorage.setItem(RECENT_URLS_STORAGE_KEY, JSON.stringify(urls));
  } catch {
    // ignore storage errors
  }
}

export interface DeviceProbeDrawerProps {
  open: boolean;
  deviceId: string;
  platform: DevicePlatform;
  onClose: () => void;
  onInsertCode?: (snippet: string, label?: string) => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "warn" | "danger"; detail?: string },
  ) => void;
}

export function DeviceProbeDrawer({
  open,
  deviceId,
  platform,
  onClose,
  onInsertCode,
  onNotify,
}: DeviceProbeDrawerProps) {
  const { t, locale } = useI18n();
  const [loading, setLoading] = useState(false);
  const [foregroundInfo, setForegroundInfo] = useState<DeviceForegroundPayload | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const [deepLinkUrl, setDeepLinkUrl] = useState("");
  const [openingUrl, setOpeningUrl] = useState(false);
  const [recentUrls, setRecentUrls] = useState<string[]>(() => loadRecentUrls());

  const fetchForeground = useCallback(async () => {
    if (!deviceId) return;
    setLoading(true);
    setProbeError(null);
    try {
      const info = await api.getDeviceForeground(deviceId);
      setForegroundInfo(info);
      setCheckedAt(Date.now());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setProbeError(msg);
      onNotify?.(t("devices.console.probeFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify, t]);

  useEffect(() => {
    if (!deviceId) return;
    setForegroundInfo(null);
    setProbeError(null);
    setCheckedAt(null);
  }, [deviceId]);

  useEffect(() => {
    if (!open || !deviceId) return;
    void fetchForeground();
  }, [open, deviceId, fetchForeground]);

  const markCopied = useCallback((field: string) => {
    setCopiedField(field);
    window.setTimeout(() => {
      setCopiedField((cur) => (cur === field ? null : cur));
    }, 1600);
  }, []);

  const copyValue = useCallback(
    (field: string, text: string, toastTitle: string) => {
      void navigator.clipboard?.writeText(text).then(() => {
        markCopied(field);
        onNotify?.(toastTitle, { tone: "success", detail: text });
      });
    },
    [markCopied, onNotify],
  );

  const startAppSnippet = foregroundInfo?.packageName
    ? `await ctx.device.app.start(${JSON.stringify(foregroundInfo.packageName)});`
    : "";

  const openUrlSnippet = deepLinkUrl.trim()
    ? `await ctx.device.openUrl(${JSON.stringify(deepLinkUrl.trim())});`
    : "";

  const handleCopyStartApp = () => {
    if (!foregroundInfo?.packageName || !startAppSnippet) return;
    void navigator.clipboard?.writeText(startAppSnippet);
    markCopied("startApp");
    if (onInsertCode) {
      onInsertCode(startAppSnippet, foregroundInfo.packageName);
    } else {
      onNotify?.(t("devices.console.copiedStartAppToast"), {
        tone: "success",
        detail: startAppSnippet,
      });
    }
  };

  const handleCopyOpenUrl = () => {
    if (!openUrlSnippet) return;
    void navigator.clipboard?.writeText(openUrlSnippet);
    markCopied("openUrl");
    if (onInsertCode) {
      onInsertCode(openUrlSnippet, deepLinkUrl.trim());
    } else {
      onNotify?.(t("devices.probe.copiedOpenUrlToast"), {
        tone: "success",
        detail: openUrlSnippet,
      });
    }
  };

  const handleOpenDeepLink = async (overrideUrl?: string) => {
    const target = (overrideUrl ?? deepLinkUrl).trim();
    if (!target || openingUrl) return;
    if (overrideUrl) setDeepLinkUrl(overrideUrl);
    setOpeningUrl(true);
    try {
      await api.openDeviceUrl(deviceId, {
        url: target,
        packageName: foregroundInfo?.packageName || undefined,
      });
      setRecentUrls((prev) => {
        const next = [target, ...prev.filter((u) => u !== target)].slice(0, MAX_RECENT_URLS);
        saveRecentUrls(next);
        return next;
      });
      onNotify?.(t("devices.console.deepLinkSent"), { tone: "success", detail: target });
    } catch (err) {
      onNotify?.(t("devices.console.deepLinkFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOpeningUrl(false);
    }
  };

  const clearRecentUrls = () => {
    setRecentUrls([]);
    saveRecentUrls([]);
  };

  const checkedTimeText = checkedAt
    ? new Date(checkedAt).toLocaleTimeString(locale, { hour12: false })
    : null;

  const hasForegroundData = Boolean(
    foregroundInfo &&
      (foregroundInfo.packageName || foregroundInfo.activity || foregroundInfo.component),
  );

  return (
    <Drawer
      open={open}
      title={t("devices.console.probeHeading")}
      subtitle={
        <span className="pl-row" style={{ gap: 6 }}>
          <span className="mono">{deviceId}</span>
          <Badge tone={platform === "ios" ? "info" : "success"}>{formatPlatform(platform)}</Badge>
        </span>
      }
      headerActions={
        <Button size="sm" disabled={loading} onClick={() => void fetchForeground()}>
          <RefreshCw size={12} className={loading ? "pl-spin" : undefined} />
          {t("devices.console.refresh")}
        </Button>
      }
      elevated
      onClose={onClose}
    >
      <section className="pl-probe-drawer-body" aria-label={t("devices.console.probeAria")}>
        {/* 顶部状态摘要栏 */}
        <div className="pl-diag-summary">
          <div className="pl-between" style={{ gap: 8 }}>
            <Badge
              tone={
                loading ? "info" : probeError ? "danger" : hasForegroundData ? "success" : "neutral"
              }
              dot
              pulse={loading}
            >
              {loading
                ? t("devices.probe.statusLoading")
                : probeError
                  ? t("devices.probe.statusError")
                  : t("devices.probe.statusReady")}
            </Badge>
            {checkedTimeText && (
              <span className="pl-row muted" style={{ gap: 4, fontSize: 11.5 }}>
                <Clock size={11} aria-hidden="true" />
                <span className="tabular">
                  {t("devices.probe.checkedAt", { time: checkedTimeText })}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* 前台应用信息卡片 */}
        <article className="pl-diag-card" data-tone={probeError ? "danger" : undefined}>
          <div className="pl-diag-card-head">
            <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
              <span className="pl-diag-card-icon" data-tone={probeError ? "danger" : "info"}>
                <AppWindow size={14} />
              </span>
              <strong style={{ fontSize: 13 }}>{t("devices.probe.foregroundCardTitle")}</strong>
            </div>
            {foregroundInfo?.packageName && (
              <Button size="sm" onClick={handleCopyStartApp}>
                {copiedField === "startApp" ? <Check size={12} /> : <Code2 size={12} />}
                {copiedField === "startApp"
                  ? t("devices.probe.copiedBtn")
                  : onInsertCode
                    ? t("devices.probe.insertStartAppBtn")
                    : t("devices.console.copyStartAppBtn")}
              </Button>
            )}
          </div>

          {loading && !foregroundInfo && !probeError ? (
            <Skeleton rows={3} />
          ) : probeError ? (
            <div className="pl-diag-alert" data-tone="danger">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, marginBottom: 2 }}>
                  {t("devices.probe.errorTitle")}
                </div>
                <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-word" }}>
                  {probeError}
                </div>
              </div>
              <Button size="sm" onClick={() => void fetchForeground()}>
                <RefreshCw size={12} /> {t("devices.probe.retryBtn")}
              </Button>
            </div>
          ) : hasForegroundData && foregroundInfo ? (
            <div className="pl-probe-fields">
              <div className="pl-probe-kv-item">
                <div className="pl-probe-kv-label">{t("devices.console.probePackage")}</div>
                <div className="pl-probe-row">
                  <code
                    className="mono pl-probe-val"
                    title={foregroundInfo.packageName || undefined}
                  >
                    {foregroundInfo.packageName || t("devices.console.probeUnknown")}
                  </code>
                  {foregroundInfo.packageName && (
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      title={t("devices.console.copyPkgTitle")}
                      aria-label={t("devices.console.copyPkgTitle")}
                      onClick={() =>
                        copyValue(
                          "pkg",
                          foregroundInfo.packageName,
                          t("devices.console.copiedPkgToast"),
                        )
                      }
                    >
                      {copiedField === "pkg" ? <Check size={12} /> : <Copy size={12} />}
                    </Button>
                  )}
                </div>
              </div>

              {foregroundInfo.activity && (
                <div className="pl-probe-kv-item">
                  <div className="pl-probe-kv-label">Activity</div>
                  <div className="pl-probe-row">
                    <code className="mono pl-probe-val" title={foregroundInfo.activity}>
                      {foregroundInfo.activity}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      title={t("devices.console.copyComponentTitle")}
                      aria-label={t("devices.console.copyComponentTitle")}
                      onClick={() =>
                        copyValue(
                          "activity",
                          foregroundInfo.activity,
                          t("devices.console.copiedActivityToast"),
                        )
                      }
                    >
                      {copiedField === "activity" ? <Check size={12} /> : <Copy size={12} />}
                    </Button>
                  </div>
                </div>
              )}

              {foregroundInfo.component && foregroundInfo.component !== foregroundInfo.activity && (
                <div className="pl-probe-kv-item">
                  <div className="pl-probe-kv-label">{t("devices.probe.componentLabel")}</div>
                  <div className="pl-probe-row">
                    <code className="mono pl-probe-val" title={foregroundInfo.component}>
                      {foregroundInfo.component}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      title={t("devices.console.copyComponentTitle")}
                      aria-label={t("devices.console.copyComponentTitle")}
                      onClick={() =>
                        copyValue(
                          "component",
                          foregroundInfo.component,
                          t("devices.console.copiedActivityToast"),
                        )
                      }
                    >
                      {copiedField === "component" ? <Check size={12} /> : <Copy size={12} />}
                    </Button>
                  </div>
                </div>
              )}

              {startAppSnippet && (
                <div className="pl-probe-snippet">
                  <div className="pl-between" style={{ gap: 6 }}>
                    <span className="muted" style={{ fontSize: 11 }}>
                      {t("devices.probe.snippetTitle")}
                    </span>
                    <button
                      type="button"
                      className="pl-diag-copy-btn"
                      title={
                        copiedField === "startApp"
                          ? t("devices.probe.copiedBtn")
                          : t("devices.console.copyStartAppBtn")
                      }
                      aria-label={t("devices.console.copyStartAppBtn")}
                      onClick={handleCopyStartApp}
                    >
                      {copiedField === "startApp" ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                  <code className="mono pl-probe-snippet-code">{startAppSnippet}</code>
                </div>
              )}
            </div>
          ) : (
            <div className="pl-diag-ocr-empty">
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{t("devices.probe.emptyTitle")}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("devices.probe.emptyDetail")}
              </div>
            </div>
          )}
        </article>

        {/* DeepLink / URL 启动卡片 */}
        <article className="pl-diag-card">
          <div className="pl-diag-card-head">
            <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
              <span className="pl-diag-card-icon" data-tone="neutral">
                <Link2 size={14} />
              </span>
              <strong style={{ fontSize: 13 }}>{t("devices.probe.deepLinkCardTitle")}</strong>
            </div>
          </div>

          <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
            {t("devices.probe.deepLinkCardHint")}
          </p>

          <div className="pl-probe-deeplink-form">
            <input
              className="pl-input mono"
              style={{ flex: 1, fontSize: 12 }}
              value={deepLinkUrl}
              onChange={(e) => setDeepLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleOpenDeepLink();
              }}
              placeholder={t("devices.console.deepLinkPlaceholder")}
              aria-label={t("devices.console.deepLinkAria")}
            />
            <div
              className="pl-row"
              style={{ gap: 6, justifyContent: "space-between", flexWrap: "wrap" }}
            >
              <Button
                size="sm"
                variant="ghost"
                disabled={!deepLinkUrl.trim()}
                onClick={handleCopyOpenUrl}
              >
                {copiedField === "openUrl" ? <Check size={12} /> : <Code2 size={12} />}
                {copiedField === "openUrl"
                  ? t("devices.probe.copiedBtn")
                  : t("devices.probe.copyOpenUrlBtn")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={openingUrl || !deepLinkUrl.trim()}
                onClick={() => void handleOpenDeepLink()}
              >
                <ExternalLink size={12} />
                {openingUrl ? t("devices.probe.openingUrlBtn") : t("devices.console.openUrlBtn")}
              </Button>
            </div>
          </div>

          {recentUrls.length > 0 && (
            <div className="pl-probe-recent">
              <div className="pl-between" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {t("devices.probe.recentUrlsTitle")}
                </span>
                <button type="button" className="pl-inline-action-btn" onClick={clearRecentUrls}>
                  <Trash2 size={11} />
                  <span>{t("devices.probe.clearRecentBtn")}</span>
                </button>
              </div>
              <div className="pl-probe-recent-list">
                {recentUrls.map((url) => (
                  <button
                    key={url}
                    type="button"
                    className="pl-probe-recent-chip mono"
                    title={url}
                    onClick={() => setDeepLinkUrl(url)}
                  >
                    <ExternalLink size={11} style={{ flexShrink: 0 }} />
                    <span>{url}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </article>
      </section>
    </Drawer>
  );
}
