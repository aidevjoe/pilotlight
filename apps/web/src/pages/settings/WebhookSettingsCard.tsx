import type { ScheduleWindow } from "@pilot/contracts";
import { Copy, Pencil, Plus, RefreshCw, Trash2, Webhook } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ToggleSwitch } from "../../components/settings/SettingsControls.js";
import { Badge, Button, Card, ConfirmDialog, Modal, Skeleton } from "../../components/ui/index.js";
import { type ScriptListItem, api } from "../../lib/api/client.js";
import type { FleetDeviceItem, WebhookItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export function WebhookSettingsCard() {
  const { status, pushToast } = useAppStore();
  const isHeadlessMode = status?.mode === "headless";
  const { t, formatDateTime } = useI18n();
  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleWindow[]>([]);
  const [devices, setDevices] = useState<FleetDeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [rotatingWebhookId, setRotatingWebhookId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<"script" | "schedule">("script");
  const [runTargetType, setRunTargetType] = useState<"device" | "headless">(
    isHeadlessMode ? "headless" : "device",
  );
  const [targetId, setTargetId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<WebhookItem | null>(null);
  const [editingWebhook, setEditingWebhook] = useState<WebhookItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editRunTargetType, setEditRunTargetType] = useState<"device" | "headless">("device");
  const [editDeviceId, setEditDeviceId] = useState("");
  const [editTargetAdjustedFrom, setEditTargetAdjustedFrom] = useState<
    "device" | "headless" | null
  >(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const editBoundSchedule = useMemo(
    () =>
      editingWebhook?.targetType === "schedule"
        ? schedules.find((s) => s.id === editingWebhook.scheduleWindowId)
        : undefined,
    [editingWebhook, schedules],
  );
  const editBoundScript = useMemo(
    () =>
      editingWebhook?.targetType === "script"
        ? scripts.find((s) => s.scriptId === editingWebhook.scriptId)
        : undefined,
    [editingWebhook, scripts],
  );
  const selectableDevices = useMemo(
    () => (isHeadlessMode ? [] : devices),
    [isHeadlessMode, devices],
  );

  const editAllowedRunTargets = useMemo(() => {
    if (editingWebhook?.targetType === "schedule" && editBoundSchedule) {
      const isSchedHeadless = editBoundSchedule.targetType === "headless";
      return { device: !isSchedHeadless, headless: isSchedHeadless };
    }
    if (editingWebhook?.targetType === "script" && editBoundScript) {
      const plats = editBoundScript.platforms;
      if (!plats || plats.length === 0) {
        return { device: !isHeadlessMode, headless: true };
      }
      const allowsHeadless = plats.includes("headless");
      return {
        device: isHeadlessMode && allowsHeadless ? false : plats.some((p) => p !== "headless"),
        headless: allowsHeadless,
      };
    }
    return { device: !isHeadlessMode, headless: true };
  }, [editingWebhook, editBoundSchedule, editBoundScript, isHeadlessMode]);

  const editCompatibleDevices = useMemo(() => {
    if (
      editingWebhook?.targetType === "script" &&
      editBoundScript?.platforms &&
      editBoundScript.platforms.length > 0
    ) {
      const plats = editBoundScript.platforms;
      return selectableDevices.filter((d) => plats.includes(d.platform));
    }
    return selectableDevices;
  }, [editingWebhook, editBoundScript, selectableDevices]);

  const openEditWebhook = (wh: WebhookItem) => {
    const boundSchedule =
      wh.targetType === "schedule"
        ? schedules.find((s) => s.id === wh.scheduleWindowId)
        : undefined;
    const boundScript =
      wh.targetType === "script" ? scripts.find((s) => s.scriptId === wh.scriptId) : undefined;
    const storedTarget: "device" | "headless" =
      wh.runTargetType === "headless" ? "headless" : "device";
    let effectiveTarget: "device" | "headless" = storedTarget;
    if (wh.targetType === "schedule" && boundSchedule) {
      effectiveTarget = boundSchedule.targetType === "headless" ? "headless" : "device";
    } else if (wh.targetType === "script" && boundScript?.platforms?.length) {
      const allowsDevice = boundScript.platforms.some((p) => p !== "headless");
      const allowsHeadless = boundScript.platforms.includes("headless");
      if (allowsHeadless && (!allowsDevice || isHeadlessMode)) effectiveTarget = "headless";
      else if (allowsDevice && !allowsHeadless) effectiveTarget = "device";
    } else if (isHeadlessMode && wh.targetType === "script") {
      effectiveTarget = "headless";
    }
    const compatDevs =
      wh.targetType === "script" && boundScript?.platforms?.length
        ? selectableDevices.filter((d) => boundScript.platforms?.includes(d.platform))
        : selectableDevices;
    const nextDev =
      wh.deviceId && compatDevs.some((d) => d.deviceId === wh.deviceId)
        ? wh.deviceId
        : (compatDevs[0]?.deviceId ?? "");
    setEditingWebhook(wh);
    setEditName(wh.name);
    setEditRunTargetType(effectiveTarget);
    setEditTargetAdjustedFrom(effectiveTarget !== storedTarget ? storedTarget : null);
    setEditDeviceId(nextDev);
  };

  const loadAll = useCallback(async () => {
    try {
      const [whRes, scRes, schRes, devRes] = await Promise.all([
        api.listWebhooks(),
        api.listScripts(),
        api.listSchedules(),
        isHeadlessMode ? Promise.resolve({ items: [] as FleetDeviceItem[] }) : api.listDevices(),
      ]);
      setItems(whRes.items);
      setScripts(scRes.items);
      setSchedules(schRes.items);
      setDevices(devRes.items);
    } catch (err) {
      pushToast(t("settings.webhook.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [isHeadlessMode, pushToast, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveEdit = async () => {
    if (!editingWebhook) return;
    const cleanName = editName.trim();
    if (!cleanName || (editRunTargetType === "device" && !editDeviceId)) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    setSavingEdit(true);
    try {
      await api.updateWebhook(editingWebhook.webhookId, {
        name: cleanName,
        runTargetType: editRunTargetType,
        deviceId: editRunTargetType === "headless" ? "" : editDeviceId,
      });
      pushToast(t("settings.webhook.updated", { name: cleanName }), { tone: "success" });
      setEditingWebhook(null);
      await loadAll();
    } catch (err) {
      pushToast(t("settings.webhook.updateFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const targetOptions = useMemo(
    () =>
      targetType === "script"
        ? scripts.map((s) => ({ id: s.scriptId, label: `${s.name} (${s.scriptId})` }))
        : schedules.map((s) => ({ id: s.id, label: `${s.label} (${s.id})` })),
    [targetType, scripts, schedules],
  );

  const selectedScript = useMemo(
    () => (targetType === "script" ? scripts.find((s) => s.scriptId === targetId) : undefined),
    [targetType, scripts, targetId],
  );
  const selectedSchedule = useMemo(
    () => (targetType === "schedule" ? schedules.find((s) => s.id === targetId) : undefined),
    [targetType, schedules, targetId],
  );

  const allowedRunTargets = useMemo(() => {
    if (targetType === "schedule" && selectedSchedule) {
      const isSchedHeadless = selectedSchedule.targetType === "headless";
      return { device: !isSchedHeadless, headless: isSchedHeadless };
    }
    if (targetType === "script" && selectedScript) {
      const plats = selectedScript.platforms;
      if (!plats || plats.length === 0) {
        return { device: !isHeadlessMode, headless: true };
      }
      const allowsHeadless = plats.includes("headless");
      return {
        device: isHeadlessMode && allowsHeadless ? false : plats.some((p) => p !== "headless"),
        headless: allowsHeadless,
      };
    }
    return { device: !isHeadlessMode, headless: true };
  }, [targetType, selectedScript, selectedSchedule, isHeadlessMode]);

  const compatibleDevices = useMemo(() => {
    if (
      targetType === "script" &&
      selectedScript?.platforms &&
      selectedScript.platforms.length > 0
    ) {
      const plats = selectedScript.platforms;
      return selectableDevices.filter((d) => plats.includes(d.platform));
    }
    return selectableDevices;
  }, [targetType, selectedScript, selectableDevices]);

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.some((o) => o.id === targetId)) {
      setTargetId(targetOptions[0]?.id ?? "");
    }
  }, [targetOptions, targetId]);

  useEffect(() => {
    if (allowedRunTargets.headless && !allowedRunTargets.device) {
      if (runTargetType !== "headless") setRunTargetType("headless");
      return;
    }
    if (allowedRunTargets.device && !allowedRunTargets.headless) {
      if (runTargetType !== "device") setRunTargetType("device");
      return;
    }
    if (
      allowedRunTargets.headless &&
      compatibleDevices.length === 0 &&
      runTargetType === "device"
    ) {
      setRunTargetType("headless");
    }
  }, [allowedRunTargets, compatibleDevices.length, runTargetType]);

  const runTargetAutoHint = useMemo(() => {
    if (allowedRunTargets.headless && !allowedRunTargets.device) {
      return targetType === "schedule"
        ? t("settings.webhook.hintScheduleHeadlessOnly")
        : t("settings.webhook.hintScriptHeadlessOnly");
    }
    if (allowedRunTargets.device && !allowedRunTargets.headless) {
      return targetType === "schedule"
        ? t("settings.webhook.hintScheduleDeviceOnly")
        : t("settings.webhook.hintScriptDeviceOnly");
    }
    if (
      allowedRunTargets.headless &&
      allowedRunTargets.device &&
      compatibleDevices.length === 0 &&
      runTargetType === "headless"
    ) {
      return t("settings.webhook.hintNoCompatibleDeviceAutoHeadless");
    }
    return null;
  }, [allowedRunTargets, compatibleDevices.length, runTargetType, targetType, t]);

  const editTargetHint = useMemo(() => {
    if (!editingWebhook) return null;
    if (editTargetAdjustedFrom) {
      const storedLabel =
        editTargetAdjustedFrom === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      const expectedLabel =
        editRunTargetType === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      return t("settings.webhook.editTargetSyncedNotice", {
        stored: storedLabel,
        expected: expectedLabel,
      });
    }
    if (editAllowedRunTargets.headless && !editAllowedRunTargets.device) {
      return editingWebhook.targetType === "schedule"
        ? t("settings.webhook.hintScheduleHeadlessOnly")
        : t("settings.webhook.hintScriptHeadlessOnly");
    }
    if (editAllowedRunTargets.device && !editAllowedRunTargets.headless) {
      return editingWebhook.targetType === "schedule"
        ? t("settings.webhook.hintScheduleDeviceOnly")
        : t("settings.webhook.hintScriptDeviceOnly");
    }
    return null;
  }, [editingWebhook, editTargetAdjustedFrom, editRunTargetType, editAllowedRunTargets, t]);

  useEffect(() => {
    if (compatibleDevices.length === 0) {
      if (deviceId) setDeviceId("");
      return;
    }
    if (!compatibleDevices.some((d) => d.deviceId === deviceId)) {
      setDeviceId(compatibleDevices[0]?.deviceId ?? "");
    }
  }, [compatibleDevices, deviceId]);

  const buildTriggerUrl = (secret: string) =>
    `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(secret)}`;

  const handleCreate = async () => {
    if (!name.trim() || !targetId || (runTargetType === "device" && !deviceId)) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    setCreating(true);
    try {
      await api.createWebhook({
        name: name.trim(),
        targetType,
        runTargetType,
        scriptId: targetType === "script" ? targetId : undefined,
        scheduleWindowId: targetType === "schedule" ? targetId : undefined,
        deviceId: runTargetType === "headless" ? "" : deviceId,
      });
      setName("");
      setShowForm(false);
      pushToast(t("settings.webhook.created"), { tone: "success" });
      await loadAll();
    } catch (err) {
      pushToast(t("settings.webhook.createFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCreating(false);
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast(t("settings.webhook.copied", { label }), { tone: "success" }))
      .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }));
  };

  return (
    <Card
      title={
        <span className="pl-row">
          <Webhook size={16} /> {t("settings.webhook.cardTitle")}
          <Badge tone="neutral">{items.length}</Badge>
        </span>
      }
      action={
        <Button size="sm" variant="primary" onClick={() => setShowForm((v) => !v)}>
          <Plus size={13} /> {showForm ? t("common.collapse") : t("settings.webhook.newBtn")}
        </Button>
      }
    >
      <p className="pl-help-text">
        {t("settings.webhook.descBefore")} <code className="mono">deviceId</code>,{" "}
        <code className="mono">params</code> {t("settings.webhook.descAnd")}{" "}
        <code className="mono">waitSec</code> {t("settings.webhook.descAfter")}
      </p>

      {showForm && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.name")}</span>
              <input
                className="pl-input"
                placeholder={t("settings.webhook.namePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.targetType")}</span>
              <select
                className="pl-select"
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as "script" | "schedule")}
              >
                <option value="script">{t("settings.webhook.typeScript")}</option>
                <option value="schedule">{t("settings.webhook.typeSchedule")}</option>
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">
                {targetType === "script"
                  ? t("settings.webhook.targetScript")
                  : t("settings.webhook.targetSchedule")}
              </span>
              <select
                className="pl-select"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {targetOptions.length === 0 ? (
                  <option value="">{t("settings.webhook.noTargets")}</option>
                ) : (
                  targetOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))
                )}
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.runTargetType")}</span>
              <select
                className="pl-select"
                value={runTargetType}
                disabled={!(allowedRunTargets.device && allowedRunTargets.headless)}
                onChange={(e) => setRunTargetType(e.target.value as "device" | "headless")}
              >
                {allowedRunTargets.device && (
                  <option value="device">{t("settings.webhook.runTargetDevice")}</option>
                )}
                {allowedRunTargets.headless && (
                  <option value="headless">{t("schedules.targetHeadless")}</option>
                )}
              </select>
              {runTargetAutoHint && <span className="pl-help-text">{runTargetAutoHint}</span>}
            </label>
            {runTargetType === "device" && (
              <label className="pl-field">
                <span className="pl-label">{t("settings.webhook.defaultDevice")}</span>
                <select
                  className="pl-select"
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                >
                  {compatibleDevices.length === 0 ? (
                    <option value="">{t("settings.webhook.noDevices")}</option>
                  ) : (
                    compatibleDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.name} ({d.platform})
                      </option>
                    ))
                  )}
                </select>
              </label>
            )}
          </div>
          <div className="pl-row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" onClick={() => setShowForm(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={
                creating || !name.trim() || !targetId || (runTargetType === "device" && !deviceId)
              }
              onClick={() => void handleCreate()}
            >
              {creating ? t("common.creating") : t("common.confirmCreate")}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <Skeleton rows={2} />
      ) : items.length === 0 ? (
        <div className="muted" style={{ fontSize: 12.5 }}>
          {t("settings.webhook.empty")}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const curlCmd = `curl -X POST ${JSON.stringify(url)} -H "Content-Type: application/json" -d '{"waitSec":0}'`;
            const boundSchedule =
              wh.targetType === "schedule"
                ? schedules.find((s) => s.id === wh.scheduleWindowId)
                : undefined;
            const targetLabel =
              wh.targetType === "script"
                ? (scripts.find((s) => s.scriptId === wh.scriptId)?.name ?? wh.scriptId ?? "-")
                : (boundSchedule?.label ?? wh.scheduleWindowId ?? "-");
            const storedTargetType: "device" | "headless" =
              wh.runTargetType === "headless" ? "headless" : "device";
            const scheduleTargetType: "device" | "headless" | undefined = boundSchedule
              ? boundSchedule.targetType === "headless"
                ? "headless"
                : "device"
              : undefined;
            const hasTargetMismatch = Boolean(
              scheduleTargetType && storedTargetType !== scheduleTargetType,
            );
            const isHeadlessWh = scheduleTargetType
              ? scheduleTargetType === "headless"
              : storedTargetType === "headless";
            const isUnboundDeviceWh = !isHeadlessWh && !wh.deviceId;
            const devLabel = isHeadlessWh
              ? t("schedules.headlessBadge")
              : isUnboundDeviceWh
                ? t("settings.webhook.unboundDevice")
                : (devices.find((d) => d.deviceId === wh.deviceId)?.name ?? wh.deviceId);
            const mismatchTitle = hasTargetMismatch
              ? t("settings.webhook.targetMismatchTitle", {
                  stored:
                    storedTargetType === "headless"
                      ? t("schedules.headlessBadge")
                      : t("settings.webhook.runTargetDevice"),
                  expected:
                    scheduleTargetType === "headless"
                      ? t("schedules.headlessBadge")
                      : t("settings.webhook.runTargetDevice"),
                })
              : undefined;
            return (
              <div key={wh.webhookId} className="pl-webhook-row">
                <div className="pl-between" style={{ gap: 8 }}>
                  <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
                    <strong>{wh.name}</strong>
                    <Badge tone={wh.enabled ? "success" : "neutral"}>
                      {wh.enabled ? t("common.enable") : t("common.disabled")}
                    </Badge>
                    <Badge tone="info">
                      {wh.targetType === "script"
                        ? t("settings.webhook.badgeScript")
                        : t("settings.webhook.badgeSchedule")}{" "}
                      · {targetLabel}
                    </Badge>
                    <Badge tone={isUnboundDeviceWh ? "warn" : isHeadlessWh ? "info" : "neutral"}>
                      {devLabel}
                    </Badge>
                    {hasTargetMismatch && (
                      <span title={mismatchTitle}>
                        <Badge tone="warn">{t("settings.webhook.targetMismatchBadge")}</Badge>
                      </span>
                    )}
                  </div>
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
                    <ToggleSwitch
                      ariaLabel={t("settings.webhook.toggleAria", { name: wh.name })}
                      checked={wh.enabled}
                      onChange={(checked) => {
                        if (checked && isUnboundDeviceWh) {
                          openEditWebhook(wh);
                          return;
                        }
                        void api
                          .updateWebhook(wh.webhookId, { enabled: checked })
                          .then(() => loadAll())
                          .catch((err) =>
                            pushToast(t("settings.webhook.statusFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      title={t("common.edit")}
                      aria-label={t("settings.webhook.editAria", { name: wh.name })}
                      onClick={() => openEditWebhook(wh)}
                    >
                      <Pencil size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      disabled={rotatingWebhookId === wh.webhookId}
                      title={t("settings.webhook.rotateTitle")}
                      aria-label={t("settings.webhook.rotateAria", { name: wh.name })}
                      onClick={() => {
                        if (rotatingWebhookId) return;
                        setRotatingWebhookId(wh.webhookId);
                        void api
                          .rotateWebhookSecret(wh.webhookId)
                          .then(() => {
                            pushToast(t("settings.webhook.rotated", { name: wh.name }), {
                              tone: "success",
                            });
                            return loadAll();
                          })
                          .catch((err) =>
                            pushToast(t("settings.webhook.rotateFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          )
                          .finally(() => setRotatingWebhookId(null));
                      }}
                    >
                      <RefreshCw size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      iconOnly
                      aria-label={t("settings.webhook.deleteAria", { name: wh.name })}
                      onClick={() => setConfirmDelete(wh)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>

                <div className="pl-webhook-url">
                  <code
                    className="mono"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {url}
                  </code>
                  <Button size="sm" onClick={() => copyText(url, t("settings.webhook.urlLabel"))}>
                    <Copy size={11} /> URL
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => copyText(curlCmd, t("settings.webhook.curlLabel"))}
                  >
                    curl
                  </Button>
                </div>

                <div className="muted tabular" style={{ fontSize: 11.5 }}>
                  {t("settings.webhook.triggerCount", { count: wh.triggerCount })}
                  {" · "}
                  {wh.lastTriggeredAt
                    ? t("settings.webhook.lastTriggered", {
                        time: formatDateTime(wh.lastTriggeredAt),
                      })
                    : t("settings.webhook.neverTriggered")}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("settings.webhook.confirmDeleteTitle", { name: confirmDelete?.name ?? "" })}
        message={t("settings.webhook.confirmDeleteMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDelete;
          if (!target) return;
          void api
            .deleteWebhook(target.webhookId)
            .then(() => {
              pushToast(t("settings.webhook.deleted", { name: target.name }), { tone: "info" });
              return loadAll();
            })
            .catch((err) =>
              pushToast(t("settings.webhook.deleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />

      <Modal
        open={Boolean(editingWebhook)}
        title={t("settings.webhook.editTitle", { name: editingWebhook?.name ?? "" })}
        onClose={() => setEditingWebhook(null)}
        footer={
          <>
            <Button onClick={() => setEditingWebhook(null)}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={
                savingEdit || !editName.trim() || (editRunTargetType === "device" && !editDeviceId)
              }
              onClick={() => void handleSaveEdit()}
            >
              {savingEdit ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label className="pl-field">
            <span className="pl-label">{t("settings.webhook.name")}</span>
            <input
              className="pl-input"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("settings.webhook.runTargetType")}</span>
            <select
              className="pl-select"
              value={editRunTargetType}
              disabled={!(editAllowedRunTargets.device && editAllowedRunTargets.headless)}
              onChange={(e) => setEditRunTargetType(e.target.value as "device" | "headless")}
            >
              {editAllowedRunTargets.device && (
                <option value="device">{t("settings.webhook.runTargetDevice")}</option>
              )}
              {editAllowedRunTargets.headless && (
                <option value="headless">{t("schedules.targetHeadless")}</option>
              )}
            </select>
            {editTargetHint && (
              <span
                className="pl-help-text"
                style={editTargetAdjustedFrom ? { color: "var(--status-warn)" } : undefined}
              >
                {editTargetHint}
              </span>
            )}
          </label>
          {editRunTargetType === "device" && (
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.defaultDevice")}</span>
              <select
                className="pl-select"
                value={editDeviceId}
                onChange={(e) => setEditDeviceId(e.target.value)}
              >
                {editCompatibleDevices.length === 0 ? (
                  <option value="">{t("settings.webhook.noDevices")}</option>
                ) : (
                  editCompatibleDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.name} ({d.platform})
                    </option>
                  ))
                )}
              </select>
            </label>
          )}
        </div>
      </Modal>
    </Card>
  );
}
