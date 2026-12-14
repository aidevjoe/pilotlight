import { AlertTriangle, Info, Plus, Radar, RefreshCw, Smartphone, Wifi } from "lucide-react";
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
  onAddManual?: () => void;
  onClose: () => void;
}

function scanSortRank(item: ScannedDeviceItem): number {
  if (item.state === "online") return 0;
  if (item.state === "unauthorized") return 1;
  if (item.state === "discovered") {
    if (item.info.includes("mdns:tcp")) return 2;
    if (item.pairAddr) return 3;
    return 4;
  }
  return 5;
}

function isPhantomOfflineEmulator(item: ScannedDeviceItem): boolean {
  return (
    item.platform === "android" &&
    item.state === "offline" &&
    /^emulator-\d+$/i.test(item.transportAddr) &&
    !item.info.includes("model:")
  );
}

function extractDisplaySerial(hardwareSerial?: string | null): string | null {
  if (!hardwareSerial) return null;
  const trimmed = hardwareSerial.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^(?:android|ios):/i, "");
}

export function DeviceScanModal({
  open,
  scanned,
  scanning,
  onRescan,
  onSelectScanned,
  onAddManual,
  onClose,
}: DeviceScanModalProps) {
  const { t } = useI18n();

  const sorted = [...scanned].sort((a, b) => {
    const rankDiff = scanSortRank(a) - scanSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.transportAddr.localeCompare(b.transportAddr);
  });

  const newDevices = sorted.filter((s) => !s.resolvedDeviceId);
  const configuredDevices = sorted.filter((s) => Boolean(s.resolvedDeviceId));
  const showGroupHeaders = newDevices.length > 0 && configuredDevices.length > 0;

  const renderDeviceRow = (s: ScannedDeviceItem) => {
    const isConfigured = Boolean(s.resolvedDeviceId);
    const isDiscovered = s.state === "discovered";
    const isMdnsTcp = s.info.includes("mdns:tcp");
    const isPhantomEmulator = isPhantomOfflineEmulator(s);
    const displaySerial = extractDisplaySerial(s.hardwareSerial);
    const statusTone =
      s.state === "online"
        ? "success"
        : s.state === "unauthorized"
          ? "warn"
          : isDiscovered
            ? "info"
            : "danger";
    const statusLabel =
      s.state === "online"
        ? t("devices.diag.online")
        : s.state === "unauthorized"
          ? s.platform === "ios"
            ? t("devices.scan.iosTokenRequiredBadge")
            : t("devices.diag.unauthorized")
          : isDiscovered
            ? s.pairAddr
              ? t("devices.scan.pairingReadyBadge")
              : isMdnsTcp
                ? t("devices.scan.discoveredTcpBadge")
                : t("devices.scan.discoveredBadge")
            : t("devices.diag.offline");
    const actionLabel = isConfigured
      ? t("devices.scan.updateConfig")
      : isDiscovered && s.platform === "android" && !isMdnsTcp
        ? t("devices.scan.pairAndAdd")
        : t("devices.scan.addDevice");

    const metaParts = [s.transportAddr];
    if (displaySerial && displaySerial !== s.transportAddr) {
      metaParts.push(`SN ${displaySerial}`);
    }
    if (s.pairAddr && s.pairAddr !== s.transportAddr) {
      metaParts.push(t("devices.scan.pairPortLabel", { addr: s.pairAddr }));
    }

    return (
      <div
        key={`${s.platform}-${s.transportAddr}`}
        className="pl-scan-item"
        data-configured={isConfigured ? "true" : undefined}
        data-offline={s.state === "offline" || s.state === "unknown" ? "true" : undefined}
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
              <div className="pl-scan-item-addr mono">{metaParts.join(" · ")}</div>
            </div>
          </div>
          <Button
            size="sm"
            variant={isConfigured || s.state === "offline" ? "default" : "primary"}
            onClick={() => onSelectScanned(s)}
            style={{ flexShrink: 0 }}
          >
            {actionLabel}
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

        {isDiscovered && s.platform === "android" && (
          <div className="pl-scan-hint" data-tone="info">
            <Wifi size={13} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
            <span>
              {s.pairAddr
                ? t("devices.scan.discoveredPairReadyHint")
                : isMdnsTcp
                  ? t("devices.scan.discoveredTcpHint")
                  : t("devices.scan.discoveredHint")}
            </span>
          </div>
        )}

        {isPhantomEmulator && (
          <div className="pl-scan-hint" data-tone="neutral">
            <Info size={13} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
            <span>{t("devices.scan.phantomEmulatorHint")}</span>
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
          {onAddManual && (
            <Button onClick={onAddManual} style={{ marginRight: "auto" }}>
              <Plus size={13} />
              {t("devices.scan.manualAdd")}
            </Button>
          )}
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
