import {
  DEFAULT_HEADLESS_POOL_ID,
  type ScheduleDefinition,
  type TargetKind,
} from "@pilot/contracts";
import { Check, Copy, Pencil, Plus, RefreshCw, Trash2, Webhook } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ToggleSwitch } from "../../components/settings/SettingsControls.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Modal,
  Skeleton,
} from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type { WebhookItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export function WebhookSettingsCard() {
  const { devices, isHeadlessMode, pushToast } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [rotatingWebhookId, setRotatingWebhookId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [actionKind, setActionKind] = useState<"script" | "schedule">("script");
  const [targetKind, setTargetKind] = useState<TargetKind>(isHeadlessMode ? "headless" : "device");
  const [actionTargetId, setActionTargetId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<WebhookItem | null>(null);
  const [editingWebhook, setEditingWebhook] = useState<WebhookItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editTargetKind, setEditTargetKind] = useState<TargetKind>("device");
  const [editDeviceId, setEditDeviceId] = useState("");
  const [editTargetAdjustedFrom, setEditTargetAdjustedFrom] = useState<TargetKind | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const editBoundSchedule = useMemo(
    () =>
      editingWebhook?.actionKind === "schedule"
        ? schedules.find((s) => s.id === editingWebhook.scheduleId)
        : undefined,
    [editingWebhook, schedules],
  );
  const editBoundScript = useMemo(
    () =>
      editingWebhook?.actionKind === "script"
        ? scripts.find((s) => s.scriptId === editingWebhook.scriptId)
        : undefined,
    [editingWebhook, scripts],
  );
  const selectableDevices = useMemo(
    () => (isHeadlessMode ? [] : devices),
    [isHeadlessMode, devices],
  );

  const editAllowedRunTargets = useMemo(() => {
    if (editingWebhook?.actionKind === "schedule" && editBoundSchedule) {
      const isSchedHeadless = editBoundSchedule.targetKind === "headless";
      return { device: !isSchedHeadless, headless: isSchedHeadless };
    }
    if (editingWebhook?.actionKind === "script" && editBoundScript) {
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
      editingWebhook?.actionKind === "script" &&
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
      wh.actionKind === "schedule" ? schedules.find((s) => s.id === wh.scheduleId) : undefined;
    const boundScript =
      wh.actionKind === "script" ? scripts.find((s) => s.scriptId === wh.scriptId) : undefined;
    const storedTarget: TargetKind = wh.targetKind === "headless" ? "headless" : "device";
    let effectiveTarget: TargetKind = storedTarget;
    if (wh.actionKind === "schedule" && boundSchedule) {
      effectiveTarget = boundSchedule.targetKind === "headless" ? "headless" : "device";
    } else if (wh.actionKind === "script" && boundScript?.platforms?.length) {
      const allowsDevice = boundScript.platforms.some((p) => p !== "headless");
      const allowsHeadless = boundScript.platforms.includes("headless");
      if (allowsHeadless && (!allowsDevice || isHeadlessMode)) effectiveTarget = "headless";
      else if (allowsDevice && !allowsHeadless) effectiveTarget = "device";
    } else if (isHeadlessMode && wh.actionKind === "script") {
      effectiveTarget = "headless";
    }
    const compatDevs =
      wh.actionKind === "script" && boundScript?.platforms?.length
        ? selectableDevices.filter((d) => boundScript.platforms?.includes(d.platform))
        : selectableDevices;
    const nextDev =
      wh.targetKind === "device" &&
      wh.targetId &&
      compatDevs.some((d) => d.deviceId === wh.targetId)
        ? wh.targetId
        : (compatDevs[0]?.deviceId ?? "");
    setEditingWebhook(wh);
    setEditName(wh.name);
    setEditTargetKind(effectiveTarget);
    setEditTargetAdjustedFrom(effectiveTarget !== storedTarget ? storedTarget : null);
    setEditDeviceId(nextDev);
  };

  const loadAll = useCallback(async () => {
    try {
      const [whRes, scRes, schRes] = await Promise.all([
        api.listWebhooks(),
        api.listScripts(),
        api.listSchedules(),
      ]);
      setItems(whRes.items);
      setScripts(scRes.items);
      setSchedules(schRes.items);
    } catch (err) {
      pushToast(t("settings.webhook.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveEdit = async () => {
    if (!editingWebhook) return;
    const cleanName = editName.trim();
    if (!cleanName || (editTargetKind === "device" && !editDeviceId)) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    setSavingEdit(true);
    try {
      await api.updateWebhook(editingWebhook.webhookId, {
        name: cleanName,
        targetKind: editTargetKind,
        targetId: editTargetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : editDeviceId,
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

  const targetOptions = useMemo(() => {
    if (actionKind === "script") {
      const visibleScripts = isHeadlessMode
        ? scripts.filter((s) => !s.platforms?.length || s.platforms.includes("headless"))
        : scripts;
      return visibleScripts.map((s) => ({ id: s.scriptId, label: `${s.name} (${s.scriptId})` }));
    }
    const visibleSchedules = isHeadlessMode
      ? schedules.filter((s) => s.targetKind === "headless")
      : schedules;
    return visibleSchedules.map((s) => ({ id: s.id, label: `${s.label} (${s.id})` }));
  }, [actionKind, scripts, schedules, isHeadlessMode]);

  const selectedScript = useMemo(
    () =>
      actionKind === "script" ? scripts.find((s) => s.scriptId === actionTargetId) : undefined,
    [actionKind, scripts, actionTargetId],
  );
  const selectedSchedule = useMemo(
    () => (actionKind === "schedule" ? schedules.find((s) => s.id === actionTargetId) : undefined),
    [actionKind, schedules, actionTargetId],
  );

  const allowedRunTargets = useMemo(() => {
    if (actionKind === "schedule" && selectedSchedule) {
      const isSchedHeadless = selectedSchedule.targetKind === "headless";
      return { device: !isSchedHeadless, headless: isSchedHeadless };
    }
    if (actionKind === "script" && selectedScript) {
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
  }, [actionKind, selectedScript, selectedSchedule, isHeadlessMode]);

  const compatibleDevices = useMemo(() => {
    if (
      actionKind === "script" &&
      selectedScript?.platforms &&
      selectedScript.platforms.length > 0
    ) {
      const plats = selectedScript.platforms;
      return selectableDevices.filter((d) => plats.includes(d.platform));
    }
    return selectableDevices;
  }, [actionKind, selectedScript, selectableDevices]);

  useEffect(() => {
    if (targetOptions.length === 0) {
      if (actionTargetId) setActionTargetId("");
      return;
    }
    if (!targetOptions.some((o) => o.id === actionTargetId)) {
      setActionTargetId(targetOptions[0]?.id ?? "");
    }
  }, [targetOptions, actionTargetId]);

  useEffect(() => {
    if (allowedRunTargets.headless && !allowedRunTargets.device) {
      if (targetKind !== "headless") setTargetKind("headless");
      return;
    }
    if (allowedRunTargets.device && !allowedRunTargets.headless) {
      if (targetKind !== "device") setTargetKind("device");
      return;
    }
    if (allowedRunTargets.headless && compatibleDevices.length === 0 && targetKind === "device") {
      setTargetKind("headless");
    }
  }, [allowedRunTargets, compatibleDevices.length, targetKind]);

  const runTargetAutoHint = useMemo(() => {
    if (allowedRunTargets.headless && !allowedRunTargets.device) {
      return actionKind === "schedule"
        ? t("settings.webhook.hintScheduleHeadlessOnly")
        : t("settings.webhook.hintScriptHeadlessOnly");
    }
    if (allowedRunTargets.device && !allowedRunTargets.headless) {
      return actionKind === "schedule"
        ? t("settings.webhook.hintScheduleDeviceOnly")
        : t("settings.webhook.hintScriptDeviceOnly");
    }
    if (
      allowedRunTargets.headless &&
      allowedRunTargets.device &&
      compatibleDevices.length === 0 &&
      targetKind === "headless"
    ) {
      return t("settings.webhook.hintNoCompatibleDeviceAutoHeadless");
    }
    return null;
  }, [allowedRunTargets, compatibleDevices.length, targetKind, actionKind, t]);

  const editTargetHint = useMemo(() => {
    if (!editingWebhook) return null;
    if (editTargetAdjustedFrom) {
      const storedLabel =
        editTargetAdjustedFrom === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      const expectedLabel =
        editTargetKind === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      return t("settings.webhook.editTargetSyncedNotice", {
        stored: storedLabel,
        expected: expectedLabel,
      });
    }
    if (editAllowedRunTargets.headless && !editAllowedRunTargets.device) {
      return editingWebhook.actionKind === "schedule"
        ? t("settings.webhook.hintScheduleHeadlessOnly")
        : t("settings.webhook.hintScriptHeadlessOnly");
    }
    if (editAllowedRunTargets.device && !editAllowedRunTargets.headless) {
      return editingWebhook.actionKind === "schedule"
        ? t("settings.webhook.hintScheduleDeviceOnly")
        : t("settings.webhook.hintScriptDeviceOnly");
    }
    return null;
  }, [editingWebhook, editTargetAdjustedFrom, editTargetKind, editAllowedRunTargets, t]);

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
    if (!name.trim() || !actionTargetId || (targetKind === "device" && !deviceId)) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    setCreating(true);
    try {
      await api.createWebhook({
        name: name.trim(),
        actionKind,
        targetKind,
        targetId: targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : deviceId,
        scriptId: actionKind === "script" ? actionTargetId : undefined,
        scheduleId: actionKind === "schedule" ? actionTargetId : undefined,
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

  const copyText = (text: string, label: string, key: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedKey(key);
        pushToast(t("settings.webhook.copied", { label }), { tone: "success" });
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1400);
      })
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
        <Button size="sm" variant="primary" onClick={() => setShowForm(true)}>
          <Plus size={13} /> {t("settings.webhook.newBtn")}
        </Button>
      }
    >
      <p className="pl-help-text">
        {t("settings.webhook.descBefore")} <code className="mono">targetId</code>,{" "}
        <code className="mono">params</code> {t("settings.webhook.descAnd")}{" "}
        <code className="mono">waitSec</code> {t("settings.webhook.descAfter")}
      </p>

      {loading ? (
        <Skeleton rows={2} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t("settings.webhook.empty")}
          action={
            <Button size="sm" variant="primary" onClick={() => setShowForm(true)}>
              <Plus size={13} /> {t("settings.webhook.newBtn")}
            </Button>
          }
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const curlCmd = `curl -X POST ${JSON.stringify(url)} -H "Content-Type: application/json" -d '{"waitSec":0}'`;
            const boundSchedule =
              wh.actionKind === "schedule"
                ? schedules.find((s) => s.id === wh.scheduleId)
                : undefined;
            const targetLabel =
              wh.actionKind === "script"
                ? (scripts.find((s) => s.scriptId === wh.scriptId)?.name ?? wh.scriptId ?? "-")
                : (boundSchedule?.label ?? wh.scheduleId ?? "-");
            const storedTargetKind: TargetKind =
              wh.targetKind === "headless" ? "headless" : "device";
            const scheduleTargetKind: TargetKind | undefined = boundSchedule
              ? boundSchedule.targetKind === "headless"
                ? "headless"
                : "device"
              : undefined;
            const hasTargetMismatch = Boolean(
              scheduleTargetKind && storedTargetKind !== scheduleTargetKind,
            );
            const isHeadlessWh = scheduleTargetKind
              ? scheduleTargetKind === "headless"
              : storedTargetKind === "headless";
            const isUnboundDeviceWh = !isHeadlessWh && !wh.targetId;
            const devLabel = isHeadlessWh
              ? t("schedules.headlessBadge")
              : isUnboundDeviceWh
                ? t("settings.webhook.unboundDevice")
                : (devices.find((d) => d.deviceId === wh.targetId)?.name ?? wh.targetId);
            const mismatchTitle = hasTargetMismatch
              ? t("settings.webhook.targetMismatchTitle", {
                  stored:
                    storedTargetKind === "headless"
                      ? t("schedules.headlessBadge")
                      : t("settings.webhook.runTargetDevice"),
                  expected:
                    scheduleTargetKind === "headless"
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
                      {wh.actionKind === "script"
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
                  <Button
                    size="sm"
                    onClick={() =>
                      copyText(url, t("settings.webhook.urlLabel"), `${wh.webhookId}:url`)
                    }
                  >
                    {copiedKey === `${wh.webhookId}:url` ? <Check size={11} /> : <Copy size={11} />}{" "}
                    URL
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      copyText(curlCmd, t("settings.webhook.curlLabel"), `${wh.webhookId}:curl`)
                    }
                  >
                    {copiedKey === `${wh.webhookId}:curl` ? (
                      <Check size={11} />
                    ) : (
                      <Copy size={11} />
                    )}{" "}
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
        open={showForm}
        title={t("settings.webhook.newBtn")}
        onClose={() => setShowForm(false)}
        footer={
          <>
            <Button onClick={() => setShowForm(false)}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={
                creating ||
                !name.trim() ||
                !actionTargetId ||
                (targetKind === "device" && !deviceId)
              }
              onClick={() => void handleCreate()}
            >
              {creating ? t("common.creating") : t("common.confirmCreate")}
            </Button>
          </>
        }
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
              value={actionKind}
              onChange={(e) => setActionKind(e.target.value as "script" | "schedule")}
            >
              <option value="script">{t("settings.webhook.typeScript")}</option>
              <option value="schedule">{t("settings.webhook.typeSchedule")}</option>
            </select>
          </label>
          <label className="pl-field">
            <span className="pl-label">
              {actionKind === "script"
                ? t("settings.webhook.targetScript")
                : t("settings.webhook.targetSchedule")}
            </span>
            <select
              className="pl-select"
              value={actionTargetId}
              onChange={(e) => setActionTargetId(e.target.value)}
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
              value={targetKind}
              disabled={!(allowedRunTargets.device && allowedRunTargets.headless)}
              onChange={(e) => setTargetKind(e.target.value as TargetKind)}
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
          {targetKind === "device" && (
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
      </Modal>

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
                savingEdit || !editName.trim() || (editTargetKind === "device" && !editDeviceId)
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
              value={editTargetKind}
              disabled={!(editAllowedRunTargets.device && editAllowedRunTargets.headless)}
              onChange={(e) => setEditTargetKind(e.target.value as TargetKind)}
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
          {editTargetKind === "device" && (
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
