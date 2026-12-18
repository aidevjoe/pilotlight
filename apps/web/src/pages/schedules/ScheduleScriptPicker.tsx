import type { DevicePlatform, TargetKind } from "@pilot/contracts";
import { Check, ChevronDown, ChevronRight, GripVertical, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, SearchInput } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import { isTargetOptionCompatible, type ScriptTargetOption } from "./helpers.js";

export interface ScheduleScriptPickerProps {
  steps: string[];
  targetKind: TargetKind;
  availableTargetOptions: ScriptTargetOption[];
  targetOptionMap: ReadonlyMap<string, ScriptTargetOption>;
  selectedDevicePlatforms: ReadonlySet<DevicePlatform>;
  onChangeSteps: (nextSteps: string[]) => void;
}

export function ScheduleScriptPicker({
  steps,
  targetKind,
  availableTargetOptions,
  targetOptionMap,
  selectedDevicePlatforms,
  onChangeSteps,
}: ScheduleScriptPickerProps) {
  const { t } = useI18n();
  const [scriptSearch, setScriptSearch] = useState("");
  const [scriptAppFilter, setScriptAppFilter] = useState("");
  const [groupCollapseOverrides, setGroupCollapseOverrides] = useState<Record<string, boolean>>({});
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ index: number; pos: "before" | "after" } | null>(
    null,
  );

  const compatibleTotal = useMemo(
    () =>
      availableTargetOptions.filter((opt) =>
        isTargetOptionCompatible(opt, targetKind, selectedDevicePlatforms),
      ).length,
    [availableTargetOptions, selectedDevicePlatforms, targetKind],
  );

  const appFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of availableTargetOptions) {
      if (!map.has(opt.appKey)) {
        map.set(opt.appKey, opt.appLabel);
      }
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [availableTargetOptions]);

  const groupedScriptOptions = useMemo(() => {
    const needle = scriptSearch.trim().toLowerCase();
    const groups = new Map<
      string,
      {
        groupKey: string;
        groupTitle: string;
        appLabel: string;
        items: ScriptTargetOption[];
        compatibleCount: number;
      }
    >();
    for (const opt of availableTargetOptions) {
      if (scriptAppFilter && opt.appKey !== scriptAppFilter) continue;
      if (needle) {
        const hay =
          `${opt.label} ${opt.shortLabel} ${opt.groupTitle} ${opt.appLabel}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      let g = groups.get(opt.groupKey);
      if (!g) {
        g = {
          groupKey: opt.groupKey,
          groupTitle: opt.groupTitle,
          appLabel: opt.appLabel,
          items: [],
          compatibleCount: 0,
        };
        groups.set(opt.groupKey, g);
      }
      g.items.push(opt);
      if (isTargetOptionCompatible(opt, targetKind, selectedDevicePlatforms)) {
        g.compatibleCount += 1;
      }
    }
    // 兼容当前目标的分组优先置顶，不兼容分组沉底并按组内兼容项在前排序
    const list = Array.from(groups.values());
    for (const g of list) {
      g.items.sort((a, b) => {
        const aOk = isTargetOptionCompatible(a, targetKind, selectedDevicePlatforms) ? 0 : 1;
        const bOk = isTargetOptionCompatible(b, targetKind, selectedDevicePlatforms) ? 0 : 1;
        return aOk - bOk;
      });
    }
    list.sort((a, b) => {
      const aHas = a.compatibleCount > 0 ? 0 : 1;
      const bHas = b.compatibleCount > 0 ? 0 : 1;
      return aHas - bHas;
    });
    return list;
  }, [availableTargetOptions, scriptAppFilter, scriptSearch, selectedDevicePlatforms, targetKind]);

  const toggleGroupCollapse = (groupKey: string, currentCollapsed: boolean) => {
    setGroupCollapseOverrides((prev) => ({
      ...prev,
      [groupKey]: !currentCollapsed,
    }));
  };

  const toggleStep = (stepId: string) => {
    const exists = steps.includes(stepId);
    if (!exists) {
      if (
        !isTargetOptionCompatible(targetOptionMap.get(stepId), targetKind, selectedDevicePlatforms)
      )
        return;
    }
    onChangeSteps(exists ? steps.filter((s) => s !== stepId) : [...steps, stepId]);
  };

  const toggleGroupSteps = (groupItems: ScriptTargetOption[]) => {
    const compatibleIds = groupItems
      .filter((i) => isTargetOptionCompatible(i, targetKind, selectedDevicePlatforms))
      .map((i) => i.id);
    const selectedInGroup = groupItems.filter((i) => steps.includes(i.id)).map((i) => i.id);
    const allCompatibleSelected =
      compatibleIds.length > 0 && compatibleIds.every((id) => steps.includes(id));
    if (allCompatibleSelected || (compatibleIds.length === 0 && selectedInGroup.length > 0)) {
      const idSet = new Set(groupItems.map((i) => i.id));
      onChangeSteps(steps.filter((s) => !idSet.has(s)));
    } else if (compatibleIds.length > 0) {
      const existing = new Set(steps);
      const toAdd = compatibleIds.filter((id) => !existing.has(id));
      onChangeSteps([...steps, ...toAdd]);
    }
  };

  const reorderStep = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= steps.length ||
      toIndex >= steps.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const next = [...steps];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);
    onChangeSteps(next);
  };

  return (
    <div className="pl-field">
      <span className="pl-label">{t("schedules.fieldSteps", { count: steps.length })}</span>
      {availableTargetOptions.length === 0 ? (
        <div className="muted pl-text-sm">{t("schedules.noInstalledScripts")}</div>
      ) : (
        <div className="pl-schedule-picker">
          {/* 左栏：可选脚本库 */}
          <div className="pl-schedule-picker-pane">
            <div className="pl-schedule-picker-head">
              <span className="pl-text-sm pl-font-semibold">
                {t("schedules.pickerLibraryTitle", {
                  count: compatibleTotal,
                })}
              </span>
            </div>
            <div className="pl-schedule-picker-toolbar">
              <SearchInput
                size="xs"
                className="pl-flex-1 pl-min-w-0"
                ariaLabel={t("schedules.pickerSearchPlaceholder")}
                placeholder={t("schedules.pickerSearchPlaceholder")}
                value={scriptSearch}
                onChange={setScriptSearch}
              />
              {appFilterOptions.length > 1 && (
                <select
                  className="pl-select"
                  style={{ width: "auto", maxWidth: 128 }}
                  aria-label={t("schedules.pickerAppFilterAria")}
                  value={scriptAppFilter}
                  onChange={(e) => setScriptAppFilter(e.target.value)}
                >
                  <option value="">{t("schedules.pickerAllApps")}</option>
                  {appFilterOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="pl-schedule-picker-body">
              {groupedScriptOptions.length === 0 ? (
                <div
                  className="muted"
                  style={{ fontSize: "var(--text-xs)", padding: "12px 6px", textAlign: "center" }}
                >
                  {t("schedules.pickerNoMatch")}
                </div>
              ) : (
                groupedScriptOptions.map((group) => {
                  const selectedCount = group.items.filter((i) => steps.includes(i.id)).length;
                  const compatibleItems = group.items.filter((i) =>
                    isTargetOptionCompatible(i, targetKind, selectedDevicePlatforms),
                  );
                  const defaultCollapsed =
                    compatibleItems.length === 0 && selectedCount === 0 && !scriptSearch.trim();
                  const collapsed = groupCollapseOverrides[group.groupKey] ?? defaultCollapsed;
                  const allCompatibleSelected =
                    compatibleItems.length > 0 &&
                    compatibleItems.every((i) => steps.includes(i.id));
                  const showClearGroup =
                    allCompatibleSelected || (compatibleItems.length === 0 && selectedCount > 0);
                  return (
                    <div
                      key={group.groupKey}
                      className="pl-schedule-group"
                      data-incompatible={compatibleItems.length === 0 ? "true" : undefined}
                    >
                      <div className="pl-schedule-group-head">
                        <button
                          type="button"
                          className="pl-schedule-group-toggle"
                          aria-expanded={!collapsed}
                          onClick={() => toggleGroupCollapse(group.groupKey, collapsed)}
                        >
                          {collapsed ? (
                            <ChevronRight size={13} style={{ flexShrink: 0 }} />
                          ) : (
                            <ChevronDown size={13} style={{ flexShrink: 0 }} />
                          )}
                          <span className="truncate">{group.groupTitle}</span>
                          <span
                            className="muted tabular"
                            style={{ fontSize: "var(--text-2xs)", fontWeight: 400 }}
                          >
                            ({selectedCount}/{group.items.length})
                          </span>
                        </button>
                        {(compatibleItems.length > 0 || selectedCount > 0) && (
                          <button
                            type="button"
                            className="pl-btn pl-btn-ghost pl-btn-sm"
                            style={{
                              height: 22,
                              minHeight: 22,
                              padding: "0 6px",
                              fontSize: "var(--text-2xs)",
                            }}
                            onClick={() => toggleGroupSteps(group.items)}
                          >
                            {showClearGroup
                              ? t("schedules.pickerClearGroup")
                              : t("schedules.pickerSelectAll")}
                          </button>
                        )}
                      </div>
                      {!collapsed && (
                        <div className="pl-schedule-group-items">
                          {group.items.map((opt) => {
                            const selected = steps.includes(opt.id);
                            const incompatible = !isTargetOptionCompatible(
                              opt,
                              targetKind,
                              selectedDevicePlatforms,
                            );
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                className="pl-schedule-item-row"
                                disabled={incompatible && !selected}
                                data-selected={selected || undefined}
                                data-incompatible={incompatible || undefined}
                                onClick={() => toggleStep(opt.id)}
                              >
                                <span className="pl-schedule-item-check" aria-hidden="true">
                                  {selected && <Check size={11} strokeWidth={3} />}
                                </span>
                                <span className="truncate pl-flex-1">{opt.shortLabel}</span>
                                {incompatible && opt.platforms && (
                                  <Badge tone="warn">
                                    {t("schedules.pickerIncompatibleHint", {
                                      platforms: opt.platforms
                                        .map((p) => formatPlatform(p))
                                        .join("/"),
                                    })}
                                  </Badge>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 右栏：已选执行队列（拖拽排序） */}
          <div className="pl-schedule-picker-pane">
            <div className="pl-schedule-picker-head">
              <span className="pl-text-sm pl-font-semibold">
                {t("schedules.pickerQueueTitle", { count: steps.length })}
              </span>
              <div className="pl-row pl-gap-1-5">
                {steps.length > 1 && (
                  <span className="muted pl-text-2xs">{t("schedules.pickerDragHint")}</span>
                )}
                {steps.length > 0 && (
                  <button
                    type="button"
                    className="pl-btn pl-btn-ghost pl-btn-sm"
                    style={{
                      height: 22,
                      minHeight: 22,
                      padding: "0 6px",
                      fontSize: "var(--text-2xs)",
                    }}
                    onClick={() => onChangeSteps([])}
                  >
                    {t("schedules.pickerClearAll")}
                  </button>
                )}
              </div>
            </div>
            <div className="pl-schedule-picker-body">
              {steps.length === 0 ? (
                <div
                  className="muted"
                  style={{ fontSize: "var(--text-xs)", padding: "24px 8px", textAlign: "center" }}
                >
                  {t("schedules.pickerQueueEmpty")}
                </div>
              ) : (
                steps.map((stepId, idx) => {
                  const opt = targetOptionMap.get(stepId);
                  const isDragging = dragIndex === idx;
                  const dropPos =
                    dropTarget && dropTarget.index === idx ? dropTarget.pos : undefined;
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: draggable schedule queue item container
                    <div
                      key={stepId}
                      draggable
                      className="pl-schedule-queue-item"
                      data-dragging={isDragging || undefined}
                      data-drop={dropPos}
                      onDragStart={(e) => {
                        setDragIndex(idx);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(idx));
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragIndex === null || dragIndex === idx) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const pos = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                        setDropTarget({ index: idx, pos });
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex === null || !dropTarget) return;
                        let targetIdx = dropTarget.index;
                        if (dropTarget.pos === "after") targetIdx += 1;
                        if (dragIndex < targetIdx) targetIdx -= 1;
                        reorderStep(dragIndex, targetIdx);
                        setDragIndex(null);
                        setDropTarget(null);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDropTarget(null);
                      }}
                    >
                      <GripVertical size={13} className="muted pl-drag-handle" />
                      <span className="pl-schedule-queue-idx tabular">{idx + 1}</span>
                      <div className="pl-min-w-0 pl-flex-1">
                        <div className="truncate pl-text-sm pl-font-medium">
                          {opt?.shortLabel ?? stepId}
                        </div>
                        {opt && opt.groupTitle !== opt.shortLabel && (
                          <div className="muted truncate pl-text-2xs">{opt.groupTitle}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="pl-sortable-chip-remove"
                        aria-label={t("ui.sortableRemove", {
                          label: opt?.shortLabel ?? stepId,
                        })}
                        onClick={() => toggleStep(stepId)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
