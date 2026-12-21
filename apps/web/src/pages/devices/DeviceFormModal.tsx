import {
  type DevicePlatform,
  type DeviceScrcpyOverride,
  detectScrcpyQualityPreset,
  extractDeviceScrcpyOverride,
  isVirtualDisplayHiddenForDevice,
  SCRCPY_QUALITY_PRESETS,
  type ScrcpyQualityPresetKey,
  type ScrcpyVideoCodecPreference,
} from "@pilot/contracts";
import { CheckCircle2, PlugZap, RefreshCw, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  CollapsibleSection,
  FieldError,
  Input,
  InternalIdMeta,
  Modal,
  SegmentedControl,
  Select,
} from "../../components/ui/index.js";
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
  const virtualDisplayHidden =
    target?.mode === "edit" && isVirtualDisplayHiddenForDevice(target.device.metadata);
  const modalSessionKey = target
    ? target.mode === "edit"
      ? `edit:${target.device.deviceId}`
      : `create:${target.preset?.transportAddr ?? "new"}`
    : "closed";

  const [deviceId, setDeviceId] = useState("");
  const [deviceIdTouched, setDeviceIdTouched] = useState(false);
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<DevicePlatform>("android");
  const [transportAddr, setTransportAddr] = useState("");
  const [castingPreset, setCastingPreset] = useState<"inherit" | ScrcpyQualityPresetKey | "custom">(
    "inherit",
  );
  const [castingCodec, setCastingCodec] = useState<"inherit" | ScrcpyVideoCodecPreference>(
    "inherit",
  );
  const [castingDisplay, setCastingDisplay] = useState<string>("");
  const [existingCustomOverride, setExistingCustomOverride] = useState<DeviceScrcpyOverride | null>(
    null,
  );
  const [savingDevice, setSavingDevice] = useState(false);
  const [addrError, setAddrError] = useState<string | null>(null);
  const addrInputRef = useRef<HTMLInputElement | null>(null);

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<DeviceProbePayload | null>(null);
  const [authPolling, setAuthPolling] = useState(false);
  const [pairAddr, setPairAddr] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairResult, setPairResult] = useState<DevicePairPayload | null>(null);
  const autoProbeTimerRef = useRef<number | null>(null);

  const clearAutoProbeTimer = useCallback(() => {
    if (autoProbeTimerRef.current !== null) {
      window.clearTimeout(autoProbeTimerRef.current);
      autoProbeTimerRef.current = null;
    }
  }, []);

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
    clearAutoProbeTimer();
    setProbeResult(null);
    setAuthPolling(false);
    setPairAddr("");
    setPairingCode("");
    setPairResult(null);
    setDeviceIdTouched(false);
    setAddrError(null);

    if (!target) return;
    if (target.mode === "edit") {
      setDeviceId(target.device.deviceId);
      setName(target.device.name);
      setPlatform(target.device.platform);
      setTransportAddr(target.device.transportAddr);
      const override = extractDeviceScrcpyOverride(target.device.metadata);
      setExistingCustomOverride(override);
      if (!override) {
        setCastingPreset("inherit");
        setCastingCodec("inherit");
        setCastingDisplay("");
      } else {
        const resolvedPreset =
          override.preset && override.preset !== "custom"
            ? override.preset
            : override.maxSize !== undefined &&
                override.maxFps !== undefined &&
                override.videoBitRate !== undefined &&
                override.iFrameInterval !== undefined
              ? detectScrcpyQualityPreset({
                  maxSize: override.maxSize,
                  maxFps: override.maxFps,
                  videoBitRate: override.videoBitRate,
                  iFrameInterval: override.iFrameInterval,
                })
              : "inherit";
        setCastingPreset(resolvedPreset);
        setCastingCodec(override.videoCodec ?? "inherit");
        setCastingDisplay(override.newDisplay ?? "");
      }
      return;
    }

    setExistingCustomOverride(null);
    setCastingPreset("inherit");
    setCastingCodec("inherit");
    setCastingDisplay("");

    const preset = target.preset;
    const nextPlatform = preset?.platform ?? "android";
    const isPairingOnly = Boolean(preset?.info?.includes("mdns:pairing-only"));
    const nextAddr = isPairingOnly ? "" : (preset?.transportAddr ?? "");
    const nextName =
      preset?.suggestedName && preset.suggestedName !== preset.transportAddr
        ? preset.suggestedName
        : "";
    setPlatform(nextPlatform);
    setTransportAddr(nextAddr);
    setName(nextName);
    setPairAddr(preset?.pairAddr ?? (isPairingOnly ? (preset?.transportAddr ?? "") : ""));
    setDeviceId(preset?.resolvedDeviceId ?? buildDefaultDeviceId(nextPlatform, nextName, nextAddr));
    if (preset?.state === "unauthorized" && nextPlatform === "android" && nextAddr) {
      void probeAddress(nextPlatform, nextAddr, false);
    }
    return clearAutoProbeTimer;
  }, [target, probeAddress, clearAutoProbeTimer]);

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
        const targetConnectAddr = transportAddr.trim();
        const shouldAutoProbe = Boolean(targetConnectAddr && targetConnectAddr !== addr);
        pushToast(t("devices.form.pairSuccessToast"), {
          tone: "success",
          detail: shouldAutoProbe
            ? t("devices.form.pairSuccessAutoTestDetail")
            : t("devices.form.pairSuccessDetail"),
        });
        if (shouldAutoProbe) {
          clearAutoProbeTimer();
          autoProbeTimerRef.current = window.setTimeout(() => {
            autoProbeTimerRef.current = null;
            void probeAddress("android", targetConnectAddr, editing);
          }, 400);
        }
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

  const buildScrcpyOverridePayload = (): DeviceScrcpyOverride | null | undefined => {
    if (platform !== "android") return undefined;
    if (castingPreset === "inherit" && castingCodec === "inherit" && !castingDisplay) {
      return null;
    }
    const next: DeviceScrcpyOverride = {};
    if (castingPreset === "custom" && existingCustomOverride) {
      Object.assign(next, existingCustomOverride, { preset: "custom" as const });
    } else if (castingPreset !== "inherit" && castingPreset !== "custom") {
      next.preset = castingPreset;
      Object.assign(next, SCRCPY_QUALITY_PRESETS[castingPreset]);
    }
    if (castingCodec !== "inherit") {
      next.videoCodec = castingCodec;
    } else {
      delete next.videoCodec;
    }
    if (castingDisplay) {
      next.newDisplay = castingDisplay;
    } else {
      delete next.newDisplay;
    }
    return Object.keys(next).length > 0 ? next : null;
  };

  const submitForm = async () => {
    if (savingDevice) return;
    if (!transportAddr.trim()) {
      setAddrError(t("devices.form.enterAddrToast"));
      addrInputRef.current?.focus();
      return;
    }
    setAddrError(null);
    setSavingDevice(true);
    try {
      const scrcpyOverride = buildScrcpyOverridePayload();
      if (editing) {
        await api.updateDevice(deviceId, { name, platform, transportAddr, scrcpyOverride });
        pushToast(t("devices.form.updatedToast"), { tone: "success" });
        onClose();
        await onSaved();
      } else {
        const resolvedId = deviceId.trim() || buildDefaultDeviceId(platform, name, transportAddr);
        const hardwareSerial =
          target?.mode === "create" ? (target.preset?.hardwareSerial ?? undefined) : undefined;
        await api.createDevice({
          deviceId: resolvedId,
          name,
          platform,
          transportAddr,
          hardwareSerial,
          scrcpyOverride: scrcpyOverride ?? undefined,
        });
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
          <Button variant="primary" disabled={savingDevice} onClick={() => void submitForm()}>
            {savingDevice ? t("common.saving") : t("common.save")}
          </Button>
        </>
      }
    >
      <div className="pl-field">
        <span className="pl-label">{t("devices.form.platformLabel")}</span>
        <SegmentedControl<DevicePlatform>
          ariaLabel={t("devices.form.platformLabel")}
          value={platform}
          onChange={(nextPlatform) => {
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
          options={[
            { value: "android", label: "Android (ADB + Scrcpy)" },
            { value: "ios", label: "iOS (Swipt)" },
          ]}
        />
      </div>
      <div className="pl-field">
        <span className="pl-label">{t("devices.form.addrLabel")}</span>
        <div className="pl-row pl-gap-2">
          <Input
            ref={addrInputRef}
            mono
            className="pl-flex-1"
            aria-invalid={Boolean(addrError) || undefined}
            value={transportAddr}
            onChange={(e) => {
              const nextAddr = e.target.value;
              setTransportAddr(nextAddr);
              if (addrError) setAddrError(null);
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
        <FieldError message={addrError} />
      </div>
      <label className="pl-field">
        <span className="pl-label">{t("devices.form.nameLabel")}</span>
        <Input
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
          className="pl-probe-result"
          data-tone={
            probeResult.state === "online"
              ? "success"
              : probeResult.state === "unauthorized"
                ? "warn"
                : "danger"
          }
        >
          <div className="pl-between pl-gap-2">
            <div className="pl-row pl-gap-1-5">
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
            <div style={{ fontSize: "var(--text-xs)", lineHeight: 1.5, marginTop: 2 }}>
              {t("devices.form.iosTokenHint")}
            </div>
          )}
          {probeResult.state === "unauthorized" && platform === "android" && (
            <div className="pl-flex-col pl-gap-1-5 pl-mt-0-5">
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
              <div className="muted pl-text-xs">{t("devices.form.probeHint")}</div>
            )}
        </div>
      )}

      {(!editing || platform === "android") && (
        <CollapsibleSection
          key={`adv:${modalSessionKey}`}
          title={t("devices.form.advancedExpand")}
          defaultOpen={
            platform === "android" &&
            (castingPreset !== "inherit" || castingCodec !== "inherit" || Boolean(castingDisplay))
          }
        >
          {!editing && (
            <>
              <label className="pl-field pl-mb-0">
                <span className="pl-label">{t("devices.form.deviceIdLabel")}</span>
                <Input
                  mono
                  value={deviceId}
                  onChange={(e) => {
                    setDeviceId(e.target.value);
                    setDeviceIdTouched(true);
                  }}
                  placeholder={t("devices.form.deviceIdPlaceholder")}
                />
              </label>
              <div className="muted pl-text-xs">{t("devices.form.deviceIdCreateHint")}</div>
            </>
          )}

          {platform === "android" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                ...(!editing
                  ? { paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }
                  : {}),
              }}
            >
              <div className="pl-grid pl-grid-2">
                <label className="pl-field pl-mb-0">
                  <span className="pl-label">{t("devices.form.castingPresetLabel")}</span>
                  <Select
                    value={castingPreset}
                    onChange={(e) =>
                      setCastingPreset(
                        e.target.value as "inherit" | ScrcpyQualityPresetKey | "custom",
                      )
                    }
                  >
                    <option value="inherit">{t("devices.form.castingInherit")}</option>
                    <option value="smooth">{t("settings.casting.qualitySmooth")}</option>
                    <option value="balanced">{t("settings.casting.qualityBalanced")}</option>
                    <option value="sharp">{t("settings.casting.qualitySharp")}</option>
                    <option value="ultra">{t("settings.casting.qualityUltra")}</option>
                    <option value="tablet">{t("settings.casting.qualityTablet")}</option>
                    <option value="uhd">{t("settings.casting.qualityUhd")}</option>
                    {castingPreset === "custom" && (
                      <option value="custom">{t("settings.casting.qualityCustom")}</option>
                    )}
                  </Select>
                </label>
                {editing && (
                  <label className="pl-field pl-mb-0">
                    <span className="pl-label">{t("devices.form.castingCodecLabel")}</span>
                    <Select
                      value={castingCodec}
                      onChange={(e) =>
                        setCastingCodec(e.target.value as "inherit" | ScrcpyVideoCodecPreference)
                      }
                    >
                      <option value="inherit">{t("devices.form.castingCodecInherit")}</option>
                      <option value="auto">{t("settings.casting.codecAuto")}</option>
                      <option value="h264">H.264</option>
                      <option value="h265">H.265</option>
                    </Select>
                  </label>
                )}
                {(!virtualDisplayHidden || Boolean(castingDisplay)) && (
                  <label className="pl-field pl-mb-0">
                    <span className="pl-label">{t("devices.console.displayMenuTitle")}</span>
                    <Select
                      value={castingDisplay}
                      onChange={(e) => setCastingDisplay(e.target.value)}
                    >
                      <option value="">{t("devices.console.displayMain")}</option>
                      {!virtualDisplayHidden && (
                        <>
                          <option value="1080x1920/320">
                            {t("devices.console.displayVirtualPortrait")}
                          </option>
                          <option value="1920x1080/240">
                            {t("devices.console.displayVirtualLandscape")}
                          </option>
                        </>
                      )}
                      {castingDisplay &&
                        (virtualDisplayHidden ||
                          (castingDisplay !== "1080x1920/320" &&
                            castingDisplay !== "1920x1080/240")) && (
                          <option value={castingDisplay}>{castingDisplay}</option>
                        )}
                    </Select>
                  </label>
                )}
              </div>
              <div className="muted pl-text-xs">{t("devices.form.castingPresetHint")}</div>
            </div>
          )}
        </CollapsibleSection>
      )}

      {platform === "android" && (
        <CollapsibleSection
          key={`pair:${modalSessionKey}`}
          title={t("devices.form.pairExpand")}
          defaultOpen={Boolean(
            target?.mode === "create" &&
              target.preset?.platform === "android" &&
              (target.preset.state === "discovered" || Boolean(target.preset.pairAddr)) &&
              !target.preset.info.includes("mdns:tcp"),
          )}
        >
          <div className="muted pl-text-xs">{t("devices.form.pairGuide")}</div>
          <div className="pl-row pl-gap-2 pl-flex-wrap">
            <Input
              mono
              style={{ flex: 2, minWidth: 160 }}
              value={pairAddr}
              onChange={(e) => setPairAddr(e.target.value)}
              placeholder={t("devices.form.pairAddrPlaceholder")}
            />
            <Input
              mono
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
                fontSize: "var(--text-xs)",
                color: pairResult.ok ? "var(--status-success)" : "var(--status-danger)",
              }}
            >
              {pairResult.message}
            </div>
          )}
        </CollapsibleSection>
      )}
      {editing && (
        <InternalIdMeta
          id={deviceId}
          label={t("devices.form.deviceIdLabel")}
          hint={t("devices.form.deviceIdImmutableHint")}
          copyLabel={t("devices.form.copyId")}
          copiedLabel={t("devices.form.copiedId")}
        />
      )}
    </Modal>
  );
}
