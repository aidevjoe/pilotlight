import { Check, Copy, Terminal } from "lucide-react";
import { useState } from "react";
import { Badge, Button } from "../../../components/ui/index.js";
import { useI18n } from "../../../lib/i18n/index.js";
import type { WebhookCallExample } from "./webhookUtils.js";

export interface WebhookCallPreviewProps {
  example: WebhookCallExample;
  defaultWaitSec: number;
  isCreating: boolean;
  onCopy: (text: string, label: string, key: string) => void;
  copiedKey: string | null;
}

export function WebhookCallPreview({
  example,
  defaultWaitSec,
  isCreating,
  onCopy,
  copiedKey,
}: WebhookCallPreviewProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"curl" | "json">("curl");

  const activeText = tab === "curl" ? example.curl : example.bodyJsonPretty;
  const copyId = `modal-call:${tab}`;
  const copyLabel =
    tab === "curl" ? t("settings.webhook.curlLabel") : t("settings.webhook.jsonBodyLabel");

  return (
    <div className="pl-webhook-form-section pl-webhook-call-card">
      <div className="pl-webhook-form-section-title">
        <span className="pl-row" style={{ gap: 6 }}>
          <Terminal size={13} />
          {t("settings.webhook.callPreviewTitle")}
        </span>
        <div className="pl-row" style={{ gap: 6 }}>
          <div className="pl-segmented pl-segmented--compact">
            <button
              type="button"
              className="pl-segmented-btn"
              data-active={tab === "curl" ? "true" : "false"}
              onClick={() => setTab("curl")}
            >
              curl
            </button>
            <button
              type="button"
              className="pl-segmented-btn"
              data-active={tab === "json" ? "true" : "false"}
              onClick={() => setTab("json")}
            >
              {t("settings.webhook.callTabJson")}
            </button>
          </div>
          <Button size="sm" onClick={() => onCopy(activeText, copyLabel, copyId)}>
            {copiedKey === copyId ? <Check size={11} /> : <Copy size={11} />} {t("common.copy")}
          </Button>
        </div>
      </div>

      <pre className="pl-webhook-call-pre mono">{activeText}</pre>

      <div className="pl-between" style={{ gap: 6 }}>
        <span className="pl-help-text">
          {isCreating
            ? t("settings.webhook.callPreviewCreateHint")
            : t("settings.webhook.callPreviewReadyHint")}
        </span>
        <Badge tone={defaultWaitSec > 0 ? "amber" : "neutral"}>
          {defaultWaitSec > 0
            ? t("settings.webhook.badgeSync", { sec: defaultWaitSec })
            : t("settings.webhook.badgeAsync")}
        </Badge>
      </div>
    </div>
  );
}
