import {
  DEFAULT_HEADLESS_POOL_ID,
  MAX_WEBHOOK_WAIT_SEC,
  resolveWebhookParams,
  type ScheduleDefinition,
  type TargetKind,
  type WebhookParamMapping,
  type WebhookParamMappingMode,
  type WebhookResponseMode,
} from "@pilot/contracts";
import {
  CalendarClock,
  Check,
  Copy,
  FileCode2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { hasScriptParams } from "../../components/scripts/ScriptParamsForm.js";
import { ToggleSwitch } from "../../components/settings/SettingsControls.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  EntityActionBar,
  ErrorState,
  FieldError,
  FormErrorBanner,
  Input,
  Modal,
  Select,
  Skeleton,
} from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type { FleetDeviceItem, WebhookItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { WebhookCallPreview } from "./webhook/WebhookCallPreview.js";
import { WebhookParamsSection } from "./webhook/WebhookParamsSection.js";
import { WebhookResponseSection } from "./webhook/WebhookResponseSection.js";
import {
  buildSampleCurl,
  buildWebhookCallExample,
  cleanDefaultParams,
  DEFAULT_SAMPLE_PAYLOAD,
  type DraftMappingRule,
  fromDraftRules,
  getEffectiveScriptPlatforms,
  isDraftRuleIncomplete,
  type KeyValueParamRow,
  kvRowsToRecord,
  parseDryRunHeaders,
  parseDryRunQuery,
  recordToKvRows,
  resolveScheduleContext,
  toDraftRules,
} from "./webhook/webhookUtils.js";

export { buildSampleCurl };

function scriptSupportsHeadless(script: ScriptListItem): boolean {
  if (!script.platforms?.length || script.platforms.includes("headless")) return true;
  return Boolean(script.entries?.some((e) => e.platforms?.includes("headless")));
}

function formatMaskedTriggerUrl(origin: string, secret: string): string {
  const masked =
    secret.length > 16
      ? `${secret.slice(0, 9)}••••${secret.slice(-4)}`
      : `${secret.slice(0, 4)}••••`;
  return `${origin}/api/webhooks/trigger/${masked}`;
}

export function WebhookSettingsCard() {
  const { devices, isHeadlessMode, pushToast } = useAppStore();
  const { t, formatDateTime } = useI18n();

  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rotatingWebhookId, setRotatingWebhookId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<WebhookItem | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Unified Create / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingWebhook, setEditingWebhook] = useState<WebhookItem | null>(null);
  const [name, setName] = useState("");
  const [actionKind, setActionKind] = useState<"script" | "schedule">("script");
  const [actionTargetId, setActionTargetId] = useState("");
  const [entryId, setEntryId] = useState("");
  const [targetKind, setTargetKind] = useState<TargetKind>(isHeadlessMode ? "headless" : "device");
  const [deviceId, setDeviceId] = useState("");
  const [editTargetAdjustedFrom, setEditTargetAdjustedFrom] = useState<TargetKind | null>(null);

  // Execution & response behavior
  const [defaultWaitSec, setDefaultWaitSec] = useState<number>(0);
  const [responseMode, setResponseMode] = useState<WebhookResponseMode>("standard");
  const [responseTemplate, setResponseTemplate] = useState("");

  // Parameter passing & extraction
  const [mappingMode, setMappingMode] = useState<WebhookParamMappingMode>("passthrough");
  const [rules, setRules] = useState<DraftMappingRule[]>([]);
  const [defaultParams, setDefaultParams] = useState<Record<string, unknown>>({});
  const [kvRows, setKvRows] = useState<KeyValueParamRow[]>([]);

  // Sample payload (live capture or manual paste)
  const [sampleBody, setSampleBody] = useState(DEFAULT_SAMPLE_PAYLOAD);
  const [sampleQuery, setSampleQuery] = useState("");
  const [sampleHeaders, setSampleHeaders] = useState("");

  const isEditing = Boolean(editingWebhook);

  const selectableDevices = useMemo(
    () => (isHeadlessMode ? [] : devices),
    [isHeadlessMode, devices],
  );

  const loadAll = useCallback(async () => {
    setLoadError(null);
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
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("settings.webhook.loadFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const targetOptions = useMemo(() => {
    if (actionKind === "script") {
      const visibleScripts = isHeadlessMode ? scripts.filter(scriptSupportsHeadless) : scripts;
      return visibleScripts.map((s) => ({ id: s.scriptId, label: `${s.name} (${s.scriptId})` }));
    }
    const visibleSchedules = isHeadlessMode
      ? schedules.filter((s) => s.targetKind === "headless")
      : schedules;
    return visibleSchedules.map((s) => ({ id: s.id, label: `${s.label} (${s.id})` }));
  }, [actionKind, scripts, schedules, isHeadlessMode]);

  const selectedScript = useMemo(() => {
    const id = isEditing ? editingWebhook?.scriptId : actionTargetId;
    return actionKind === "script" && id ? scripts.find((s) => s.scriptId === id) : undefined;
  }, [isEditing, editingWebhook, actionKind, scripts, actionTargetId]);

  const selectedSchedule = useMemo(() => {
    const id = isEditing ? editingWebhook?.scheduleId : actionTargetId;
    return actionKind === "schedule" && id ? schedules.find((s) => s.id === id) : undefined;
  }, [isEditing, editingWebhook, actionKind, schedules, actionTargetId]);

  const availableEntries = useMemo(() => {
    const entries = selectedScript?.entries ?? [];
    if (!isHeadlessMode) return entries;
    return entries.filter((e) => {
      const plats = e.platforms?.length ? e.platforms : selectedScript?.platforms;
      return !plats?.length || plats.includes("headless");
    });
  }, [selectedScript, isHeadlessMode]);

  const selectedEntry = useMemo(
    () => (entryId ? availableEntries.find((e) => e.id === entryId) : undefined),
    [availableEntries, entryId],
  );

  const effectiveScriptPlatforms = useMemo(
    () => getEffectiveScriptPlatforms(selectedScript, entryId || undefined),
    [selectedScript, entryId],
  );

  const scheduleContext = useMemo(
    () => resolveScheduleContext(selectedSchedule, scripts),
    [selectedSchedule, scripts],
  );

  const activeParamSchema = useMemo(() => {
    if (actionKind === "script") {
      return selectedEntry?.params ?? selectedScript?.params;
    }
    return scheduleContext.schema;
  }, [actionKind, selectedEntry, selectedScript, scheduleContext]);

  const allowedRunTargets = useMemo(() => {
    if (actionKind === "schedule" && selectedSchedule) {
      const isSchedHeadless = selectedSchedule.targetKind === "headless";
      return { device: !isSchedHeadless, headless: isSchedHeadless };
    }
    if (actionKind === "script" && selectedScript) {
      const plats = effectiveScriptPlatforms;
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
  }, [actionKind, selectedScript, effectiveScriptPlatforms, selectedSchedule, isHeadlessMode]);

  const compatibleDevices = useMemo(() => {
    if (
      actionKind === "script" &&
      effectiveScriptPlatforms &&
      effectiveScriptPlatforms.length > 0
    ) {
      return selectableDevices.filter((d) => effectiveScriptPlatforms.includes(d.platform));
    }
    if (actionKind === "schedule" && scheduleContext.compatibleDevicePlatforms !== undefined) {
      const allowedPlats = scheduleContext.compatibleDevicePlatforms;
      return selectableDevices.filter((d) => allowedPlats.includes(d.platform));
    }
    return selectableDevices;
  }, [actionKind, effectiveScriptPlatforms, scheduleContext, selectableDevices]);

  const formatDeviceOptionLabel = useCallback(
    (d: FleetDeviceItem) => {
      if (!d.enabled) {
        return `${d.name} (${t("settings.webhook.deviceStatusDisabled")})`;
      }
      if (d.connectionStatus === "online") {
        return `${d.name} (${t("settings.webhook.deviceStatusOnline")})`;
      }
      if (d.connectionStatus === "error") {
        return `${d.name} (${t("settings.webhook.deviceStatusError")})`;
      }
      return d.name;
    },
    [t],
  );

  // Sync actionTargetId when creating & switching actionKind
  useEffect(() => {
    if (!formOpen || isEditing) return;
    if (targetOptions.length === 0) {
      if (actionTargetId) setActionTargetId("");
      return;
    }
    if (!targetOptions.some((o) => o.id === actionTargetId)) {
      setActionTargetId(targetOptions[0]?.id ?? "");
      setEntryId("");
    }
  }, [formOpen, isEditing, targetOptions, actionTargetId]);

  // Sync entryId validity when selectedScript changes
  useEffect(() => {
    if (!formOpen) return;
    if (entryId && !availableEntries.some((e) => e.id === entryId)) {
      setEntryId("");
    }
  }, [formOpen, availableEntries, entryId]);

  // Sync targetKind compatibility (both create & edit when entryId changes effective platforms)
  useEffect(() => {
    if (!formOpen) return;
    if (allowedRunTargets.headless && !allowedRunTargets.device) {
      if (targetKind !== "headless") setTargetKind("headless");
      return;
    }
    if (allowedRunTargets.device && !allowedRunTargets.headless) {
      if (targetKind !== "device") setTargetKind("device");
      return;
    }
    if (
      !isEditing &&
      allowedRunTargets.headless &&
      compatibleDevices.length === 0 &&
      targetKind === "device"
    ) {
      setTargetKind("headless");
    }
  }, [formOpen, isEditing, allowedRunTargets, compatibleDevices.length, targetKind]);

  // Sync compatible device selection
  useEffect(() => {
    if (!formOpen) return;
    if (compatibleDevices.length === 0) {
      if (deviceId) setDeviceId("");
      return;
    }
    if (!compatibleDevices.some((d) => d.deviceId === deviceId)) {
      setDeviceId(compatibleDevices[0]?.deviceId ?? "");
    }
  }, [formOpen, compatibleDevices, deviceId]);

  const openCreateModal = () => {
    setEditingWebhook(null);
    setEditTargetAdjustedFrom(null);
    setName("");
    setActionKind("script");
    const visibleScripts = isHeadlessMode ? scripts.filter(scriptSupportsHeadless) : scripts;
    setActionTargetId(visibleScripts[0]?.scriptId ?? "");
    setEntryId("");
    setTargetKind(isHeadlessMode ? "headless" : "device");
    setDeviceId(selectableDevices[0]?.deviceId ?? "");
    setDefaultWaitSec(0);
    setResponseMode("standard");
    setResponseTemplate("");
    setMappingMode("passthrough");
    setRules([]);
    setDefaultParams({});
    setKvRows([]);
    setSampleBody(DEFAULT_SAMPLE_PAYLOAD);
    setSampleQuery("");
    setSampleHeaders("");
    setFieldErrors({});
    setFormOpen(true);
  };

  const openEditModal = (wh: WebhookItem) => {
    const boundSchedule =
      wh.actionKind === "schedule" ? schedules.find((s) => s.id === wh.scheduleId) : undefined;
    const boundScript =
      wh.actionKind === "script" ? scripts.find((s) => s.scriptId === wh.scriptId) : undefined;
    const boundScriptPlats = getEffectiveScriptPlatforms(boundScript, wh.entryId);
    const boundSchedCtx = resolveScheduleContext(boundSchedule, scripts);
    const storedTarget: TargetKind = wh.targetKind === "headless" ? "headless" : "device";
    let effectiveTarget: TargetKind = storedTarget;
    if (wh.actionKind === "schedule" && boundSchedule) {
      effectiveTarget = boundSchedule.targetKind === "headless" ? "headless" : "device";
    } else if (wh.actionKind === "script" && boundScriptPlats?.length) {
      const allowsDevice = boundScriptPlats.some((p) => p !== "headless");
      const allowsHeadless = boundScriptPlats.includes("headless");
      if (allowsHeadless && (!allowsDevice || isHeadlessMode)) effectiveTarget = "headless";
      else if (allowsDevice && !allowsHeadless) effectiveTarget = "device";
    } else if (isHeadlessMode && wh.actionKind === "script") {
      effectiveTarget = "headless";
    }
    const compatDevs =
      wh.actionKind === "script" && boundScriptPlats?.length
        ? selectableDevices.filter((d) => boundScriptPlats.includes(d.platform))
        : wh.actionKind === "schedule" && boundSchedCtx.compatibleDevicePlatforms !== undefined
          ? selectableDevices.filter((d) =>
              boundSchedCtx.compatibleDevicePlatforms?.includes(d.platform),
            )
          : selectableDevices;
    const nextDev =
      wh.targetKind === "device" &&
      wh.targetId &&
      compatDevs.some((d) => d.deviceId === wh.targetId)
        ? wh.targetId
        : (compatDevs[0]?.deviceId ?? "");

    setEditingWebhook(wh);
    setName(wh.name);
    setActionKind(wh.actionKind);
    setActionTargetId(wh.actionKind === "script" ? (wh.scriptId ?? "") : (wh.scheduleId ?? ""));
    setEntryId(wh.entryId ?? "");
    setTargetKind(effectiveTarget);
    setEditTargetAdjustedFrom(effectiveTarget !== storedTarget ? storedTarget : null);
    setDeviceId(nextDev);
    setDefaultWaitSec(wh.defaultWaitSec ?? 0);
    setResponseMode(wh.responseMode ?? "standard");
    setResponseTemplate(wh.responseTemplate ?? "");
    const mapping = wh.paramMapping ?? { mode: "passthrough", rules: [] };
    setMappingMode(mapping.mode);
    setRules(toDraftRules(mapping.rules));
    setDefaultParams(wh.defaultParams ? { ...wh.defaultParams } : {});
    setKvRows(recordToKvRows(wh.defaultParams));
    setSampleBody(DEFAULT_SAMPLE_PAYLOAD);
    setSampleQuery("");
    setSampleHeaders("");
    setFieldErrors({});
    setFormOpen(true);
  };

  const runTargetHint = useMemo(() => {
    if (isEditing && editTargetAdjustedFrom) {
      const storedLabel =
        editTargetAdjustedFrom === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      const expectedLabel =
        targetKind === "headless"
          ? t("schedules.headlessBadge")
          : t("settings.webhook.runTargetDevice");
      return t("settings.webhook.editTargetSyncedNotice", {
        stored: storedLabel,
        expected: expectedLabel,
      });
    }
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
      !isEditing &&
      allowedRunTargets.headless &&
      allowedRunTargets.device &&
      compatibleDevices.length === 0 &&
      targetKind === "headless"
    ) {
      return t("settings.webhook.hintNoCompatibleDeviceAutoHeadless");
    }
    return null;
  }, [
    isEditing,
    editTargetAdjustedFrom,
    targetKind,
    allowedRunTargets,
    compatibleDevices.length,
    actionKind,
    t,
  ]);

  const effectiveDefaultParams = useMemo(() => {
    if (hasScriptParams(activeParamSchema)) {
      return cleanDefaultParams(defaultParams, activeParamSchema);
    }
    return kvRowsToRecord(kvRows);
  }, [activeParamSchema, defaultParams, kvRows]);

  const builtMapping = useMemo<WebhookParamMapping>(
    () => ({
      mode: mappingMode,
      rules: fromDraftRules(rules),
    }),
    [mappingMode, rules],
  );

  const dryRunResult = useMemo(() => {
    let parsedBody: unknown;
    const rawTrimmed = sampleBody.trim();
    if (rawTrimmed) {
      try {
        parsedBody = JSON.parse(rawTrimmed);
      } catch {
        parsedBody = sampleBody;
      }
    }
    const { query, queryParamsObj } = parseDryRunQuery(sampleQuery);
    const headers = parseDryRunHeaders(sampleHeaders);
    return resolveWebhookParams({
      defaultParams: effectiveDefaultParams,
      mapping: builtMapping,
      body: parsedBody,
      rawBody: sampleBody,
      query,
      queryParamsObj,
      headers,
    });
  }, [sampleBody, sampleQuery, sampleHeaders, effectiveDefaultParams, builtMapping]);

  const buildTriggerUrl = useCallback(
    (secret: string) =>
      `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(secret)}`,
    [],
  );

  const modalTriggerUrl = editingWebhook
    ? buildTriggerUrl(editingWebhook.secret)
    : `${window.location.origin}/api/webhooks/trigger/<WEBHOOK_SECRET>`;

  const callExample = useMemo(
    () =>
      buildWebhookCallExample({
        url: modalTriggerUrl,
        mapping: builtMapping,
        defaultParams: effectiveDefaultParams,
        schema: activeParamSchema,
      }),
    [modalTriggerUrl, builtMapping, effectiveDefaultParams, activeParamSchema],
  );

  type WebhookErrorField =
    "form" | "name" | "actionTargetId" | "deviceId" | "rules" | "responseTemplate";
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<WebhookErrorField, string>>>({});
  const clearFieldError = (...fields: WebhookErrorField[]) => {
    setFieldErrors((prev) => {
      let changed = false;
      for (const f of fields) {
        if (prev[f]) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = { ...prev };
      for (const f of fields) delete next[f];
      return next;
    });
  };

  const handleSubmit = async () => {
    const cleanName = name.trim();
    const nextErrors: Partial<Record<WebhookErrorField, string>> = {};
    if (!cleanName) nextErrors.name = t("settings.webhook.requiredWarn");
    if (!isEditing && !actionTargetId) {
      nextErrors.actionTargetId = t("settings.webhook.requiredWarn");
    }
    if (targetKind === "device" && !deviceId) {
      nextErrors.deviceId = t("settings.webhook.requiredWarn");
    }
    if (rules.some(isDraftRuleIncomplete)) {
      nextErrors.rules = t("settings.webhook.ruleIncompleteWarn");
    }

    const clampedWait = Math.max(
      0,
      Math.min(MAX_WEBHOOK_WAIT_SEC, Math.floor(defaultWaitSec || 0)),
    );
    const trimmedTemplate = responseTemplate.trim();

    if (clampedWait > 0 && responseMode === "template" && !trimmedTemplate) {
      nextErrors.responseTemplate = t("settings.webhook.responseTemplateRequired");
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});

    const submitResponseMode: WebhookResponseMode =
      clampedWait === 0 && responseMode === "template" && !trimmedTemplate
        ? "standard"
        : responseMode;

    setSaving(true);
    try {
      if (editingWebhook) {
        await api.updateWebhook(editingWebhook.webhookId, {
          name: cleanName,
          targetKind,
          targetId: targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : deviceId,
          ...(editingWebhook.actionKind === "script" ? { entryId: entryId || null } : {}),
          defaultParams: effectiveDefaultParams,
          paramMapping: builtMapping,
          defaultWaitSec: clampedWait,
          responseMode: submitResponseMode,
          responseTemplate:
            submitResponseMode === "template" ? trimmedTemplate : trimmedTemplate || null,
        });
        pushToast(t("settings.webhook.updated", { name: cleanName }), { tone: "success" });
      } else {
        await api.createWebhook({
          name: cleanName,
          actionKind,
          targetKind,
          targetId: targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : deviceId,
          scriptId: actionKind === "script" ? actionTargetId : undefined,
          entryId: actionKind === "script" && entryId ? entryId : undefined,
          scheduleId: actionKind === "schedule" ? actionTargetId : undefined,
          defaultParams: effectiveDefaultParams,
          paramMapping: builtMapping,
          defaultWaitSec: clampedWait,
          responseMode: submitResponseMode,
          ...(trimmedTemplate ? { responseTemplate: trimmedTemplate } : {}),
        });
        pushToast(t("settings.webhook.created"), { tone: "success" });
      }
      setFormOpen(false);
      setEditingWebhook(null);
      await loadAll();
    } catch (err) {
      setFieldErrors({ form: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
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
        </span>
      }
      action={
        <Button
          size="sm"
          iconOnly
          title={t("settings.webhook.newBtn")}
          aria-label={t("settings.webhook.newBtn")}
          onClick={openCreateModal}
        >
          <Plus size={14} />
        </Button>
      }
    >
      <p className="pl-help-text">{t("settings.webhook.desc")}</p>

      {loading ? (
        <Skeleton rows={2} />
      ) : loadError && items.length === 0 ? (
        <ErrorState
          title={t("settings.webhook.loadFailed")}
          detail={loadError}
          onRetry={() => void loadAll()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title={t("settings.webhook.empty")}
          action={
            <Button size="sm" variant="primary" onClick={openCreateModal}>
              <Plus size={13} /> {t("settings.webhook.newBtn")}
            </Button>
          }
        />
      ) : (
        <div className="pl-flex-col pl-gap-2">
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const boundSchedule =
              wh.actionKind === "schedule"
                ? schedules.find((s) => s.id === wh.scheduleId)
                : undefined;
            const boundScript =
              wh.actionKind === "script"
                ? scripts.find((s) => s.scriptId === wh.scriptId)
                : undefined;
            const boundEntry =
              wh.entryId && boundScript?.entries
                ? boundScript.entries.find((e) => e.id === wh.entryId)
                : undefined;
            const whSchema =
              wh.actionKind === "script"
                ? (boundEntry?.params ?? boundScript?.params)
                : resolveScheduleContext(boundSchedule, scripts).schema;
            const curlCmd = buildSampleCurl(wh, url, whSchema);
            const targetBaseLabel =
              wh.actionKind === "script"
                ? (boundScript?.name ?? wh.scriptId ?? "-")
                : (boundSchedule?.label ?? wh.scheduleId ?? "-");
            const targetLabel = wh.entryId
              ? `${targetBaseLabel} / ${boundEntry?.name ?? wh.entryId}`
              : targetBaseLabel;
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
            const whWaitSec = wh.defaultWaitSec ?? 0;
            const whResponseMode = wh.responseMode ?? "standard";
            const whMapping = wh.paramMapping ?? { mode: "passthrough", rules: [] };
            return (
              <div
                key={wh.webhookId}
                className="pl-webhook-row"
                data-disabled={!wh.enabled || undefined}
              >
                <div className="pl-between pl-entity-card-head pl-gap-2">
                  <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-disabled-dim">
                    <strong className="pl-webhook-name">{wh.name}</strong>
                    <span
                      title={`${
                        wh.actionKind === "script"
                          ? t("settings.webhook.badgeScript")
                          : t("settings.webhook.badgeSchedule")
                      } · ${targetLabel}`}
                    >
                      <Badge tone="info">
                        {wh.actionKind === "script" ? (
                          <FileCode2 size={11} aria-hidden="true" />
                        ) : (
                          <CalendarClock size={11} aria-hidden="true" />
                        )}
                        {targetLabel}
                      </Badge>
                    </span>
                    {!isHeadlessWh && (
                      <Badge tone={isUnboundDeviceWh ? "warn" : "neutral"}>{devLabel}</Badge>
                    )}
                    {whWaitSec > 0 && (
                      <Badge tone="amber">
                        {t("settings.webhook.badgeSync", { sec: whWaitSec })}
                      </Badge>
                    )}
                    {whWaitSec > 0 && whResponseMode === "output" && (
                      <Badge tone="info">{t("settings.webhook.badgeModeOutput")}</Badge>
                    )}
                    {whWaitSec > 0 && whResponseMode === "template" && (
                      <Badge tone="info">{t("settings.webhook.badgeModeTemplate")}</Badge>
                    )}
                    {(whMapping.mode === "rules" || whMapping.rules.length > 0) && (
                      <Badge tone="neutral">
                        {t("settings.webhook.badgeRulesCount", { count: whMapping.rules.length })}
                      </Badge>
                    )}
                    {hasTargetMismatch && (
                      <span title={mismatchTitle}>
                        <Badge tone="warn">{t("settings.webhook.targetMismatchBadge")}</Badge>
                      </span>
                    )}
                  </div>
                  <EntityActionBar
                    bottomOnMobile
                    toggle={
                      <ToggleSwitch
                        ariaLabel={t("settings.webhook.toggleAria", { name: wh.name })}
                        checked={wh.enabled}
                        onChange={(checked) => {
                          if (checked && isUnboundDeviceWh) {
                            openEditModal(wh);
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
                    }
                  >
                    <Button
                      size="sm"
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
                      iconOnly
                      title={t("common.edit")}
                      aria-label={t("settings.webhook.editAria", { name: wh.name })}
                      onClick={() => openEditModal(wh)}
                    >
                      <Pencil size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      iconOnly
                      title={t("settings.webhook.deleteAria", { name: wh.name })}
                      aria-label={t("settings.webhook.deleteAria", { name: wh.name })}
                      onClick={() => setConfirmDelete(wh)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </EntityActionBar>
                </div>

                <div className="pl-webhook-endpoint pl-disabled-dim">
                  <span className="pl-webhook-method mono">POST</span>
                  <code className="mono pl-webhook-url-text" title={url}>
                    {formatMaskedTriggerUrl(window.location.origin, wh.secret)}
                  </code>
                  <div className="pl-webhook-copy-actions">
                    <Button
                      size="sm"
                      onClick={() =>
                        copyText(url, t("settings.webhook.urlLabel"), `${wh.webhookId}:url`)
                      }
                    >
                      {copiedKey === `${wh.webhookId}:url` ? (
                        <Check size={11} />
                      ) : (
                        <Copy size={11} />
                      )}{" "}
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
                </div>

                {(wh.triggerCount > 0 || wh.lastTriggeredAt) && (
                  <div className="muted tabular pl-text-xs pl-disabled-dim">
                    {t("settings.webhook.triggerCount", { count: wh.triggerCount })}
                    {wh.lastTriggeredAt && (
                      <>
                        {" · "}
                        {t("settings.webhook.lastTriggered", {
                          time: formatDateTime(wh.lastTriggeredAt),
                        })}
                      </>
                    )}
                  </div>
                )}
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
        open={formOpen}
        size="lg"
        title={
          editingWebhook
            ? t("settings.webhook.editTitle", { name: editingWebhook.name })
            : t("settings.webhook.newBtn")
        }
        onClose={() => {
          setFormOpen(false);
          setEditingWebhook(null);
        }}
        footer={
          <Button
            variant="primary"
            disabled={
              saving ||
              !name.trim() ||
              (!isEditing && !actionTargetId) ||
              (targetKind === "device" && !deviceId)
            }
            onClick={() => void handleSubmit()}
          >
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-3-5">
          <FormErrorBanner message={fieldErrors.form} />
          {/* Section 1: Trigger Target */}
          <div className="pl-webhook-form-section">
            <div className="pl-webhook-form-section-title">
              <span>{t("settings.webhook.sectionBasic")}</span>
            </div>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">{t("settings.webhook.name")}</span>
                <Input
                  placeholder={t("settings.webhook.namePlaceholder")}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    clearFieldError("name");
                  }}
                />
                <FieldError message={fieldErrors.name} />
              </label>

              {!isEditing && (
                <label className="pl-field">
                  <span className="pl-label">{t("settings.webhook.targetType")}</span>
                  <Select
                    value={actionKind}
                    onChange={(e) => {
                      setActionKind(e.target.value as "script" | "schedule");
                      setDefaultParams({});
                      setKvRows([]);
                      clearFieldError("actionTargetId", "deviceId");
                    }}
                  >
                    <option value="script">{t("settings.webhook.typeScript")}</option>
                    <option value="schedule">{t("settings.webhook.typeSchedule")}</option>
                  </Select>
                </label>
              )}

              {!isEditing && (
                <label className="pl-field">
                  <span className="pl-label">
                    {actionKind === "script"
                      ? t("settings.webhook.targetScript")
                      : t("settings.webhook.targetSchedule")}
                  </span>
                  <Select
                    value={actionTargetId}
                    onChange={(e) => {
                      setActionTargetId(e.target.value);
                      setEntryId("");
                      setDefaultParams({});
                      setKvRows([]);
                      clearFieldError("actionTargetId");
                    }}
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
                  </Select>
                  <FieldError message={fieldErrors.actionTargetId} />
                </label>
              )}

              {actionKind === "script" && availableEntries.length > 0 && (
                <label className="pl-field">
                  <span className="pl-label">{t("settings.webhook.entryLabel")}</span>
                  <Select
                    value={entryId}
                    onChange={(e) => {
                      setEntryId(e.target.value);
                      if (!isEditing) {
                        setDefaultParams({});
                      }
                    }}
                  >
                    <option value="">{t("settings.webhook.entryDefault")}</option>
                    {availableEntries.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.name} ({ent.id})
                      </option>
                    ))}
                  </Select>
                </label>
              )}

              <label className="pl-field">
                <span className="pl-label">{t("settings.webhook.runTargetType")}</span>
                <Select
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
                </Select>
                {runTargetHint && (
                  <span
                    className="pl-help-text"
                    style={
                      isEditing && editTargetAdjustedFrom
                        ? { color: "var(--status-warn)" }
                        : undefined
                    }
                  >
                    {runTargetHint}
                  </span>
                )}
              </label>

              {targetKind === "device" && (
                <label className="pl-field">
                  <span className="pl-label">{t("settings.webhook.defaultDevice")}</span>
                  <Select
                    value={deviceId}
                    onChange={(e) => {
                      setDeviceId(e.target.value);
                      clearFieldError("deviceId");
                    }}
                  >
                    {compatibleDevices.length === 0 ? (
                      <option value="">
                        {selectableDevices.length > 0
                          ? t("settings.webhook.noCompatibleDevices")
                          : t("settings.webhook.noDevices")}
                      </option>
                    ) : (
                      compatibleDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {formatDeviceOptionLabel(d)}
                        </option>
                      ))
                    )}
                  </Select>
                  <FieldError message={fieldErrors.deviceId} />
                </label>
              )}
            </div>
          </div>

          {/* Section 2: Execution & Response Behavior */}
          <WebhookResponseSection
            targetKind={targetKind}
            defaultWaitSec={defaultWaitSec}
            onWaitSecChange={(sec) => {
              setDefaultWaitSec(sec);
              clearFieldError("responseTemplate");
            }}
            responseMode={responseMode}
            onResponseModeChange={(mode) => {
              setResponseMode(mode);
              clearFieldError("responseTemplate");
            }}
            responseTemplate={responseTemplate}
            onResponseTemplateChange={(tpl) => {
              setResponseTemplate(tpl);
              clearFieldError("responseTemplate");
            }}
            responseTemplateError={fieldErrors.responseTemplate}
          />

          {/* Section 3: Parameters & Field Extraction */}
          <WebhookParamsSection
            webhookId={editingWebhook?.webhookId}
            triggerUrl={editingWebhook ? modalTriggerUrl : undefined}
            onCopyUrl={
              editingWebhook
                ? () => copyText(modalTriggerUrl, t("settings.webhook.urlLabel"), "modal:url")
                : undefined
            }
            copiedUrl={copiedKey === "modal:url"}
            actionKind={actionKind}
            schema={activeParamSchema}
            paramSources={actionKind === "schedule" ? scheduleContext.paramSources : undefined}
            mappingMode={mappingMode}
            onMappingModeChange={setMappingMode}
            rules={rules}
            onRulesChange={(next) => {
              setRules(next);
              clearFieldError("rules");
            }}
            defaultParams={defaultParams}
            onDefaultParamsChange={setDefaultParams}
            kvRows={kvRows}
            onKvRowsChange={setKvRows}
            sampleBody={sampleBody}
            onSampleBodyChange={setSampleBody}
            sampleQuery={sampleQuery}
            onSampleQueryChange={setSampleQuery}
            sampleHeaders={sampleHeaders}
            onSampleHeadersChange={setSampleHeaders}
            dryRunResult={dryRunResult}
          />
          <FieldError message={fieldErrors.rules} />

          {/* Section 4: Live Call Example */}
          <WebhookCallPreview
            example={callExample}
            defaultWaitSec={defaultWaitSec}
            isCreating={!isEditing}
            onCopy={copyText}
            copiedKey={copiedKey}
          />
        </div>
      </Modal>
    </Card>
  );
}
