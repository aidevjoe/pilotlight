import type { AppConfigView } from "@pilot/contracts";
import { AlertTriangle, Check, CheckCircle2, Copy, RefreshCw, XCircle } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { OcrTestResult } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { loadOcrTestSample, type OcrSecretsDraft } from "./types.js";

export interface RecognitionSectionProps {
  config: AppConfigView;
  ocrHeadersText: string;
  ocrSecrets: OcrSecretsDraft;
  onChangeConfig: (next: AppConfigView) => void;
  onChangeOcrHeadersText: (next: string) => void;
  onChangeOcrSecrets: (next: OcrSecretsDraft) => void;
  parseOcrHeaders: () => Record<string, string> | null;
}

export function RecognitionSection({
  config,
  ocrHeadersText,
  ocrSecrets,
  onChangeConfig,
  onChangeOcrHeadersText,
  onChangeOcrSecrets,
  parseOcrHeaders,
}: RecognitionSectionProps) {
  const { pushToast } = useAppStore();
  const { t } = useI18n();
  const [ocrTestResult, setOcrTestResult] = useState<OcrTestResult | null>(null);
  const [ocrTesting, setOcrTesting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const ocrUsesApi =
    config.ocr.mode === "api" ||
    config.ocr.platform.android === "api" ||
    config.ocr.platform.ios === "api";

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      pushToast(t("settings.ocr.sampleCopiedToast"), {
        tone: "success",
        detail: text.slice(0, 60),
      });
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    });
  };

  const runOcrConnectionTest = async () => {
    const headers = parseOcrHeaders();
    if (!headers) return;
    setOcrTesting(true);
    try {
      const res = await api.testOcr({
        url: config.ocr.api.url.trim(),
        provider: config.ocr.provider,
        headers,
        timeoutMs: config.ocr.api.timeoutMs,
        coordSpace: config.ocr.api.coordSpace,
        imageBase64: await loadOcrTestSample(),
      });
      setOcrTestResult(res);
      if (!res.ok) {
        pushToast(t("settings.ocrTestConnFailed"), { tone: "danger", detail: res.error?.message });
      } else if (res.hasCoordinates) {
        pushToast(t("settings.ocrTestSuccess", { count: res.nodeCount ?? 0 }), { tone: "success" });
      } else {
        pushToast(t("settings.ocrTestNoCoords"), { tone: "warn" });
      }
    } catch (err) {
      pushToast(t("settings.ocrTestFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOcrTesting(false);
    }
  };

  return (
    <Card title={t("settings.ocr.cardTitle")}>
      <div className="pl-grid pl-grid-3">
        <label className="pl-field">
          <span className="pl-label">{t("settings.ocr.defaultBackend")}</span>
          <select
            className="pl-select"
            value={config.ocr.mode}
            onChange={(e) =>
              onChangeConfig({
                ...config,
                ocr: {
                  ...config.ocr,
                  mode: e.target.value as AppConfigView["ocr"]["mode"],
                },
              })
            }
          >
            <option value="device">{t("settings.ocr.backendDevice")}</option>
            <option value="api">{t("settings.ocr.backendApi")}</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">Android</span>
          <select
            className="pl-select"
            value={config.ocr.platform.android}
            onChange={(e) =>
              onChangeConfig({
                ...config,
                ocr: {
                  ...config.ocr,
                  platform: {
                    ...config.ocr.platform,
                    android: e.target.value as AppConfigView["ocr"]["platform"]["android"],
                  },
                },
              })
            }
          >
            <option value="inherit">{t("settings.ocr.inherit")}</option>
            <option value="device">{t("settings.ocr.androidDevice")}</option>
            <option value="api">OCR API</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">iOS</span>
          <select
            className="pl-select"
            value={config.ocr.platform.ios}
            onChange={(e) =>
              onChangeConfig({
                ...config,
                ocr: {
                  ...config.ocr,
                  platform: {
                    ...config.ocr.platform,
                    ios: e.target.value as AppConfigView["ocr"]["platform"]["ios"],
                  },
                },
              })
            }
          >
            <option value="inherit">{t("settings.ocr.inherit")}</option>
            <option value="device">{t("settings.ocr.iosDevice")}</option>
            <option value="api">OCR API</option>
          </select>
        </label>
      </div>
      <p className="pl-help-text">{t("settings.ocr.helpText")}</p>

      {ocrUsesApi ? (
        <div
          style={{
            marginTop: 8,
            paddingTop: 14,
            borderTop: "1px solid var(--border-subtle)",
            display: "grid",
            gap: 12,
          }}
        >
          <div className="pl-between">
            <span style={{ fontSize: 13, fontWeight: 600 }}>{t("settings.ocr.apiSection")}</span>
            <span className="pl-help-text">{t("settings.ocr.apiCompat")}</span>
          </div>

          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.ocr.apiUrl")}</span>
              <input
                type="url"
                className="pl-input mono"
                placeholder="http://127.0.0.1:8766/ocr"
                value={config.ocr.api.url}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    ocr: {
                      ...config.ocr,
                      api: { ...config.ocr.api, url: e.target.value },
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.ocr.provider")}</span>
              <select
                className="pl-select"
                value={config.ocr.provider}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    ocr: {
                      ...config.ocr,
                      provider: e.target.value as AppConfigView["ocr"]["provider"],
                    },
                  })
                }
              >
                <option value="custom">{t("settings.ocr.providerCustom")}</option>
                <option value="native">{t("settings.ocr.providerNative")}</option>
              </select>
            </label>
          </div>
          {!config.ocr.api.url.trim() ? (
            <p className="pl-help-text" style={{ color: "var(--status-warn)" }}>
              {t("settings.ocr.urlEmptyWarn")}
            </p>
          ) : null}

          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.ocr.timeout")}</span>
              <input
                type="number"
                min={500}
                max={120000}
                className="pl-input mono"
                value={config.ocr.api.timeoutMs}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    ocr: {
                      ...config.ocr,
                      api: {
                        ...config.ocr.api,
                        timeoutMs: Math.max(500, Number(e.target.value) || 8000),
                      },
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.ocr.coordSpace")}</span>
              <select
                className="pl-select"
                value={config.ocr.api.coordSpace}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    ocr: {
                      ...config.ocr,
                      api: {
                        ...config.ocr.api,
                        coordSpace: e.target.value as AppConfigView["ocr"]["api"]["coordSpace"],
                      },
                    },
                  })
                }
              >
                <option value="auto">{t("settings.ocr.coordAuto")}</option>
                <option value="pixel">{t("settings.ocr.coordPixel")}</option>
                <option value="normalized">{t("settings.ocr.coordNormalized")}</option>
              </select>
            </label>
          </div>

          <label className="pl-field">
            <span className="pl-label">{t("settings.ocr.customHeaders")}</span>
            <textarea
              className="pl-input mono"
              rows={3}
              spellCheck={false}
              placeholder={'{ "Authorization": "Bearer ..." }'}
              value={ocrHeadersText}
              onChange={(e) => onChangeOcrHeadersText(e.target.value)}
            />
          </label>

          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">
                API Key{" "}
                {config.ocr.api.hasApiKey ? (
                  <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                ) : null}
              </span>
              <input
                type="password"
                className="pl-input mono"
                placeholder={
                  config.ocr.api.hasApiKey
                    ? t("settings.ocr.replaceSecretPlaceholder")
                    : t("common.optional")
                }
                value={ocrSecrets.apiKey}
                onChange={(e) => onChangeOcrSecrets({ ...ocrSecrets, apiKey: e.target.value })}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">
                AppCode{" "}
                {config.ocr.api.hasAppCode ? (
                  <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                ) : null}
              </span>
              <input
                type="password"
                className="pl-input mono"
                placeholder={
                  config.ocr.api.hasAppCode
                    ? t("settings.ocr.replaceSecretPlaceholder")
                    : t("common.optional")
                }
                value={ocrSecrets.appCode}
                onChange={(e) => onChangeOcrSecrets({ ...ocrSecrets, appCode: e.target.value })}
              />
            </label>
          </div>
          <p className="pl-help-text">{t("settings.ocr.secretHint")}</p>

          <div className="pl-row" style={{ gap: 12, flexWrap: "wrap" }}>
            <Button
              variant="primary"
              onClick={() => void runOcrConnectionTest()}
              disabled={ocrTesting || !config.ocr.api.url.trim()}
            >
              <RefreshCw size={13} className={ocrTesting ? "pl-spin" : undefined} />
              {ocrTesting ? t("settings.ocr.testing") : t("settings.ocr.testConn")}
            </Button>
            <span className="pl-help-text">{t("settings.ocr.testHint")}</span>
          </div>

          {ocrTestResult ? (
            <section
              className="pl-ocr-result-card"
              data-tone={
                !ocrTestResult.ok ? "danger" : ocrTestResult.hasCoordinates ? "success" : "warn"
              }
            >
              <div className="pl-diag-card-head">
                <div className="pl-row" style={{ gap: 8, minWidth: 0, flexWrap: "wrap" }}>
                  <span
                    className="pl-diag-card-icon"
                    data-tone={
                      !ocrTestResult.ok
                        ? "danger"
                        : ocrTestResult.hasCoordinates
                          ? "success"
                          : "warn"
                    }
                  >
                    {!ocrTestResult.ok ? (
                      <XCircle size={14} />
                    ) : ocrTestResult.hasCoordinates ? (
                      <CheckCircle2 size={14} />
                    ) : (
                      <AlertTriangle size={14} />
                    )}
                  </span>
                  <strong style={{ fontSize: 13 }}>
                    {!ocrTestResult.ok
                      ? t("settings.ocr.resultStatusFail")
                      : ocrTestResult.hasCoordinates
                        ? t("settings.ocr.resultStatusOk")
                        : t("settings.ocr.resultStatusWarn")}
                  </strong>
                  {ocrTestResult.ok ? (
                    <Badge tone={ocrTestResult.hasCoordinates ? "success" : "warn"}>
                      {ocrTestResult.hasCoordinates
                        ? t("settings.ocr.testBadgeCoords", {
                            count: ocrTestResult.nodeCount ?? 0,
                          })
                        : t("settings.ocr.testBadgeNoCoords")}
                    </Badge>
                  ) : (
                    <Badge tone="danger">
                      {t("settings.ocr.connFailed", {
                        code: ocrTestResult.error?.code ?? "ERROR",
                      })}
                    </Badge>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={ocrTesting || !config.ocr.api.url.trim()}
                  onClick={() => void runOcrConnectionTest()}
                >
                  <RefreshCw size={12} className={ocrTesting ? "pl-spin" : undefined} />
                  {t("settings.ocr.retestBtn")}
                </Button>
              </div>

              {ocrTestResult.ok ? (
                <>
                  <div className="pl-ocr-metrics">
                    <div className="pl-ocr-metric-cell">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t("settings.ocr.metricEngine")}
                      </span>
                      <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {ocrTestResult.engine?.name ?? t("settings.ocr.unknownEngine")}
                      </span>
                    </div>
                    <div className="pl-ocr-metric-cell">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t("settings.ocr.metricLatency")}
                      </span>
                      <span className="mono tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {ocrTestResult.latencyMs} ms
                      </span>
                    </div>
                    <div className="pl-ocr-metric-cell">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t("settings.ocr.metricNodes")}
                      </span>
                      <span className="mono tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {ocrTestResult.nodeCount ?? 0}
                      </span>
                    </div>
                    <div className="pl-ocr-metric-cell">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t("settings.ocr.metricCoords")}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>
                        {ocrTestResult.hasCoordinates
                          ? t("settings.ocr.coordsSupported")
                          : t("settings.ocr.coordsUnsupported")}
                        {typeof ocrTestResult.unpositionedCount === "number" &&
                        ocrTestResult.unpositionedCount > 0 ? (
                          <span className="muted" style={{ fontWeight: 400, marginLeft: 4 }}>
                            (
                            {t("settings.ocr.unpositionedCount", {
                              count: ocrTestResult.unpositionedCount,
                            })}
                            )
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>

                  {ocrTestResult.warnings?.length ? (
                    <div className="pl-diag-alert" data-tone="warn">
                      <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                          {t("settings.ocr.warningsTitle", {
                            count: ocrTestResult.warnings.length,
                          })}
                        </div>
                        <ul className="pl-ocr-warning-list">
                          {ocrTestResult.warnings.map((w) => (
                            <li key={w.code}>
                              <code className="mono">{w.code}</code> {w.message}
                              {typeof w.count === "number"
                                ? t("settings.ocr.warningCount", { count: w.count })
                                : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  ) : null}

                  {ocrTestResult.sample?.length ? (
                    <div className="pl-ocr-sample-wrap">
                      <div className="pl-between" style={{ gap: 8 }}>
                        <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {t("settings.ocr.sampleTitle", { count: ocrTestResult.sample.length })}
                        </span>
                        <button
                          type="button"
                          className="pl-inline-action-btn"
                          onClick={() =>
                            copyText(
                              "all",
                              (ocrTestResult.sample ?? []).map((n) => n.text).join("\n"),
                            )
                          }
                        >
                          {copiedKey === "all" ? <Check size={11} /> : <Copy size={11} />}
                          <span>
                            {copiedKey === "all"
                              ? t("settings.ocr.sampleCopied")
                              : t("settings.ocr.sampleCopyAll")}
                          </span>
                        </button>
                      </div>
                      <div className="pl-ocr-sample-list">
                        {(() => {
                          const keyCounts = new Map<string, number>();
                          return ocrTestResult.sample.map((node, idx) => {
                            const score = typeof node.score === "number" ? node.score : null;
                            const scoreTone =
                              score === null
                                ? "neutral"
                                : score >= 0.85
                                  ? "success"
                                  : score >= 0.6
                                    ? "warn"
                                    : "neutral";
                            const baseKey = `${node.text}|${node.bounds?.join(",") ?? ""}`;
                            const seen = (keyCounts.get(baseKey) ?? 0) + 1;
                            keyCounts.set(baseKey, seen);
                            const rowKey = seen === 1 ? baseKey : `${baseKey}#${seen}`;
                            return (
                              <div key={rowKey} className="pl-ocr-sample-row">
                                <span className="pl-ocr-sample-idx mono tabular">{idx + 1}</span>
                                <button
                                  type="button"
                                  className="pl-ocr-sample-text"
                                  title={node.text}
                                  onClick={() => copyText(rowKey, node.text)}
                                >
                                  <span>{node.text}</span>
                                  {copiedKey === rowKey ? (
                                    <Check size={11} className="pl-ocr-sample-copy-icon" />
                                  ) : (
                                    <Copy size={11} className="pl-ocr-sample-copy-icon" />
                                  )}
                                </button>
                                <div className="pl-ocr-sample-meta">
                                  {node.bounds && (
                                    <span className="pl-ocr-bounds-chip mono tabular">
                                      [{node.bounds.join(", ")}]
                                    </span>
                                  )}
                                  {score !== null && (
                                    <Badge tone={scoreTone}>{Math.round(score * 100)}%</Badge>
                                  )}
                                </div>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="pl-diag-alert" data-tone="danger">
                  <XCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
                    {ocrTestResult.error?.message || t("settings.ocrTestConnFailed")}
                  </div>
                </div>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
