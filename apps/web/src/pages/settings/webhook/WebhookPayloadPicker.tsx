import {
  WEBHOOK_BLOCKED_HEADERS,
  type WebhookCaptureState,
  type WebhookParamCoercionType,
} from "@pilot/contracts";
import { Check, Copy, MousePointerClick, Radio, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button } from "../../../components/ui/index.js";
import { api } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { useAppStore } from "../../../lib/store.js";
import {
  flattenJsonPayloadFields,
  parseDryRunHeaders,
  parseDryRunQuery,
  type RuleSourceKind,
  serializeHeadersText,
  serializeQueryText,
} from "./webhookUtils.js";

export interface PickedPayloadField {
  sourceKind: RuleSourceKind;
  sourcePath: string;
  suggestedTarget: string;
  inferredType: WebhookParamCoercionType;
}

export interface WebhookPayloadPickerProps {
  webhookId?: string;
  triggerUrl?: string;
  onCopyUrl?: () => void;
  copiedUrl?: boolean;
  sampleBody: string;
  onSampleBodyChange: (val: string) => void;
  sampleQuery: string;
  onSampleQueryChange: (val: string) => void;
  sampleHeaders: string;
  onSampleHeadersChange: (val: string) => void;
  activeRuleTargetLabel?: string;
  onPickField: (field: PickedPayloadField) => void;
}

export function WebhookPayloadPicker({
  webhookId,
  triggerUrl,
  onCopyUrl,
  copiedUrl,
  sampleBody,
  onSampleBodyChange,
  sampleQuery,
  onSampleQueryChange,
  sampleHeaders,
  onSampleHeadersChange,
  activeRuleTargetLabel,
  onPickField,
}: WebhookPayloadPickerProps) {
  const { t, formatTime } = useI18n();
  const { pushToast } = useAppStore();

  const [sampleTab, setSampleTab] = useState<"body" | "extra">("body");
  const [captureState, setCaptureState] = useState<WebhookCaptureState>({ status: "idle" });
  const [startingCapture, setStartingCapture] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const appliedCapturedAtRef = useRef<number | null>(null);

  const applyCapturedPayload = useCallback(
    (state: WebhookCaptureState) => {
      const cap = state.captured;
      if (!cap || appliedCapturedAtRef.current === cap.capturedAt) return;
      appliedCapturedAtRef.current = cap.capturedAt;

      if (typeof cap.body === "string") {
        onSampleBodyChange(cap.body || cap.rawBody);
      } else if (cap.body !== undefined && cap.body !== null) {
        onSampleBodyChange(JSON.stringify(cap.body, null, 2));
      } else {
        onSampleBodyChange(cap.rawBody || "{}");
      }
      onSampleQueryChange(serializeQueryText(cap.query));
      onSampleHeadersChange(serializeHeadersText(cap.headers));
    },
    [onSampleBodyChange, onSampleQueryChange, onSampleHeadersChange],
  );

  // Load any existing captured payload on mount (when editing)
  useEffect(() => {
    if (!webhookId) return;
    let active = true;
    void api
      .getWebhookCapture(webhookId)
      .then((state) => {
        if (!active) return;
        setCaptureState(state);
        if (state.status === "captured") {
          applyCapturedPayload(state);
        }
      })
      .catch(() => {
        // ignore passive fetch error
      });
    return () => {
      active = false;
    };
  }, [webhookId, applyCapturedPayload]);

  // Poll capture state while listening
  useEffect(() => {
    if (!webhookId || captureState.status !== "listening") return;
    let active = true;
    const poll = async () => {
      try {
        const next = await api.getWebhookCapture(webhookId);
        if (!active) return;
        setCaptureState(next);
        if (next.status === "captured") {
          applyCapturedPayload(next);
          pushToast(t("settings.webhook.captureReceivedToast"), { tone: "success" });
        }
      } catch {
        // ignore transient poll errors
      }
    };
    const pollTimer = window.setInterval(() => void poll(), 1200);
    const tickTimer = window.setInterval(() => setNowTs(Date.now()), 500);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [webhookId, captureState.status, applyCapturedPayload, pushToast, t]);

  // Cancel active listening session if user closes the modal
  const listeningRef = useRef(false);
  listeningRef.current = captureState.status === "listening";
  useEffect(() => {
    return () => {
      if (webhookId && listeningRef.current) {
        void api.stopWebhookCapture(webhookId).catch(() => {});
      }
    };
  }, [webhookId]);

  const handleStartCapture = async () => {
    if (!webhookId || startingCapture) return;
    setStartingCapture(true);
    try {
      appliedCapturedAtRef.current = null;
      const next = await api.startWebhookCapture(webhookId);
      setNowTs(Date.now());
      setCaptureState(next);
    } catch (err) {
      pushToast(t("settings.webhook.captureStartFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setStartingCapture(false);
    }
  };

  const handleStopCapture = async () => {
    if (!webhookId) return;
    try {
      const next = await api.stopWebhookCapture(webhookId);
      setCaptureState(next);
    } catch {
      setCaptureState({ status: "idle" });
    }
  };

  const remainingSec =
    captureState.status === "listening" && captureState.expiresAt
      ? Math.max(0, Math.ceil((captureState.expiresAt - nowTs) / 1000))
      : 0;

  const parsedBodyResult = useMemo(() => {
    const trimmed = sampleBody.trim();
    if (!trimmed) return { ok: true as const, value: undefined };
    try {
      return { ok: true as const, value: JSON.parse(trimmed) as unknown };
    } catch {
      return { ok: false as const, value: undefined };
    }
  }, [sampleBody]);

  const bodyFields = useMemo(
    () => (parsedBodyResult.ok ? flattenJsonPayloadFields(parsedBodyResult.value) : []),
    [parsedBodyResult],
  );

  const queryFields = useMemo(() => {
    const { query } = parseDryRunQuery(sampleQuery);
    return Object.entries(query).map(([key, val]) => ({
      key,
      preview: typeof val === "string" ? `"${val}"` : JSON.stringify(val),
    }));
  }, [sampleQuery]);

  const headerFields = useMemo(() => {
    const headers = parseDryRunHeaders(sampleHeaders);
    return Object.entries(headers)
      .filter(([key]) => !WEBHOOK_BLOCKED_HEADERS.has(key.toLowerCase()))
      .map(([key, val]) => ({
        key,
        preview: val.length > 32 ? `${val.slice(0, 32)}…` : val,
      }));
  }, [sampleHeaders]);

  const hasPickableFields =
    bodyFields.length > 0 || queryFields.length > 0 || headerFields.length > 0;

  return (
    <div className="pl-webhook-picker-box">
      <div className="pl-webhook-picker-head">
        <div className="pl-row" style={{ gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>{t("settings.webhook.samplePanelTitle")}</strong>
          {captureState.status === "captured" && captureState.captured && (
            <Badge tone="success">
              {t("settings.webhook.captureReceivedBadge", {
                method: captureState.captured.method,
                time: formatTime(captureState.captured.capturedAt),
              })}
            </Badge>
          )}
        </div>

        <div className="pl-row" style={{ gap: 6 }}>
          {webhookId ? (
            captureState.status === "listening" ? (
              <Button size="sm" variant="ghost" onClick={() => void handleStopCapture()}>
                <X size={12} /> {t("settings.webhook.captureCancelBtn")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="default"
                disabled={startingCapture}
                onClick={() => void handleStartCapture()}
              >
                <Radio size={12} />{" "}
                {captureState.status === "captured"
                  ? t("settings.webhook.captureRelistenBtn")
                  : t("settings.webhook.captureListenBtn")}
              </Button>
            )
          ) : (
            <span className="muted" style={{ fontSize: 11.5 }}>
              {t("settings.webhook.captureSaveFirstHint")}
            </span>
          )}
        </div>
      </div>

      {captureState.status === "listening" && (
        <div className="pl-webhook-capture-banner" role="status" aria-live="polite">
          <div className="pl-webhook-capture-banner-main">
            <span className="pl-badge-dot" data-pulse="true" />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                {t("settings.webhook.captureListeningTitle", { sec: remainingSec })}
              </div>
              <div className="pl-help-text">{t("settings.webhook.captureListeningHint")}</div>
            </div>
          </div>
          {triggerUrl && onCopyUrl && (
            <Button size="sm" onClick={onCopyUrl}>
              {copiedUrl ? <Check size={11} /> : <Copy size={11} />}{" "}
              {t("settings.webhook.copyTriggerUrlBtn")}
            </Button>
          )}
        </div>
      )}

      <div className="pl-webhook-picker-grid">
        {/* Left: Sample Request Editor */}
        <div className="pl-webhook-picker-col">
          <div className="pl-between">
            <div className="pl-segmented pl-segmented--compact">
              <button
                type="button"
                className="pl-segmented-btn"
                data-active={sampleTab === "body" ? "true" : "false"}
                onClick={() => setSampleTab("body")}
              >
                {t("settings.webhook.sampleTabBody")}
              </button>
              <button
                type="button"
                className="pl-segmented-btn"
                data-active={sampleTab === "extra" ? "true" : "false"}
                onClick={() => setSampleTab("extra")}
              >
                {t("settings.webhook.sampleTabExtra")}
                {(queryFields.length > 0 || headerFields.length > 0) &&
                  ` (${queryFields.length + headerFields.length})`}
              </button>
            </div>
          </div>

          {sampleTab === "body" ? (
            <textarea
              className="pl-textarea pl-webhook-sample-textarea"
              aria-label={t("settings.webhook.sampleBodyAria")}
              placeholder='{"event": "push", "repository": {"name": "demo"}}'
              value={sampleBody}
              onChange={(e) => onSampleBodyChange(e.target.value)}
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <label className="pl-field">
                <span className="pl-label">{t("settings.webhook.sampleQueryLabel")}</span>
                <input
                  className="pl-input mono"
                  placeholder="env=prod&dry=true"
                  value={sampleQuery}
                  onChange={(e) => onSampleQueryChange(e.target.value)}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("settings.webhook.sampleHeadersLabel")}</span>
                <textarea
                  className="pl-textarea"
                  style={{ minHeight: 74 }}
                  placeholder="X-Event: push"
                  value={sampleHeaders}
                  onChange={(e) => onSampleHeadersChange(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>

        {/* Right: Clickable Field Tree */}
        <div className="pl-webhook-picker-col">
          <div className="pl-webhook-tree-hint">
            <MousePointerClick size={12} />
            <span>
              {activeRuleTargetLabel
                ? t("settings.webhook.treePickForActive", { target: activeRuleTargetLabel })
                : t("settings.webhook.treePickHint")}
            </span>
          </div>

          <div className="pl-webhook-tree-list">
            {!parsedBodyResult.ok ? (
              <div className="pl-help-text" style={{ padding: 8 }}>
                {t("settings.webhook.treeInvalidJson")}
              </div>
            ) : !hasPickableFields ? (
              <div className="pl-help-text" style={{ padding: 8 }}>
                {t("settings.webhook.treeEmpty")}
              </div>
            ) : (
              <>
                {bodyFields.map((field) => (
                  <button
                    key={field.sourceExpr}
                    type="button"
                    className="pl-webhook-tree-node"
                    style={{ paddingLeft: 8 + field.depth * 14 }}
                    onClick={() =>
                      onPickField({
                        sourceKind: field.sourceKind,
                        sourcePath: field.sourcePath,
                        suggestedTarget: field.suggestedTarget,
                        inferredType: field.inferredType,
                      })
                    }
                  >
                    <span className="pl-webhook-tree-key mono">{field.path}</span>
                    <span className="pl-webhook-tree-val mono">{field.previewValue}</span>
                  </button>
                ))}

                {queryFields.length > 0 && (
                  <div className="pl-webhook-tree-group">
                    <span className="pl-webhook-tree-group-label">
                      {t("settings.webhook.sourceKindQuery")}
                    </span>
                    {queryFields.map((qf) => (
                      <button
                        key={`q:${qf.key}`}
                        type="button"
                        className="pl-webhook-tree-node"
                        onClick={() =>
                          onPickField({
                            sourceKind: "query",
                            sourcePath: qf.key,
                            suggestedTarget: qf.key,
                            inferredType: "auto",
                          })
                        }
                      >
                        <span className="pl-webhook-tree-key mono">query.{qf.key}</span>
                        <span className="pl-webhook-tree-val mono">{qf.preview}</span>
                      </button>
                    ))}
                  </div>
                )}

                {headerFields.length > 0 && (
                  <div className="pl-webhook-tree-group">
                    <span className="pl-webhook-tree-group-label">
                      {t("settings.webhook.sourceKindHeader")}
                    </span>
                    {headerFields.map((hf) => (
                      <button
                        key={`h:${hf.key}`}
                        type="button"
                        className="pl-webhook-tree-node"
                        onClick={() =>
                          onPickField({
                            sourceKind: "header",
                            sourcePath: hf.key,
                            suggestedTarget: hf.key.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
                            inferredType: "string",
                          })
                        }
                      >
                        <span className="pl-webhook-tree-key mono">header.{hf.key}</span>
                        <span className="pl-webhook-tree-val mono">{hf.preview}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
