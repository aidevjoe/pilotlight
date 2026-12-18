import { Clock, Database, Layers, Pencil, Plus, Trash2, User } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  Drawer,
  EmptyState,
  ErrorState,
  FilterChip,
  FormErrorBanner,
  Modal,
  SearchInput,
  SegmentedControl,
  Skeleton,
} from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type {
  ScriptKvEntryItem,
  ScriptKvInspectorPayload,
  ScriptKvScopeItem,
} from "../../lib/api/types.js";
import { formatBytes } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

function formatRemainingTtl(expiresAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAt - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ${diffSec % 60}s`;
  if (diffSec < 86400) {
    const h = Math.floor(diffSec / 3600);
    const m = Math.floor((diffSec % 3600) / 60);
    return `${h}h ${m}m`;
  }
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  return `${d}d ${h}h`;
}

function formatEntryValuePreview(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatEntryValueCopy(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export interface ScriptKvDrawerProps {
  script: ScriptListItem | null;
  open: boolean;
  onClose: () => void;
}

interface EditorState {
  mode: "add" | "edit";
  scopeId: string;
  key: string;
  valueMode: "json" | "text";
  rawValue: string;
  ttlSec: string;
}

type ConfirmAction =
  | { kind: "delete_key"; scopeId: string; key: string }
  | { kind: "clear_scope"; scopeId: string; scopeLabel: string; count: number };

export function ScriptKvDrawer({ script, open, onClose }: ScriptKvDrawerProps) {
  const { t, locale } = useI18n();
  const { pushToast } = useAppStore();

  const [data, setData] = useState<ScriptKvInspectorPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedScope, setSelectedScope] = useState<string>("all");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const loadKv = useCallback(
    async (scriptId: string) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await api.getScriptKv(scriptId);
        setData(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
        pushToast(t("scripts.kv.toastLoadFailed"), { tone: "danger", detail: msg });
      } finally {
        setLoading(false);
      }
    },
    [pushToast, t],
  );

  useEffect(() => {
    if (!open || !script) return;
    setQuery("");
    setSelectedScope("all");
    void loadKv(script.scriptId);
  }, [open, script, loadKv]);

  const getScopeLabel = useCallback(
    (scope: ScriptKvScopeItem) => {
      if (scope.scopeType === "shared") return t("scripts.kv.scopeShared");
      return scope.envRemark || scope.label || scope.scopeId;
    },
    [t],
  );

  const scopeOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string }> = [
      { id: "shared", label: t("scripts.kv.scopeShared") },
    ];
    const seen = new Set<string>(["shared"]);
    for (const acc of data?.availableAccounts ?? []) {
      if (seen.has(acc.envId)) continue;
      seen.add(acc.envId);
      const label = acc.remark ? `${acc.remark} (${acc.envName})` : `${acc.envName} · ${acc.envId}`;
      opts.push({ id: acc.envId, label });
    }
    for (const sc of data?.scopes ?? []) {
      if (seen.has(sc.scopeId)) continue;
      seen.add(sc.scopeId);
      opts.push({ id: sc.scopeId, label: getScopeLabel(sc) });
    }
    return opts;
  }, [data, getScopeLabel, t]);

  const filteredScopes = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.scopes
      .filter((sc) => selectedScope === "all" || sc.scopeId === selectedScope)
      .map((sc) => {
        if (!q) return sc;
        const scopeText = `${getScopeLabel(sc)} ${sc.envName ?? ""} ${sc.scopeId}`.toLowerCase();
        if (scopeText.includes(q)) return sc;
        const matchedEntries = sc.entries.filter((entry) => {
          const valPreview = formatEntryValuePreview(entry.value).toLowerCase();
          return entry.key.toLowerCase().includes(q) || valPreview.includes(q);
        });
        return { ...sc, entries: matchedEntries };
      })
      .filter((sc) => (q ? sc.entries.length > 0 : true));
  }, [data, query, selectedScope, getScopeLabel]);

  const openAddModal = (defaultScopeId = "shared") => {
    setEditorError(null);
    setEditor({
      mode: "add",
      scopeId: defaultScopeId,
      key: "",
      valueMode: "json",
      rawValue: "",
      ttlSec: "",
    });
  };

  const openEditModal = (scopeId: string, entry: ScriptKvEntryItem) => {
    const isString = typeof entry.value === "string";
    const nowMs = Date.now();
    const remainingSec =
      entry.expiresAt && entry.expiresAt > nowMs
        ? String(Math.max(1, Math.ceil((entry.expiresAt - nowMs) / 1000)))
        : "";
    setEditorError(null);
    setEditor({
      mode: "edit",
      scopeId,
      key: entry.key,
      valueMode: isString ? "text" : "json",
      rawValue: isString ? (entry.value as string) : formatEntryValueCopy(entry.value),
      ttlSec: remainingSec,
    });
  };

  const handleSaveEntry = async () => {
    if (!script || !editor || saving) return;
    const key = editor.key.trim();
    if (!key) {
      setEditorError(t("scripts.kv.errKeyRequired"));
      return;
    }

    let parsedValue: unknown;
    if (editor.valueMode === "text") {
      parsedValue = editor.rawValue;
    } else {
      try {
        parsedValue = JSON.parse(editor.rawValue);
      } catch (err) {
        setEditorError(
          t("scripts.kv.errInvalidJson", {
            detail: err instanceof Error ? err.message : String(err),
          }),
        );
        return;
      }
    }

    let ttlSec: number | null = null;
    const ttlTrimmed = editor.ttlSec.trim();
    if (ttlTrimmed !== "") {
      const n = Number(ttlTrimmed);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
        setEditorError(t("scripts.kv.errInvalidTtl"));
        return;
      }
      ttlSec = n;
    }

    setSaving(true);
    setEditorError(null);
    try {
      await api.setScriptKv(script.scriptId, {
        scope: editor.scopeId,
        key,
        value: parsedValue,
        ttlSec,
      });
      pushToast(t("scripts.kv.toastSaved", { key }), { tone: "success" });
      setEditor(null);
      await loadKv(script.scriptId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setEditorError(msg);
      pushToast(t("scripts.kv.toastSaveFailed"), { tone: "danger", detail: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!script || !confirmAction) return;
    const action = confirmAction;
    try {
      if (action.kind === "delete_key") {
        await api.deleteScriptKv(script.scriptId, {
          scope: action.scopeId,
          key: action.key,
        });
        pushToast(t("scripts.kv.toastDeleted", { key: action.key }), { tone: "success" });
      } else {
        const res = await api.deleteScriptKv(script.scriptId, {
          scope: action.scopeId,
        });
        pushToast(t("scripts.kv.toastClearedScope", { count: res.deleted }), {
          tone: "success",
        });
      }
      await loadKv(script.scriptId);
    } catch (err) {
      pushToast(t("scripts.kv.toastDeleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const nowMs = Date.now();
  const formatTimestamp = (ts: number) =>
    new Date(ts).toLocaleString(locale, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });

  return (
    <>
      <Drawer
        open={open && Boolean(script)}
        elevated
        wide
        title={t("scripts.kv.title", { name: script?.name ?? "" })}
        subtitle={t("scripts.kv.subtitle")}
        headerActions={
          script ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => openAddModal(selectedScope === "all" ? "shared" : selectedScope)}
            >
              <Plus size={12} /> {t("scripts.kv.addKeyBtn")}
            </Button>
          ) : undefined
        }
        onClose={onClose}
      >
        {loading && !data ? (
          <Skeleton rows={5} />
        ) : loadError && !data ? (
          <ErrorState
            title={t("scripts.kv.toastLoadFailed")}
            detail={loadError}
            onRetry={() => script && void loadKv(script.scriptId)}
          />
        ) : data ? (
          <div className="pl-drawer-stack">
            {/* 汇总指标 */}
            <div className="pl-grid pl-grid-kpi">
              <div className="pl-drawer-kv-cell">
                <div className="pl-drawer-kv-label">{t("scripts.kv.statKeys")}</div>
                <div className="pl-drawer-kv-val mono tabular">{data.totalEntries}</div>
              </div>
              <div className="pl-drawer-kv-cell">
                <div className="pl-drawer-kv-label">{t("scripts.kv.statScopes")}</div>
                <div className="pl-drawer-kv-val mono tabular">{data.scopes.length}</div>
              </div>
              <div className="pl-drawer-kv-cell">
                <div className="pl-drawer-kv-label">{t("scripts.kv.statSize")}</div>
                <div className="pl-drawer-kv-val mono tabular">{formatBytes(data.totalBytes)}</div>
              </div>
              <div className="pl-drawer-kv-cell">
                <div className="pl-drawer-kv-label">{t("scripts.kv.statExpired")}</div>
                <div
                  className="pl-drawer-kv-val mono tabular"
                  style={data.expiredCount > 0 ? { color: "var(--status-warn)" } : undefined}
                >
                  {data.expiredCount}
                </div>
              </div>
            </div>

            {/* 搜索与作用域筛选 */}
            {data.totalEntries > 0 && (
              <div className="pl-stack pl-stack-sm">
                <SearchInput
                  value={query}
                  onChange={setQuery}
                  placeholder={t("scripts.kv.searchPlaceholder")}
                />
                {data.scopes.length > 1 && (
                  <div className="pl-row pl-flex-wrap pl-gap-1-5">
                    <FilterChip
                      active={selectedScope === "all"}
                      onClick={() => setSelectedScope("all")}
                    >
                      {t("scripts.kv.filterAll")} ({data.totalEntries})
                    </FilterChip>
                    {data.scopes.map((sc) => (
                      <FilterChip
                        key={sc.scopeId}
                        active={selectedScope === sc.scopeId}
                        onClick={() => setSelectedScope(sc.scopeId)}
                      >
                        {getScopeLabel(sc)} ({sc.entryCount})
                      </FilterChip>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 分组列表 */}
            {data.totalEntries === 0 ? (
              <EmptyState
                icon={<Database size={24} />}
                title={t("scripts.kv.emptyTitle")}
                detail={t("scripts.kv.emptyDetail")}
              />
            ) : filteredScopes.length === 0 ? (
              <EmptyState icon={<Database size={22} />} title={t("scripts.kv.emptyFiltered")} />
            ) : (
              <div className="pl-stack pl-stack-md">
                {filteredScopes.map((scope) => {
                  const scopeLabel = getScopeLabel(scope);
                  return (
                    <section key={scope.scopeId} className="pl-drawer-section">
                      <div className="pl-drawer-section-head">
                        <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-min-w-0">
                          {scope.scopeType === "shared" ? (
                            <Layers
                              size={13}
                              style={{ color: "var(--accent-primary)" }}
                              aria-hidden="true"
                            />
                          ) : (
                            <User
                              size={13}
                              style={{ color: "var(--accent-primary)" }}
                              aria-hidden="true"
                            />
                          )}
                          <strong className="pl-truncate">{scopeLabel}</strong>
                          {scope.scopeType === "account" && (
                            <Badge tone="amber">{t("scripts.kv.scopeAccountBadge")}</Badge>
                          )}
                          {scope.orphaned && (
                            <Badge tone="warn">{t("scripts.kv.scopeOrphanedBadge")}</Badge>
                          )}
                          {scope.envName && (
                            <span className="muted mono pl-text-2xs">{scope.envName}</span>
                          )}
                        </div>
                        <div className="pl-row pl-gap-1-5 pl-shrink-0">
                          <span className="muted mono tabular pl-text-2xs">
                            {scope.entryCount} · {formatBytes(scope.totalBytes)}
                          </span>
                          {scope.entryCount > 0 && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                setConfirmAction({
                                  kind: "clear_scope",
                                  scopeId: scope.scopeId,
                                  scopeLabel,
                                  count: scope.entryCount,
                                })
                              }
                            >
                              <Trash2 size={12} /> {t("scripts.kv.clearScopeBtn")}
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="pl-stack pl-stack-sm">
                        {scope.entries.map((entry) => {
                          const preview = formatEntryValuePreview(entry.value);
                          return (
                            <div
                              key={entry.key}
                              className="pl-script-perm-row"
                              style={{
                                gap: 6,
                                opacity: entry.expired ? 0.72 : 1,
                              }}
                            >
                              <div className="pl-between pl-gap-2 pl-flex-wrap">
                                <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-min-w-0">
                                  <code className="mono pl-script-perm-id">{entry.key}</code>
                                  {entry.expired ? (
                                    <Badge tone="warn">{t("scripts.kv.expiredBadge")}</Badge>
                                  ) : entry.expiresAt ? (
                                    <Badge tone="info">
                                      <Clock size={10} aria-hidden="true" />{" "}
                                      {t("scripts.kv.ttlRemaining", {
                                        time: formatRemainingTtl(entry.expiresAt, nowMs),
                                      })}
                                    </Badge>
                                  ) : null}
                                </div>
                                <div className="pl-row pl-gap-1 pl-shrink-0">
                                  <CopyButton
                                    value={formatEntryValueCopy(entry.value)}
                                    size="sm"
                                    variant="ghost"
                                    iconSize={12}
                                  />
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    iconOnly
                                    aria-label={t("scripts.kv.editBtn")}
                                    title={t("scripts.kv.editBtn")}
                                    onClick={() => openEditModal(scope.scopeId, entry)}
                                  >
                                    <Pencil size={12} />
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    iconOnly
                                    aria-label={t("scripts.kv.deleteBtn")}
                                    title={t("scripts.kv.deleteBtn")}
                                    onClick={() =>
                                      setConfirmAction({
                                        kind: "delete_key",
                                        scopeId: scope.scopeId,
                                        key: entry.key,
                                      })
                                    }
                                  >
                                    <Trash2 size={12} />
                                  </Button>
                                </div>
                              </div>

                              <pre
                                className="mono pl-m-0"
                                style={{
                                  fontSize: "var(--text-xs)",
                                  lineHeight: 1.45,
                                  padding: "6px 8px",
                                  borderRadius: 6,
                                  background: "var(--bg-elevated)",
                                  border: "1px solid var(--border-subtle)",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-all",
                                  maxHeight: 110,
                                  overflow: "auto",
                                }}
                              >
                                {preview.length > 600 ? `${preview.slice(0, 600)}…` : preview}
                              </pre>

                              <div className="pl-between muted pl-text-2xs mono tabular">
                                <span>
                                  {t("scripts.kv.updatedAt", {
                                    time: formatTimestamp(entry.updatedAt),
                                  })}
                                </span>
                                <span>{formatBytes(entry.sizeBytes)}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </Drawer>

      {/* 新增 / 编辑键值弹窗 */}
      <Modal
        open={Boolean(editor)}
        title={
          editor?.mode === "edit" ? t("scripts.kv.modalEditTitle") : t("scripts.kv.modalAddTitle")
        }
        onClose={() => {
          if (!saving) {
            setEditor(null);
            setEditorError(null);
          }
        }}
        footer={
          <>
            <Button
              disabled={saving}
              onClick={() => {
                setEditor(null);
                setEditorError(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={saving}
              onClick={() => void handleSaveEntry()}
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        {editor && (
          <div className="pl-stack pl-stack-md">
            <FormErrorBanner message={editorError} />

            {scopeOptions.length > 1 && (
              <label className="pl-field">
                <span className="pl-label">{t("scripts.kv.fieldScope")}</span>
                <select
                  className="pl-select"
                  disabled={editor.mode === "edit"}
                  value={editor.scopeId}
                  onChange={(e) => setEditor({ ...editor, scopeId: e.target.value })}
                >
                  {scopeOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="pl-field">
              <span className="pl-label">{t("scripts.kv.fieldKey")}</span>
              <input
                type="text"
                className="pl-input mono"
                disabled={editor.mode === "edit"}
                placeholder={t("scripts.kv.fieldKeyPlaceholder")}
                value={editor.key}
                onChange={(e) => setEditor({ ...editor, key: e.target.value })}
              />
            </label>

            <div className="pl-field">
              <div className="pl-between pl-gap-2 pl-flex-wrap">
                <span className="pl-label">{t("scripts.kv.fieldValue")}</span>
                <div className="pl-row pl-gap-1-5">
                  {editor.valueMode === "json" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        try {
                          const parsed = JSON.parse(editor.rawValue);
                          setEditor({
                            ...editor,
                            rawValue: JSON.stringify(parsed, null, 2),
                          });
                          setEditorError(null);
                        } catch (err) {
                          setEditorError(
                            t("scripts.kv.errInvalidJson", {
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                        }
                      }}
                    >
                      {t("scripts.kv.formatJsonBtn")}
                    </Button>
                  )}
                  <SegmentedControl<"json" | "text">
                    compact
                    ariaLabel={t("scripts.kv.fieldValueMode")}
                    value={editor.valueMode}
                    onChange={(next) => setEditor({ ...editor, valueMode: next })}
                    options={[
                      { value: "json", label: t("scripts.kv.valueModeJson") },
                      { value: "text", label: t("scripts.kv.valueModeText") },
                    ]}
                  />
                </div>
              </div>
              <textarea
                rows={7}
                className="pl-textarea mono"
                placeholder={
                  editor.valueMode === "json"
                    ? t("scripts.kv.fieldValueJsonPlaceholder")
                    : t("scripts.kv.fieldValueTextPlaceholder")
                }
                value={editor.rawValue}
                onChange={(e) => setEditor({ ...editor, rawValue: e.target.value })}
              />
            </div>

            <label className="pl-field">
              <span className="pl-label">{t("scripts.kv.fieldTtl")}</span>
              <input
                type="number"
                min={1}
                step={1}
                className="pl-input mono"
                placeholder={t("scripts.kv.fieldTtlPlaceholder")}
                value={editor.ttlSec}
                onChange={(e) => setEditor({ ...editor, ttlSec: e.target.value })}
              />
              <span className="pl-help-text">{t("scripts.kv.fieldTtlHint")}</span>
            </label>
          </div>
        )}
      </Modal>

      {/* 删除 / 清空确认弹窗 */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        danger
        title={
          confirmAction?.kind === "delete_key"
            ? t("scripts.kv.confirmDeleteKeyTitle", { key: confirmAction.key })
            : confirmAction
              ? t("scripts.kv.confirmClearScopeTitle", {
                  scope: confirmAction.scopeLabel,
                })
              : ""
        }
        message={
          confirmAction?.kind === "delete_key"
            ? t("scripts.kv.confirmDeleteKeyMsg")
            : confirmAction
              ? t("scripts.kv.confirmClearScopeMsg", { count: confirmAction.count })
              : ""
        }
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => setConfirmAction(null)}
      />
    </>
  );
}
