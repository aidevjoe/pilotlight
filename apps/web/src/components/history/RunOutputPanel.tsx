import { Check, Copy, Download, Eye, FileText, Image as ImageIcon, Paperclip } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { RunArtifactItem, RunSummaryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatDuration, formatRunStatus } from "../../lib/labels.js";
import { Badge, Button, Modal } from "../ui/index.js";

function isScalar(v: unknown): v is string | number | boolean | null {
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

export function formatOutputValue(v: unknown, maxLen = 40): string {
  if (v === null) return "null";
  if (v === undefined) return "—";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "—";
  if (typeof v === "string") {
    const trimmed = v.trim();
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
  }
  try {
    const json = JSON.stringify(v);
    return json.length > maxLen ? `${json.slice(0, maxLen)}…` : json;
  } catch {
    return String(v);
  }
}

export function extractInlineOutputEntries(
  output: Record<string, unknown> | undefined,
  maxItems = 4,
): Array<[string, string]> {
  if (!output) return [];
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(output)) {
    if (isScalar(v)) {
      entries.push([k, formatOutputValue(v, 28)]);
      if (entries.length >= maxItems) break;
    }
  }
  return entries;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isImageMime(mime: string): boolean {
  const base = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    base === "image/png" || base === "image/jpeg" || base === "image/webp" || base === "image/gif"
  );
}

function isPreviewableTextMime(mime: string): boolean {
  const base = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return base === "text/plain" || base === "application/json" || base === "text/csv";
}

function ArtifactImageThumb({
  artifact,
  onPreview,
}: {
  artifact: RunArtifactItem;
  onPreview: (artifact: RunArtifactItem, url: string) => void;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    void (async () => {
      try {
        const res = await fetch(artifact.url, { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [artifact.url]);

  return (
    <div className="pl-artifact-thumb-card">
      <button
        type="button"
        className="pl-artifact-thumb-btn"
        disabled={!objectUrl}
        onClick={() => objectUrl && onPreview(artifact, objectUrl)}
        title={artifact.name}
      >
        {objectUrl ? (
          <img src={objectUrl} alt={artifact.name} className="pl-artifact-thumb-img" />
        ) : (
          <div className="pl-artifact-thumb-placeholder muted">
            <ImageIcon size={18} />
            <span>{failed ? "Failed" : "..."}</span>
          </div>
        )}
      </button>
      <div className="pl-artifact-thumb-meta">
        <span className="pl-artifact-name" title={artifact.name}>
          {artifact.name}
        </span>
        <div className="pl-row" style={{ gap: 4 }}>
          <span className="muted tabular" style={{ fontSize: 11 }}>
            {formatBytes(artifact.sizeBytes)}
          </span>
          <a
            href={`${artifact.url}?download=1`}
            download={artifact.name}
            className="pl-console-mini-icon"
            title={artifact.name}
            aria-label={`Download ${artifact.name}`}
          >
            <Download size={12} />
          </a>
        </div>
      </div>
    </div>
  );
}

export interface RunOutputPanelProps {
  output?: Record<string, unknown>;
  artifacts: RunArtifactItem[];
  loading?: boolean;
  onCopied?: () => void;
}

export function RunOutputPanel({ output, artifacts, loading, onCopied }: RunOutputPanelProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [imagePreview, setImagePreview] = useState<{
    artifact: RunArtifactItem;
    url: string;
  } | null>(null);
  const [textPreview, setTextPreview] = useState<{
    artifact: RunArtifactItem;
    content: string;
  } | null>(null);

  const { scalarEntries, complexEntries } = useMemo(() => {
    const scalars: Array<[string, string | number | boolean | null]> = [];
    const complex: Array<[string, unknown]> = [];
    if (output) {
      for (const [k, v] of Object.entries(output)) {
        if (isScalar(v)) scalars.push([k, v]);
        else complex.push([k, v]);
      }
    }
    return { scalarEntries: scalars, complexEntries: complex };
  }, [output]);

  const imageArtifacts = useMemo(
    () => artifacts.filter((a) => isImageMime(a.mimeType)),
    [artifacts],
  );
  const fileArtifacts = useMemo(
    () => artifacts.filter((a) => !isImageMime(a.mimeType)),
    [artifacts],
  );

  const hasOutput = Boolean(output && Object.keys(output).length > 0);
  const hasArtifacts = artifacts.length > 0;

  if (!loading && !hasOutput && !hasArtifacts) {
    return null;
  }

  const copyOutputJson = () => {
    if (!output) return;
    void navigator.clipboard?.writeText(JSON.stringify(output, null, 2)).then(() => {
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const openTextPreview = async (artifact: RunArtifactItem) => {
    try {
      const res = await fetch(artifact.url, { credentials: "same-origin" });
      if (!res.ok) return;
      const text = await res.text();
      setTextPreview({
        artifact,
        content: text.length > 200_000 ? `${text.slice(0, 200_000)}\n…[truncated]` : text,
      });
    } catch {
      // ignore
    }
  };

  return (
    <>
      {hasOutput && (
        <section className="pl-drawer-section">
          <div className="pl-drawer-section-head">
            <strong>{t("history.outputTitle")}</strong>
            <Button size="sm" variant="ghost" onClick={copyOutputJson}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {t("history.copyOutputBtn")}
            </Button>
          </div>
          {scalarEntries.length > 0 && (
            <div className="pl-output-kv-grid">
              {scalarEntries.map(([k, v]) => (
                <div key={k} className="pl-output-kv-card">
                  <div className="pl-output-kv-key" title={k}>
                    {k}
                  </div>
                  <div className="pl-output-kv-val tabular" title={String(v ?? "")}>
                    {typeof v === "boolean" ? (
                      <Badge tone={v ? "success" : "neutral"}>{v ? "true" : "false"}</Badge>
                    ) : (
                      formatOutputValue(v, 120)
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          {complexEntries.length > 0 && (
            <pre className="pl-output-json-pre mono">
              {JSON.stringify(Object.fromEntries(complexEntries), null, 2)}
            </pre>
          )}
        </section>
      )}

      {hasArtifacts && (
        <section className="pl-drawer-section">
          <div className="pl-drawer-section-head">
            <span className="pl-row" style={{ gap: 6 }}>
              <Paperclip size={13} />
              <strong>{t("history.artifactsTitle", { count: artifacts.length })}</strong>
            </span>
          </div>
          {imageArtifacts.length > 0 && (
            <div className="pl-artifact-thumb-grid">
              {imageArtifacts.map((artifact) => (
                <ArtifactImageThumb
                  key={artifact.artifactId}
                  artifact={artifact}
                  onPreview={(art, url) => setImagePreview({ artifact: art, url })}
                />
              ))}
            </div>
          )}
          {fileArtifacts.length > 0 && (
            <div className="pl-artifact-file-list">
              {fileArtifacts.map((artifact) => (
                <div key={artifact.artifactId} className="pl-artifact-file-row">
                  <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
                    <FileText size={14} className="muted" style={{ flexShrink: 0 }} />
                    <span className="pl-artifact-name mono" title={artifact.name}>
                      {artifact.name}
                    </span>
                    <Badge tone="neutral">{artifact.mimeType.split(";", 1)[0]}</Badge>
                    <span className="muted tabular" style={{ fontSize: 11.5 }}>
                      {formatBytes(artifact.sizeBytes)}
                    </span>
                  </div>
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
                    {isPreviewableTextMime(artifact.mimeType) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void openTextPreview(artifact)}
                      >
                        <Eye size={12} /> {t("history.artifactPreviewBtn")}
                      </Button>
                    )}
                    <a
                      href={`${artifact.url}?download=1`}
                      download={artifact.name}
                      className="pl-btn pl-btn-sm"
                    >
                      <Download size={12} /> {t("history.artifactDownloadBtn")}
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <Modal
        open={Boolean(imagePreview)}
        title={imagePreview?.artifact.name ?? ""}
        size="lg"
        onClose={() => setImagePreview(null)}
        footer={
          imagePreview ? (
            <div className="pl-row" style={{ gap: 8 }}>
              <a
                href={`${imagePreview.artifact.url}?download=1`}
                download={imagePreview.artifact.name}
                className="pl-btn pl-btn-sm pl-btn-primary"
              >
                <Download size={12} /> {t("history.artifactDownloadBtn")}
              </a>
              <Button size="sm" onClick={() => setImagePreview(null)}>
                {t("common.close")}
              </Button>
            </div>
          ) : undefined
        }
      >
        {imagePreview && (
          <div style={{ textAlign: "center" }}>
            <img
              src={imagePreview.url}
              alt={imagePreview.artifact.name}
              style={{
                maxWidth: "100%",
                maxHeight: "70vh",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--border-subtle)",
              }}
            />
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(textPreview)}
        title={textPreview?.artifact.name ?? ""}
        size="lg"
        onClose={() => setTextPreview(null)}
        footer={
          textPreview ? (
            <div className="pl-row" style={{ gap: 8 }}>
              <a
                href={`${textPreview.artifact.url}?download=1`}
                download={textPreview.artifact.name}
                className="pl-btn pl-btn-sm pl-btn-primary"
              >
                <Download size={12} /> {t("history.artifactDownloadBtn")}
              </a>
              <Button size="sm" onClick={() => setTextPreview(null)}>
                {t("common.close")}
              </Button>
            </div>
          ) : undefined
        }
      >
        {textPreview && (
          <pre className="pl-output-json-pre mono" style={{ maxHeight: "65vh", overflow: "auto" }}>
            {textPreview.content}
          </pre>
        )}
      </Modal>
    </>
  );
}

export interface BatchOutputTableProps {
  runs: RunSummaryItem[];
  onSelectRun: (run: RunSummaryItem) => void;
}

/**
 * 多账号批次产出汇总对比表：自动抽取高频标量 `output` 字段作为动态列，并对纯数值列自动汇总合计。
 */
export function BatchOutputTable({ runs, onSelectRun }: BatchOutputTableProps) {
  const { t } = useI18n();

  const { columns, numericTotals } = useMemo(() => {
    const keyCounts = new Map<string, number>();
    for (const r of runs) {
      if (!r.output) continue;
      for (const [k, v] of Object.entries(r.output)) {
        if (isScalar(v)) {
          keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
        }
      }
    }
    const cols = Array.from(keyCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => k);

    const totals = new Map<string, number>();
    for (const col of cols) {
      let numCount = 0;
      let nonNumCount = 0;
      let sum = 0;
      for (const r of runs) {
        const val = r.output?.[col];
        if (val === undefined || val === null) continue;
        if (typeof val === "number" && Number.isFinite(val)) {
          numCount += 1;
          sum += val;
        } else {
          nonNumCount += 1;
        }
      }
      if (numCount >= 2 && nonNumCount === 0) {
        totals.set(col, Math.round(sum * 1000) / 1000);
      }
    }
    return { columns: cols, numericTotals: totals };
  }, [runs]);

  return (
    <tr className="pl-batch-summary-row">
      <td colSpan={7} style={{ padding: "8px 14px 12px 28px", background: "var(--bg-subtle)" }}>
        <div className="pl-table-wrap pl-batch-output-table-wrap">
          <table className="pl-table pl-table-compact">
            <thead>
              <tr>
                <th>{t("history.batchColAccount")}</th>
                <th>{t("history.colStatus")}</th>
                {columns.map((col) => (
                  <th key={col} className="mono" style={{ fontSize: 11.5 }}>
                    {col}
                  </th>
                ))}
                <th>{t("history.colDuration")}</th>
                <th>{t("history.colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const st = formatRunStatus(r.status);
                const outcome = r.account?.accountOutcome;
                const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
                return (
                  <tr
                    key={r.runId}
                    tabIndex={0}
                    style={{ cursor: "pointer" }}
                    onClick={() => onSelectRun(r)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectRun(r);
                      }
                    }}
                  >
                    <td>
                      <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <span>{r.account?.remark || r.account?.envId?.slice(0, 8) || r.label}</span>
                        {r.account?.tags?.map((tag) => (
                          <Badge key={tag} tone="neutral">
                            #{tag}
                          </Badge>
                        ))}
                        {r.artifactCount ? (
                          <Badge tone="neutral">
                            <Paperclip size={10} /> {r.artifactCount}
                          </Badge>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      {outcome === "expired" ? (
                        <Badge tone="warn">{t("history.outcomeBadgeExpired")}</Badge>
                      ) : outcome === "blocked" ? (
                        <Badge tone="amber">{t("history.outcomeBadgeBlocked")}</Badge>
                      ) : (
                        <Badge tone={st.tone}>{st.label}</Badge>
                      )}
                    </td>
                    {columns.map((col) => {
                      const val = r.output?.[col];
                      return (
                        <td key={col} className="tabular" style={{ fontSize: 12 }}>
                          {typeof val === "boolean" ? (
                            <Badge tone={val ? "success" : "neutral"}>
                              {val ? "true" : "false"}
                            </Badge>
                          ) : (
                            formatOutputValue(val, 36)
                          )}
                        </td>
                      );
                    })}
                    <td className="tabular muted">{formatDuration(dur)}</td>
                    <td>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectRun(r);
                        }}
                      >
                        {t("history.viewDetails")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {numericTotals.size > 0 && (
                <tr className="pl-batch-output-total-row">
                  <td colSpan={2} style={{ fontWeight: 600, fontSize: 12 }}>
                    {t("history.batchOutputTotal")}
                  </td>
                  {columns.map((col) => (
                    <td key={col} className="tabular" style={{ fontWeight: 600, fontSize: 12 }}>
                      {numericTotals.has(col) ? numericTotals.get(col) : "—"}
                    </td>
                  ))}
                  <td colSpan={2} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </td>
    </tr>
  );
}
