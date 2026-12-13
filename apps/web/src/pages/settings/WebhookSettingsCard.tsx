import {
  DEFAULT_HEADLESS_POOL_ID,
  MAX_WEBHOOK_WAIT_SEC,
  resolveWebhookParams,
  type ScheduleDefinition,
  type TargetKind,
  WEBHOOK_BLOCKED_HEADERS,
  type WebhookParamCoercionType,
  type WebhookParamMapping,
  type WebhookParamMappingMode,
  type WebhookParamMappingRule,
  type WebhookResponseMode,
} from "@pilot/contracts";
import { Check, Copy, Pencil, Plus, RefreshCw, Trash2, Webhook } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ToggleSwitch } from "../../components/settings/SettingsControls.js";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  CollapsibleSection,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  Modal,
  Skeleton,
} from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type { WebhookItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

const WAIT_PRESETS = [0, 15, 30, 60, 120] as const;

const TEMPLATE_PLACEHOLDERS = [
  "{{ok}}",
  "{{status}}",
  "{{runId}}",
  "{{durationMs}}",
  "{{output}}",
  "{{output.summary}}",
  "{{artifacts.0.url}}",
  "{{error}}",
] as const;

const RESPONSE_TEMPLATE_PLACEHOLDER =
  '{"code": 0, "status": "{{status}}", "message": "{{output.summary}}", "image": "{{artifacts.0.url}}"}';

const DEFAULT_DRY_RUN_BODY = JSON.stringify(
  {
    event: "push",
    repository: { name: "pilotlight" },
    count: "3",
  },
  null,
  2,
);

interface DraftMappingRule {
  id: string;
  target: string;
  source: string;
  type: WebhookParamCoercionType;
  required: boolean;
  defaultValueText: string;
}

let draftRuleSeq = 0;
function nextRuleId(): string {
  draftRuleSeq += 1;
  return `wh-rule-${draftRuleSeq}`;
}

function serializeDefaultValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseRuleDefaultValue(text: string, type: WebhookParamCoercionType): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (type === "string") return text;
  if (type === "number") {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (type === "boolean") {
    const lower = trimmed.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    return trimmed;
  }
  if (type === "json" || type === "auto") {
    if (
      trimmed === "true" ||
      trimmed === "false" ||
      trimmed === "null" ||
      trimmed.startsWith("{") ||
      trimmed.startsWith("[") ||
      /^-?\d+(\.\d+)?$/.test(trimmed)
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    }
  }
  return text;
}

function parseJsonObjectText(
  text: string,
): { ok: true; value: Record<string, unknown> } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, value: parsed as Record<string, unknown> };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function parseDryRunQuery(raw: string): {
  query: Record<string, unknown>;
  queryParamsObj?: Record<string, unknown>;
} {
  const trimmed = raw.trim().replace(/^\?/, "");
  if (!trimmed) return { query: {} };
  const sp = new URLSearchParams(trimmed);
  const query: Record<string, unknown> = {};
  let queryParamsObj: Record<string, unknown> | undefined;
  for (const [k, v] of sp.entries()) {
    query[k] = v;
    if (k === "params") {
      try {
        const parsed = JSON.parse(v);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          queryParamsObj = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore invalid JSON in dry-run query params
      }
    }
  }
  return { query, queryParamsObj };
}

function parseDryRunHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) headers[key] = val;
  }
  return headers;
}

const FORBIDDEN_CURL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function setNestedSampleValue(
  root: Record<string, unknown>,
  parts: string[],
  value: unknown,
): void {
  if (parts.length === 0) return;
  if (parts.some((p) => !p || FORBIDDEN_CURL_KEYS.has(p))) return;
  let cursor: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i] ?? "";
    const nextSeg = parts[i + 1] ?? "";
    const nextIsIndex = /^\d+$/.test(nextSeg);
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(seg)) return;
      const idx = Number(seg);
      if (idx < 0 || idx > 10) return;
      while (cursor.length <= idx) cursor.push(undefined);
      if (cursor[idx] === undefined || typeof cursor[idx] !== "object" || cursor[idx] === null) {
        cursor[idx] = nextIsIndex ? [] : {};
      }
      cursor = cursor[idx] as Record<string, unknown> | unknown[];
    } else {
      const existing = cursor[seg];
      if (existing === undefined || typeof existing !== "object" || existing === null) {
        cursor[seg] = nextIsIndex ? [] : {};
      }
      cursor = cursor[seg] as Record<string, unknown> | unknown[];
    }
  }
  const last = parts[parts.length - 1] ?? "";
  if (Array.isArray(cursor)) {
    if (!/^\d+$/.test(last)) return;
    const idx = Number(last);
    if (idx < 0 || idx > 10) return;
    while (cursor.length <= idx) cursor.push(undefined);
    if (cursor[idx] === undefined) cursor[idx] = value;
  } else if (!(last in cursor)) {
    cursor[last] = value;
  }
}

function escapeSingleQuotedShell(text: string): string {
  return text.replace(/'/g, "'\\''");
}

export function buildSampleCurl(wh: WebhookItem, url: string): string {
  const mapping = wh.paramMapping ?? { mode: "explicit", rules: [] };
  const samplePayload: Record<string, unknown> = {};
  const queryParams = new URLSearchParams();
  const extraHeaders: Array<[string, string]> = [];
  const seenHeaders = new Set<string>();

  if (mapping.mode === "rules" || mapping.rules.length > 0) {
    for (const r of mapping.rules) {
      const sampleVal = r.defaultValue ?? `<${r.target}>`;
      if (r.source.startsWith("body.")) {
        const parts = r.source.slice("body.".length).split(".").filter(Boolean);
        setNestedSampleValue(samplePayload, parts, sampleVal);
      } else if (r.source.startsWith("query.")) {
        const qKey = r.source.slice("query.".length).split(".")[0];
        if (qKey && !FORBIDDEN_CURL_KEYS.has(qKey) && !queryParams.has(qKey)) {
          queryParams.set(qKey, String(sampleVal));
        }
      } else if (r.source.startsWith("header.")) {
        const hKey = r.source.slice("header.".length).trim();
        const hLower = hKey.toLowerCase();
        if (hKey && !WEBHOOK_BLOCKED_HEADERS.has(hLower) && !seenHeaders.has(hLower)) {
          seenHeaders.add(hLower);
          extraHeaders.push([hKey, String(sampleVal)]);
        }
      }
    }
  }

  if (Object.keys(samplePayload).length === 0) {
    if (mapping.mode === "explicit") {
      samplePayload.params = {};
    }
    if ((wh.defaultWaitSec ?? 0) === 0 && mapping.mode !== "rules") {
      samplePayload.waitSec = 0;
    }
  }

  const queryStr = queryParams.toString();
  const finalUrl = queryStr ? `${url}${url.includes("?") ? "&" : "?"}${queryStr}` : url;
  const headerFlags = [
    '-H "Content-Type: application/json"',
    ...extraHeaders.map(([k, v]) => `-H ${JSON.stringify(`${k}: ${v.replace(/[\r\n]+/g, " ")}`)}`),
  ].join(" ");
  const bodyJson = escapeSingleQuotedShell(JSON.stringify(samplePayload));
  return `curl -X POST ${JSON.stringify(finalUrl)} ${headerFlags} -d '${bodyJson}'`;
}

export function WebhookSettingsCard() {
  const { devices, isHeadlessMode, pushToast } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const paramDatalistId = useId();

  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleDefinition[]>([]);
  const [loading, setLoading] = useState(true);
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

  // Sync return & response format
  const [defaultWaitSec, setDefaultWaitSec] = useState<number>(0);
  const [responseMode, setResponseMode] = useState<WebhookResponseMode>("standard");
  const [responseTemplate, setResponseTemplate] = useState("");

  // Parameter mapping & defaultParams
  const [mappingMode, setMappingMode] = useState<WebhookParamMappingMode>("explicit");
  const [rules, setRules] = useState<DraftMappingRule[]>([]);
  const [defaultParamsText, setDefaultParamsText] = useState("{}");

  // Dry-run tester state
  const [dryRunBody, setDryRunBody] = useState(DEFAULT_DRY_RUN_BODY);
  const [dryRunQuery, setDryRunQuery] = useState("");
  const [dryRunHeaders, setDryRunHeaders] = useState("");

  const isEditing = Boolean(editingWebhook);

  const selectableDevices = useMemo(
    () => (isHeadlessMode ? [] : devices),
    [isHeadlessMode, devices],
  );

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

  const selectedScript = useMemo(() => {
    const id = isEditing ? editingWebhook?.scriptId : actionTargetId;
    return actionKind === "script" && id ? scripts.find((s) => s.scriptId === id) : undefined;
  }, [isEditing, editingWebhook, actionKind, scripts, actionTargetId]);

  const selectedSchedule = useMemo(() => {
    const id = isEditing ? editingWebhook?.scheduleId : actionTargetId;
    return actionKind === "schedule" && id ? schedules.find((s) => s.id === id) : undefined;
  }, [isEditing, editingWebhook, actionKind, schedules, actionTargetId]);

  const availableEntries = useMemo(() => selectedScript?.entries ?? [], [selectedScript]);

  const paramSuggestions = useMemo(() => {
    const entry = entryId ? availableEntries.find((e) => e.id === entryId) : undefined;
    const properties = entry?.params?.properties ?? selectedScript?.params?.properties;
    if (!properties) return [];
    return Object.entries(properties).map(([key, prop]) => ({
      key,
      label: prop.title ?? key,
    }));
  }, [availableEntries, entryId, selectedScript]);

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

  // Sync targetKind compatibility when creating
  useEffect(() => {
    if (!formOpen || isEditing) return;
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
    const visibleScripts = isHeadlessMode
      ? scripts.filter((s) => !s.platforms?.length || s.platforms.includes("headless"))
      : scripts;
    setActionTargetId(visibleScripts[0]?.scriptId ?? "");
    setEntryId("");
    setTargetKind(isHeadlessMode ? "headless" : "device");
    setDeviceId(selectableDevices[0]?.deviceId ?? "");
    setDefaultWaitSec(0);
    setResponseMode("standard");
    setResponseTemplate("");
    setMappingMode("explicit");
    setRules([]);
    setDefaultParamsText("{}");
    setDryRunBody(DEFAULT_DRY_RUN_BODY);
    setDryRunQuery("");
    setDryRunHeaders("");
    setFormOpen(true);
  };

  const openEditModal = (wh: WebhookItem) => {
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
    const mapping = wh.paramMapping ?? { mode: "explicit", rules: [] };
    setMappingMode(mapping.mode);
    setRules(
      mapping.rules.map((r) => ({
        id: nextRuleId(),
        target: r.target,
        source: r.source,
        type: r.type ?? "auto",
        required: Boolean(r.required),
        defaultValueText: serializeDefaultValue(r.defaultValue),
      })),
    );
    const hasDefaults = wh.defaultParams && Object.keys(wh.defaultParams).length > 0;
    setDefaultParamsText(hasDefaults ? JSON.stringify(wh.defaultParams, null, 2) : "{}");
    setDryRunBody(DEFAULT_DRY_RUN_BODY);
    setDryRunQuery("");
    setDryRunHeaders("");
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

  const parsedDefaultParams = useMemo(
    () => parseJsonObjectText(defaultParamsText),
    [defaultParamsText],
  );

  const builtMapping = useMemo<WebhookParamMapping>(() => {
    const builtRules: WebhookParamMappingRule[] = rules
      .filter((r) => r.target.trim() && r.source.trim())
      .map((r) => {
        const defVal = parseRuleDefaultValue(r.defaultValueText, r.type);
        return {
          target: r.target.trim(),
          source: r.source.trim(),
          type: r.type,
          ...(r.required ? { required: true } : {}),
          ...(defVal !== undefined ? { defaultValue: defVal } : {}),
        };
      });
    return {
      mode: mappingMode,
      rules: builtRules,
    };
  }, [mappingMode, rules]);

  const dryRunResult = useMemo(() => {
    let parsedBody: unknown;
    const rawTrimmed = dryRunBody.trim();
    if (rawTrimmed) {
      try {
        parsedBody = JSON.parse(rawTrimmed);
      } catch {
        parsedBody = dryRunBody;
      }
    }
    const { query, queryParamsObj } = parseDryRunQuery(dryRunQuery);
    const headers = parseDryRunHeaders(dryRunHeaders);
    return resolveWebhookParams({
      defaultParams: parsedDefaultParams.ok ? parsedDefaultParams.value : {},
      mapping: builtMapping,
      body: parsedBody,
      rawBody: dryRunBody,
      query,
      queryParamsObj,
      headers,
    });
  }, [dryRunBody, dryRunQuery, dryRunHeaders, parsedDefaultParams, builtMapping]);

  const addRule = () => {
    setRules((prev) => [
      ...prev,
      {
        id: nextRuleId(),
        target: "",
        source: "",
        type: "auto",
        required: false,
        defaultValueText: "",
      },
    ]);
  };

  const updateRule = (id: string, patch: Partial<DraftMappingRule>) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRule = (id: string) => {
    setRules((prev) => prev.filter((r) => r.id !== id));
  };

  const handleSubmit = async () => {
    const cleanName = name.trim();
    if (!cleanName || (!isEditing && !actionTargetId) || (targetKind === "device" && !deviceId)) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    if (!parsedDefaultParams.ok) {
      pushToast(t("settings.webhook.defaultParamsInvalid"), { tone: "warn" });
      return;
    }
    if (rules.some((r) => !r.target.trim() || !r.source.trim())) {
      pushToast(t("settings.webhook.ruleIncompleteWarn"), { tone: "warn" });
      return;
    }
    if (responseMode === "template" && !responseTemplate.trim()) {
      pushToast(t("settings.webhook.responseTemplateRequired"), { tone: "warn" });
      return;
    }

    const clampedWait = Math.max(
      0,
      Math.min(MAX_WEBHOOK_WAIT_SEC, Math.floor(defaultWaitSec || 0)),
    );
    const trimmedTemplate = responseTemplate.trim();

    setSaving(true);
    try {
      if (editingWebhook) {
        await api.updateWebhook(editingWebhook.webhookId, {
          name: cleanName,
          targetKind,
          targetId: targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : deviceId,
          ...(editingWebhook.actionKind === "script" ? { entryId: entryId || null } : {}),
          defaultParams: parsedDefaultParams.value,
          paramMapping: builtMapping,
          defaultWaitSec: clampedWait,
          responseMode,
          responseTemplate: responseMode === "template" ? trimmedTemplate : trimmedTemplate || null,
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
          defaultParams: parsedDefaultParams.value,
          paramMapping: builtMapping,
          defaultWaitSec: clampedWait,
          responseMode,
          ...(trimmedTemplate ? { responseTemplate: trimmedTemplate } : {}),
        });
        pushToast(t("settings.webhook.created"), { tone: "success" });
      }
      setFormOpen(false);
      setEditingWebhook(null);
      await loadAll();
    } catch (err) {
      pushToast(
        editingWebhook ? t("settings.webhook.updateFailed") : t("settings.webhook.createFailed"),
        {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        },
      );
    } finally {
      setSaving(false);
    }
  };

  const buildTriggerUrl = (secret: string) =>
    `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(secret)}`;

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

  const responseModeHint =
    responseMode === "output"
      ? t("settings.webhook.responseModeOutputHint")
      : responseMode === "template"
        ? t("settings.webhook.responseModeTemplateHint")
        : t("settings.webhook.responseModeStandardHint");

  const mappingModeHint =
    mappingMode === "passthrough"
      ? t("settings.webhook.mappingModePassthroughHint")
      : mappingMode === "rules"
        ? t("settings.webhook.mappingModeRulesHint")
        : t("settings.webhook.mappingModeExplicitHint");

  return (
    <Card
      title={
        <span className="pl-row">
          <Webhook size={16} /> {t("settings.webhook.cardTitle")}
          <Badge tone="neutral">{items.length}</Badge>
        </span>
      }
      action={
        <Button size="sm" variant="primary" onClick={openCreateModal}>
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
            <Button size="sm" variant="primary" onClick={openCreateModal}>
              <Plus size={13} /> {t("settings.webhook.newBtn")}
            </Button>
          }
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const curlCmd = buildSampleCurl(wh, url);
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
            const whMapping = wh.paramMapping ?? { mode: "explicit", rules: [] };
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
                    <Badge tone={whWaitSec > 0 ? "amber" : "neutral"}>
                      {whWaitSec > 0
                        ? t("settings.webhook.badgeSync", { sec: whWaitSec })
                        : t("settings.webhook.badgeAsync")}
                    </Badge>
                    {whResponseMode === "output" && (
                      <Badge tone="info">{t("settings.webhook.badgeModeOutput")}</Badge>
                    )}
                    {whResponseMode === "template" && (
                      <Badge tone="info">{t("settings.webhook.badgeModeTemplate")}</Badge>
                    )}
                    {whMapping.mode === "passthrough" && (
                      <Badge tone="neutral">{t("settings.webhook.badgePassthrough")}</Badge>
                    )}
                    {whMapping.rules.length > 0 && (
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
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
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
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      title={t("common.edit")}
                      aria-label={t("settings.webhook.editAria", { name: wh.name })}
                      onClick={() => openEditModal(wh)}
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
          <>
            <Button
              onClick={() => {
                setFormOpen(false);
                setEditingWebhook(null);
              }}
            >
              {t("common.cancel")}
            </Button>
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
              {saving
                ? isEditing
                  ? t("common.saving")
                  : t("common.creating")
                : isEditing
                  ? t("common.save")
                  : t("common.confirmCreate")}
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Section 1: Trigger Target */}
          <div className="pl-webhook-form-section">
            <div className="pl-webhook-form-section-title">
              <span>{t("settings.webhook.sectionBasic")}</span>
            </div>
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

              {!isEditing && (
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
              )}

              {!isEditing && (
                <label className="pl-field">
                  <span className="pl-label">
                    {actionKind === "script"
                      ? t("settings.webhook.targetScript")
                      : t("settings.webhook.targetSchedule")}
                  </span>
                  <select
                    className="pl-select"
                    value={actionTargetId}
                    onChange={(e) => {
                      setActionTargetId(e.target.value);
                      setEntryId("");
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
                  </select>
                </label>
              )}

              {actionKind === "script" && availableEntries.length > 0 && (
                <label className="pl-field">
                  <span className="pl-label">{t("settings.webhook.entryLabel")}</span>
                  <select
                    className="pl-select"
                    value={entryId}
                    onChange={(e) => setEntryId(e.target.value)}
                  >
                    <option value="">{t("settings.webhook.entryDefault")}</option>
                    {availableEntries.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.name} ({ent.id})
                      </option>
                    ))}
                  </select>
                </label>
              )}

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
          </div>

          {/* Section 2: Sync Return & Response Format */}
          <div className="pl-webhook-form-section">
            <div className="pl-webhook-form-section-title">
              <span>{t("settings.webhook.sectionSync")}</span>
              <Badge tone={defaultWaitSec > 0 ? "amber" : "neutral"}>
                {defaultWaitSec > 0
                  ? t("settings.webhook.badgeSync", { sec: defaultWaitSec })
                  : t("settings.webhook.badgeAsync")}
              </Badge>
            </div>

            <div className="pl-field">
              <span className="pl-label">{t("settings.webhook.defaultWaitSec")}</span>
              <div className="pl-webhook-wait-bar">
                {WAIT_PRESETS.map((sec) => (
                  <FilterChip
                    key={sec}
                    active={defaultWaitSec === sec}
                    onClick={() => setDefaultWaitSec(sec)}
                  >
                    {sec === 0 ? t("settings.webhook.waitAsync") : `${sec}s`}
                  </FilterChip>
                ))}
                <input
                  type="number"
                  min={0}
                  max={MAX_WEBHOOK_WAIT_SEC}
                  className="pl-input pl-webhook-wait-input tabular"
                  aria-label={t("settings.webhook.defaultWaitSec")}
                  value={defaultWaitSec}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (!Number.isFinite(n)) {
                      setDefaultWaitSec(0);
                      return;
                    }
                    setDefaultWaitSec(Math.max(0, Math.min(MAX_WEBHOOK_WAIT_SEC, Math.floor(n))));
                  }}
                />
              </div>
              <span className="pl-help-text">{t("settings.webhook.defaultWaitSecHint")}</span>
            </div>

            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.responseMode")}</span>
              <select
                className="pl-select"
                value={responseMode}
                onChange={(e) => setResponseMode(e.target.value as WebhookResponseMode)}
              >
                <option value="standard">{t("settings.webhook.responseModeStandard")}</option>
                <option value="output">{t("settings.webhook.responseModeOutput")}</option>
                <option value="template">{t("settings.webhook.responseModeTemplate")}</option>
              </select>
              <span className="pl-help-text">{responseModeHint}</span>
            </label>

            {responseMode === "template" && (
              <div className="pl-field">
                <span className="pl-label">{t("settings.webhook.responseTemplate")}</span>
                <textarea
                  className="pl-textarea"
                  style={{ minHeight: 96 }}
                  placeholder={RESPONSE_TEMPLATE_PLACEHOLDER}
                  value={responseTemplate}
                  onChange={(e) => setResponseTemplate(e.target.value)}
                />
                <div className="pl-webhook-chip-list">
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {t("settings.webhook.insertPlaceholder")}
                  </span>
                  {TEMPLATE_PLACEHOLDERS.map((ph) => (
                    <button
                      key={ph}
                      type="button"
                      className="pl-webhook-var-chip"
                      onClick={() => setResponseTemplate((prev) => `${prev}${ph}`)}
                    >
                      {ph}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Payload Parameter Mapping */}
          <div className="pl-webhook-form-section">
            <div className="pl-webhook-form-section-title">
              <span>{t("settings.webhook.sectionMapping")}</span>
              <Badge tone="neutral">
                {t("settings.webhook.badgeRulesCount", { count: rules.length })}
              </Badge>
            </div>

            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.mappingMode")}</span>
              <select
                className="pl-select"
                value={mappingMode}
                onChange={(e) => setMappingMode(e.target.value as WebhookParamMappingMode)}
              >
                <option value="explicit">{t("settings.webhook.mappingModeExplicit")}</option>
                <option value="passthrough">{t("settings.webhook.mappingModePassthrough")}</option>
                <option value="rules">{t("settings.webhook.mappingModeRules")}</option>
              </select>
              <span className="pl-help-text">{mappingModeHint}</span>
            </label>

            <div className="pl-webhook-rules-wrap">
              <div className="pl-between">
                <span className="pl-label">{t("settings.webhook.rulesTitle")}</span>
                <Button size="sm" onClick={addRule}>
                  <Plus size={12} /> {t("settings.webhook.addRuleBtn")}
                </Button>
              </div>

              {paramSuggestions.length > 0 && (
                <datalist id={paramDatalistId}>
                  {paramSuggestions.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </datalist>
              )}

              {rules.length === 0 ? (
                <div className="pl-help-text" style={{ padding: "4px 2px" }}>
                  {t("settings.webhook.rulesEmpty")}
                </div>
              ) : (
                <>
                  <div className="pl-webhook-rule-head">
                    <span>{t("settings.webhook.ruleColTarget")}</span>
                    <span>{t("settings.webhook.ruleColSource")}</span>
                    <span>{t("settings.webhook.ruleColType")}</span>
                    <span>{t("settings.webhook.ruleColDefault")}</span>
                    <span style={{ textAlign: "center" }}>
                      {t("settings.webhook.ruleColRequired")}
                    </span>
                    <span />
                  </div>
                  {rules.map((rule) => (
                    <div key={rule.id} className="pl-webhook-rule-row">
                      <input
                        className="pl-input mono"
                        list={paramSuggestions.length > 0 ? paramDatalistId : undefined}
                        placeholder={t("settings.webhook.ruleTargetPlaceholder")}
                        aria-label={t("settings.webhook.ruleColTarget")}
                        value={rule.target}
                        onChange={(e) => updateRule(rule.id, { target: e.target.value })}
                      />
                      <input
                        className="pl-input mono"
                        placeholder={t("settings.webhook.ruleSourcePlaceholder")}
                        aria-label={t("settings.webhook.ruleColSource")}
                        value={rule.source}
                        onChange={(e) => updateRule(rule.id, { source: e.target.value })}
                      />
                      <select
                        className="pl-select"
                        aria-label={t("settings.webhook.ruleColType")}
                        value={rule.type}
                        onChange={(e) =>
                          updateRule(rule.id, {
                            type: e.target.value as WebhookParamCoercionType,
                          })
                        }
                      >
                        <option value="auto">{t("settings.webhook.typeAuto")}</option>
                        <option value="string">{t("settings.webhook.typeString")}</option>
                        <option value="number">{t("settings.webhook.typeNumber")}</option>
                        <option value="boolean">{t("settings.webhook.typeBoolean")}</option>
                        <option value="json">{t("settings.webhook.typeJson")}</option>
                      </select>
                      <input
                        className="pl-input mono"
                        placeholder={t("settings.webhook.ruleDefaultPlaceholder")}
                        aria-label={t("settings.webhook.ruleColDefault")}
                        value={rule.defaultValueText}
                        onChange={(e) => updateRule(rule.id, { defaultValueText: e.target.value })}
                      />
                      <div className="pl-webhook-rule-req">
                        <Checkbox
                          aria-label={t("settings.webhook.ruleColRequired")}
                          checked={rule.required}
                          onChange={(e) => updateRule(rule.id, { required: e.target.checked })}
                        />
                        <span className="pl-webhook-rule-req-label">
                          {t("settings.webhook.ruleColRequired")}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        aria-label={t("settings.webhook.ruleRemoveAria")}
                        onClick={() => removeRule(rule.id)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  ))}
                </>
              )}
            </div>

            <CollapsibleSection
              title={t("settings.webhook.defaultParamsTitle")}
              subtitle={t("settings.webhook.defaultParamsSubtitle")}
              defaultOpen={defaultParamsText.trim() !== "{}"}
            >
              <textarea
                className="pl-textarea"
                style={{ minHeight: 84 }}
                aria-label={t("settings.webhook.defaultParamsTitle")}
                value={defaultParamsText}
                onChange={(e) => setDefaultParamsText(e.target.value)}
              />
              {!parsedDefaultParams.ok && (
                <span className="pl-help-text" style={{ color: "var(--status-danger)" }}>
                  {t("settings.webhook.defaultParamsInvalid")}
                </span>
              )}
            </CollapsibleSection>

            <CollapsibleSection
              title={t("settings.webhook.dryRunTitle")}
              subtitle={t("settings.webhook.dryRunSubtitle")}
            >
              <div className="pl-webhook-dryrun-grid">
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <label className="pl-field">
                    <span className="pl-label">{t("settings.webhook.dryRunBodyLabel")}</span>
                    <textarea
                      className="pl-textarea"
                      style={{ minHeight: 112 }}
                      value={dryRunBody}
                      onChange={(e) => setDryRunBody(e.target.value)}
                    />
                  </label>
                  <label className="pl-field">
                    <span className="pl-label">{t("settings.webhook.dryRunQueryLabel")}</span>
                    <input
                      className="pl-input mono"
                      placeholder="dryRun=true&env=prod"
                      value={dryRunQuery}
                      onChange={(e) => setDryRunQuery(e.target.value)}
                    />
                  </label>
                  <label className="pl-field">
                    <span className="pl-label">{t("settings.webhook.dryRunHeadersLabel")}</span>
                    <textarea
                      className="pl-textarea"
                      style={{ minHeight: 54 }}
                      placeholder="X-GitHub-Event: push"
                      value={dryRunHeaders}
                      onChange={(e) => setDryRunHeaders(e.target.value)}
                    />
                  </label>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="pl-between">
                    <span className="pl-label">{t("settings.webhook.dryRunResultLabel")}</span>
                    {dryRunResult.ok ? (
                      <Badge tone="success">
                        {t("settings.webhook.dryRunOk", {
                          count: dryRunResult.mappedKeys.length,
                        })}
                      </Badge>
                    ) : (
                      <Badge tone="danger">
                        {t("settings.webhook.dryRunError", { code: dryRunResult.code })}
                      </Badge>
                    )}
                  </div>
                  {dryRunResult.ok ? (
                    <pre className="pl-webhook-dryrun-pre mono">
                      {JSON.stringify(dryRunResult.params, null, 2)}
                    </pre>
                  ) : (
                    <div className="pl-webhook-dryrun-error mono">{dryRunResult.message}</div>
                  )}
                </div>
              </div>
            </CollapsibleSection>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
