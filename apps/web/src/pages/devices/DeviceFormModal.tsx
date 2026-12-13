import type { DevicePlatform } from "@pilot/contracts";
import {
  Check,
  CheckCircle2,
  Copy,
  Link2,
  PlugZap,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Modal } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type {
  DevicePairPayload,
  DeviceProbePayload,
  FleetDeviceItem,
  ScannedDeviceItem,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export type DeviceFormTarget =
  { mode: "create"; preset?: ScannedDeviceItem } | { mode: "edit"; device: FleetDeviceItem };

interface DeviceFormModalProps {
  target: DeviceFormTarget | null;
  onClose: () => void;
  onSaved: (createdDeviceId?: string) => Promise<void>;
  onRequestDelete: (device: FleetDeviceItem) => void;
}

function buildDefaultDeviceId(
  platform: DevicePlatform,
  name: string,
  transportAddr: string,
): string {
  const raw = name.trim() || transportAddr.trim() || "dev";
  const slug = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^_+|_+$/g, "") || "dev";
  return `${platform}:${slug}`;
}

export function DeviceFormModal({
  target,
  onClose,
  onSaved,
  onRequestDelete,
}: DeviceFormModalProps) {
  const { t } = useI18n();
  const { pushToast } = useAppStore();

  const open = Boolean(target);
  const editing = target?.mode === "edit";

  const [deviceId, setDeviceId] = useState("");
  const [deviceIdTouched, setDeviceIdTouched] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<DevicePlatform>("android");
  const [transportAddr, setTransportAddr] = useState("");
  const [savingDevice, setSavingDevice] = useState(false);

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<DeviceProbePayload | null>(null);
  const [authPolling, setAuthPolling] = useState(false);

  const [pairOpen, setPairOpen] = useState(false);
  const [pairAddr, setPairAddr] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairResult, setPairResult] = useState<DevicePairPayload | null>(null);

  const probeAddress = useCallback(
    async (targetPlatform: DevicePlatform, rawAddr: string, isEdit: boolean) => {
      const addr = rawAddr.trim();
      if (!addr) {
        pushToast(t("devices.form.enterAddrToast"), { tone: "warn" });
        return;
      }
      setProbing(true);
      try {
        const res = await api.probeDevice({ platform: targetPlatform, transportAddr: addr });
        setProbeResult(res);
        if (res.state === "online") {
          if (res.suggestedName) {
            setName((prev) => (prev.trim() ? prev : (res.suggestedName ?? prev)));
          }
          if (!isEdit) {
            setDeviceId((prev) => {
              if (deviceIdTouched) return prev;
              return buildDefaultDeviceId(targetPlatform, res.suggestedName || "", addr);
            });
          }
          pushToast(t("devices.form.probeSuccessToast"), {
            tone: "success",
            detail: `${res.resolvedAddr} · ${res.latencyMs}ms`,
          });
        } else if (res.state === "unauthorized") {
          pushToast(
            targetPlatform === "ios"
              ? t("devices.form.probeUnauthorizedToastIos")
              : t("devices.form.probeUnauthorizedToast"),
            {
              tone: "warn",
              detail: res.message,
            },
          );
        } else {
          pushToast(t("devices.form.probeFailedToast"), { tone: "danger", detail: res.message });
        }
      } catch (err) {
        pushToast(t("devices.form.probeErrToast"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setProbing(false);
      }
    },
    [deviceIdTouched, pushToast, t],
  );

  const runProbe = () => void probeAddress(platform, transportAddr, editing);

  // 初始化或重置弹窗表单状态
  useEffect(() => {
    setProbeResult(null);
    setAuthPolling(false);
    setPairOpen(false);
    setPairAddr("");
    setPairingCode("");
    setPairResult(null);
    setDeviceIdTouched(false);
    setAdvancedOpen(false);
    setCopiedId(false);

    if (!target) return;
    if (target.mode === "edit") {
      setDeviceId(target.device.deviceId);
      setName(target.device.name);
      setPlatform(target.device.platform);
      setTransportAddr(target.device.transportAddr);
      return;
    }

    const preset = target.preset;
    const nextPlatform = preset?.platform ?? "android";
    const nextAddr = preset?.transportAddr ?? "";
    const nextName = preset?.suggestedName ?? "";
    setPlatform(nextPlatform);
    setTransportAddr(nextAddr);
    setName(nextName);
    setDeviceId(preset?.resolvedDeviceId ?? buildDefaultDeviceId(nextPlatform, nextName, nextAddr));
    if (preset?.state === "unauthorized" && nextPlatform === "android" && nextAddr) {
      void probeAddress(nextPlatform, nextAddr, false);
    }
  }, [target, probeAddress]);

  // Android 设备待手机授权时，每 2 秒静默轮询（最长 30 秒）
  useEffect(() => {
    if (
      !open ||
      platform !== "android" ||
      probeResult?.state !== "unauthorized" ||
      !transportAddr.trim()
    ) {
      setAuthPolling(false);
      return;
    }
    let cancelled = false;
    let attempts = 0;
    const addr = transportAddr.trim();
    setAuthPolling(true);
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 15) {
        window.clearInterval(timer);
        if (!cancelled) setAuthPolling(false);
        return;
      }
      void api
        .probeDevice({ platform: "android", transportAddr: addr })
        .then((res) => {
          if (cancelled) return;
          if (res.state !== "unauthorized") {
            window.clearInterval(timer);
            setAuthPolling(false);
            setProbeResult(res);
            if (res.state === "online") {
              if (res.suggestedName) {
                setName((prev) => (prev.trim() ? prev : (res.suggestedName ?? prev)));
              }
              pushToast(t("devices.form.authSuccessToast"), {
                tone: "success",
                detail: res.resolvedAddr,
              });
            }
          }
        })
        .catch(() => {
          // 轮询出错时继续等待下次重试
        });
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      setAuthPolling(false);
    };
  }, [open, platform, probeResult?.state, transportAddr, pushToast, t]);

  const runPair = async () => {
    const addr = pairAddr.trim();
    const code = pairingCode.trim();
    if (!addr || !code) {
      pushToast(t("devices.form.pairInputWarn"), { tone: "warn" });
      return;
    }
    setPairing(true);
    setPairResult(null);
    try {
      const res = await api.pairDevice({ pairAddr: addr, pairingCode: code });
      setPairResult(res);
      if (res.ok) {
        pushToast(t("devices.form.pairSuccessToast"), {
          tone: "success",
          detail: t("devices.form.pairSuccessDetail"),
        });
      } else {
        pushToast(t("devices.form.pairFailedToast"), { tone: "danger", detail: res.message });
      }
    } catch (err) {
      pushToast(t("devices.form.pairErrToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPairing(false);
    }
  };

  const copyDeviceId = async () => {
    try {
      await navigator.clipboard.writeText(deviceId);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1500);
    } catch {
      pushToast(deviceId, { tone: "info" });
    }
  };

  const submitForm = async () => {
    if (savingDevice) return;
    setSavingDevice(true);
    try {
      if (editing) {
        await api.updateDevice(deviceId, { name, platform, transportAddr });
        pushToast(t("devices.form.updatedToast"), { tone: "success" });
        onClose();
        await onSaved();
      } else {
        const resolvedId = deviceId.trim() || buildDefaultDeviceId(platform, name, transportAddr);
        await api.createDevice({ deviceId: resolvedId, name, platform, transportAddr });
        pushToast(t("devices.form.addedToast"), { tone: "success" });
        onClose();
        await onSaved(resolvedId);
      }
    } catch (err) {
      pushToast(t("devices.form.saveFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingDevice(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? t("devices.form.editTitle") : t("devices.form.addTitle")}
      onClose={() => {
        if (savingDevice) return;
        onClose();
      }}
      footer={
        <>
          {target?.mode === "edit" && (
            <Button
              variant="danger"
              disabled={savingDevice}
              style={{ marginRight: "auto" }}
              onClick={() => {
                onClose();
                onRequestDelete(target.device);
              }}
            >
              <Trash2 size={13} /> {t("devices.form.deleteBtn")}
            </Button>
          )}
          <Button disabled={savingDevice} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={savingDevice} onClick={() => void submitForm()}>
            {savingDevice ? t("common.saving") : t("common.save")}
          </Button>
        </>
      }
    >
      {editing && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div className="pl-between" style={{ gap: 8 }}>
            <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
              <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
                {t("devices.form.deviceIdLabel")}
              </span>
              <code
                className="mono"
                style={{
                  fontSize: 12.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {deviceId}
              </code>
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={() => void copyDeviceId()}>
              {copiedId ? <Check size={12} /> : <Copy size={12} />}
              {copiedId ? t("devices.form.copiedId") : t("devices.form.copyId")}
            </Button>
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {t("devices.form.deviceIdImmutableHint")}
          </div>
        </div>
      )}
      <label className="pl-field">
        <span className="pl-label">{t("devices.form.platformLabel")}</span>
        <select
          className="pl-select"
          value={platform}
          onChange={(e) => {
            const nextPlatform = e.target.value as DevicePlatform;
            setPlatform(nextPlatform);
            setProbeResult(null);
            if (!editing && !deviceIdTouched && !target?.preset?.resolvedDeviceId) {
              setDeviceId(
                buildDefaultDeviceId(
                  nextPlatform,
                  name || probeResult?.suggestedName || "",
                  transportAddr,
                ),
              );
            }
          }}
        >
          <option value="android">Android (ADB + Scrcpy)</option>
          <option value="ios">iOS (Swipt)</option>
        </select>
      </label>
      <div className="pl-field">
        <span className="pl-label">{t("devices.form.addrLabel")}</span>
        <div className="pl-row" style={{ gap: 8 }}>
          <input
            className="pl-input mono"
            style={{ flex: 1 }}
            value={transportAddr}
            onChange={(e) => {
              const nextAddr = e.target.value;
              setTransportAddr(nextAddr);
              setProbeResult(null);
              if (!editing && !deviceIdTouched && !target?.preset?.resolvedDeviceId) {
                setDeviceId(
                  buildDefaultDeviceId(
                    platform,
                    name || probeResult?.suggestedName || "",
                    nextAddr,
                  ),
                );
              }
            }}
            placeholder={
              platform === "android"
                ? t("devices.form.addrPlaceholderAndroid")
                : t("devices.form.addrPlaceholderIos")
            }
          />
          <Button
            type="button"
            disabled={probing || !transportAddr.trim()}
            onClick={() => void runProbe()}
          >
            <PlugZap size={13} /> {probing ? t("devices.form.probing") : t("devices.form.testConn")}
          </Button>
        </div>
      </div>
      <label className="pl-field">
        <span className="pl-label">{t("devices.form.nameLabel")}</span>
        <input
          className="pl-input"
          value={name}
          onChange={(e) => {
            const nextName = e.target.value;
            setName(nextName);
            if (!editing && !deviceIdTouched && !target?.preset?.resolvedDeviceId) {
              setDeviceId(buildDefaultDeviceId(platform, nextName, transportAddr));
            }
          }}
          placeholder={t("devices.form.namePlaceholder")}
        />
      </label>

      {probeResult && (
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            border:
              probeResult.state === "online"
                ? "1px solid var(--status-success)"
                : probeResult.state === "unauthorized"
                  ? "1px solid var(--status-warn)"
                  : "1px solid var(--status-danger)",
            background: "var(--bg-elevated)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12.5,
          }}
        >
          <div className="pl-between" style={{ gap: 8 }}>
            <div className="pl-row" style={{ gap: 6 }}>
              {probeResult.state === "online" ? (
                <CheckCircle2 size={15} style={{ color: "var(--status-success)" }} />
              ) : probeResult.state === "unauthorized" ? (
                <ShieldAlert size={15} style={{ color: "var(--status-warn)" }} />
              ) : (
                <XCircle size={15} style={{ color: "var(--status-danger)" }} />
              )}
              <strong>
                {probeResult.state === "online"
                  ? t("devices.form.probeOnlineTitle", { ms: probeResult.latencyMs })
                  : probeResult.state === "unauthorized"
                    ? platform === "ios"
                      ? t("devices.form.probeUnauthTitleIos")
                      : t("devices.form.probeUnauthTitle")
                    : t("devices.form.probeFailTitle")}
              </strong>
            </div>
            {probeResult.state === "unauthorized" && authPolling && (
              <Badge tone="warn" dot pulse>
                {t("devices.form.authPolling")}
              </Badge>
            )}
          </div>
          <div className="muted">{probeResult.message}</div>
          {probeResult.state === "unauthorized" && platform === "ios" && (
            <div style={{ fontSize: 12, lineHeight: 1.5, marginTop: 2 }}>
              {t("devices.form.iosTokenHint")}
            </div>
          )}
          {probeResult.state === "unauthorized" && platform === "android" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
              <div style={{ lineHeight: 1.5 }}>
                {t("devices.form.authStep1Prefix")}
                <strong>{t("devices.form.authStep1Allow")}</strong>
                {t("devices.form.authStep1Suffix")}
                <br />
                {t("devices.form.authStep2")}
              </div>
              <div className="pl-row">
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={probing}
                  onClick={() => void runProbe()}
                >
                  <RefreshCw size={12} /> {t("devices.form.recheckAuth")}
                </Button>
              </div>
            </div>
          )}
          {probeResult.state !== "online" &&
            probeResult.state !== "unauthorized" &&
            platform === "android" && (
              <div className="muted" style={{ fontSize: 12 }}>
                {t("devices.form.probeHint")}
              </div>
            )}
        </div>
      )}

      {!editing && (
        <div style={{ marginTop: 4 }}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            <SlidersHorizontal size={13} />{" "}
            {advancedOpen ? t("devices.form.advancedCollapse") : t("devices.form.advancedExpand")}
          </Button>
          {advancedOpen && (
            <div
              style={{
                marginTop: 6,
                padding: 10,
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <label className="pl-field" style={{ marginBottom: 0 }}>
                <span className="pl-label">{t("devices.form.deviceIdLabel")}</span>
                <input
                  className="pl-input mono"
                  value={deviceId}
                  onChange={(e) => {
                    setDeviceId(e.target.value);
                    setDeviceIdTouched(true);
                  }}
                  placeholder={t("devices.form.deviceIdPlaceholder")}
                />
              </label>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("devices.form.deviceIdCreateHint")}
              </div>
            </div>
          )}
        </div>
      )}

      {platform === "android" && (
        <div style={{ marginTop: 4 }}>
          <Button type="button" size="sm" variant="ghost" onClick={() => setPairOpen((v) => !v)}>
            <Link2 size={13} />{" "}
            {pairOpen ? t("devices.form.pairCollapse") : t("devices.form.pairExpand")}
          </Button>
          {pairOpen && (
            <div
              style={{
                marginTop: 6,
                padding: 10,
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div className="muted" style={{ fontSize: 12 }}>
                {t("devices.form.pairGuide")}
              </div>
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input
                  className="pl-input mono"
                  style={{ flex: 2, minWidth: 160 }}
                  value={pairAddr}
                  onChange={(e) => setPairAddr(e.target.value)}
                  placeholder={t("devices.form.pairAddrPlaceholder")}
                />
                <input
                  className="pl-input mono"
                  style={{ flex: 1, minWidth: 100 }}
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value)}
                  placeholder={t("devices.form.pairCodePlaceholder")}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={pairing || !pairAddr.trim() || !pairingCode.trim()}
                  onClick={() => void runPair()}
                >
                  {pairing ? t("devices.form.pairing") : t("devices.form.pairBtn")}
                </Button>
              </div>
              {pairResult && (
                <div
                  style={{
                    fontSize: 12,
                    color: pairResult.ok ? "var(--status-success)" : "var(--status-danger)",
                  }}
                >
                  {pairResult.message}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
