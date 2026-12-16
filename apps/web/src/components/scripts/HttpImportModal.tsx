import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileUp,
  GripVertical,
  KeyRound,
  Play,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type HttpImportGeneratedDraft,
  type HttpImportImpersonateProfile,
  type HttpImportParseResult,
  type HttpImportScriptLanguage,
  type HttpImportTestResult,
} from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, FilterChip, Modal } from "../ui/index.js";

export interface HttpImportModalProps {
  open: boolean;
  onClose: () => void;
  onGenerated: (draft: HttpImportGeneratedDraft) => void;
}

type ImpersonateSelectValue = HttpImportImpersonateProfile | "off";

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

const METHOD_TONE: Record<string, "info" | "success" | "warn" | "danger" | "neutral"> = {
  GET: "info",
  POST: "success",
  PUT: "warn",
  PATCH: "warn",
  DELETE: "danger",
};

function formatImportFormatLabel(format: "har" | "curl"): string {
  return format === "curl" ? "cURL" : "HAR";
}

function splitAssertionKeywords(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,，]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 10) break;
  }
  return out;
}

export function HttpImportModal({ open, onClose, onGenerated }: HttpImportModalProps) {
  const { t } = useI18n();

  const [rawText, setRawText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [parsed, setParsed] = useState<HttpImportParseResult | null>(null);
  const [orderedIndices, setOrderedIndices] = useState<number[]>([]);
  const [selectedSet, setSelectedSet] = useState<Set<number>>(() => new Set());
  const [dragReqIndex, setDragReqIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    reqIndex: number;
    pos: "before" | "after";
  } | null>(null);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [showNoise, setShowNoise] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [hostFilter, setHostFilter] = useState<string | null>(null);
  const [testingIndex, setTestingIndex] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<Record<number, HttpImportTestResult>>({});
  const testSessionSeqRef = useRef(0);
  const [existingEnvCounts, setExistingEnvCounts] = useState<Map<string, number>>(() => new Map());

  const [scriptId, setScriptId] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [language, setLanguage] = useState<HttpImportScriptLanguage>("ts");
  const [envName, setEnvName] = useState("");
  const [useAccountEnv, setUseAccountEnv] = useState(true);
  const [impersonate, setImpersonate] = useState<ImpersonateSelectValue>("off");
  const [saveExtractedEnv, setSaveExtractedEnv] = useState(false);
  const [authExpiredKeywordsInput, setAuthExpiredKeywordsInput] = useState("");
  const [successKeywordsInput, setSuccessKeywordsInput] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .listEnvVars()
      .then((res) => {
        if (cancelled) return;
        const counts = new Map<string, number>();
        for (const item of res.items) {
          counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
        }
        setExistingEnvCounts(counts);
      })
      .catch(() => {
        // ignore env list fetch failures; input remains usable without suggestions
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const resetAll = () => {
    testSessionSeqRef.current += 1;
    setRawText("");
    setFileName(null);
    setParsing(false);
    setGenerating(false);
    setError(null);
    setParsed(null);
    setOrderedIndices([]);
    setSelectedSet(new Set());
    setDragReqIndex(null);
    setDropTarget(null);
    setExpandedIndex(null);
    setShowNoise(false);
    setFilterText("");
    setHostFilter(null);
    setTestingIndex(null);
    setTestResults({});
    setScriptId("");
    setScriptName("");
    setLanguage("ts");
    setEnvName("");
    setUseAccountEnv(true);
    setImpersonate("off");
    setSaveExtractedEnv(false);
    setAuthExpiredKeywordsInput("");
    setSuccessKeywordsInput("");
  };

  const handleClose = () => {
    if (parsing || generating) return;
    resetAll();
    onClose();
  };

  const handleFileRead = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setError(t("scripts.httpImport.errFileTooLarge"));
      return;
    }
    try {
      const content = await file.text();
      setRawText(content);
      setFileName(file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleParse = async () => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      setError(t("scripts.httpImport.errEmptyInput"));
      return;
    }
    testSessionSeqRef.current += 1;
    setError(null);
    setParsing(true);
    try {
      const res = await api.parseHttpImport({ raw: trimmed, format: "auto" });
      setParsed(res);
      const allIndices = res.requests.map((r) => r.index);
      const nonNoiseIndices = res.requests
        .filter((r) => !r.isNoise)
        .slice(0, 30)
        .map((r) => r.index);
      setOrderedIndices(allIndices);
      setSelectedSet(
        new Set(
          nonNoiseIndices.length > 0
            ? nonNoiseIndices
            : res.requests.slice(0, 30).map((r) => r.index),
        ),
      );
      setDragReqIndex(null);
      setDropTarget(null);
      setExpandedIndex(null);
      setShowNoise(nonNoiseIndices.length === 0);
      setFilterText("");
      setHostFilter(null);
      setTestingIndex(null);
      setTestResults({});
      setScriptId(res.suggestedScriptId);
      setScriptName(res.suggestedName);
      setLanguage("ts");
      setEnvName(res.suggestedEnvName ?? "");
      setUseAccountEnv(true);
      setImpersonate(res.suggestedImpersonate ?? "off");
      setSaveExtractedEnv(false);
      setAuthExpiredKeywordsInput("");
      setSuccessKeywordsInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const selectedOrder = useMemo(
    () => orderedIndices.filter((idx) => selectedSet.has(idx)),
    [orderedIndices, selectedSet],
  );

  const hasSelectedCredential = useMemo(() => {
    if (!parsed) return false;
    return parsed.requests.some((r) => selectedSet.has(r.index) && r.hasCredential);
  }, [parsed, selectedSet]);

  const selectedCredentialPreview = useMemo(() => {
    if (!parsed || !hasSelectedCredential) return undefined;
    const selectedCredOrigins = new Set(
      parsed.requests
        .filter((r) => selectedSet.has(r.index) && r.hasCredential)
        .map((r) => r.origin),
    );
    return parsed.credentials.find((c) => selectedCredOrigins.has(c.origin));
  }, [parsed, selectedSet, hasSelectedCredential]);

  const hostSummary = useMemo(() => {
    if (!parsed) return [];
    const counts = new Map<string, number>();
    for (const r of parsed.requests) {
      if (!showNoise && r.isNoise && !selectedSet.has(r.index)) continue;
      const host = r.hostname || r.origin;
      counts.set(host, (counts.get(host) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([host, count]) => ({ host, count }));
  }, [parsed, showNoise, selectedSet]);

  useEffect(() => {
    if (hostFilter && !hostSummary.some((h) => h.host === hostFilter)) {
      setHostFilter(null);
    }
  }, [hostFilter, hostSummary]);

  const duplicateSelectedCount = useMemo(() => {
    if (!parsed) return 0;
    const byIndex = new Map(parsed.requests.map((r) => [r.index, r]));
    const seen = new Set<string>();
    let dupes = 0;
    for (const idx of selectedOrder) {
      const r = byIndex.get(idx);
      if (!r) continue;
      const key = `${r.method} ${r.origin}${r.pathname}`;
      if (seen.has(key)) {
        dupes += 1;
      } else {
        seen.add(key);
      }
    }
    return dupes;
  }, [parsed, selectedOrder]);

  const existingEnvNames = useMemo(
    () => Array.from(existingEnvCounts.keys()).sort((a, b) => a.localeCompare(b)),
    [existingEnvCounts],
  );

  const visibleRequests = useMemo(() => {
    if (!parsed) return [];
    const byIndex = new Map(parsed.requests.map((r) => [r.index, r]));
    const q = filterText.trim().toLowerCase();
    const out = [];
    for (const idx of orderedIndices) {
      const r = byIndex.get(idx);
      if (!r) continue;
      if (!showNoise && r.isNoise && !selectedSet.has(r.index)) continue;
      if (hostFilter && (r.hostname || r.origin) !== hostFilter) continue;
      if (q && !r.url.toLowerCase().includes(q) && !r.method.toLowerCase().includes(q)) continue;
      out.push(r);
    }
    return out;
  }, [parsed, orderedIndices, showNoise, hostFilter, filterText, selectedSet]);

  const toggleIndex = (idx: number) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        next.delete(idx);
        return next;
      }
      if (next.size >= 30) return prev;
      next.add(idx);
      return next;
    });
  };

  const handleDedupeSelected = () => {
    if (!parsed) return;
    const byIndex = new Map(parsed.requests.map((r) => [r.index, r]));
    const seen = new Set<string>();
    const kept = new Set<number>();
    for (const idx of selectedOrder) {
      const r = byIndex.get(idx);
      if (!r) continue;
      const key = `${r.method} ${r.origin}${r.pathname}`;
      if (seen.has(key)) continue;
      seen.add(key);
      kept.add(idx);
    }
    setSelectedSet(kept);
  };

  const handleTestRequest = async (reqIndex: number) => {
    if (!parsed || testingIndex !== null) return;
    const seq = testSessionSeqRef.current;
    setExpandedIndex(reqIndex);
    setTestingIndex(reqIndex);
    try {
      const result = await api.testHttpImport({
        importId: parsed.importId,
        requestIndex: reqIndex,
        impersonate: impersonate === "off" ? false : impersonate,
      });
      if (testSessionSeqRef.current !== seq) return;
      setTestResults((prev) => ({ ...prev, [reqIndex]: result }));
    } catch (err) {
      if (testSessionSeqRef.current !== seq) return;
      setTestResults((prev) => ({
        ...prev,
        [reqIndex]: {
          status: 0,
          ok: false,
          durationMs: 0,
          suggestedKeywords: [],
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      if (testSessionSeqRef.current === seq) {
        setTestingIndex(null);
      }
    }
  };

  const appendKeyword = (target: "expired" | "success", keyword: string) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    const setter = target === "expired" ? setAuthExpiredKeywordsInput : setSuccessKeywordsInput;
    setter((prev) => {
      const existing = splitAssertionKeywords(prev);
      if (existing.includes(trimmed)) return prev;
      return [...existing, trimmed].join(", ");
    });
  };

  const reorderRequest = (fromReqIndex: number, toReqIndex: number, pos: "before" | "after") => {
    if (fromReqIndex === toReqIndex) return;
    setOrderedIndices((prev) => {
      const fromPos = prev.indexOf(fromReqIndex);
      const toPos = prev.indexOf(toReqIndex);
      if (fromPos < 0 || toPos < 0) return prev;
      let targetPos = pos === "after" ? toPos + 1 : toPos;
      if (fromPos < targetPos) targetPos -= 1;
      if (fromPos === targetPos) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromPos, 1);
      if (moved === undefined) return prev;
      copy.splice(targetPos, 0, moved);
      return copy;
    });
  };

  const handleGenerate = async () => {
    if (!parsed) return;
    if (selectedOrder.length === 0) {
      setError(t("scripts.httpImport.errNoSelection"));
      return;
    }
    setError(null);
    setGenerating(true);
    try {
      const authExpiredKeywords = splitAssertionKeywords(authExpiredKeywordsInput);
      const successKeywords = splitAssertionKeywords(successKeywordsInput);
      const draft = await api.generateHttpImport({
        importId: parsed.importId,
        selectedIndices: selectedOrder,
        scriptId: scriptId.trim() || undefined,
        name: scriptName.trim() || undefined,
        language,
        envName: envName.trim() || undefined,
        useAccountEnv,
        impersonate: impersonate === "off" ? false : impersonate,
        saveExtractedEnv: Boolean(hasSelectedCredential && saveExtractedEnv),
        ...(authExpiredKeywords.length > 0 ? { authExpiredKeywords } : {}),
        ...(successKeywords.length > 0 ? { successKeywords } : {}),
      });
      resetAll();
      onGenerated(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Modal
      open={open}
      size="lg"
      title={t("scripts.httpImport.title")}
      subtitle={t("scripts.httpImport.subtitle")}
      onClose={handleClose}
      footer={
        parsed ? (
          <>
            <Button
              variant="ghost"
              style={{ marginRight: "auto" }}
              disabled={generating}
              onClick={() => {
                testSessionSeqRef.current += 1;
                setParsed(null);
                setExpandedIndex(null);
                setHostFilter(null);
                setTestingIndex(null);
                setTestResults({});
                setError(null);
              }}
            >
              {t("scripts.httpImport.backBtn")}
            </Button>
            <Button disabled={generating} onClick={handleClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={generating || selectedOrder.length === 0}
              onClick={() => void handleGenerate()}
            >
              <Sparkles size={14} />{" "}
              {generating
                ? t("scripts.httpImport.generating")
                : t("scripts.httpImport.generateBtn")}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={parsing} onClick={handleClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={parsing || !rawText.trim()}
              onClick={() => void handleParse()}
            >
              <Sparkles size={14} />{" "}
              {parsing ? t("scripts.httpImport.parsing") : t("scripts.httpImport.parseBtn")}
            </Button>
          </>
        )
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && (
          <div
            role="alert"
            style={{
              padding: "10px 12px",
              borderRadius: 8,
              background: "var(--danger-soft, rgba(239, 68, 68, 0.12))",
              color: "var(--danger, #ef4444)",
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {!parsed ? (
          <>
            <div className="pl-between" style={{ gap: 10, flexWrap: "wrap" }}>
              <span className="muted" style={{ fontSize: 12.5 }}>
                {t("scripts.httpImport.step1Hint")}
              </span>
              <label className="pl-btn" style={{ cursor: "pointer" }}>
                <FileUp size={14} /> {t("scripts.httpImport.uploadHarBtn")}
                <input
                  type="file"
                  accept=".har,.json,.txt"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    void handleFileRead(e.target.files?.[0]);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
            </div>

            {fileName && (
              <div className="pl-row" style={{ gap: 8 }}>
                <Badge tone="info">{fileName}</Badge>
                <span className="muted" style={{ fontSize: 12 }}>
                  {(rawText.length / 1024).toFixed(1)} KB
                </span>
              </div>
            )}

            <textarea
              className="pl-input"
              rows={12}
              style={{
                fontFamily: "var(--font-mono, monospace)",
                fontSize: 12.5,
                resize: "vertical",
              }}
              placeholder={t("scripts.httpImport.textareaPlaceholder")}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                if (fileName) setFileName(null);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void handleFileRead(file);
              }}
            />
          </>
        ) : (
          <>
            <div className="pl-between" style={{ gap: 10, flexWrap: "wrap" }}>
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <Badge tone="info">{formatImportFormatLabel(parsed.format)}</Badge>
                <span style={{ fontSize: 13 }}>
                  {t("scripts.httpImport.parsedSummary", {
                    format: formatImportFormatLabel(parsed.format),
                    total: parsed.totalCount,
                    noise: parsed.noiseCount,
                  })}
                </span>
              </div>
              <div className="pl-row" style={{ gap: 8 }}>
                {visibleRequests.length > 1 && (
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {t("scripts.httpImport.dragHint")}
                  </span>
                )}
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {t("scripts.httpImport.selectedCount", { count: selectedOrder.length })}
                </span>
              </div>
            </div>

            <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
              <input
                type="search"
                className="pl-input"
                style={{ flex: 1, minWidth: 200 }}
                placeholder={t("scripts.httpImport.filterPlaceholder")}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
              <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                {parsed.noiseCount > 0 && (
                  <label className="pl-row" style={{ gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={showNoise}
                      onChange={(e) => setShowNoise(e.target.checked)}
                    />
                    <span>{t("scripts.httpImport.showNoise", { count: parsed.noiseCount })}</span>
                  </label>
                )}
                {duplicateSelectedCount > 0 && (
                  <Button
                    size="sm"
                    title={t("scripts.httpImport.dedupeTitle")}
                    onClick={handleDedupeSelected}
                  >
                    {t("scripts.httpImport.dedupeBtn", { count: duplicateSelectedCount })}
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={() =>
                    setSelectedSet(
                      new Set(
                        visibleRequests
                          .filter((r) => !r.isNoise)
                          .slice(0, 30)
                          .map((r) => r.index),
                      ),
                    )
                  }
                >
                  {t("scripts.httpImport.selectAllNonNoise")}
                </Button>
                <Button size="sm" onClick={() => setSelectedSet(new Set())}>
                  {t("scripts.httpImport.clearSelection")}
                </Button>
              </div>
            </div>

            {hostSummary.length > 1 && (
              <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                <FilterChip active={hostFilter === null} onClick={() => setHostFilter(null)}>
                  {t("scripts.httpImport.allHosts")} ({hostSummary.reduce((s, h) => s + h.count, 0)}
                  )
                </FilterChip>
                {hostSummary.map((h) => (
                  <FilterChip
                    key={h.host}
                    active={hostFilter === h.host}
                    onClick={() => setHostFilter(hostFilter === h.host ? null : h.host)}
                  >
                    {h.host} ({h.count})
                  </FilterChip>
                ))}
              </div>
            )}

            <div
              style={{
                maxHeight: 280,
                overflowY: "auto",
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: 6,
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              {visibleRequests.map((r) => {
                const orderPos = selectedOrder.indexOf(r.index);
                const checked = orderPos >= 0;
                const expanded = expandedIndex === r.index;
                const canReorder = visibleRequests.length > 1;
                const isDragging = dragReqIndex === r.index;
                const dropPos =
                  dropTarget && dropTarget.reqIndex === r.index ? dropTarget.pos : undefined;
                const queryParams = r.queryParams ?? [];
                const headers = r.headers ?? [];
                const dynamicParams = r.dynamicParams ?? [];
                const testResult = testResults[r.index];
                const isTesting = testingIndex === r.index;
                const hasDetails =
                  queryParams.length > 0 || headers.length > 0 || Boolean(r.bodyPreview);
                return (
                  // biome-ignore lint/a11y/noStaticElementInteractions: draggable HTTP import request row container
                  <div
                    key={r.index}
                    className="pl-http-import-row"
                    data-selected={checked || undefined}
                    data-reorderable={canReorder || undefined}
                    data-dragging={isDragging || undefined}
                    data-drop={dropPos}
                    onDragOver={(e) => {
                      if (!canReorder || dragReqIndex === null || dragReqIndex === r.index) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pos = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                      if (dropTarget?.reqIndex !== r.index || dropTarget.pos !== pos) {
                        setDropTarget({ reqIndex: r.index, pos });
                      }
                    }}
                    onDragLeave={(e) => {
                      if (
                        dropTarget?.reqIndex === r.index &&
                        !e.currentTarget.contains(e.relatedTarget as Node | null)
                      ) {
                        setDropTarget(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!canReorder || dragReqIndex === null || !dropTarget) return;
                      e.preventDefault();
                      reorderRequest(dragReqIndex, dropTarget.reqIndex, dropTarget.pos);
                      setDragReqIndex(null);
                      setDropTarget(null);
                    }}
                  >
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: draggable request header handle */}
                    <div
                      className="pl-between pl-http-import-row-head"
                      draggable={canReorder}
                      title={canReorder ? t("scripts.httpImport.dragHint") : undefined}
                      style={{
                        gap: 8,
                        padding: "6px 8px",
                      }}
                      onDragStart={(e) => {
                        if (!canReorder) return;
                        setDragReqIndex(r.index);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(r.index));
                      }}
                      onDragEnd={() => {
                        setDragReqIndex(null);
                        setDropTarget(null);
                      }}
                    >
                      <div className="pl-row" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                        {canReorder && <GripVertical size={13} className="muted pl-drag-handle" />}
                        <Button
                          size="sm"
                          variant="ghost"
                          title={
                            expanded
                              ? t("scripts.httpImport.collapseDetail")
                              : t("scripts.httpImport.expandDetail")
                          }
                          aria-label={
                            expanded
                              ? t("scripts.httpImport.collapseDetail")
                              : t("scripts.httpImport.expandDetail")
                          }
                          aria-expanded={expanded}
                          style={{ padding: "2px 4px", flexShrink: 0 }}
                          onClick={() => setExpandedIndex(expanded ? null : r.index)}
                        >
                          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </Button>
                        <label
                          className="pl-row"
                          style={{ gap: 8, flex: 1, minWidth: 0, cursor: "pointer" }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleIndex(r.index)}
                          />
                          {checked && <Badge tone="neutral">#{orderPos + 1}</Badge>}
                          <Badge tone={METHOD_TONE[r.method] ?? "neutral"}>{r.method}</Badge>
                          <span
                            title={r.url}
                            style={{
                              fontFamily: "var(--font-mono, monospace)",
                              fontSize: 12,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              flex: 1,
                            }}
                          >
                            {r.url}
                          </span>
                        </label>
                      </div>
                      <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={testingIndex !== null}
                          title={t("scripts.httpImport.testTitle")}
                          style={{ padding: "2px 6px", fontSize: 11.5, height: 22, minHeight: 22 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTestRequest(r.index);
                          }}
                        >
                          <Play size={11} />
                          {isTesting
                            ? t("scripts.httpImport.testingBtn")
                            : t("scripts.httpImport.testBtn")}
                        </Button>
                        {r.responseStatus !== undefined && (
                          <Badge tone={r.responseStatus >= 400 ? "danger" : "neutral"}>
                            {r.responseStatus}
                          </Badge>
                        )}
                        {dynamicParams.length > 0 && (
                          <span
                            title={dynamicParams.map((p) => `${p.location}:${p.name}`).join(", ")}
                          >
                            <Badge tone="warn">
                              <AlertTriangle size={11} style={{ marginRight: 3 }} />
                              {t("scripts.httpImport.dynamicBadge")}
                            </Badge>
                          </span>
                        )}
                        {r.hasCredential && (
                          <Badge tone="warn">
                            <KeyRound size={11} style={{ marginRight: 3 }} />
                            {t("scripts.httpImport.credBadge")}
                          </Badge>
                        )}
                        {r.isNoise && (
                          <Badge tone="neutral">{t("scripts.httpImport.noiseBadge")}</Badge>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div
                        style={{
                          margin: "0 8px 8px 34px",
                          padding: "8px 10px",
                          borderRadius: 6,
                          border: "1px solid var(--border)",
                          background: "var(--surface-1, rgba(0, 0, 0, 0.03))",
                          fontSize: 12,
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            fontFamily: "var(--font-mono, monospace)",
                            wordBreak: "break-all",
                            fontSize: 11.5,
                          }}
                        >
                          {r.method} {r.url}
                        </div>

                        {(r.contentType || r.responseMimeType) && (
                          <div className="pl-row muted" style={{ gap: 10, fontSize: 11.5 }}>
                            {r.contentType && <span>Content-Type: {r.contentType}</span>}
                            {r.responseMimeType && <span>Response: {r.responseMimeType}</span>}
                          </div>
                        )}

                        {dynamicParams.length > 0 && (
                          <div
                            className="pl-row"
                            style={{
                              gap: 6,
                              alignItems: "flex-start",
                              padding: "6px 8px",
                              borderRadius: 6,
                              background: "var(--warn-soft, rgba(245, 158, 11, 0.12))",
                              fontSize: 11.5,
                            }}
                          >
                            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                            <span>
                              {t("scripts.httpImport.dynamicHint", {
                                params: dynamicParams
                                  .map((p) => `${p.location}:${p.name}`)
                                  .join(", "),
                              })}
                            </span>
                          </div>
                        )}

                        {testResult && (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                              padding: "8px 10px",
                              borderRadius: 6,
                              border: "1px solid var(--border)",
                              background: "var(--surface-2, rgba(128, 128, 128, 0.06))",
                            }}
                          >
                            <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
                              <div className="pl-row" style={{ gap: 6 }}>
                                <span style={{ fontWeight: 600, fontSize: 11.5 }}>
                                  {t("scripts.httpImport.testResponseTitle")}
                                </span>
                                <Badge tone={testResult.ok ? "success" : "danger"}>
                                  {testResult.status > 0 ? testResult.status : "ERR"}
                                </Badge>
                                <span className="muted" style={{ fontSize: 11.5 }}>
                                  {testResult.durationMs}ms
                                </span>
                                {testResult.contentType && (
                                  <span className="muted" style={{ fontSize: 11.5 }}>
                                    {testResult.contentType}
                                  </span>
                                )}
                              </div>
                            </div>
                            {testResult.error ? (
                              <div style={{ color: "var(--danger, #ef4444)", fontSize: 11.5 }}>
                                {testResult.error}
                              </div>
                            ) : (
                              <pre
                                style={{
                                  margin: 0,
                                  padding: "6px 8px",
                                  borderRadius: 4,
                                  background: "var(--surface-1, rgba(0, 0, 0, 0.04))",
                                  fontFamily: "var(--font-mono, monospace)",
                                  fontSize: 11.5,
                                  maxHeight: 160,
                                  overflow: "auto",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-all",
                                }}
                              >
                                {testResult.bodyPreview || t("scripts.httpImport.testEmptyBody")}
                              </pre>
                            )}
                            {testResult.suggestedKeywords.length > 0 && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span className="muted" style={{ fontSize: 11.5 }}>
                                  {t("scripts.httpImport.testKeywordsHint")}
                                </span>
                                <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                                  {testResult.suggestedKeywords.map((kw) => (
                                    <span
                                      key={kw}
                                      className="pl-row"
                                      style={{
                                        gap: 4,
                                        padding: "2px 6px",
                                        borderRadius: 6,
                                        border: "1px solid var(--border)",
                                        background: "var(--surface-1, rgba(0, 0, 0, 0.03))",
                                        fontSize: 11.5,
                                      }}
                                    >
                                      <code
                                        style={{
                                          fontFamily: "var(--font-mono, monospace)",
                                          fontSize: 11,
                                        }}
                                      >
                                        {kw}
                                      </code>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        style={{
                                          padding: "0 4px",
                                          height: 18,
                                          minHeight: 18,
                                          fontSize: 11,
                                        }}
                                        onClick={() => appendKeyword("success", kw)}
                                      >
                                        {t("scripts.httpImport.addSuccessKeyword")}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        style={{
                                          padding: "0 4px",
                                          height: 18,
                                          minHeight: 18,
                                          fontSize: 11,
                                        }}
                                        onClick={() => appendKeyword("expired", kw)}
                                      >
                                        {t("scripts.httpImport.addExpiredKeyword")}
                                      </Button>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {!hasDetails && !testResult && dynamicParams.length === 0 && (
                          <div className="muted">{t("scripts.httpImport.detailEmpty")}</div>
                        )}

                        {queryParams.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <span className="muted" style={{ fontWeight: 600, fontSize: 11.5 }}>
                              {t("scripts.httpImport.detailQuery", { count: queryParams.length })}
                            </span>
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: "minmax(90px, auto) 1fr",
                                gap: "2px 10px",
                                fontFamily: "var(--font-mono, monospace)",
                                fontSize: 11.5,
                              }}
                            >
                              {(() => {
                                const seen = new Map<string, number>();
                                return queryParams.map((p) => {
                                  const count = (seen.get(p.name) ?? 0) + 1;
                                  seen.set(p.name, count);
                                  return (
                                    <div key={`${p.name}#${count}`} style={{ display: "contents" }}>
                                      <span className="muted">{p.name}</span>
                                      <span style={{ wordBreak: "break-all" }}>
                                        {p.value}
                                        {p.sensitive && (
                                          <span style={{ marginLeft: 6 }}>
                                            <Badge tone="warn">
                                              {t("scripts.httpImport.detailSensitiveMasked")}
                                            </Badge>
                                          </span>
                                        )}
                                      </span>
                                    </div>
                                  );
                                });
                              })()}
                            </div>
                          </div>
                        )}

                        {headers.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <span className="muted" style={{ fontWeight: 600, fontSize: 11.5 }}>
                              {t("scripts.httpImport.detailHeaders", { count: headers.length })}
                            </span>
                            <div
                              style={{
                                maxHeight: 120,
                                overflowY: "auto",
                                display: "grid",
                                gridTemplateColumns: "minmax(110px, auto) 1fr",
                                gap: "2px 10px",
                                fontFamily: "var(--font-mono, monospace)",
                                fontSize: 11.5,
                              }}
                            >
                              {headers.map((h) => (
                                <div key={h.name} style={{ display: "contents" }}>
                                  <span className="muted">{h.name}</span>
                                  <span style={{ wordBreak: "break-all" }}>
                                    {h.value}
                                    {h.sensitive && (
                                      <span style={{ marginLeft: 6 }}>
                                        <Badge tone="warn">
                                          {t("scripts.httpImport.detailSensitiveMasked")}
                                        </Badge>
                                      </span>
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {r.bodyPreview && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <span className="muted" style={{ fontWeight: 600, fontSize: 11.5 }}>
                              {t("scripts.httpImport.detailBody")}
                            </span>
                            <pre
                              style={{
                                margin: 0,
                                padding: "6px 8px",
                                borderRadius: 4,
                                background: "var(--surface-2, rgba(128, 128, 128, 0.08))",
                                fontFamily: "var(--font-mono, monospace)",
                                fontSize: 11.5,
                                maxHeight: 140,
                                overflow: "auto",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-all",
                              }}
                            >
                              {r.bodyPreview}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 10,
              }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldScriptId")}</span>
                <input
                  className="pl-input"
                  maxLength={64}
                  value={scriptId}
                  onChange={(e) => setScriptId(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldName")}</span>
                <input
                  className="pl-input"
                  value={scriptName}
                  onChange={(e) => setScriptName(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldLanguage")}</span>
                <select
                  className="pl-input"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as HttpImportScriptLanguage)}
                >
                  <option value="ts">TypeScript (index.ts)</option>
                  <option value="js">JavaScript (index.js)</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldImpersonate")}</span>
                <select
                  className="pl-input"
                  value={impersonate}
                  onChange={(e) => setImpersonate(e.target.value as ImpersonateSelectValue)}
                >
                  <option value="off">{t("scripts.httpImport.impersonateOff")}</option>
                  <option value="chrome">chrome</option>
                  <option value="firefox">firefox</option>
                  <option value="okhttp">okhttp</option>
                  <option value="ios18">ios18</option>
                </select>
              </label>
              {hasSelectedCredential &&
                (() => {
                  const trimmedEnv = envName.trim();
                  const existingCount = trimmedEnv ? (existingEnvCounts.get(trimmedEnv) ?? 0) : 0;
                  return (
                    <label
                      style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}
                    >
                      <span className="muted">{t("scripts.httpImport.fieldEnvName")}</span>
                      <input
                        className="pl-input"
                        list="http-import-existing-env-names"
                        value={envName}
                        onChange={(e) => setEnvName(e.target.value)}
                      />
                      {existingEnvNames.length > 0 && (
                        <datalist id="http-import-existing-env-names">
                          {existingEnvNames.map((name) => (
                            <option key={name} value={name} />
                          ))}
                        </datalist>
                      )}
                      {trimmedEnv && (
                        <span
                          className="muted"
                          style={{
                            fontSize: 11.5,
                            color: existingCount > 0 ? "var(--success, #10b981)" : undefined,
                          }}
                        >
                          {existingCount > 0
                            ? t("scripts.httpImport.envExistsHint", { count: existingCount })
                            : t("scripts.httpImport.envNewHint")}
                        </span>
                      )}
                    </label>
                  );
                })()}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                gap: 10,
              }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldAuthExpiredKeywords")}</span>
                <input
                  className="pl-input"
                  placeholder={t("scripts.httpImport.placeholderAuthExpiredKeywords")}
                  value={authExpiredKeywordsInput}
                  onChange={(e) => setAuthExpiredKeywordsInput(e.target.value)}
                />
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {t("scripts.httpImport.hintAuthExpiredKeywords")}
                </span>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                <span className="muted">{t("scripts.httpImport.fieldSuccessKeywords")}</span>
                <input
                  className="pl-input"
                  placeholder={t("scripts.httpImport.placeholderSuccessKeywords")}
                  value={successKeywordsInput}
                  onChange={(e) => setSuccessKeywordsInput(e.target.value)}
                />
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {t("scripts.httpImport.hintSuccessKeywords")}
                </span>
              </label>
            </div>

            {hasSelectedCredential && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--surface-2, rgba(128,128,128,0.06))",
                }}
              >
                <label className="pl-row" style={{ gap: 8, fontSize: 13, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={useAccountEnv}
                    onChange={(e) => setUseAccountEnv(e.target.checked)}
                  />
                  <span>{t("scripts.httpImport.useAccountEnv")}</span>
                </label>
                <label className="pl-row" style={{ gap: 8, fontSize: 13, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={saveExtractedEnv}
                    onChange={(e) => setSaveExtractedEnv(e.target.checked)}
                  />
                  <span>
                    {selectedCredentialPreview
                      ? t("scripts.httpImport.saveExtractedEnv", {
                          masked: selectedCredentialPreview.maskedValue,
                        })
                      : t("scripts.httpImport.saveExtractedEnvGeneric")}
                  </span>
                </label>
                {saveExtractedEnv ? (
                  <span className="muted" style={{ fontSize: 12, paddingLeft: 22 }}>
                    {t("scripts.httpImport.saveExtractedEnvHint")}
                  </span>
                ) : (
                  <span className="muted" style={{ fontSize: 12, paddingLeft: 22 }}>
                    {t("scripts.httpImport.unsavedEnvReminder", {
                      envName:
                        envName.trim() ||
                        selectedCredentialPreview?.suggestedEnvName ||
                        parsed.suggestedEnvName ||
                        "API_TOKEN",
                    })}
                  </span>
                )}
              </div>
            )}

            {parsed.warnings.length > 0 && (
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "var(--warn-soft, rgba(245, 158, 11, 0.12))",
                  fontSize: 12.5,
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div className="pl-row" style={{ gap: 6, fontWeight: 600 }}>
                  <AlertTriangle size={14} />
                  <span>{t("scripts.httpImport.warningsTitle")}</span>
                </div>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {parsed.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
