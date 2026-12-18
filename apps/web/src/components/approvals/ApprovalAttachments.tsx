import type { ApprovalAttachmentPublicView } from "@pilot/contracts";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  Image as ImageIcon,
  QrCode,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import { Button } from "../ui/index.js";

export function buildApprovalAttachmentUrl(approvalId: string, attachmentId: string): string {
  return `/api/approvals/${encodeURIComponent(approvalId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export function ApprovalAttachments({
  approvalId,
  attachments,
  isPending,
}: {
  approvalId: string;
  attachments?: readonly ApprovalAttachmentPublicView[];
  isPending: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Reset UI state when switching to a different approval; keep attachments expanded by default
  useEffect(() => {
    if (!approvalId) return;
    setExpanded(true);
    setLightboxId(null);
    setFailedIds({});
  }, [approvalId]);

  const viewable = useMemo(
    () => (attachments ?? []).filter((a) => !a.redacted && !failedIds[a.attachmentId]),
    [attachments, failedIds],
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
          <ImageIcon size={13} />
          {t("approvals.attachments.viewCollapsed", { count: attachments.length })}
        </Button>
      </div>
    );
  }

  const isSingle = attachments.length === 1;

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

      <div className={isSingle ? "pl-approval-att-single" : "pl-approval-att-grid"}>
        {attachments.map((att) => {
          const isQr = att.kind === "qrcode";
          const isRedacted = Boolean(att.redacted);
          const isFailed = Boolean(failedIds[att.attachmentId]);

          if (isRedacted || isFailed) {
            return (
              <div
                key={att.attachmentId}
                className={
                  isSingle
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
                </div>
                {att.caption && (
                  <span className="muted pl-text-xs pl-approval-att-caption">{att.caption}</span>
                )}
              </div>
            );
          }

          const url = buildApprovalAttachmentUrl(approvalId, att.attachmentId);

          return (
            <figure
              key={att.attachmentId}
              className={
                isSingle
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
                  src={url}
                  alt={att.caption || att.name}
                  loading="lazy"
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
              </button>

              {(att.caption || isQr) && (
                <figcaption className="muted pl-text-xs pl-approval-att-caption">
                  {isQr && <QrCode size={12} className="pl-approval-att-caption-icon" />}
                  <span>{att.caption || t("approvals.attachments.qrLabel")}</span>
                </figcaption>
              )}
            </figure>
          );
        })}
      </div>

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
              <a
                href={buildApprovalAttachmentUrl(approvalId, activeLightbox.attachmentId)}
                download={activeLightbox.name}
                aria-label={t("approvals.attachments.download")}
                className="pl-approval-lightbox-action"
              >
                <Download size={14} />
                <span className="pl-approval-lightbox-action-label">
                  {t("approvals.attachments.download")}
                </span>
              </a>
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
              src={buildApprovalAttachmentUrl(approvalId, activeLightbox.attachmentId)}
              alt={activeLightbox.caption || activeLightbox.name}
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
