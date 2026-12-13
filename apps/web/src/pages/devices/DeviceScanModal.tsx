import { AlertTriangle, Radar, RefreshCw, Smartphone } from "lucide-react";
import { Badge, Button, EmptyState, Modal, Skeleton } from "../../components/ui/index.js";
import type { ScannedDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";

interface DeviceScanModalProps {
  open: boolean;
  scanned: ScannedDeviceItem[];
  scanning: boolean;
  onRescan: () => void;
  onSelectScanned: (item: ScannedDeviceItem) => void;
  onClose: () => void;
}

export function DeviceScanModal({
  open,
  scanned,
  scanning,
  onRescan,
  onSelectScanned,
  onClose,
}: DeviceScanModalProps) {
  const { t } = useI18n();

  const newDevices = scanned.filter((s) => !s.resolvedDeviceId);
  const configuredDevices = scanned.filter((s) => Boolean(s.resolvedDeviceId));
  const showGroupHeaders = newDevices.length > 0 && configuredDevices.length > 0;

  const renderDeviceRow = (s: ScannedDeviceItem) => {
    const isConfigured = Boolean(s.resolvedDeviceId);
    const statusTone =
      s.state === "online" ? "success" : s.state === "unauthorized" ? "warn" : "danger";
    const statusLabel =
      s.state === "online"
        ? t("devices.diag.online")
        : s.state === "unauthorized"
          ? s.platform === "ios"
            ? t("devices.scan.iosTokenRequiredBadge")
            : t("devices.diag.unauthorized")
          : t("devices.diag.offline");

    return (
      <div
        key={`${s.platform}-${s.transportAddr}`}
        className="pl-scan-item"
        data-configured={isConfigured ? "true" : undefined}
      >
        <div className="pl-scan-item-main">
          <div className="pl-scan-item-head">
            <span className="pl-scan-item-icon" data-platform={s.platform} aria-hidden="true">
              <Smartphone size={14} />
            </span>
            <div className="pl-scan-item-info">
              <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>{s.suggestedName}</strong>
                <Badge tone={s.platform === "ios" ? "info" : "amber"}>
                  {formatPlatform(s.platform)}
                </Badge>
                <Badge tone={statusTone} dot>
                  {statusLabel}
                </Badge>
                {isConfigured && <Badge tone="neutral">{t("devices.scan.configuredBadge")}</Badge>}
              </div>
              <div className="pl-scan-item-addr mono">{s.transportAddr}</div>
            </div>
          </div>
          <Button
            size="sm"
            variant={isConfigured ? "default" : "primary"}
            onClick={() => onSelectScanned(s)}
            style={{ flexShrink: 0 }}
          >
            {isConfigured ? t("devices.scan.updateConfig") : t("devices.scan.addDevice")}
          </Button>
        </div>

        {s.state === "unauthorized" && (
          <div className="pl-scan-hint">
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
            <span>
              {s.platform === "ios"
                ? t("devices.scan.iosUnauthorizedHint")
                : t("devices.scan.unauthorizedHint")}
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <Modal
      open={open}
      title={t("devices.scan.modalTitle", { count: scanned.length })}
      onClose={onClose}
      footer={
        <>
          <Button
            variant={scanned.length === 0 && !scanning ? "primary" : "default"}
            onClick={onRescan}
            disabled={scanning}
          >
            <RefreshCw size={13} className={scanning ? "pl-spin" : undefined} />
            {scanning ? t("devices.page.scanning") : t("devices.scan.rescan")}
          </Button>
          <Button onClick={onClose}>{t("common.close")}</Button>
        </>
      }
    >
      {scanning && scanned.length === 0 ? (
        <div className="pl-scan-loading">
          <div className="pl-scan-loading-head">
            <span className="pl-scan-radar-icon" aria-hidden="true">
              <Radar size={18} className="pl-spin" />
            </span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                {t("devices.scan.scanningTitle")}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("devices.scan.scanningDetail")}
              </div>
            </div>
          </div>
          <Skeleton rows={3} />
        </div>
      ) : scanned.length === 0 ? (
        <EmptyState title={t("devices.scan.emptyTitle")} detail={t("devices.scan.emptyDetail")} />
      ) : (
        <div className="pl-scan-results">
          {scanning && (
            <div className="pl-scan-inline-progress">
              <RefreshCw size={12} className="pl-spin" aria-hidden="true" />
              <span>{t("devices.scan.scanningInline")}</span>
            </div>
          )}

          {newDevices.length > 0 && (
            <div className="pl-scan-group">
              {showGroupHeaders && (
                <div className="pl-scan-group-head">
                  {t("devices.scan.groupNew", { count: newDevices.length })}
                </div>
              )}
              {newDevices.map(renderDeviceRow)}
            </div>
          )}

          {configuredDevices.length > 0 && (
            <div className="pl-scan-group">
              {showGroupHeaders && (
                <div className="pl-scan-group-head">
                  {t("devices.scan.groupConfigured", { count: configuredDevices.length })}
                </div>
              )}
              {configuredDevices.map(renderDeviceRow)}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
