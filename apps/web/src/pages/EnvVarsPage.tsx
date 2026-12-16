import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CloudDownload,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CookieSyncDrawer } from "../components/env/CookieSyncDrawer.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Modal,
  PageHeader,
  SegmentedControl,
  Skeleton,
  ToggleSwitch,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { CookieSyncSourceItem, EnvVarItem, EnvVarStatus } from "../lib/api/types.js";
import { parseBulkEnvText } from "../lib/env-bulk-parse.js";
import { useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";

type StatusFilter = "all" | EnvVarStatus;
type GroupMode = "name" | "tag";
type BatchTagMode = "add" | "replace";

const VALID_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const UNTAGGED_GROUP_KEY = "__untagged__";
const REVEAL_AUTO_HIDE_MS = 30_000;

function maskSecretValue(value: string): string {
  if (!value) return "—";
  if (value.length <= 6) return "••••••";
  return `${value.slice(0, 2)}••••••••${value.slice(-2)}`;
}

function statusSeverity(status: EnvVarStatus): number {
  if (status === "expired") return 2;
  if (status === "invalid") return 1;
  return 0;
}

function groupMaxSeverity(items: EnvVarItem[]): number {
  let max = 0;
  for (const item of items) {
    const s = statusSeverity(item.status);
    if (s > max) max = s;
  }
  return max;
}

interface EnvGroup {
  key: string;
  label: string;
  items: EnvVarItem[];
  isUntagged?: boolean;
}

export function EnvVarsPage() {
  const { t } = useI18n();
  const valueFieldId = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const valueTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const revealTimersRef = useRef<Map<string, number>>(new Map());
  const { pushToast } = useAppStore();

  const [items, setItems] = useState<EnvVarItem[]>([]);
  const [cookieSyncSources, setCookieSyncSources] = useState<CookieSyncSourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [groupMode, setGroupMode] = useState<GroupMode>("name");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [revealingIds, setRevealingIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [draggingEntry, setDraggingEntry] = useState<{ groupName: string; id: string } | null>(
    null,
  );
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Batch selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchTagModalOpen, setBatchTagModalOpen] = useState(false);
  const [batchTagInput, setBatchTagInput] = useState("");
  const [batchTagMode, setBatchTagMode] = useState<BatchTagMode>("add");

  // Modal state (create / edit)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<EnvVarItem | null>(null);
  const [focusValueOnOpen, setFocusValueOnOpen] = useState(false);
  const [formName, setFormName] = useState("");
  const [formValue, setFormValue] = useState("");
  const [formRemark, setFormRemark] = useState("");
  const [formTags, setFormTags] = useState("");
  const [formEnabled, setFormEnabled] = useState(true);
  const [formNameError, setFormNameError] = useState<string | null>(null);
  const [confirmEmptyValue, setConfirmEmptyValue] = useState(false);
  const [loadingEditValue, setLoadingEditValue] = useState(false);
  const [saving, setSaving] = useState(false);

  // Delete confirmation
  const [confirmDelete, setConfirmDelete] = useState<EnvVarItem | null>(null);

  // Bulk import modal state
  const [bulkOpen, setBulkOpen] = useState(false);
  const [cookieSyncOpen, setCookieSyncOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkDefaultName, setBulkDefaultName] = useState("");
  const [bulkTags, setBulkTags] = useState("");
  const [bulkSkipDuplicate, setBulkSkipDuplicate] = useState(true);
  const [bulkSaving, setBulkSaving] = useState(false);

  const bulkParsed = useMemo(
    () => parseBulkEnvText(bulkText, bulkDefaultName),
    [bulkText, bulkDefaultName],
  );

  const clearRevealTimer = useCallback((id: string) => {
    const timer = revealTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      revealTimersRef.current.delete(id);
    }
  }, []);

  const clearAllRevealed = useCallback(() => {
    for (const timer of revealTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    revealTimersRef.current.clear();
    setRevealedValues({});
  }, []);

  const scheduleRevealAutoHide = useCallback(
    (id: string) => {
      clearRevealTimer(id);
      const timer = window.setTimeout(() => {
        revealTimersRef.current.delete(id);
        setRevealedValues((prev) => {
          if (prev[id] === undefined) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, REVEAL_AUTO_HIDE_MS);
      revealTimersRef.current.set(id, timer);
    },
    [clearRevealTimer],
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) clearAllRevealed();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      for (const timer of revealTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      revealTimersRef.current.clear();
    };
  }, [clearAllRevealed]);

  const load = useCallback(async () => {
    try {
      const [res, syncRes] = await Promise.all([
        api.listEnvVars(),
        api.listCookieSyncSources().catch(() => ({ items: [] as CookieSyncSourceItem[] })),
      ]);
      setLoadError(null);
      setItems(res.items);
      setCookieSyncSources(syncRes.items);
      clearAllRevealed();
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set(res.items.map((it) => it.id));
        const next = new Set<string>();
        for (const id of prev) {
          if (valid.has(id)) next.add(id);
        }
        return next;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("env.toast.loadFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [clearAllRevealed, pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Focus value textarea when opening edit modal for quick credential update
  useEffect(() => {
    if (modalOpen && focusValueOnOpen && !loadingEditValue) {
      const el = valueTextareaRef.current;
      if (el) {
        el.focus();
        el.select();
      }
      setFocusValueOnOpen(false);
    }
  }, [modalOpen, focusValueOnOpen, loadingEditValue]);

  const existingNames = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) {
      names.add(item.name);
    }
    return Array.from(names).sort();
  }, [items]);

  const statusCounts = useMemo(() => {
    let active = 0;
    let expired = 0;
    let invalid = 0;
    for (const item of items) {
      if (item.status === "expired") expired += 1;
      else if (item.status === "invalid") invalid += 1;
      else active += 1;
    }
    return { all: items.length, active, expired, invalid };
  }, [items]);

  const tagSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const seen = new Set<string>();
      for (const raw of item.tags) {
        const tag = raw.trim();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    });
  }, [items]);

  // Clear selectedTag if it no longer exists in items
  useEffect(() => {
    if (selectedTag && !tagSummary.some(([tag]) => tag === selectedTag)) {
      setSelectedTag(null);
    }
  }, [selectedTag, tagSummary]);

  const managedByCookieSync = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const src of cookieSyncSources) {
      if (!src.enabled) continue;
      for (const rule of src.rules) {
        if (!rule.enabled) continue;
        const key = `${rule.envName}\0${rule.envRemark}`;
        const list = map.get(key) ?? [];
        if (!list.includes(src.name)) {
          list.push(src.name);
          map.set(key, list);
        }
      }
    }
    return map;
  }, [cookieSyncSources]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) {
        return false;
      }
      if (selectedTag && !item.tags.includes(selectedTag)) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.remark.toLowerCase().includes(q) ||
        item.statusMessage.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [items, searchQuery, statusFilter, selectedTag]);

  const groups = useMemo<EnvGroup[]>(() => {
    if (groupMode === "tag") {
      const map = new Map<string, EnvVarItem[]>();
      for (const item of filteredItems) {
        const primaryTag =
          selectedTag && item.tags.includes(selectedTag)
            ? selectedTag
            : (item.tags.find((tg) => tg.trim().length > 0)?.trim() ?? UNTAGGED_GROUP_KEY);
        const list = map.get(primaryTag);
        if (list) {
          list.push(item);
        } else {
          map.set(primaryTag, [item]);
        }
      }
      const list: EnvGroup[] = Array.from(map.entries()).map(([key, groupItems]) => {
        // Inside tag group, bubble alerts to top, then sort by name
        const sorted = [...groupItems].sort((a, b) => {
          const sevDiff = statusSeverity(b.status) - statusSeverity(a.status);
          if (sevDiff !== 0) return sevDiff;
          return a.name.localeCompare(b.name);
        });
        return {
          key: `tag:${key}`,
          label: key === UNTAGGED_GROUP_KEY ? t("env.group.untagged") : key,
          items: sorted,
          isUntagged: key === UNTAGGED_GROUP_KEY,
        };
      });
      // Alerts first, untagged last, then alphabetically
      list.sort((a, b) => {
        const sevDiff = groupMaxSeverity(b.items) - groupMaxSeverity(a.items);
        if (sevDiff !== 0) return sevDiff;
        if (a.isUntagged !== b.isUntagged) return a.isUntagged ? 1 : -1;
        return a.label.localeCompare(b.label);
      });
      return list;
    }

    // Group by variable name
    const map = new Map<string, EnvVarItem[]>();
    for (const item of filteredItems) {
      const list = map.get(item.name);
      if (list) {
        list.push(item);
      } else {
        map.set(item.name, [item]);
      }
    }
    const list: EnvGroup[] = Array.from(map.entries()).map(([name, groupItems]) => ({
      key: `name:${name}`,
      label: name,
      items: groupItems,
    }));
    // Bubble alert groups (expired > invalid > active) to the top while preserving relative order
    list.sort((a, b) => groupMaxSeverity(b.items) - groupMaxSeverity(a.items));
    return list;
  }, [filteredItems, groupMode, selectedTag, t]);

  const collapsibleGroupKeys = useMemo(() => {
    if (groupMode === "tag") {
      return groups.map((g) => g.key);
    }
    return groups.filter((g) => g.items.length > 1).map((g) => g.key);
  }, [groups, groupMode]);

  const allCollapsed = useMemo(() => {
    if (collapsibleGroupKeys.length === 0) return false;
    return collapsibleGroupKeys.every((k) => Boolean(collapsedGroups[k]));
  }, [collapsibleGroupKeys, collapsedGroups]);

  const handleToggleCollapseAll = () => {
    if (collapsibleGroupKeys.length === 0) return;
    if (allCollapsed) {
      setCollapsedGroups({});
    } else {
      const next: Record<string, boolean> = {};
      for (const key of collapsibleGroupKeys) {
        next[key] = true;
      }
      setCollapsedGroups(next);
    }
  };

  // Selection helpers
  const visibleIds = useMemo(() => filteredItems.map((it) => it.id), [filteredItems]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  const someVisibleSelected = !allVisibleSelected && visibleIds.some((id) => selectedIds.has(id));

  const selectedItems = useMemo(
    () => items.filter((it) => selectedIds.has(it.id)),
    [items, selectedIds],
  );
  const selectedAlertIds = useMemo(
    () => selectedItems.filter((it) => it.status !== "active").map((it) => it.id),
    [selectedItems],
  );

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectMany = (ids: string[], checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const handleBatchToggle = async (nextEnabled: boolean) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      await api.batchToggleEnvVars(ids, nextEnabled);
      pushToast(
        nextEnabled
          ? t("env.batch.toastEnabled", { count: ids.length })
          : t("env.batch.toastDisabled", { count: ids.length }),
        { tone: "info" },
      );
      await load();
    } catch (err) {
      pushToast(t("env.toast.toggleFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchResetStatus = async () => {
    if (selectedAlertIds.length === 0) return;
    setBatchBusy(true);
    try {
      await api.resetEnvVarStatus(selectedAlertIds);
      pushToast(t("env.toast.statusReset"), { tone: "success" });
      await load();
    } catch (err) {
      pushToast(t("env.toast.statusResetFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const results = await Promise.allSettled(ids.map((id) => api.deleteEnvVar(id)));
      const succeededIds: string[] = [];
      const failedIds: string[] = [];
      let firstError: string | undefined;
      results.forEach((res, idx) => {
        const id = ids[idx];
        if (!id) return;
        if (res.status === "fulfilled") {
          succeededIds.push(id);
        } else {
          failedIds.push(id);
          if (!firstError) {
            firstError = res.reason instanceof Error ? res.reason.message : String(res.reason);
          }
        }
      });
      if (failedIds.length === 0) {
        pushToast(t("env.batch.toastDeleted", { count: succeededIds.length }), { tone: "info" });
        setSelectedIds(new Set());
      } else if (succeededIds.length > 0) {
        pushToast(
          t("env.batch.toastDeletedPartial", {
            ok: succeededIds.length,
            failed: failedIds.length,
          }),
          { tone: "warn", detail: firstError },
        );
        setSelectedIds(new Set(failedIds));
      } else {
        pushToast(t("env.toast.deleteFailed"), {
          tone: "danger",
          detail: firstError,
        });
      }
      await load();
    } finally {
      setBatchBusy(false);
      setConfirmBatchDelete(false);
    }
  };

  const handleBatchApplyTags = async () => {
    const parsedTags = batchTagInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (batchTagMode === "add" && parsedTags.length === 0) {
      pushToast(t("env.batch.tagEmptyWarn"), { tone: "warn" });
      return;
    }
    setBatchBusy(true);
    try {
      await Promise.all(
        selectedItems.map((item) => {
          const nextTags =
            batchTagMode === "replace"
              ? parsedTags
              : Array.from(new Set([...item.tags, ...parsedTags]));
          return api.updateEnvVar(item.id, { tags: nextTags });
        }),
      );
      pushToast(t("env.batch.toastTagged", { count: selectedItems.length }), { tone: "success" });
      setBatchTagModalOpen(false);
      setBatchTagInput("");
      await load();
    } catch (err) {
      pushToast(t("env.toast.saveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchBusy(false);
    }
  };

  const openBulkModal = () => {
    setBulkText("");
    setBulkDefaultName("");
    setBulkTags("");
    setBulkSkipDuplicate(true);
    setBulkOpen(true);
  };

  const handleBulkImport = async () => {
    if (bulkParsed.items.length === 0) {
      pushToast(t("env.bulk.toastEmpty"), { tone: "warn" });
      return;
    }
    const parsedTags = bulkTags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    setBulkSaving(true);
    try {
      const payloadItems = bulkParsed.items.map((it) => ({
        name: it.name,
        value: it.value,
        remark: it.remark,
        tags: parsedTags,
        enabled: true,
      }));
      let totalCreated = 0;
      let totalSkipped = 0;
      const CHUNK_SIZE = 200;
      for (let i = 0; i < payloadItems.length; i += CHUNK_SIZE) {
        const res = await api.batchCreateEnvVars({
          items: payloadItems.slice(i, i + CHUNK_SIZE),
          skipDuplicate: bulkSkipDuplicate,
        });
        totalCreated += res.created;
        totalSkipped += res.skipped;
      }
      pushToast(
        totalSkipped > 0
          ? t("env.bulk.toastImportedWithSkip", { created: totalCreated, skipped: totalSkipped })
          : t("env.bulk.toastImported", { created: totalCreated }),
        { tone: "success" },
      );
      setBulkOpen(false);
      await load();
    } catch (err) {
      pushToast(t("env.toast.saveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBulkSaving(false);
    }
  };

  const openCreateModal = (presetName = "", presetTag = "") => {
    setEditingItem(null);
    setFocusValueOnOpen(false);
    setFormName(presetName);
    setFormValue("");
    setFormRemark("");
    setFormTags(presetTag);
    setFormEnabled(true);
    setFormNameError(null);
    setConfirmEmptyValue(false);
    setLoadingEditValue(false);
    setModalOpen(true);
  };

  const openEditModal = async (item: EnvVarItem, focusValue = false) => {
    setEditingItem(item);
    setFocusValueOnOpen(focusValue);
    setFormName(item.name);
    setFormRemark(item.remark);
    setFormTags(item.tags.join(", "));
    setFormEnabled(item.enabled);
    setFormNameError(null);
    setConfirmEmptyValue(false);
    const cached = revealedValues[item.id];
    if (cached !== undefined) {
      setFormValue(cached);
      setLoadingEditValue(false);
      setModalOpen(true);
      return;
    }
    if (item.masked === false) {
      setFormValue(item.value);
      setLoadingEditValue(false);
      setModalOpen(true);
      return;
    }
    setFormValue("");
    setLoadingEditValue(true);
    setModalOpen(true);
    try {
      const res = await api.revealEnvVar(item.id);
      setFormValue(res.value);
      setRevealedValues((prev) => ({ ...prev, [item.id]: res.value }));
      scheduleRevealAutoHide(item.id);
    } catch (err) {
      pushToast(t("env.toast.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
      setModalOpen(false);
    } finally {
      setLoadingEditValue(false);
    }
  };

  const handleSave = async () => {
    const cleanName = formName.trim();
    if (!cleanName || !VALID_NAME_RE.test(cleanName)) {
      const msg = t("env.toast.nameRequired");
      setFormNameError(msg);
      pushToast(msg, { tone: "warn" });
      nameInputRef.current?.focus();
      return;
    }
    if (!formValue.trim() && !confirmEmptyValue) {
      setConfirmEmptyValue(true);
      valueTextareaRef.current?.focus();
      return;
    }
    const parsedTags = formTags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSaving(true);
    try {
      if (editingItem) {
        await api.updateEnvVar(editingItem.id, {
          name: cleanName,
          value: formValue,
          remark: formRemark.trim(),
          tags: parsedTags,
          enabled: formEnabled,
        });
        pushToast(t("env.toast.updated", { name: cleanName }), { tone: "success" });
      } else {
        await api.createEnvVar({
          name: cleanName,
          value: formValue,
          remark: formRemark.trim(),
          tags: parsedTags,
          enabled: formEnabled,
        });
        pushToast(t("env.toast.created", { name: cleanName }), { tone: "success" });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      pushToast(t("env.toast.saveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (item: EnvVarItem, nextEnabled: boolean) => {
    try {
      await api.updateEnvVar(item.id, { enabled: nextEnabled });
      await load();
    } catch (err) {
      pushToast(t("env.toast.toggleFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleResetStatus = async (item: EnvVarItem) => {
    try {
      await api.resetEnvVarStatus([item.id]);
      pushToast(t("env.toast.statusReset"), { tone: "success" });
      await load();
    } catch (err) {
      pushToast(t("env.toast.statusResetFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleGroupBatchToggle = async (groupItems: EnvVarItem[], nextEnabled: boolean) => {
    const ids = groupItems.map((it) => it.id);
    if (ids.length === 0) return;
    try {
      await api.batchToggleEnvVars(ids, nextEnabled);
      pushToast(nextEnabled ? t("env.toast.groupEnabled") : t("env.toast.groupDisabled"), {
        tone: "info",
      });
      await load();
    } catch (err) {
      pushToast(t("env.toast.toggleFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleGroupResetStatus = async (groupItems: EnvVarItem[]) => {
    const ids = groupItems.filter((it) => it.status !== "active").map((it) => it.id);
    if (ids.length === 0) return;
    try {
      await api.resetEnvVarStatus(ids);
      pushToast(t("env.toast.statusReset"), { tone: "success" });
      await load();
    } catch (err) {
      pushToast(t("env.toast.statusResetFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleReorder = async (
    groupName: string,
    groupItems: EnvVarItem[],
    sourceId: string,
    targetIndex: number,
  ) => {
    const sourceIndex = groupItems.findIndex((it) => it.id === sourceId);
    if (sourceIndex < 0 || sourceIndex === targetIndex) return;
    const ids = groupItems.map((it) => it.id);
    const [moved] = ids.splice(sourceIndex, 1);
    if (!moved) return;
    ids.splice(targetIndex, 0, moved);
    try {
      await api.reorderEnvVars(groupName, ids);
      pushToast(t("env.toast.reordered"), { tone: "info" });
      await load();
    } catch (err) {
      pushToast(t("env.toast.reorderFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleToggleReveal = async (item: EnvVarItem) => {
    if (revealedValues[item.id] !== undefined) {
      clearRevealTimer(item.id);
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      return;
    }
    if (revealingIds[item.id]) return;
    if (item.masked === false) {
      setRevealedValues((prev) => ({ ...prev, [item.id]: item.value }));
      scheduleRevealAutoHide(item.id);
      return;
    }
    setRevealingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const res = await api.revealEnvVar(item.id);
      setRevealedValues((prev) => ({ ...prev, [item.id]: res.value }));
      scheduleRevealAutoHide(item.id);
    } catch (err) {
      pushToast(t("env.toast.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRevealingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleCopy = async (item: EnvVarItem) => {
    try {
      const value =
        revealedValues[item.id] ??
        (item.masked === false ? item.value : (await api.revealEnvVar(item.id)).value);
      await navigator.clipboard.writeText(value);
      setCopiedId(item.id);
      pushToast(t("common.copied"), { tone: "info" });
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === item.id ? null : prev));
      }, 1400);
    } catch {
      pushToast(t("common.copyFailed"), { tone: "warn" });
    }
  };

  const statusTone = (status: EnvVarStatus): "success" | "danger" | "warn" => {
    if (status === "expired") return "danger";
    if (status === "invalid") return "warn";
    return "success";
  };

  const statusLabel = (status: EnvVarStatus): string => {
    if (status === "expired") return t("env.status.expired");
    if (status === "invalid") return t("env.status.invalid");
    return t("env.status.active");
  };

  const renderEntryRow = (
    item: EnvVarItem,
    opts: {
      idx: number;
      showVarName: boolean;
      showAddSibling: boolean;
      canReorder: boolean;
      groupName: string;
      groupItems: EnvVarItem[];
      draggingIndex: number;
    },
  ) => {
    const { idx, showVarName, showAddSibling, canReorder, groupName, groupItems, draggingIndex } =
      opts;
    const revealedValue = revealedValues[item.id];
    const revealed = revealedValue !== undefined;
    const hasAlert = item.status !== "active";
    const isSelected = selectedIds.has(item.id);
    const isDragging = draggingEntry?.groupName === groupName && draggingEntry.id === item.id;
    const isDropBefore = dragOverId === item.id && draggingIndex >= 0 && draggingIndex > idx;
    const isDropAfter = dragOverId === item.id && draggingIndex >= 0 && draggingIndex < idx;
    const syncNames = managedByCookieSync.get(`${item.name}\0${item.remark}`);
    const displayRemark = showVarName
      ? item.remark
      : item.remark || t("env.row.defaultRemark", { index: idx + 1 });

    return (
      <tr
        key={item.id}
        className="pl-env-tr"
        draggable={canReorder}
        data-reorderable={canReorder || undefined}
        data-alert={hasAlert || undefined}
        data-alert-tone={hasAlert ? item.status : undefined}
        data-disabled={!item.enabled || undefined}
        data-selected={isSelected || undefined}
        data-dragging={isDragging || undefined}
        data-drop={isDropBefore ? "before" : isDropAfter ? "after" : undefined}
        title={canReorder ? t("env.row.dragTitle") : undefined}
        onDragStart={(e) => {
          if (!canReorder) return;
          setDraggingEntry({ groupName, id: item.id });
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", item.id);
        }}
        onDragOver={(e) => {
          if (
            !canReorder ||
            !draggingEntry ||
            draggingEntry.groupName !== groupName ||
            draggingEntry.id === item.id
          ) {
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dragOverId !== item.id) {
            setDragOverId(item.id);
          }
        }}
        onDragLeave={() => {
          if (dragOverId === item.id) {
            setDragOverId(null);
          }
        }}
        onDrop={(e) => {
          if (!canReorder || !draggingEntry || draggingEntry.groupName !== groupName) {
            return;
          }
          e.preventDefault();
          const sourceId = draggingEntry.id;
          setDraggingEntry(null);
          setDragOverId(null);
          if (!sourceId || sourceId === item.id) return;
          void handleReorder(groupName, groupItems, sourceId, idx);
        }}
        onDragEnd={() => {
          setDraggingEntry(null);
          setDragOverId(null);
        }}
      >
        <td className="pl-env-check-cell">
          <input
            type="checkbox"
            className="pl-env-checkbox"
            checked={isSelected}
            aria-label={t("env.batch.selectRowAria", { name: item.name })}
            onChange={() => toggleSelectId(item.id)}
          />
        </td>
        <td>
          <div className="pl-env-primary-col">
            <div className="pl-env-primary-line">
              {canReorder && <GripVertical size={13} className="muted pl-drag-handle" />}
              {showVarName && <span className="pl-env-var-name mono">{item.name}</span>}
              {displayRemark && (
                <span className={showVarName ? "pl-env-remark-sub" : "pl-env-remark-main"}>
                  {displayRemark}
                </span>
              )}
              {syncNames && syncNames.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCookieSyncOpen(true)}
                  title={t("env.cookieSync.managedTitle", {
                    sources: syncNames.join(", "),
                  })}
                  className="pl-env-badge-btn"
                >
                  <Badge tone="info">
                    <CloudDownload size={10} /> {t("env.cookieSync.managedBadge")}
                  </Badge>
                </button>
              )}
              {(() => {
                const counts = new Map<string, number>();
                return item.tags.map((tag) => {
                  const n = (counts.get(tag) ?? 0) + 1;
                  counts.set(tag, n);
                  const active = selectedTag === tag;
                  return (
                    <button
                      key={n === 1 ? tag : `${tag}#${n}`}
                      type="button"
                      className="pl-env-tag-inline"
                      data-active={active || undefined}
                      title={t("env.tag.clickToFilter", { tag })}
                      onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
                    >
                      {tag}
                    </button>
                  );
                });
              })()}
            </div>
            {item.statusMessage && (
              <button
                type="button"
                className="pl-env-status-msg"
                data-tone={item.status}
                title={`${item.statusMessage} — ${t("env.row.clickToUpdate")}`}
                onClick={() => void openEditModal(item, true)}
              >
                <AlertTriangle size={12} className="pl-env-status-msg-icon" />
                <span className="pl-env-status-msg-text">{item.statusMessage}</span>
              </button>
            )}
          </div>
        </td>
        <td className="pl-env-status-cell">
          <Badge tone={statusTone(item.status)} dot={hasAlert}>
            {statusLabel(item.status)}
          </Badge>
        </td>
        <td>
          <div className="pl-env-secret-inline">
            <button
              type="button"
              className="pl-env-secret-trigger mono"
              title={t("env.row.clickToUpdate")}
              onClick={() => void openEditModal(item, true)}
            >
              {revealed
                ? revealedValue
                : item.masked
                  ? item.value || "—"
                  : maskSecretValue(item.value)}
            </button>
            <button
              type="button"
              className="pl-env-icon-btn"
              disabled={Boolean(revealingIds[item.id])}
              title={revealed ? t("env.row.hideAria") : t("env.row.revealAria")}
              aria-label={revealed ? t("env.row.hideAria") : t("env.row.revealAria")}
              onClick={() => void handleToggleReveal(item)}
            >
              {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
            <button
              type="button"
              className="pl-env-icon-btn"
              data-copied={copiedId === item.id ? "true" : undefined}
              title={t("env.row.copyAria")}
              aria-label={t("env.row.copyAria")}
              onClick={() => void handleCopy(item)}
            >
              {copiedId === item.id ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
        </td>
        <td className="pl-env-actions-cell">
          <div className="pl-env-row-actions">
            {canReorder && (
              <>
                <Button
                  size="sm"
                  iconOnly
                  disabled={idx === 0}
                  onClick={() => void handleReorder(groupName, groupItems, item.id, idx - 1)}
                  title={t("env.row.moveUpAria", { label: displayRemark || item.name })}
                  aria-label={t("env.row.moveUpAria", { label: displayRemark || item.name })}
                >
                  <ArrowUp size={12} />
                </Button>
                <Button
                  size="sm"
                  iconOnly
                  disabled={idx === groupItems.length - 1}
                  onClick={() => void handleReorder(groupName, groupItems, item.id, idx + 1)}
                  title={t("env.row.moveDownAria", { label: displayRemark || item.name })}
                  aria-label={t("env.row.moveDownAria", { label: displayRemark || item.name })}
                >
                  <ArrowDown size={12} />
                </Button>
              </>
            )}
            {hasAlert && (
              <Button
                size="sm"
                iconOnly
                onClick={() => void handleResetStatus(item)}
                title={t("env.row.resetStatus")}
                aria-label={t("env.row.resetStatus")}
              >
                <RotateCcw size={12} />
              </Button>
            )}
            <ToggleSwitch
              checked={item.enabled}
              ariaLabel={item.enabled ? t("common.disable") : t("common.enable")}
              onChange={(next) => void handleToggleEnabled(item, next)}
            />
            {showAddSibling && (
              <Button
                size="sm"
                iconOnly
                onClick={() => openCreateModal(item.name, item.tags.join(", "))}
                title={t("env.group.addAccount")}
                aria-label={t("env.group.addAccount")}
              >
                <Plus size={12} />
              </Button>
            )}
            <Button
              size="sm"
              iconOnly
              title={t("common.edit")}
              aria-label={t("common.edit")}
              onClick={() => void openEditModal(item)}
            >
              <Pencil size={12} />
            </Button>
            <Button
              size="sm"
              variant="danger"
              iconOnly
              title={t("common.delete")}
              aria-label={t("common.delete")}
              onClick={() => setConfirmDelete(item)}
            >
              <Trash2 size={12} />
            </Button>
          </div>
        </td>
      </tr>
    );
  };

  const renderMobileCard = (
    item: EnvVarItem,
    opts: {
      idx: number;
      showVarName: boolean;
      showAddSibling: boolean;
    },
  ) => {
    const { idx, showVarName, showAddSibling } = opts;
    const revealedValue = revealedValues[item.id];
    const revealed = revealedValue !== undefined;
    const hasAlert = item.status !== "active";
    const isSelected = selectedIds.has(item.id);
    const syncNames = managedByCookieSync.get(`${item.name}\0${item.remark}`);
    const displayRemark = showVarName
      ? item.remark
      : item.remark || t("env.row.defaultRemark", { index: idx + 1 });

    return (
      <div
        key={item.id}
        className="pl-env-card"
        data-alert={hasAlert || undefined}
        data-alert-tone={hasAlert ? item.status : undefined}
        data-disabled={!item.enabled || undefined}
        data-selected={isSelected || undefined}
      >
        <div className="pl-env-card-head">
          <div className="pl-env-card-head-left">
            <input
              type="checkbox"
              className="pl-env-checkbox"
              checked={isSelected}
              aria-label={t("env.batch.selectRowAria", { name: item.name })}
              onChange={() => toggleSelectId(item.id)}
            />
            <div className="pl-env-card-title-wrap">
              {showVarName && <span className="pl-env-var-name mono">{item.name}</span>}
              {displayRemark && (
                <span className={showVarName ? "pl-env-remark-sub" : "pl-env-remark-main"}>
                  {displayRemark}
                </span>
              )}
            </div>
          </div>
          <Badge tone={statusTone(item.status)} dot={hasAlert}>
            {statusLabel(item.status)}
          </Badge>
        </div>

        {((syncNames && syncNames.length > 0) || item.tags.length > 0) && (
          <div className="pl-env-card-meta">
            {syncNames && syncNames.length > 0 && (
              <button
                type="button"
                onClick={() => setCookieSyncOpen(true)}
                title={t("env.cookieSync.managedTitle", {
                  sources: syncNames.join(", "),
                })}
                className="pl-env-badge-btn"
              >
                <Badge tone="info">
                  <CloudDownload size={10} /> {t("env.cookieSync.managedBadge")}
                </Badge>
              </button>
            )}
            {(() => {
              const counts = new Map<string, number>();
              return item.tags.map((tag) => {
                const n = (counts.get(tag) ?? 0) + 1;
                counts.set(tag, n);
                const active = selectedTag === tag;
                return (
                  <button
                    key={n === 1 ? tag : `${tag}#${n}`}
                    type="button"
                    className="pl-env-tag-inline"
                    data-active={active || undefined}
                    title={t("env.tag.clickToFilter", { tag })}
                    onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
                  >
                    {tag}
                  </button>
                );
              });
            })()}
          </div>
        )}

        {item.statusMessage && (
          <button
            type="button"
            className="pl-env-status-msg"
            data-tone={item.status}
            title={`${item.statusMessage} — ${t("env.row.clickToUpdate")}`}
            onClick={() => void openEditModal(item, true)}
          >
            <AlertTriangle size={12} className="pl-env-status-msg-icon" />
            <span className="pl-env-status-msg-text">{item.statusMessage}</span>
          </button>
        )}

        <div className="pl-env-card-value">
          <button
            type="button"
            className="pl-env-secret-trigger mono"
            title={t("env.row.clickToUpdate")}
            onClick={() => void openEditModal(item, true)}
          >
            {revealed
              ? revealedValue
              : item.masked
                ? item.value || "—"
                : maskSecretValue(item.value)}
          </button>
          <button
            type="button"
            className="pl-env-icon-btn"
            disabled={Boolean(revealingIds[item.id])}
            title={revealed ? t("env.row.hideAria") : t("env.row.revealAria")}
            aria-label={revealed ? t("env.row.hideAria") : t("env.row.revealAria")}
            onClick={() => void handleToggleReveal(item)}
          >
            {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
          <button
            type="button"
            className="pl-env-icon-btn"
            data-copied={copiedId === item.id ? "true" : undefined}
            title={t("env.row.copyAria")}
            aria-label={t("env.row.copyAria")}
            onClick={() => void handleCopy(item)}
          >
            {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>

        <div className="pl-env-card-footer">
          <ToggleSwitch
            checked={item.enabled}
            ariaLabel={item.enabled ? t("common.disable") : t("common.enable")}
            onChange={(next) => void handleToggleEnabled(item, next)}
          />
          <div className="pl-env-row-actions">
            {hasAlert && (
              <Button
                size="sm"
                iconOnly
                onClick={() => void handleResetStatus(item)}
                title={t("env.row.resetStatus")}
                aria-label={t("env.row.resetStatus")}
              >
                <RotateCcw size={13} />
              </Button>
            )}
            {showAddSibling && (
              <Button
                size="sm"
                iconOnly
                onClick={() => openCreateModal(item.name, item.tags.join(", "))}
                title={t("env.group.addAccount")}
                aria-label={t("env.group.addAccount")}
              >
                <Plus size={13} />
              </Button>
            )}
            <Button
              size="sm"
              iconOnly
              title={t("common.edit")}
              aria-label={t("common.edit")}
              onClick={() => void openEditModal(item)}
            >
              <Pencil size={13} />
            </Button>
            <Button
              size="sm"
              variant="danger"
              iconOnly
              title={t("common.delete")}
              aria-label={t("common.delete")}
              onClick={() => setConfirmDelete(item)}
            >
              <Trash2 size={13} />
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title={t("env.page.title")}
        subtitle={t("env.page.subtitle")}
        actions={
          <div className="pl-row pl-env-page-actions pl-gap-2">
            <Button onClick={() => setCookieSyncOpen(true)}>
              <CloudDownload size={14} /> {t("env.cookieSync.btn")}
            </Button>
            <Button onClick={openBulkModal}>
              <Upload size={14} /> {t("env.bulk.btn")}
            </Button>
            <Button variant="primary" onClick={() => openCreateModal()}>
              <Plus size={14} /> {t("env.page.newBtn")}
            </Button>
          </div>
        }
      />

      <Card>
        <div className="pl-env-toolbar">
          <div className="pl-env-toolbar-row">
            <input
              type="search"
              className="pl-input pl-env-search-input"
              aria-label={t("env.page.searchPlaceholder")}
              placeholder={t("env.page.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="pl-env-toolbar-controls">
              <SegmentedControl<StatusFilter>
                ariaLabel={t("env.page.statusFilterAria")}
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: "all", label: t("env.page.filterAll", { count: statusCounts.all }) },
                  {
                    value: "active",
                    label: t("env.page.filterActiveCount", { count: statusCounts.active }),
                  },
                  {
                    value: "expired",
                    label: t("env.page.filterExpiredCount", { count: statusCounts.expired }),
                  },
                  {
                    value: "invalid",
                    label: t("env.page.filterInvalidCount", { count: statusCounts.invalid }),
                  },
                ]}
              />
              <SegmentedControl<GroupMode>
                ariaLabel={t("env.view.groupByAria")}
                value={groupMode}
                onChange={(next) => {
                  setGroupMode(next);
                  setCollapsedGroups({});
                }}
                options={[
                  { value: "name", label: t("env.view.byName") },
                  { value: "tag", label: t("env.view.byTag") },
                ]}
              />
              {collapsibleGroupKeys.length > 0 && (
                <Button
                  size="sm"
                  onClick={handleToggleCollapseAll}
                  title={allCollapsed ? t("env.view.expandAll") : t("env.view.collapseAll")}
                  aria-label={allCollapsed ? t("env.view.expandAll") : t("env.view.collapseAll")}
                >
                  {allCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
                  <span>{allCollapsed ? t("env.view.expandAll") : t("env.view.collapseAll")}</span>
                </Button>
              )}
            </div>
          </div>

          {tagSummary.length > 0 && (
            <section className="pl-env-tag-bar" aria-label={t("env.tag.filterAria")}>
              <span className="pl-env-tag-bar-label">
                <Tag size={12} /> {t("env.tag.filterLabel")}
              </span>
              <button
                type="button"
                className="pl-env-tag-chip"
                data-active={selectedTag === null || undefined}
                onClick={() => setSelectedTag(null)}
              >
                {t("env.tag.all")}
              </button>
              {tagSummary.map(([tag, count]) => (
                <button
                  key={tag}
                  type="button"
                  className="pl-env-tag-chip"
                  data-active={selectedTag === tag || undefined}
                  onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
                >
                  <span>{tag}</span>
                  <span className="pl-env-tag-chip-count">{count}</span>
                </button>
              ))}
            </section>
          )}
        </div>
      </Card>

      {selectedIds.size > 0 && (
        <section className="pl-env-batch-bar" aria-label={t("env.batch.barAria")}>
          <div className="pl-row pl-gap-2">
            <Layers size={14} />
            <strong>{t("env.batch.selectedCount", { count: selectedIds.size })}</strong>
            <Button
              size="sm"
              variant="ghost"
              disabled={batchBusy}
              onClick={() => setSelectedIds(new Set())}
            >
              <X size={12} /> {t("env.batch.clearSelection")}
            </Button>
          </div>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <Button size="sm" disabled={batchBusy} onClick={() => void handleBatchToggle(true)}>
              {t("env.batch.enable")}
            </Button>
            <Button size="sm" disabled={batchBusy} onClick={() => void handleBatchToggle(false)}>
              {t("env.batch.disable")}
            </Button>
            {selectedAlertIds.length > 0 && (
              <Button size="sm" disabled={batchBusy} onClick={() => void handleBatchResetStatus()}>
                <RotateCcw size={12} />{" "}
                {t("env.batch.resetStatus", { count: selectedAlertIds.length })}
              </Button>
            )}
            <Button
              size="sm"
              disabled={batchBusy}
              onClick={() => {
                setBatchTagInput("");
                setBatchTagMode("add");
                setBatchTagModalOpen(true);
              }}
            >
              <Tag size={12} /> {t("env.batch.editTags")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={batchBusy}
              onClick={() => setConfirmBatchDelete(true)}
            >
              <Trash2 size={12} /> {t("env.batch.delete")}
            </Button>
          </div>
        </section>
      )}

      <div className="pl-env-shell">
        {loading ? (
          <div style={{ padding: 16 }}>
            <Skeleton rows={4} />
          </div>
        ) : loadError && items.length === 0 ? (
          <div style={{ padding: 24 }}>
            <ErrorState
              title={t("env.toast.loadFailed")}
              detail={loadError}
              onRetry={() => void load()}
            />
          </div>
        ) : groups.length === 0 ? (
          <div style={{ padding: 24 }}>
            <EmptyState
              title={
                items.length === 0 ? t("env.page.emptyTitle") : t("env.page.emptyFilteredTitle")
              }
              detail={
                items.length === 0 ? t("env.page.emptyDetail") : t("env.page.emptyFilteredDetail")
              }
              action={
                items.length === 0 ? (
                  <Button variant="primary" onClick={() => openCreateModal()}>
                    <Plus size={14} /> {t("env.page.newBtn")}
                  </Button>
                ) : selectedTag || searchQuery || statusFilter !== "all" ? (
                  <Button
                    onClick={() => {
                      setSearchQuery("");
                      setStatusFilter("all");
                      setSelectedTag(null);
                    }}
                  >
                    {t("env.page.resetFilters")}
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            <div className="pl-table-wrap pl-env-desktop">
              <table className="pl-table pl-env-table">
                <thead>
                  <tr>
                    <th className="pl-env-check-cell">
                      <input
                        type="checkbox"
                        className="pl-env-checkbox"
                        checked={allVisibleSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someVisibleSelected;
                        }}
                        aria-label={t("env.batch.selectAllAria")}
                        onChange={(e) => toggleSelectMany(visibleIds, e.target.checked)}
                      />
                    </th>
                    <th style={{ width: "42%" }}>{t("env.col.nameAndRemark")}</th>
                    <th className="pl-env-status-cell">{t("env.col.status")}</th>
                    <th>{t("env.col.value")}</th>
                    <th className="pl-env-actions-cell">{t("env.col.actions")}</th>
                  </tr>
                </thead>
                {groups.map((group) => {
                  const { key: groupKey, label: groupLabel, items: groupItems } = group;
                  const isSingleFlatRow = groupMode === "name" && groupItems.length === 1;

                  if (isSingleFlatRow) {
                    const singleItem = groupItems[0];
                    if (!singleItem) return null;
                    return (
                      <tbody key={groupKey}>
                        {renderEntryRow(singleItem, {
                          idx: 0,
                          showVarName: true,
                          showAddSibling: false,
                          canReorder: false,
                          groupName: groupLabel,
                          groupItems,
                          draggingIndex: -1,
                        })}
                      </tbody>
                    );
                  }

                  const collapsed = Boolean(collapsedGroups[groupKey]);
                  const enabledCount = groupItems.filter((it) => it.enabled).length;
                  const alertCount = groupItems.filter((it) => it.status !== "active").length;
                  const canReorder =
                    groupMode === "name" &&
                    groupItems.length > 1 &&
                    !searchQuery.trim() &&
                    statusFilter === "all" &&
                    !selectedTag;
                  const draggingIndex =
                    draggingEntry && draggingEntry.groupName === groupLabel
                      ? groupItems.findIndex((it) => it.id === draggingEntry.id)
                      : -1;
                  const groupIds = groupItems.map((it) => it.id);
                  const groupAllSelected =
                    groupIds.length > 0 && groupIds.every((id) => selectedIds.has(id));
                  const groupSomeSelected =
                    !groupAllSelected && groupIds.some((id) => selectedIds.has(id));

                  return (
                    <tbody key={groupKey}>
                      <tr className="pl-env-group-row">
                        <td className="pl-env-check-cell">
                          <input
                            type="checkbox"
                            className="pl-env-checkbox"
                            checked={groupAllSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = groupSomeSelected;
                            }}
                            aria-label={t("env.batch.selectGroupAria", { name: groupLabel })}
                            onChange={(e) => toggleSelectMany(groupIds, e.target.checked)}
                          />
                        </td>
                        <td colSpan={4}>
                          <div className="pl-between pl-gap-2-5 pl-flex-wrap">
                            <button
                              type="button"
                              className="pl-env-group-toggle"
                              aria-expanded={!collapsed}
                              onClick={() =>
                                setCollapsedGroups((prev) => ({
                                  ...prev,
                                  [groupKey]: !prev[groupKey],
                                }))
                              }
                            >
                              {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                              {groupMode === "tag" && <Tag size={13} className="muted" />}
                              <span
                                className={groupMode === "name" ? "mono" : undefined}
                                style={{ fontWeight: 700, fontSize: "var(--text-base)" }}
                              >
                                {groupLabel}
                              </span>
                              <Badge tone="info">
                                {t("env.group.enabledCount", {
                                  enabled: enabledCount,
                                  total: groupItems.length,
                                })}
                              </Badge>
                              {alertCount > 0 && (
                                <Badge tone="danger" dot>
                                  {t("env.group.alertCount", { count: alertCount })}
                                </Badge>
                              )}
                              {canReorder && (
                                <span className="muted pl-text-xs">{t("env.group.dragHint")}</span>
                              )}
                            </button>

                            <div className="pl-row pl-gap-1-5">
                              {alertCount > 0 && (
                                <Button
                                  size="sm"
                                  onClick={() => void handleGroupResetStatus(groupItems)}
                                >
                                  <RotateCcw size={12} /> {t("env.group.resetAllStatus")}
                                </Button>
                              )}
                              {groupItems.length > 1 && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    void handleGroupBatchToggle(
                                      groupItems,
                                      enabledCount < groupItems.length,
                                    )
                                  }
                                >
                                  {enabledCount < groupItems.length
                                    ? t("env.group.enableAll")
                                    : t("env.group.disableAll")}
                                </Button>
                              )}
                              {groupMode === "name" ? (
                                <Button size="sm" onClick={() => openCreateModal(groupLabel)}>
                                  <Plus size={12} /> {t("env.group.addAccount")}
                                </Button>
                              ) : (
                                !group.isUntagged && (
                                  <Button size="sm" onClick={() => openCreateModal("", groupLabel)}>
                                    <Plus size={12} /> {t("env.page.newBtn")}
                                  </Button>
                                )
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>

                      {!collapsed &&
                        groupItems.map((item, idx) =>
                          renderEntryRow(item, {
                            idx,
                            showVarName: groupMode === "tag",
                            showAddSibling: groupMode === "tag",
                            canReorder,
                            groupName: groupLabel,
                            groupItems,
                            draggingIndex,
                          }),
                        )}
                    </tbody>
                  );
                })}
              </table>
            </div>

            <div className="pl-env-mobile">
              <div className="pl-env-mobile-select-bar">
                <label className="pl-env-mobile-select-all">
                  <input
                    type="checkbox"
                    className="pl-env-checkbox"
                    checked={allVisibleSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someVisibleSelected;
                    }}
                    aria-label={t("env.batch.selectAllAria")}
                    onChange={(e) => toggleSelectMany(visibleIds, e.target.checked)}
                  />
                  <span>{t("env.batch.selectAllAria")}</span>
                </label>
                <span className="muted pl-text-xs">{filteredItems.length}</span>
              </div>

              {groups.map((group) => {
                const { key: groupKey, label: groupLabel, items: groupItems } = group;
                const isSingleFlatRow = groupMode === "name" && groupItems.length === 1;

                if (isSingleFlatRow) {
                  const singleItem = groupItems[0];
                  if (!singleItem) return null;
                  return renderMobileCard(singleItem, {
                    idx: 0,
                    showVarName: true,
                    showAddSibling: false,
                  });
                }

                const collapsed = Boolean(collapsedGroups[groupKey]);
                const enabledCount = groupItems.filter((it) => it.enabled).length;
                const alertCount = groupItems.filter((it) => it.status !== "active").length;
                const groupIds = groupItems.map((it) => it.id);
                const groupAllSelected =
                  groupIds.length > 0 && groupIds.every((id) => selectedIds.has(id));
                const groupSomeSelected =
                  !groupAllSelected && groupIds.some((id) => selectedIds.has(id));

                return (
                  <div key={groupKey} className="pl-env-mobile-group">
                    <div className="pl-env-mobile-group-head">
                      <div className="pl-env-mobile-group-main">
                        <input
                          type="checkbox"
                          className="pl-env-checkbox"
                          checked={groupAllSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = groupSomeSelected;
                          }}
                          aria-label={t("env.batch.selectGroupAria", { name: groupLabel })}
                          onChange={(e) => toggleSelectMany(groupIds, e.target.checked)}
                        />
                        <button
                          type="button"
                          className="pl-env-group-toggle"
                          aria-expanded={!collapsed}
                          onClick={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [groupKey]: !prev[groupKey],
                            }))
                          }
                        >
                          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                          {groupMode === "tag" && <Tag size={13} className="muted" />}
                          <span
                            className={groupMode === "name" ? "mono" : undefined}
                            style={{ fontWeight: 700, fontSize: "var(--text-base)" }}
                          >
                            {groupLabel}
                          </span>
                          <Badge tone="info">
                            {t("env.group.enabledCount", {
                              enabled: enabledCount,
                              total: groupItems.length,
                            })}
                          </Badge>
                          {alertCount > 0 && (
                            <Badge tone="danger" dot>
                              {t("env.group.alertCount", { count: alertCount })}
                            </Badge>
                          )}
                        </button>
                      </div>
                      <div className="pl-env-mobile-group-actions">
                        {alertCount > 0 && (
                          <Button size="sm" onClick={() => void handleGroupResetStatus(groupItems)}>
                            <RotateCcw size={12} /> {t("env.group.resetAllStatus")}
                          </Button>
                        )}
                        {groupItems.length > 1 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void handleGroupBatchToggle(
                                groupItems,
                                enabledCount < groupItems.length,
                              )
                            }
                          >
                            {enabledCount < groupItems.length
                              ? t("env.group.enableAll")
                              : t("env.group.disableAll")}
                          </Button>
                        )}
                        {groupMode === "name" ? (
                          <Button size="sm" onClick={() => openCreateModal(groupLabel)}>
                            <Plus size={12} /> {t("env.group.addAccount")}
                          </Button>
                        ) : (
                          !group.isUntagged && (
                            <Button size="sm" onClick={() => openCreateModal("", groupLabel)}>
                              <Plus size={12} /> {t("env.page.newBtn")}
                            </Button>
                          )
                        )}
                      </div>
                    </div>
                    {!collapsed && (
                      <div className="pl-env-mobile-group-body">
                        {groupItems.map((item, idx) =>
                          renderMobileCard(item, {
                            idx,
                            showVarName: groupMode === "tag",
                            showAddSibling: groupMode === "tag",
                          }),
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      <Modal
        open={modalOpen}
        title={
          editingItem
            ? t("env.modal.titleEdit", { name: editingItem.name })
            : t("env.modal.titleCreate")
        }
        onClose={() => setModalOpen(false)}
        footer={
          <Button
            variant="primary"
            disabled={saving || loadingEditValue}
            onClick={() => void handleSave()}
          >
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Cmd/Ctrl+Enter submit shortcut wrapper for modal inputs */}
        <div
          className="pl-flex-col pl-gap-3"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !saving && !loadingEditValue) {
              e.preventDefault();
              void handleSave();
            }
          }}
        >
          <label className="pl-field">
            <span className="pl-label">{t("env.modal.fieldName")}</span>
            <input
              ref={nameInputRef}
              className="pl-input mono"
              list="pl-env-existing-names"
              placeholder={t("env.modal.placeholderName")}
              value={formName}
              onChange={(e) => {
                setFormName(e.target.value);
                if (formNameError) setFormNameError(null);
              }}
            />
            {(formNameError || (formName.trim() && !VALID_NAME_RE.test(formName.trim()))) && (
              <span role="alert" className="pl-text-xs pl-text-danger">
                {formNameError ?? t("env.toast.nameRequired")}
              </span>
            )}
            <datalist id="pl-env-existing-names">
              {existingNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </label>

          <div className="pl-field">
            <label className="pl-label" htmlFor={valueFieldId}>
              {t("env.modal.fieldValue")}
            </label>
            {loadingEditValue ? (
              <div className="pl-env-value-loading" aria-busy="true">
                <Skeleton rows={2} />
                <span className="muted pl-text-xs">{t("common.loading")}</span>
              </div>
            ) : (
              <>
                <textarea
                  ref={valueTextareaRef}
                  id={valueFieldId}
                  className="pl-input mono"
                  rows={3}
                  placeholder={t("env.modal.placeholderValue")}
                  value={formValue}
                  onChange={(e) => {
                    setFormValue(e.target.value);
                    if (confirmEmptyValue) setConfirmEmptyValue(false);
                  }}
                />
                {confirmEmptyValue && (
                  <span role="alert" className="pl-text-xs pl-text-warn">
                    {t("env.modal.emptyValueWarn")}
                  </span>
                )}
              </>
            )}
          </div>

          <label className="pl-field">
            <span className="pl-label">{t("env.modal.fieldRemark")}</span>
            <input
              className="pl-input"
              placeholder={t("env.modal.placeholderRemark")}
              value={formRemark}
              onChange={(e) => setFormRemark(e.target.value)}
            />
          </label>

          <label className="pl-field">
            <span className="pl-label">{t("env.modal.fieldTags")}</span>
            <input
              className="pl-input"
              placeholder={t("env.modal.placeholderTags")}
              value={formTags}
              onChange={(e) => setFormTags(e.target.value)}
            />
          </label>

          <div className="pl-between">
            <span className="pl-label">{t("env.modal.fieldEnabled")}</span>
            <ToggleSwitch
              checked={formEnabled}
              ariaLabel={t("env.modal.fieldEnabled")}
              onChange={setFormEnabled}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={batchTagModalOpen}
        title={t("env.batch.tagModalTitle", { count: selectedIds.size })}
        onClose={() => !batchBusy && setBatchTagModalOpen(false)}
        footer={
          <Button
            variant="primary"
            disabled={batchBusy}
            onClick={() => void handleBatchApplyTags()}
          >
            {batchBusy ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-3">
          <div className="pl-field">
            <span className="pl-label">{t("env.batch.tagModeLabel")}</span>
            <SegmentedControl<BatchTagMode>
              ariaLabel={t("env.batch.tagModeLabel")}
              value={batchTagMode}
              onChange={setBatchTagMode}
              options={[
                { value: "add", label: t("env.batch.tagModeAdd") },
                { value: "replace", label: t("env.batch.tagModeReplace") },
              ]}
            />
          </div>
          <label className="pl-field">
            <span className="pl-label">{t("env.modal.fieldTags")}</span>
            <input
              className="pl-input"
              placeholder={t("env.modal.placeholderTags")}
              value={batchTagInput}
              onChange={(e) => setBatchTagInput(e.target.value)}
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={bulkOpen}
        title={t("env.bulk.title")}
        onClose={() => !bulkSaving && setBulkOpen(false)}
        footer={
          <Button
            variant="primary"
            onClick={() => void handleBulkImport()}
            disabled={bulkSaving || bulkParsed.items.length === 0}
          >
            {bulkSaving
              ? t("common.saving")
              : t("env.bulk.confirmBtn", { count: bulkParsed.items.length })}
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-3-5">
          <p className="pl-help-text pl-m-0">{t("env.bulk.desc")}</p>

          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("env.bulk.defaultName")}</span>
              <input
                className="pl-input mono"
                list="env-bulk-name-options"
                placeholder={t("env.bulk.defaultNamePlaceholder")}
                value={bulkDefaultName}
                onChange={(e) => setBulkDefaultName(e.target.value)}
              />
              <datalist id="env-bulk-name-options">
                {existingNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("env.bulk.defaultTags")}</span>
              <input
                className="pl-input"
                placeholder={t("env.modal.placeholderTags")}
                value={bulkTags}
                onChange={(e) => setBulkTags(e.target.value)}
              />
            </label>
          </div>

          <label className="pl-field">
            <span className="pl-label">{t("env.bulk.pasteLabel")}</span>
            <textarea
              className="pl-textarea mono"
              rows={7}
              placeholder={t("env.bulk.pastePlaceholder")}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
            />
          </label>

          <div className="pl-between">
            <span className="pl-label">{t("env.bulk.skipDuplicate")}</span>
            <ToggleSwitch
              checked={bulkSkipDuplicate}
              ariaLabel={t("env.bulk.skipDuplicate")}
              onChange={setBulkSkipDuplicate}
            />
          </div>

          {(bulkParsed.items.length > 0 || bulkParsed.errors.length > 0) && (
            <div className="pl-flex-col pl-gap-2">
              <div className="pl-between">
                <span className="pl-label">
                  {bulkParsed.errors.length > 0
                    ? t("env.bulk.previewSummary", {
                        valid: bulkParsed.items.length,
                        invalid: bulkParsed.errors.length,
                      })
                    : t("env.bulk.previewSummaryValid", {
                        valid: bulkParsed.items.length,
                      })}
                </span>
              </div>
              {bulkParsed.items.length > 0 && (
                <div className="pl-table-wrap" style={{ maxHeight: 180, overflowY: "auto" }}>
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>{t("env.modal.fieldName")}</th>
                        <th>{t("env.col.value")}</th>
                        <th>{t("env.col.remark")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkParsed.items.slice(0, 50).map((it) => (
                        <tr key={`${it.lineNumber}-${it.name}`}>
                          <td className="mono">{it.name}</td>
                          <td className="mono">{maskSecretValue(it.value)}</td>
                          <td>{it.remark || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {bulkParsed.errors.length > 0 && (
                <div className="pl-help-text pl-text-danger">
                  {t("env.bulk.invalidLinesHint", {
                    lines: bulkParsed.errors
                      .slice(0, 5)
                      .map((e) => e.lineNumber)
                      .join(", "),
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      <CookieSyncDrawer
        open={cookieSyncOpen}
        onClose={() => {
          setCookieSyncOpen(false);
          void load();
        }}
        existingEnvNames={existingNames}
        existingEnvItems={items}
        onSynced={() => void load()}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("env.confirm.deleteTitle")}
        message={t("env.confirm.deleteMessage", {
          name: confirmDelete?.name ?? "",
          remark: confirmDelete?.remark || confirmDelete?.id || "",
        })}
        danger
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteEnvVar(confirmDelete.id)
            .then(() => {
              pushToast(t("env.toast.deleted"), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("env.toast.deleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />

      <ConfirmDialog
        open={confirmBatchDelete}
        title={t("env.batch.confirmDeleteTitle", { count: selectedIds.size })}
        message={t("env.batch.confirmDeleteMessage", { count: selectedIds.size })}
        danger
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          void handleBatchDelete();
        }}
        onClose={() => setConfirmBatchDelete(false)}
      />
    </>
  );
}
