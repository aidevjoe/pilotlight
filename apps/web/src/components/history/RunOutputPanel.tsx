import { Check, Copy, Download, Eye, FileText, Image as ImageIcon, Paperclip } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { RunArtifactItem } from "../../lib/api/types.js";
import { formatBytes } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n/index.js";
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
  const { t } = useI18n();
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
            <span>{failed ? t("history.artifactLoadFailed") : "..."}</span>
          </div>
        )}
      </button>
      <div className="pl-artifact-thumb-meta">
        <span className="pl-artifact-name" title={artifact.name}>
          {artifact.name}
        </span>
        <div className="pl-row pl-gap-1">
          <span className="muted tabular pl-text-2xs">{formatBytes(artifact.sizeBytes)}</span>
          <a
            href={`${artifact.url}?download=1`}
            download={artifact.name}
            className="pl-btn pl-btn-ghost pl-btn-sm pl-btn-icon"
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
            <span className="pl-row pl-gap-1-5">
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
                  <div className="pl-row pl-gap-2 pl-min-w-0">
                    <FileText size={14} className="muted" style={{ flexShrink: 0 }} />
                    <span className="pl-artifact-name mono" title={artifact.name}>
                      {artifact.name}
                    </span>
                    <Badge tone="neutral">{artifact.mimeType.split(";", 1)[0]}</Badge>
                    <span className="muted tabular pl-text-xs">
                      {formatBytes(artifact.sizeBytes)}
                    </span>
                  </div>
                  <div className="pl-row pl-gap-1-5 pl-shrink-0">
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
            <div className="pl-row pl-gap-2">
              <a
                href={`${imagePreview.artifact.url}?download=1`}
                download={imagePreview.artifact.name}
                className="pl-btn pl-btn-sm pl-btn-primary"
              >
                <Download size={12} /> {t("history.artifactDownloadBtn")}
              </a>
            </div>
          ) : undefined
        }
      >
        {imagePreview && (
          <div className="pl-text-center">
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
            <div className="pl-row pl-gap-2">
              <a
                href={`${textPreview.artifact.url}?download=1`}
                download={textPreview.artifact.name}
                className="pl-btn pl-btn-sm pl-btn-primary"
              >
                <Download size={12} /> {t("history.artifactDownloadBtn")}
              </a>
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
