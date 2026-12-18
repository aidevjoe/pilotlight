import type { ApprovalAttachmentPublicView } from "@pilot/contracts";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  EyeOff,
  FileText,
  Image as ImageIcon,
  QrCode,
  X,
  ZoomIn,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Button } from "../ui/index.js";

export function buildApprovalAttachmentUrl(approvalId: string, attachmentId: string): string {
  return `/api/approvals/${encodeURIComponent(approvalId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

function getExternalHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

async function downloadExternalImage(url: string, filename: string): Promise<void> {
  try {
    const res = await fetch(url, { referrerPolicy: "no-referrer" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function ApprovalAttachments({
  approvalId,
  attachments,
  isPending,
  hasForm = false,
}: {
  approvalId: string;
  attachments?: readonly ApprovalAttachmentPublicView[];
  isPending: boolean;
  hasForm?: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Reset UI state when switching to a different approval; keep attachments expanded by default
  useEffect(() => {
    if (!approvalId) return;
    setExpanded(true);
    setLightboxId(null);
    setFailedIds({});
    setDownloadingId(null);
  }, [approvalId]);

  const mediaAttachments = useMemo(
    () => (attachments ?? []).filter((a) => a.kind !== "file"),
    [attachments],
  );

  const fileAttachments = useMemo(
    () => (attachments ?? []).filter((a) => a.kind === "file"),
    [attachments],
  );

  const viewable = useMemo(
    () => mediaAttachments.filter((a) => !a.redacted && !failedIds[a.attachmentId]),
    [mediaAttachments, failedIds],
  );

  const lightboxIndex = useMemo(
    () => (lightboxId ? viewable.findIndex((a) => a.attachmentId === lightboxId) : -1),
    [lightboxId, viewable],
  );

  const activeLightbox = lightboxIndex >= 0 ? viewable[lightboxIndex] : undefined;
  const isLightboxOpen = Boolean(activeLightbox);

  useEffect(() => {
    if (!isLightboxOpen) return;
    closeBtnRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      lastTriggerRef.current?.focus();
    };
  }, [isLightboxOpen]);

  useEffect(() => {
    if (!isLightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxId(null);
      } else if (e.key === "ArrowLeft" && viewable.length > 1) {
        const prev = viewable[(lightboxIndex - 1 + viewable.length) % viewable.length];
        if (prev) setLightboxId(prev.attachmentId);
      } else if (e.key === "ArrowRight" && viewable.length > 1) {
        const next = viewable[(lightboxIndex + 1) % viewable.length];
        if (next) setLightboxId(next.attachmentId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isLightboxOpen, lightboxIndex, viewable]);

  if (!attachments || attachments.length === 0) {
    return null;
  }

  if (!isPending && !expanded) {
    return (
      <div>
        <Button size="sm" variant="ghost" onClick={() => setExpanded(true)}>
          {mediaAttachments.length > 0 ? <ImageIcon size={13} /> : <FileText size={13} />}
          {t("approvals.attachments.viewCollapsed", { count: attachments.length })}
        </Button>
      </div>
    );
  }

  const isSingleMedia = mediaAttachments.length === 1;
  // 当仅有 ≤2 张图且下方无表单时，收窄文件附件最大宽度以与图片区右缘齐平
  const useCompactFilesWidth =
    mediaAttachments.length === 2
      ? !hasForm || fileAttachments.length === 1
      : mediaAttachments.length < 2 && !hasForm && fileAttachments.length === 1;
  const lightboxSrc = activeLightbox
    ? (activeLightbox.url ?? buildApprovalAttachmentUrl(approvalId, activeLightbox.attachmentId))
    : "";

  return (
    <div>
      {!isPending && (
        <div className="pl-row pl-justify-between pl-items-center pl-mb-1-5">
          <span className="muted pl-text-xs">
            {t("approvals.attachments.countLabel", { count: attachments.length })}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setExpanded(false)}>
            {t("common.collapse")}
          </Button>
        </div>
      )}

      {mediaAttachments.length > 0 && (
        <div className={isSingleMedia ? "pl-approval-att-single" : "pl-approval-att-grid"}>
          {mediaAttachments.map((att) => {
            const isQr = att.kind === "qrcode";
            const isRedacted = Boolean(att.redacted);
            const isFailed = Boolean(failedIds[att.attachmentId]);

            if (isRedacted || isFailed) {
              return (
                <div
                  key={att.attachmentId}
                  className={
                    isSingleMedia
                      ? "pl-approval-att-placeholder pl-approval-att-placeholder--single"
                      : "pl-approval-att-placeholder"
                  }
                >
                  <div className="pl-approval-att-placeholder-body">
                    {isRedacted ? <EyeOff size={16} /> : <ImageIcon size={16} />}
                    <span>
                      {isRedacted
                        ? t("approvals.attachments.redacted")
                        : t("approvals.attachments.loadFailed")}
                    </span>
                    {!isRedacted && isFailed && att.url && (
                      <a
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                        className="pl-approval-att-file-action"
                      >
                        <ExternalLink size={13} />
                        <span>{t("approvals.attachments.openLink")}</span>
                      </a>
                    )}
                  </div>
                  {att.caption && (
                    <span className="muted pl-text-xs pl-approval-att-caption" title={att.caption}>
                      <span className="pl-approval-att-caption-text">{att.caption}</span>
                    </span>
                  )}
                </div>
              );
            }

            const src = att.url ?? buildApprovalAttachmentUrl(approvalId, att.attachmentId);

            return (
              <figure
                key={att.attachmentId}
                className={
                  isSingleMedia
                    ? "pl-approval-att-figure pl-approval-att-figure--single"
                    : "pl-approval-att-figure"
                }
              >
                <button
                  type="button"
                  className={
                    isQr
                      ? "pl-approval-att-trigger pl-approval-att-trigger--qr"
                      : "pl-approval-att-trigger"
                  }
                  aria-label={att.caption || att.name}
                  onClick={(e) => {
                    lastTriggerRef.current = e.currentTarget;
                    setLightboxId(att.attachmentId);
                  }}
                >
                  <img
                    src={src}
                    alt={att.caption || att.name}
                    loading="lazy"
                    referrerPolicy={att.url ? "no-referrer" : undefined}
                    className={
                      isQr ? "pl-approval-att-img pl-approval-att-img--qr" : "pl-approval-att-img"
                    }
                    onError={() =>
                      setFailedIds((prev) => ({
                        ...prev,
                        [att.attachmentId]: true,
                      }))
                    }
                  />
                  <span className="pl-approval-att-zoom-hint" aria-hidden="true">
                    <ZoomIn size={13} />
                  </span>
                </button>

                {(att.caption || isQr) && (
                  <figcaption
                    className="muted pl-text-xs pl-approval-att-caption"
                    title={att.caption || t("approvals.attachments.qrLabel")}
                  >
                    {isQr && <QrCode size={12} className="pl-approval-att-caption-icon" />}
                    <span className="pl-approval-att-caption-text">
                      {att.caption || t("approvals.attachments.qrLabel")}
                    </span>
                  </figcaption>
                )}
              </figure>
            );
          })}
        </div>
      )}

      {fileAttachments.length > 0 && (
        <div
          className={[
            "pl-approval-att-files",
            mediaAttachments.length > 0 ? "pl-approval-att-files--spaced" : "",
            useCompactFilesWidth ? "pl-approval-att-files--compact" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {fileAttachments.map((att) => {
            const isRedacted = Boolean(att.redacted);
            const isExternal = Boolean(att.url);
            const href = att.url ?? buildApprovalAttachmentUrl(approvalId, att.attachmentId);
            const host = att.url ? getExternalHostname(att.url) : "";
            const metaParts: string[] = [];
            if (typeof att.sizeBytes === "number" && Number.isFinite(att.sizeBytes)) {
              metaParts.push(formatBytes(att.sizeBytes));
            }
            if (host) {
              metaParts.push(host);
            }
            if (att.caption) {
              metaParts.push(att.caption);
            }

            if (isRedacted) {
              return (
                <div
                  key={att.attachmentId}
                  className="pl-approval-att-file-row pl-approval-att-file-row--redacted"
                >
                  <div className="pl-approval-att-file-icon">
                    <EyeOff size={15} />
                  </div>
                  <div className="pl-approval-att-file-meta">
                    <span className="pl-approval-att-file-name" title={att.name}>
                      {att.name}
                    </span>
                    <span className="pl-approval-att-file-sub">
                      {t("approvals.attachments.fileRedacted")}
                    </span>
                  </div>
                </div>
              );
            }

            const metaText = metaParts.join(" · ");

            return (
              <div key={att.attachmentId} className="pl-approval-att-file-row">
                <div className="pl-approval-att-file-icon">
                  <FileText size={15} />
                </div>
                <div className="pl-approval-att-file-meta">
                  <div className="pl-approval-att-file-title">
                    <span className="pl-approval-att-file-name" title={att.name}>
                      {att.name}
                    </span>
                    {isExternal && (
                      <span className="pl-approval-att-ext-badge">
                        {t("approvals.attachments.externalBadge")}
                      </span>
                    )}
                  </div>
                  {metaText && (
                    <span className="pl-approval-att-file-sub" title={metaText}>
                      {metaText}
                    </span>
                  )}
                </div>
                {isExternal ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    aria-label={t("approvals.attachments.openLink")}
                    className="pl-approval-att-file-action"
                  >
                    <ExternalLink size={13} />
                    <span>{t("approvals.attachments.openLink")}</span>
                  </a>
                ) : (
                  <a
                    href={href}
                    download={att.name}
                    aria-label={t("approvals.attachments.downloadFile")}
                    className="pl-approval-att-file-action"
                  >
                    <Download size={13} />
                    <span>{t("approvals.attachments.downloadFile")}</span>
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {activeLightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeLightbox.caption || activeLightbox.name}
          className="pl-approval-lightbox"
        >
          <button
            type="button"
            aria-label={t("common.close")}
            className="pl-approval-lightbox-backdrop"
            onClick={() => setLightboxId(null)}
          />

          <div className="pl-approval-lightbox-bar">
            <div className="pl-approval-lightbox-meta">
              {viewable.length > 1 && (
                <span className="pl-text-xs pl-approval-lightbox-counter">
                  {lightboxIndex + 1} / {viewable.length}
                </span>
              )}
              <span className="pl-text-sm pl-approval-lightbox-title">
                {activeLightbox.caption || activeLightbox.name}
              </span>
            </div>

            <div className="pl-row pl-gap-2 pl-items-center pl-shrink-0">
              {activeLightbox.url ? (
                (() => {
                  const externalUrl = activeLightbox.url;
                  const isDownloading = downloadingId === activeLightbox.attachmentId;
                  return (
                    <button
                      type="button"
                      disabled={isDownloading}
                      aria-busy={isDownloading || undefined}
                      aria-label={t("approvals.attachments.download")}
                      className="pl-approval-lightbox-action"
                      onClick={() => {
                        if (isDownloading) return;
                        setDownloadingId(activeLightbox.attachmentId);
                        void downloadExternalImage(externalUrl, activeLightbox.name).finally(() => {
                          setDownloadingId((prev) =>
                            prev === activeLightbox.attachmentId ? null : prev,
                          );
                        });
                      }}
                    >
                      <Download size={14} />
                      <span className="pl-approval-lightbox-action-label">
                        {t("approvals.attachments.download")}
                      </span>
                    </button>
                  );
                })()
              ) : (
                <a
                  href={lightboxSrc}
                  download={activeLightbox.name}
                  aria-label={t("approvals.attachments.download")}
                  className="pl-approval-lightbox-action"
                >
                  <Download size={14} />
                  <span className="pl-approval-lightbox-action-label">
                    {t("approvals.attachments.download")}
                  </span>
                </a>
              )}
              <button
                ref={closeBtnRef}
                type="button"
                aria-label={t("common.close")}
                className="pl-approval-lightbox-action pl-approval-lightbox-action--icon"
                onClick={() => setLightboxId(null)}
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div
            className={
              activeLightbox.kind === "qrcode"
                ? "pl-approval-lightbox-stage pl-approval-lightbox-stage--qr"
                : "pl-approval-lightbox-stage"
            }
          >
            <img
              src={lightboxSrc}
              alt={activeLightbox.caption || activeLightbox.name}
              referrerPolicy={activeLightbox.url ? "no-referrer" : undefined}
              className={
                activeLightbox.kind === "qrcode"
                  ? "pl-approval-lightbox-img pl-approval-lightbox-img--qr"
                  : "pl-approval-lightbox-img"
              }
            />
          </div>

          {viewable.length > 1 && (
            <div className="pl-approval-lightbox-pager">
              <button
                type="button"
                aria-label={t("approvals.attachments.prev")}
                className="pl-approval-lightbox-nav pl-approval-lightbox-nav--prev"
                onClick={() => {
                  const prev = viewable[(lightboxIndex - 1 + viewable.length) % viewable.length];
                  if (prev) setLightboxId(prev.attachmentId);
                }}
              >
                <ChevronLeft size={18} />
              </button>
              <span className="pl-approval-lightbox-pager-count">
                {lightboxIndex + 1} / {viewable.length}
              </span>
              <button
                type="button"
                aria-label={t("approvals.attachments.next")}
                className="pl-approval-lightbox-nav pl-approval-lightbox-nav--next"
                onClick={() => {
                  const next = viewable[(lightboxIndex + 1) % viewable.length];
                  if (next) setLightboxId(next.attachmentId);
                }}
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
