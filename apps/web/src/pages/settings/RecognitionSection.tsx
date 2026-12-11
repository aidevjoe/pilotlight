import type { AppConfigView } from "@pilot/contracts";
import { useState } from "react";
import { VisionModelsCard } from "../../components/settings/VisionModelsCard.js";
import { Badge, Button, Card } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { OcrTestResult } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { type OcrSecretsDraft, loadOcrTestSample } from "./types.js";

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

  const ocrUsesApi =
    config.ocr.mode === "api" ||
    config.ocr.platform.android === "api" ||
    config.ocr.platform.ios === "api";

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
    <>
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

            <div className="pl-row" style={{ gap: 12 }}>
              <Button
                variant="primary"
                onClick={() => void runOcrConnectionTest()}
                disabled={ocrTesting || !config.ocr.api.url.trim()}
              >
                {ocrTesting ? t("settings.ocr.testing") : t("settings.ocr.testConn")}
              </Button>
              <span className="pl-help-text">{t("settings.ocr.testHint")}</span>
            </div>

            {ocrTestResult ? (
              <div className="pl-field">
                {ocrTestResult.ok ? (
                  <>
                    <div className="pl-row">
                      <Badge tone={ocrTestResult.hasCoordinates ? "success" : "warn"}>
                        {ocrTestResult.hasCoordinates
                          ? t("settings.ocr.testBadgeCoords", {
                              count: ocrTestResult.nodeCount ?? 0,
                            })
                          : t("settings.ocr.testBadgeNoCoords")}
                      </Badge>
                      <span className="pl-help-text">
                        {ocrTestResult.engine?.name ?? t("settings.ocr.unknownEngine")} ·{" "}
                        {ocrTestResult.latencyMs}ms
                        {typeof ocrTestResult.unpositionedCount === "number" &&
                        ocrTestResult.unpositionedCount > 0
                          ? ` · ${t("settings.ocr.unpositionedCount", {
                              count: ocrTestResult.unpositionedCount,
                            })}`
                          : ""}
                      </span>
                    </div>
                    {ocrTestResult.warnings?.length ? (
                      <ul className="pl-help-text" style={{ paddingLeft: 18 }}>
                        {ocrTestResult.warnings.map((w) => (
                          <li key={w.code}>
                            <code>{w.code}</code>: {w.message}
                            {typeof w.count === "number"
                              ? t("settings.ocr.warningCount", { count: w.count })
                              : ""}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {ocrTestResult.sample?.length ? (
                      <pre
                        className="pl-input mono"
                        style={{ whiteSpace: "pre-wrap", margin: 0, fontSize: 12 }}
                      >
                        {ocrTestResult.sample
                          .map((n) =>
                            n.bounds
                              ? `${n.text}  [${n.bounds.join(",")}]  ${(n.score ?? 0).toFixed(2)}`
                              : n.text,
                          )
                          .join("\n")}
                      </pre>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Badge tone="danger">
                      {t("settings.ocr.connFailed", {
                        code: ocrTestResult.error?.code ?? "",
                      })}
                    </Badge>
                    <p className="pl-help-text">{ocrTestResult.error?.message}</p>
                  </>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>

      <VisionModelsCard onNotify={pushToast} />
    </>
  );
}
