import { RefreshCw } from "lucide-react";
import { Badge, Button, EmptyState, Modal } from "../../components/ui/index.js";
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

  return (
    <Modal
      open={open}
      title={t("devices.scan.modalTitle", { count: scanned.length })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onRescan} disabled={scanning}>
            <RefreshCw size={13} />{" "}
            {scanning ? t("devices.page.scanning") : t("devices.scan.rescan")}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      {scanned.length === 0 ? (
        <EmptyState title={t("devices.scan.emptyTitle")} detail={t("devices.scan.emptyDetail")} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {scanned.map((s) => (
            <div
              key={`${s.platform}-${s.transportAddr}`}
              className="pl-between"
              style={{
                padding: 10,
                borderRadius: 8,
                background: "var(--bg-elevated)",
                gap: 10,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <strong>{s.suggestedName}</strong>
                  <Badge tone={s.platform === "ios" ? "info" : "amber"}>
                    {formatPlatform(s.platform)}
                  </Badge>
                  <Badge
                    tone={
                      s.state === "online"
                        ? "success"
                        : s.state === "unauthorized"
                          ? "warn"
                          : "danger"
                    }
                  >
                    {s.state === "online"
                      ? t("devices.diag.online")
                      : s.state === "unauthorized"
                        ? s.platform === "ios"
                          ? t("devices.scan.iosTokenRequiredBadge")
                          : t("devices.diag.unauthorized")
                        : t("devices.diag.offline")}
                  </Badge>
                </div>
                <div className="muted mono" style={{ fontSize: 12 }}>
                  {s.transportAddr}
                </div>
                {s.state === "unauthorized" && (
                  <div style={{ fontSize: 12, color: "var(--status-warn)", marginTop: 4 }}>
                    {s.platform === "ios"
                      ? t("devices.scan.iosUnauthorizedHint")
                      : t("devices.scan.unauthorizedHint")}
                  </div>
                )}
              </div>
              <Button size="sm" variant="primary" onClick={() => onSelectScanned(s)}>
                {s.resolvedDeviceId ? t("devices.scan.updateConfig") : t("devices.scan.addDevice")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
