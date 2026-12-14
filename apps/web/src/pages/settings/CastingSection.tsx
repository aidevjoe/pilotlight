import type { AppConfigView, IosCastMode } from "@pilot/contracts";
import { Monitor, Smartphone } from "lucide-react";
import {
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "../../components/settings/SettingsControls.js";
import { Card, CollapsibleSection } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import { detectQualityPreset, type QualityPresetKey, SCRCPY_PRESETS } from "./types.js";

export interface CastingSectionProps {
  config: AppConfigView;
  customQualitySelected: boolean;
  onChangeCustomQualitySelected: (next: boolean) => void;
  onChangeConfig: (next: AppConfigView) => void;
}

export function CastingSection({
  config,
  customQualitySelected,
  onChangeCustomQualitySelected,
  onChangeConfig,
}: CastingSectionProps) {
  const { t } = useI18n();
  const detectedQualityPreset = detectQualityPreset(config.scrcpy);
  const qualityPreset: QualityPresetKey = customQualitySelected ? "custom" : detectedQualityPreset;

  return (
    <>
      <Card
        title={
          <span className="pl-row">
            <Monitor size={15} /> {t("settings.casting.androidCard")}
          </span>
        }
      >
        <div className="pl-setting-list">
          <SettingRow
            title={t("settings.casting.connectPolicy")}
            description={t("settings.casting.connectPolicyDesc")}
            stackOnMobile
            control={
              <select
                aria-label={t("settings.casting.connectPolicyAria")}
                className="pl-select pl-setting-control-select"
                value={config.scrcpy.mode}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: {
                      ...config.scrcpy,
                      mode: e.target.value as AppConfigView["scrcpy"]["mode"],
                    },
                  })
                }
              >
                <option value="on_demand">{t("settings.casting.modeOnDemand")}</option>
                <option value="resident">{t("settings.casting.modeResident")}</option>
                <option value="off">{t("settings.casting.modeOff")}</option>
              </select>
            }
          />
          <SettingRow
            title={t("settings.casting.qualityPreset")}
            description={t("settings.casting.qualityPresetDesc")}
            stackOnMobile
            control={
              <select
                aria-label={t("settings.casting.qualityPresetAria")}
                className="pl-select pl-setting-control-select"
                value={qualityPreset}
                onChange={(e) => {
                  const val = e.target.value as QualityPresetKey;
                  if (val === "custom") {
                    onChangeCustomQualitySelected(true);
                    return;
                  }
                  onChangeCustomQualitySelected(false);
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, ...SCRCPY_PRESETS[val] },
                  });
                }}
              >
                <option value="smooth">{t("settings.casting.qualitySmooth")}</option>
                <option value="balanced">{t("settings.casting.qualityBalanced")}</option>
                <option value="sharp">{t("settings.casting.qualitySharp")}</option>
                <option value="ultra">{t("settings.casting.qualityUltra")}</option>
                <option value="tablet">{t("settings.casting.qualityTablet")}</option>
                <option value="uhd">{t("settings.casting.qualityUhd")}</option>
                <option value="custom">{t("settings.casting.qualityCustom")}</option>
              </select>
            }
          />
          <SettingRow
            title={t("settings.casting.videoCodec")}
            description={t("settings.casting.videoCodecDesc")}
            stackOnMobile
            control={
              <SegmentedControl<"auto" | "h264" | "h265">
                ariaLabel={t("settings.casting.videoCodecAria")}
                value={config.scrcpy.videoCodec ?? "auto"}
                onChange={(videoCodec) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, videoCodec },
                  })
                }
                options={[
                  { value: "auto", label: t("settings.casting.codecAuto") },
                  { value: "h264", label: "H.264" },
                  { value: "h265", label: "H.265" },
                ]}
              />
            }
          />
          {qualityPreset === "custom" && (
            <div
              style={{
                padding: 12,
                margin: "4px 0 8px",
                borderRadius: 10,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="pl-grid pl-grid-2">
                <label className="pl-field">
                  <span className="pl-label">{t("settings.casting.maxSize")}</span>
                  <input
                    type="number"
                    min={320}
                    max={4096}
                    step={16}
                    className="pl-input mono"
                    value={config.scrcpy.maxSize}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        scrcpy: {
                          ...config.scrcpy,
                          maxSize: Math.max(320, Number(e.target.value) || 960),
                        },
                      })
                    }
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("settings.casting.maxFps")}</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    className="pl-input mono"
                    value={config.scrcpy.maxFps}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        scrcpy: {
                          ...config.scrcpy,
                          maxFps: Math.max(1, Number(e.target.value) || 24),
                        },
                      })
                    }
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("settings.casting.bitRate")}</span>
                  <input
                    type="number"
                    min={0.2}
                    max={20}
                    step={0.2}
                    className="pl-input mono"
                    value={Number((config.scrcpy.videoBitRate / 1_000_000).toFixed(2))}
                    onChange={(e) => {
                      const mbps = Number(e.target.value) || 2;
                      onChangeConfig({
                        ...config,
                        scrcpy: {
                          ...config.scrcpy,
                          videoBitRate: Math.max(100_000, Math.round(mbps * 1_000_000)),
                        },
                      });
                    }}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("settings.casting.iFrameInterval")}</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    className="pl-input mono"
                    value={config.scrcpy.iFrameInterval}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        scrcpy: {
                          ...config.scrcpy,
                          iFrameInterval: Math.max(1, Number(e.target.value) || 4),
                        },
                      })
                    }
                  />
                </label>
              </div>
            </div>
          )}
          <SettingRow
            title={t("settings.casting.autoUnlock")}
            description={t("settings.casting.autoUnlockDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.autoUnlock")}
                checked={config.scrcpy.autoUnlock}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, autoUnlock: checked },
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("settings.casting.turnScreenOff")}
            description={t("settings.casting.turnScreenOffDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.turnScreenOff")}
                checked={config.scrcpy.turnScreenOffOnConnect ?? true}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, turnScreenOffOnConnect: checked },
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("settings.casting.powerOffOnClose")}
            description={t("settings.casting.powerOffOnCloseDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.powerOffOnClose")}
                checked={config.scrcpy.powerOffOnClose ?? true}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, powerOffOnClose: checked },
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("settings.casting.screenGuard")}
            description={t("settings.casting.screenGuardDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.screenGuardAria")}
                checked={config.scrcpy.screenGuard}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, screenGuard: checked },
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("settings.casting.clipboardSync")}
            description={t("settings.casting.clipboardSyncDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.clipboardSyncAria")}
                checked={config.scrcpy.clipboardSync !== false}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: { ...config.scrcpy, clipboardSync: checked },
                  })
                }
              />
            }
          />
        </div>

        <CollapsibleSection
          title={t("settings.casting.advancedTitle")}
          subtitle={t("settings.casting.advancedSubtitle")}
          defaultOpen={false}
        >
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.casting.preconnectLead")}</span>
              <input
                type="number"
                min={0}
                max={86400}
                className="pl-input mono"
                value={config.scrcpy.preconnectLeadSeconds}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: {
                      ...config.scrcpy,
                      preconnectLeadSeconds: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.casting.idleRelease")}</span>
              <input
                type="number"
                min={0}
                max={86400}
                className="pl-input mono"
                value={config.scrcpy.idleReleaseDelaySeconds}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: {
                      ...config.scrcpy,
                      idleReleaseDelaySeconds: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.casting.guardHold")}</span>
              <input
                type="number"
                min={0}
                max={86400}
                className="pl-input mono"
                value={config.scrcpy.screenGuardHold}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: {
                      ...config.scrcpy,
                      screenGuardHold: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.casting.guardInterval")}</span>
              <input
                type="number"
                min={1}
                max={3600}
                className="pl-input mono"
                value={config.scrcpy.screenGuardInterval}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scrcpy: {
                      ...config.scrcpy,
                      screenGuardInterval: Math.max(1, Number(e.target.value) || 5),
                    },
                  })
                }
              />
            </label>
          </div>
        </CollapsibleSection>
      </Card>

      <Card
        title={
          <span className="pl-row">
            <Smartphone size={15} /> {t("settings.casting.iosCard")}
          </span>
        }
      >
        <div className="pl-setting-list">
          <SettingRow
            title={t("settings.casting.iosMode")}
            description={t("settings.casting.iosModeDesc")}
            stackOnMobile
            control={
              <SegmentedControl<IosCastMode>
                ariaLabel={t("settings.casting.iosMode")}
                value={config.iosCast?.mode ?? "poll"}
                onChange={(mode) =>
                  onChangeConfig({
                    ...config,
                    iosCast: {
                      ...config.iosCast,
                      autoUnlock: config.iosCast?.autoUnlock ?? true,
                      autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                      mode,
                    },
                  })
                }
                options={[
                  { value: "poll", label: t("settings.casting.iosModePoll") },
                  { value: "realtime", label: t("settings.casting.iosModeRealtime") },
                  { value: "off", label: t("settings.casting.iosModeOff") },
                ]}
              />
            }
          />
          <SettingRow
            title={t("settings.casting.iosAutoUnlock")}
            description={t("settings.casting.iosAutoUnlockDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.iosAutoUnlock")}
                checked={config.iosCast?.autoUnlock ?? true}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    iosCast: {
                      ...config.iosCast,
                      mode: config.iosCast?.mode ?? "poll",
                      autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                      autoUnlock: checked,
                    },
                  })
                }
              />
            }
          />
          <SettingRow
            title={t("settings.casting.iosAutoLock")}
            description={t("settings.casting.iosAutoLockDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.casting.iosAutoLock")}
                checked={config.iosCast?.autoLockAfterRun ?? true}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    iosCast: {
                      ...config.iosCast,
                      mode: config.iosCast?.mode ?? "poll",
                      autoUnlock: config.iosCast?.autoUnlock ?? true,
                      autoLockAfterRun: checked,
                    },
                  })
                }
              />
            }
          />
        </div>
        <p className="pl-help-text">{t("settings.casting.iosTip")}</p>
      </Card>
    </>
  );
}
