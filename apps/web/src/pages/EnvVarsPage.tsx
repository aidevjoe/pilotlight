import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { CookieSyncDrawer } from "../components/env/CookieSyncDrawer.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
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

const VALID_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

function maskSecretValue(value: string): string {
  if (!value) return "—";
  if (value.length <= 6) return "••••••";
  return `${value.slice(0, 2)}••••••••${value.slice(-2)}`;
}

export function EnvVarsPage() {
  const { t } = useI18n();
  const valueFieldId = useId();
  const { pushToast } = useAppStore();

  const [items, setItems] = useState<EnvVarItem[]>([]);
  const [cookieSyncSources, setCookieSyncSources] = useState<CookieSyncSourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [revealingIds, setRevealingIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [draggingEntry, setDraggingEntry] = useState<{ groupName: string; id: string } | null>(
    null,
  );
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Modal state (create / edit)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<EnvVarItem | null>(null);
  const [formName, setFormName] = useState("");
  const [formValue, setFormValue] = useState("");
  const [formRemark, setFormRemark] = useState("");
  const [formTags, setFormTags] = useState("");
  const [formEnabled, setFormEnabled] = useState(true);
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

  const load = useCallback(async () => {
    try {
      const [res, syncRes] = await Promise.all([
        api.listEnvVars(),
        api.listCookieSyncSources().catch(() => ({ items: [] as CookieSyncSourceItem[] })),
      ]);
      setItems(res.items);
      setCookieSyncSources(syncRes.items);
      setRevealedValues({});
    } catch (err) {
      pushToast(t("env.toast.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const existingNames = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) {
      names.add(item.name);
    }
    return Array.from(names).sort();
  }, [items]);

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
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.remark.toLowerCase().includes(q) ||
        item.statusMessage.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [items, searchQuery, statusFilter]);

  const groups = useMemo(() => {
    const map = new Map<string, EnvVarItem[]>();
    for (const item of filteredItems) {
      const list = map.get(item.name);
      if (list) {
        list.push(item);
      } else {
        map.set(item.name, [item]);
      }
    }
    return Array.from(map.entries());
  }, [filteredItems]);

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

  const openCreateModal = (presetName = "") => {
    setEditingItem(null);
    setFormName(presetName);
    setFormValue("");
    setFormRemark("");
    setFormTags("");
    setFormEnabled(true);
    setLoadingEditValue(false);
    setModalOpen(true);
  };

  const openEditModal = async (item: EnvVarItem) => {
    setEditingItem(item);
    setFormName(item.name);
    setFormRemark(item.remark);
    setFormTags(item.tags.join(", "));
    setFormEnabled(item.enabled);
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
      pushToast(t("env.toast.nameRequired"), { tone: "warn" });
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
      return;
    }
    setRevealingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const res = await api.revealEnvVar(item.id);
      setRevealedValues((prev) => ({ ...prev, [item.id]: res.value }));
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

  return (
    <>
      <PageHeader
        title={t("env.page.title")}
        subtitle={t("env.page.subtitle")}
        actions={
          <div className="pl-row" style={{ gap: 8 }}>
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
        <div className="pl-between" style={{ flexWrap: "wrap", gap: 10 }}>
          <input
            type="search"
            className="pl-input"
            style={{ maxWidth: 320, minWidth: 200 }}
            placeholder={t("env.page.searchPlaceholder")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <SegmentedControl<StatusFilter>
            ariaLabel={t("env.page.statusFilterAria")}
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: t("env.page.filterAll", { count: items.length }) },
              { value: "active", label: t("env.page.filterActive") },
              { value: "expired", label: t("env.page.filterExpired") },
              { value: "invalid", label: t("env.page.filterInvalid") },
            ]}
          />
        </div>
      </Card>

      <div className="pl-env-shell">
        {loading ? (
          <div style={{ padding: 16 }}>
            <Skeleton rows={4} />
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
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="pl-table-wrap">
            <table className="pl-table pl-env-table">
              <thead>
                <tr>
                  <th style={{ width: "28%" }}>{t("env.col.remark")}</th>
                  <th style={{ width: "16%" }}>{t("env.col.status")}</th>
                  <th>{t("env.col.value")}</th>
                  <th className="pl-env-actions-cell">{t("env.col.actions")}</th>
                </tr>
              </thead>
              {groups.map(([groupName, groupItems]) => {
                const collapsed = Boolean(collapsedGroups[groupName]);
                const enabledCount = groupItems.filter((it) => it.enabled).length;
                const alertCount = groupItems.filter((it) => it.status !== "active").length;
                const canReorder =
                  groupItems.length > 1 && !searchQuery.trim() && statusFilter === "all";
                const draggingIndex =
                  draggingEntry && draggingEntry.groupName === groupName
                    ? groupItems.findIndex((it) => it.id === draggingEntry.id)
                    : -1;

                return (
                  <tbody key={groupName}>
                    <tr className="pl-env-group-row">
                      <td colSpan={4}>
                        <div className="pl-between" style={{ gap: 10, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="pl-env-group-toggle"
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [groupName]: !collapsed,
                              }))
                            }
                          >
                            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            <span className="mono" style={{ fontWeight: 700, fontSize: 13.5 }}>
                              {groupName}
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
                              <span className="muted" style={{ fontSize: 11.5 }}>
                                {t("env.group.dragHint")}
                              </span>
                            )}
                          </button>

                          <div className="pl-row" style={{ gap: 6 }}>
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
                            <Button size="sm" onClick={() => openCreateModal(groupName)}>
                              <Plus size={12} /> {t("env.group.addAccount")}
                            </Button>
                          </div>
                        </div>
                      </td>
                    </tr>

                    {!collapsed &&
                      groupItems.map((item, idx) => {
                        const revealedValue = revealedValues[item.id];
                        const revealed = revealedValue !== undefined;
                        const hasAlert = item.status !== "active";
                        const isDragging =
                          draggingEntry?.groupName === groupName && draggingEntry.id === item.id;
                        const isDropBefore =
                          dragOverId === item.id && draggingIndex >= 0 && draggingIndex > idx;
                        const isDropAfter =
                          dragOverId === item.id && draggingIndex >= 0 && draggingIndex < idx;

                        return (
                          <tr
                            key={item.id}
                            className="pl-env-tr"
                            draggable={canReorder}
                            data-reorderable={canReorder || undefined}
                            data-alert={hasAlert || undefined}
                            data-disabled={!item.enabled || undefined}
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
                              if (
                                !canReorder ||
                                !draggingEntry ||
                                draggingEntry.groupName !== groupName
                              ) {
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
                            <td>
                              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                                {canReorder && (
                                  <GripVertical size={13} className="muted pl-drag-handle" />
                                )}
                                <strong style={{ fontSize: 13.5, fontWeight: 600 }}>
                                  {item.remark || t("env.row.defaultRemark", { index: idx + 1 })}
                                </strong>
                                {(() => {
                                  const syncNames = managedByCookieSync.get(
                                    `${item.name}\0${item.remark}`,
                                  );
                                  if (!syncNames || syncNames.length === 0) return null;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => setCookieSyncOpen(true)}
                                      title={t("env.cookieSync.managedTitle", {
                                        sources: syncNames.join(", "),
                                      })}
                                      style={{
                                        background: "transparent",
                                        border: 0,
                                        padding: 0,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Badge tone="info">
                                        <CloudDownload size={10} />{" "}
                                        {t("env.cookieSync.managedBadge")}
                                      </Badge>
                                    </button>
                                  );
                                })()}
                                {(() => {
                                  const counts = new Map<string, number>();
                                  return item.tags.map((tag) => {
                                    const n = (counts.get(tag) ?? 0) + 1;
                                    counts.set(tag, n);
                                    return (
                                      <Badge key={n === 1 ? tag : `${tag}#${n}`} tone="neutral">
                                        {tag}
                                      </Badge>
                                    );
                                  });
                                })()}
                              </div>
                            </td>
                            <td>
                              <Badge tone={statusTone(item.status)} dot={hasAlert}>
                                {statusLabel(item.status)}
                              </Badge>
                              {item.statusMessage && (
                                <div
                                  className="pl-row"
                                  style={{
                                    fontSize: 11.5,
                                    color: "var(--danger, #ef4444)",
                                    gap: 4,
                                    marginTop: 4,
                                  }}
                                >
                                  <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                                  <span>{item.statusMessage}</span>
                                </div>
                              )}
                            </td>
                            <td>
                              <div className="pl-env-secret-inline">
                                <span className="pl-env-secret-text mono">
                                  {revealed
                                    ? revealedValue
                                    : item.masked
                                      ? item.value || "—"
                                      : maskSecretValue(item.value)}
                                </span>
                                <button
                                  type="button"
                                  className="pl-env-icon-btn"
                                  disabled={Boolean(revealingIds[item.id])}
                                  title={revealed ? t("env.row.hideAria") : t("env.row.revealAria")}
                                  aria-label={
                                    revealed ? t("env.row.hideAria") : t("env.row.revealAria")
                                  }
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
                                {hasAlert && (
                                  <Button
                                    size="sm"
                                    onClick={() => void handleResetStatus(item)}
                                    title={t("env.row.resetStatus")}
                                  >
                                    <RotateCcw size={12} /> {t("env.row.resetStatus")}
                                  </Button>
                                )}
                                <ToggleSwitch
                                  checked={item.enabled}
                                  ariaLabel={
                                    item.enabled ? t("common.disable") : t("common.enable")
                                  }
                                  onChange={(next) => void handleToggleEnabled(item, next)}
                                />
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
                      })}
                  </tbody>
                );
              })}
            </table>
          </div>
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
          <>
            <Button onClick={() => setModalOpen(false)}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={saving || loadingEditValue}
              onClick={() => void handleSave()}
            >
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Cmd/Ctrl+Enter submit shortcut wrapper for modal inputs */}
        <div
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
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
              className="pl-input mono"
              list="pl-env-existing-names"
              placeholder={t("env.modal.placeholderName")}
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
            />
            {formName.trim() && !VALID_NAME_RE.test(formName.trim()) && (
              <span style={{ fontSize: 11.5, color: "var(--status-danger)" }}>
                {t("env.toast.nameRequired")}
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
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {t("common.loading")}
                </span>
              </div>
            ) : (
              <textarea
                id={valueFieldId}
                className="pl-input mono"
                rows={3}
                placeholder={t("env.modal.placeholderValue")}
                value={formValue}
                onChange={(e) => setFormValue(e.target.value)}
              />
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
        open={bulkOpen}
        title={t("env.bulk.title")}
        onClose={() => !bulkSaving && setBulkOpen(false)}
        footer={
          <div className="pl-row" style={{ gap: 8 }}>
            <Button onClick={() => setBulkOpen(false)} disabled={bulkSaving}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleBulkImport()}
              disabled={bulkSaving || bulkParsed.items.length === 0}
            >
              {bulkSaving
                ? t("common.saving")
                : t("env.bulk.confirmBtn", { count: bulkParsed.items.length })}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <p className="pl-help-text" style={{ margin: 0 }}>
            {t("env.bulk.desc")}
          </p>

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
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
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
                <div className="pl-help-text" style={{ color: "var(--danger)" }}>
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
    </>
  );
}
