import { AlertTriangle, ArrowDown, ArrowUp, FileUp, KeyRound, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import {
  api,
  type HttpImportGeneratedDraft,
  type HttpImportImpersonateProfile,
  type HttpImportParseResult,
} from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, Modal } from "../ui/index.js";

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

export function HttpImportModal({ open, onClose, onGenerated }: HttpImportModalProps) {
  const { t } = useI18n();

  const [rawText, setRawText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [parsed, setParsed] = useState<HttpImportParseResult | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<number[]>([]);
  const [showNoise, setShowNoise] = useState(false);
  const [filterText, setFilterText] = useState("");

  const [scriptId, setScriptId] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [envName, setEnvName] = useState("");
  const [useAccountEnv, setUseAccountEnv] = useState(true);
  const [impersonate, setImpersonate] = useState<ImpersonateSelectValue>("off");
  const [saveExtractedEnv, setSaveExtractedEnv] = useState(false);

  const resetAll = () => {
    setRawText("");
    setFileName(null);
    setParsing(false);
    setGenerating(false);
    setError(null);
    setParsed(null);
    setSelectedOrder([]);
    setShowNoise(false);
    setFilterText("");
    setScriptId("");
    setScriptName("");
    setEnvName("");
    setUseAccountEnv(true);
    setImpersonate("off");
    setSaveExtractedEnv(false);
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
    setError(null);
    setParsing(true);
    try {
      const res = await api.parseHttpImport({ raw: trimmed, format: "auto" });
      setParsed(res);
      const nonNoiseIndices = res.requests
        .filter((r) => !r.isNoise)
        .slice(0, 30)
        .map((r) => r.index);
      setSelectedOrder(
        nonNoiseIndices.length > 0
          ? nonNoiseIndices
          : res.requests.slice(0, 30).map((r) => r.index),
      );
      setShowNoise(nonNoiseIndices.length === 0);
      setFilterText("");
      setScriptId(res.suggestedScriptId);
      setScriptName(res.suggestedName);
      setEnvName(res.suggestedEnvName ?? "");
      setUseAccountEnv(true);
      setImpersonate(res.suggestedImpersonate ?? "off");
      setSaveExtractedEnv(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const selectedSet = useMemo(() => new Set(selectedOrder), [selectedOrder]);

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

  const visibleRequests = useMemo(() => {
    if (!parsed) return [];
    const q = filterText.trim().toLowerCase();
    return parsed.requests.filter((r) => {
      if (!showNoise && r.isNoise && !selectedSet.has(r.index)) return false;
      if (!q) return true;
      return r.url.toLowerCase().includes(q) || r.method.toLowerCase().includes(q);
    });
  }, [parsed, showNoise, filterText, selectedSet]);

  const toggleIndex = (idx: number) => {
    setSelectedOrder((prev) => {
      if (prev.includes(idx)) return prev.filter((x) => x !== idx);
      if (prev.length >= 30) return prev;
      return [...prev, idx];
    });
  };

  const moveSelected = (idx: number, delta: -1 | 1) => {
    setSelectedOrder((prev) => {
      const pos = prev.indexOf(idx);
      const nextPos = pos + delta;
      if (pos < 0 || nextPos < 0 || nextPos >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(pos, 1);
      if (item === undefined) return prev;
      copy.splice(nextPos, 0, item);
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
      const draft = await api.generateHttpImport({
        importId: parsed.importId,
        selectedIndices: selectedOrder,
        scriptId: scriptId.trim() || undefined,
        name: scriptName.trim() || undefined,
        envName: envName.trim() || undefined,
        useAccountEnv,
        impersonate: impersonate === "off" ? false : impersonate,
        saveExtractedEnv: Boolean(hasSelectedCredential && saveExtractedEnv),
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
                setParsed(null);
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
              <span className="muted" style={{ fontSize: 12.5 }}>
                {t("scripts.httpImport.selectedCount", { count: selectedOrder.length })}
              </span>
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
                <Button
                  size="sm"
                  onClick={() =>
                    setSelectedOrder(
                      parsed.requests
                        .filter((r) => !r.isNoise)
                        .slice(0, 30)
                        .map((r) => r.index),
                    )
                  }
                >
                  {t("scripts.httpImport.selectAllNonNoise")}
                </Button>
                <Button size="sm" onClick={() => setSelectedOrder([])}>
                  {t("scripts.httpImport.clearSelection")}
                </Button>
              </div>
            </div>

            <div
              style={{
                maxHeight: 240,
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
                return (
                  <div
                    key={r.index}
                    className="pl-between"
                    style={{
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 6,
                      background: checked
                        ? "var(--surface-2, rgba(99, 102, 241, 0.08))"
                        : "transparent",
                    }}
                  >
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
                    <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
                      {r.responseStatus !== undefined && (
                        <Badge tone={r.responseStatus >= 400 ? "danger" : "neutral"}>
                          {r.responseStatus}
                        </Badge>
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
                      {checked && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t("scripts.httpImport.moveUp")}
                            disabled={orderPos === 0}
                            onClick={() => moveSelected(r.index, -1)}
                          >
                            <ArrowUp size={12} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t("scripts.httpImport.moveDown")}
                            disabled={orderPos === selectedOrder.length - 1}
                            onClick={() => moveSelected(r.index, 1)}
                          >
                            <ArrowDown size={12} />
                          </Button>
                        </>
                      )}
                    </div>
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
              {hasSelectedCredential && (
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5 }}>
                  <span className="muted">{t("scripts.httpImport.fieldEnvName")}</span>
                  <input
                    className="pl-input"
                    value={envName}
                    onChange={(e) => setEnvName(e.target.value)}
                  />
                </label>
              )}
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
