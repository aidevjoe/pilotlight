import { Download, Server, Smartphone } from "lucide-react";
import { useMemo } from "react";
import { Badge, Button, Modal } from "../../components/ui/index.js";
import type { ScriptListItem, ScriptTemplateItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { buildPermissionOptions } from "./helpers.js";

export interface ScriptTemplatesModalProps {
  open: boolean;
  onClose: () => void;
  templates: ScriptTemplateItem[];
  installedScriptMap: Map<string, ScriptListItem>;
  installingTemplateId: string | null;
  onSelectTemplate: (target: {
    tpl: ScriptTemplateItem;
    name: string;
    existing?: ScriptListItem;
  }) => void;
}

function isHeadlessTemplate(tpl: ScriptTemplateItem): boolean {
  const platforms = tpl.manifest.platforms;
  return Boolean(platforms && platforms.length > 0 && platforms.every((p) => p === "headless"));
}

export function ScriptTemplatesModal({
  open,
  onClose,
  templates,
  installedScriptMap,
  installingTemplateId,
  onSelectTemplate,
}: ScriptTemplatesModalProps) {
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
    "device-vision-patrol": {
      name: t("scripts.dev.tpl.deviceVisionPatrol.name"),
      desc: t("scripts.dev.tpl.deviceVisionPatrol.desc"),
    },
    "device-form-human-handoff": {
      name: t("scripts.dev.tpl.deviceFormHumanHandoff.name"),
      desc: t("scripts.dev.tpl.deviceFormHumanHandoff.desc"),
    },
    "headless-protocol-starter": {
      name: t("scripts.dev.tpl.headlessProtocolStarter.name"),
      desc: t("scripts.dev.tpl.headlessProtocolStarter.desc"),
    },
    "headless-health-monitor": {
      name: t("scripts.dev.tpl.headlessHealthMonitor.name"),
      desc: t("scripts.dev.tpl.headlessHealthMonitor.desc"),
    },
    "headless-ai-feed-digest": {
      name: t("scripts.dev.tpl.headlessAiFeedDigest.name"),
      desc: t("scripts.dev.tpl.headlessAiFeedDigest.desc"),
    },
    "headless-ssh-ops-approval": {
      name: t("scripts.dev.tpl.headlessSshOpsApproval.name"),
      desc: t("scripts.dev.tpl.headlessSshOpsApproval.desc"),
    },
    "headless-multi-entry-suite": {
      name: t("scripts.dev.tpl.headlessMultiEntrySuite.name"),
      desc: t("scripts.dev.tpl.headlessMultiEntrySuite.desc"),
    },
  };

  const deviceTemplates = visibleTemplates.filter((tpl) => !isHeadlessTemplate(tpl));
  const headlessTemplates = visibleTemplates.filter((tpl) => isHeadlessTemplate(tpl));
  const showGrouped = !isHeadlessMode && deviceTemplates.length > 0 && headlessTemplates.length > 0;

  const renderCard = (tpl: ScriptTemplateItem) => {
    const localized = tplKeyMap[tpl.id];
    const tplName = localized?.name ?? tpl.manifest.name;
    const tplDesc = localized?.desc ?? tpl.manifest.description ?? tpl.id;
    const existingScript =
      installedScriptMap.get(tpl.manifest.id) ?? installedScriptMap.get(tpl.id);
    const headless = isHeadlessTemplate(tpl);
    const platformLabel = headless ? "Headless" : "Android / iOS";

    return (
      <div key={tpl.id} className="pl-tpl-card">
        <div className="pl-tpl-card-head">
          <div className="pl-tpl-card-title-group">
            <strong className="pl-tpl-card-name">{tplName}</strong>
            <span className="pl-tpl-card-ver">v{tpl.manifest.version}</span>
          </div>
          {existingScript && <Badge tone="success">{t("scripts.dev.installedBadge")}</Badge>}
        </div>

        <p className="pl-tpl-card-desc" title={tplDesc}>
          {tplDesc}
        </p>

        {tpl.manifest.permissions.length > 0 && (
          <div className="pl-tpl-card-perms">
            {tpl.manifest.permissions.map((p) => (
              <span key={p} className="pl-tpl-perm-chip" title={p}>
                {permissionLabelMap.get(p) ?? p}
              </span>
            ))}
          </div>
        )}

        <div className="pl-tpl-card-foot">
          <span className="pl-tpl-card-meta">
            {headless ? <Server size={12} /> : <Smartphone size={12} />}
            <span>{platformLabel}</span>
          </span>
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
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t("scripts.dev.templatesModalTitle")}
      subtitle={t("scripts.dev.templatesModalSubtitle")}
    >
      {showGrouped ? (
        <div className="pl-tpl-sections">
          <section className="pl-tpl-section">
            <div className="pl-tpl-section-head">
              <span className="pl-tpl-section-title">
                <Smartphone size={13} />
                {t("scripts.dev.tplGroupDevice")}
              </span>
              <span className="pl-tpl-section-count">
                {t("scripts.dev.tplGroupCount", { count: deviceTemplates.length })}
              </span>
            </div>
            <div className="pl-grid pl-grid-2">{deviceTemplates.map(renderCard)}</div>
          </section>

          <section className="pl-tpl-section">
            <div className="pl-tpl-section-head">
              <span className="pl-tpl-section-title">
                <Server size={13} />
                {t("scripts.dev.tplGroupHeadless")}
              </span>
              <span className="pl-tpl-section-count">
                {t("scripts.dev.tplGroupCount", { count: headlessTemplates.length })}
              </span>
            </div>
            <div className="pl-grid pl-grid-2">{headlessTemplates.map(renderCard)}</div>
          </section>
        </div>
      ) : (
        <div className="pl-grid pl-grid-2">{visibleTemplates.map(renderCard)}</div>
      )}
    </Modal>
  );
}
