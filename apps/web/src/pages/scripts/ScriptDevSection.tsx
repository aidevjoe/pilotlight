import { Download } from "lucide-react";
import { useMemo } from "react";
import { ScriptApiDocs } from "../../components/scripts/ScriptApiDocs.js";
import { Badge, Button, Card } from "../../components/ui/index.js";
import type { ScriptListItem, ScriptTemplateItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { buildPermissionOptions } from "./helpers.js";

export interface ScriptDevSectionProps {
  templates: ScriptTemplateItem[];
  installedScriptMap: Map<string, ScriptListItem>;
  installingTemplateId: string | null;
  onSelectTemplate: (target: {
    tpl: ScriptTemplateItem;
    name: string;
    existing?: ScriptListItem;
  }) => void;
  onDownloadDts: () => void;
  onCopySuccess: (msg: string) => void;
}

export function ScriptDevSection({
  templates,
  installedScriptMap,
  installingTemplateId,
  onSelectTemplate,
  onDownloadDts,
  onCopySuccess,
}: ScriptDevSectionProps) {
  const { t } = useI18n();
  const { isHeadlessMode } = useAppStore();
  const permissionLabelMap = useMemo(
    () => new Map(buildPermissionOptions(t).map((opt) => [opt.id, opt.label])),
    [t],
  );
  const visibleTemplates = isHeadlessMode
    ? templates.filter(
        (tpl) =>
          !tpl.manifest.platforms ||
          tpl.manifest.platforms.length === 0 ||
          tpl.manifest.platforms.includes("headless"),
      )
    : templates;

  const tplKeyMap: Record<string, { name: string; desc: string }> = {
    "hello-device": {
      name: t("scripts.dev.tpl.helloDevice.name"),
      desc: t("scripts.dev.tpl.helloDevice.desc"),
    },
    "ocr-find-and-tap": {
      name: t("scripts.dev.tpl.ocrFindAndTap.name"),
      desc: t("scripts.dev.tpl.ocrFindAndTap.desc"),
    },
    "feed-browse-loop": {
      name: t("scripts.dev.tpl.feedBrowseLoop.name"),
      desc: t("scripts.dev.tpl.feedBrowseLoop.desc"),
    },
    "scheduled-notify-check": {
      name: t("scripts.dev.tpl.scheduledNotifyCheck.name"),
      desc: t("scripts.dev.tpl.scheduledNotifyCheck.desc"),
    },
    "headless-protocol-starter": {
      name: t("scripts.dev.tpl.headlessProtocolStarter.name"),
      desc: t("scripts.dev.tpl.headlessProtocolStarter.desc"),
    },
    "headless-health-monitor": {
      name: t("scripts.dev.tpl.headlessHealthMonitor.name"),
      desc: t("scripts.dev.tpl.headlessHealthMonitor.desc"),
    },
  };

  return (
    <>
      <Card title={t("scripts.dev.templatesCardTitle")}>
        <div className="pl-grid pl-grid-2" style={{ alignItems: "stretch" }}>
          {visibleTemplates.map((tpl) => {
            const localized = tplKeyMap[tpl.id];
            const tplName = localized?.name ?? tpl.manifest.name;
            const tplDesc = localized?.desc ?? tpl.manifest.description ?? tpl.id;
            const existingScript =
              installedScriptMap.get(tpl.manifest.id) ?? installedScriptMap.get(tpl.id);
            return (
              <div
                key={tpl.id}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  height: "100%",
                }}
              >
                <div className="pl-between pl-gap-1-5">
                  <strong>{tplName}</strong>
                  <div className="pl-row pl-gap-1-5">
                    {existingScript && (
                      <Badge tone="success">{t("scripts.dev.installedBadge")}</Badge>
                    )}
                    <Badge tone="amber">v{tpl.manifest.version}</Badge>
                  </div>
                </div>
                <div className="secondary pl-text-sm pl-flex-1">{tplDesc}</div>
                <div
                  className="pl-between"
                  style={{ marginTop: "auto", gap: 8, flexWrap: "wrap", alignItems: "center" }}
                >
                  <div className="pl-row pl-flex-wrap pl-gap-1-5">
                    {tpl.manifest.permissions.map((p) => (
                      <span key={p} title={p}>
                        <Badge tone="neutral">{permissionLabelMap.get(p) ?? p}</Badge>
                      </span>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    disabled={installingTemplateId !== null}
                    onClick={() => {
                      if (installingTemplateId) return;
                      onSelectTemplate({
                        tpl,
                        name: tplName,
                        existing: existingScript,
                      });
                    }}
                  >
                    <Download size={12} />{" "}
                    {installingTemplateId === tpl.id
                      ? t("market.btnInstalling")
                      : existingScript
                        ? t("scripts.dev.reinstallTemplate")
                        : t("scripts.dev.installTemplate")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <ScriptApiDocs onDownloadDts={onDownloadDts} onCopySuccess={onCopySuccess} />
    </>
  );
}
