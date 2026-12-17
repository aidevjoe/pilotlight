import { MAX_WEBHOOK_WAIT_SEC, type TargetKind, type WebhookResponseMode } from "@pilot/contracts";
import { AlertTriangle, Clock, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, CollapsibleSection, FieldError, FilterChip } from "../../../components/ui/index.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { buildResponsePreview } from "./webhookUtils.js";

const SYNC_WAIT_PRESETS = [15, 30, 60, 120] as const;

const RESPONSE_TEMPLATE_PLACEHOLDER =
  '{"ok": {{ok}}, "status": "{{status}}", "message": "{{output.summary}}", "file": "{{artifacts.0.url}}"}';

const TEMPLATE_CHIPS = [
  { token: "{{ok}}", labelKey: "settings.webhook.tplVarOk" },
  { token: "{{status}}", labelKey: "settings.webhook.tplVarStatus" },
  { token: "{{output}}", labelKey: "settings.webhook.tplVarOutput" },
  { token: "{{output.summary}}", labelKey: "settings.webhook.tplVarSummary" },
  { token: "{{artifacts.0.url}}", labelKey: "settings.webhook.tplVarArtifact" },
  { token: "{{durationMs}}", labelKey: "settings.webhook.tplVarDuration" },
  { token: "{{error}}", labelKey: "settings.webhook.tplVarError" },
] as const;

export interface WebhookResponseSectionProps {
  targetKind?: TargetKind;
  defaultWaitSec: number;
  onWaitSecChange: (sec: number) => void;
  responseMode: WebhookResponseMode;
  onResponseModeChange: (mode: WebhookResponseMode) => void;
  responseTemplate: string;
  onResponseTemplateChange: (tpl: string) => void;
  responseTemplateError?: string;
}

export function WebhookResponseSection({
  targetKind,
  defaultWaitSec,
  onWaitSecChange,
  responseMode,
  onResponseModeChange,
  responseTemplate,
  onResponseTemplateChange,
  responseTemplateError,
}: WebhookResponseSectionProps) {
  const { t } = useI18n();
  const [lastSyncWaitSec, setLastSyncWaitSec] = useState<number>(
    defaultWaitSec > 0 ? defaultWaitSec : 30,
  );

  const isSync = defaultWaitSec > 0;

  const selectAsync = () => {
    if (defaultWaitSec > 0) {
      setLastSyncWaitSec(defaultWaitSec);
    }
    onWaitSecChange(0);
  };

  const selectSync = () => {
    const next = lastSyncWaitSec > 0 ? lastSyncWaitSec : 30;
    onWaitSecChange(next);
  };

  const updateSyncSec = (sec: number) => {
    const clamped = Math.max(1, Math.min(MAX_WEBHOOK_WAIT_SEC, Math.floor(sec || 1)));
    setLastSyncWaitSec(clamped);
    onWaitSecChange(clamped);
  };

  const preview = useMemo(
    () =>
      buildResponsePreview({
        waitSec: defaultWaitSec,
        responseMode,
        responseTemplate,
        sampleSummary: t("settings.webhook.sampleSummary"),
      }),
    [defaultWaitSec, responseMode, responseTemplate, t],
  );

  const responseModeHint =
    responseMode === "output"
      ? t("settings.webhook.responseModeOutputHint")
      : responseMode === "template"
        ? t("settings.webhook.responseModeTemplateHint")
        : t("settings.webhook.responseModeStandardHint");

  return (
    <div className="pl-webhook-form-section">
      <div className="pl-webhook-form-section-title">
        <span>{t("settings.webhook.sectionResponse")}</span>
        <Badge tone={isSync ? "amber" : "neutral"}>
          {isSync
            ? t("settings.webhook.badgeSync", { sec: defaultWaitSec })
            : t("settings.webhook.badgeAsync")}
        </Badge>
      </div>

      <div className="pl-webhook-choice-grid">
        <button
          type="button"
          aria-pressed={!isSync}
          className="pl-webhook-choice-card"
          data-active={!isSync ? "true" : "false"}
          onClick={selectAsync}
        >
          <div className="pl-webhook-choice-head">
            <Zap size={14} />
            <strong>{t("settings.webhook.execAsyncTitle")}</strong>
          </div>
          <span className="pl-webhook-choice-desc">{t("settings.webhook.execAsyncDesc")}</span>
        </button>

        <button
          type="button"
          aria-pressed={isSync}
          className="pl-webhook-choice-card"
          data-active={isSync ? "true" : "false"}
          onClick={selectSync}
        >
          <div className="pl-webhook-choice-head">
            <Clock size={14} />
            <strong>{t("settings.webhook.execSyncTitle")}</strong>
          </div>
          <span className="pl-webhook-choice-desc">{t("settings.webhook.execSyncDesc")}</span>
        </button>
      </div>

      {!isSync ? (
        <span className="pl-help-text">{t("settings.webhook.asyncOverrideHint")}</span>
      ) : (
        <>
          <div className="pl-field">
            <span className="pl-label">{t("settings.webhook.maxWaitLabel")}</span>
            <div className="pl-webhook-wait-bar">
              {SYNC_WAIT_PRESETS.map((sec) => (
                <FilterChip
                  key={sec}
                  active={defaultWaitSec === sec}
                  onClick={() => updateSyncSec(sec)}
                >
                  {sec}s
                </FilterChip>
              ))}
              <div className="pl-row pl-gap-1-5">
                <input
                  type="number"
                  min={1}
                  max={MAX_WEBHOOK_WAIT_SEC}
                  className="pl-input pl-webhook-wait-input tabular"
                  aria-label={t("settings.webhook.maxWaitLabel")}
                  value={defaultWaitSec}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (!Number.isFinite(n)) return;
                    updateSyncSec(n);
                  }}
                />
                <span className="muted pl-text-xs">{t("settings.webhook.secondsUnit")}</span>
              </div>
            </div>
            <span className="pl-help-text">{t("settings.webhook.maxWaitHint")}</span>
            {targetKind === "device" && (
              <div className="pl-webhook-device-sync-warn" role="note">
                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{t("settings.webhook.deviceSyncQueueWarn")}</span>
              </div>
            )}
          </div>

          <label className="pl-field">
            <span className="pl-label">{t("settings.webhook.responseFormatLabel")}</span>
            <select
              className="pl-select"
              value={responseMode}
              onChange={(e) => onResponseModeChange(e.target.value as WebhookResponseMode)}
            >
              <option value="standard">{t("settings.webhook.responseModeStandard")}</option>
              <option value="output">{t("settings.webhook.responseModeOutput")}</option>
              <option value="template">{t("settings.webhook.responseModeTemplate")}</option>
            </select>
            <span className="pl-help-text">{responseModeHint}</span>
          </label>

          {responseMode === "template" && (
            <div className="pl-field">
              <span className="pl-label">{t("settings.webhook.responseTemplate")}</span>
              <textarea
                className="pl-textarea"
                style={{ minHeight: 92 }}
                placeholder={RESPONSE_TEMPLATE_PLACEHOLDER}
                value={responseTemplate}
                onChange={(e) => onResponseTemplateChange(e.target.value)}
              />
              <FieldError message={responseTemplateError} />
              <div className="pl-webhook-chip-list">
                <span className="muted pl-text-xs">{t("settings.webhook.insertPlaceholder")}</span>
                {TEMPLATE_CHIPS.map((chip) => (
                  <button
                    key={chip.token}
                    type="button"
                    className="pl-webhook-var-chip"
                    title={chip.token}
                    onClick={() => onResponseTemplateChange(`${responseTemplate}${chip.token}`)}
                  >
                    <span>{t(chip.labelKey)}</span>
                    <code className="mono pl-webhook-var-code">{chip.token}</code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <CollapsibleSection
        title={t("settings.webhook.responsePreviewTitle")}
        subtitle={preview.contentType}
      >
        <pre className="pl-webhook-preview-pre mono">
          {preview.body || t("settings.webhook.responsePreviewEmpty")}
        </pre>
      </CollapsibleSection>
    </div>
  );
}
