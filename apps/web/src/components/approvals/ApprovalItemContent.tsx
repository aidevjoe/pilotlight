import type { ApprovalActionSpec, ApprovalPublicView, ApprovalStatus } from "@pilot/contracts";
import { Clock, ExternalLink, FileCode2, XCircle } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import type { BadgeTone } from "../../lib/labels.js";
import { Badge, Button } from "../ui/index.js";
import { ApprovalAttachments } from "./ApprovalAttachments.js";
import {
  type ApprovalFormErrors,
  ApprovalFormFields,
  type ApprovalFormValues,
  ApprovalResponseSummary,
  buildInitialFieldValues,
  validateApprovalFormFields,
} from "./ApprovalFormFields.js";
import { formatRelativeCreated, formatRemainingExpires } from "./approvalTime.js";

const BODY_URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?'"]+$/;

export type ApprovalBodySegment =
  | { type: "text"; text: string; start: number }
  | { type: "link"; text: string; href: string; start: number };

function trimMatchedUrl(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = "";
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (last === ")" || last === "]" || last === "}") {
      const open = last === ")" ? "(" : last === "]" ? "[" : "{";
      let openCount = 0;
      let closeCount = 0;
      for (const ch of url) {
        if (ch === open) openCount += 1;
        else if (ch === last) closeCount += 1;
      }
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    const punctMatch = TRAILING_PUNCT_RE.exec(url);
    if (punctMatch) {
      trailing = punctMatch[0] + trailing;
      url = url.slice(0, -punctMatch[0].length);
      continue;
    }
    break;
  }
  return { url, trailing };
}

/** 将审批正文拆分为纯文本与安全的 http(s) 外链片段，自动剥离句末标点与不成对闭括号。 */
export function splitApprovalBodySegments(body: string): ApprovalBodySegment[] {
  const segments: ApprovalBodySegment[] = [];
  let cursor = 0;
  const regex = new RegExp(BODY_URL_RE.source, "gi");

  let match: RegExpExecArray | null = regex.exec(body);
  while (match !== null) {
    const start = match.index;
    const raw = match[0];
    if (start > cursor) {
      segments.push({ type: "text", text: body.slice(cursor, start), start: cursor });
    }
    const { url, trailing } = trimMatchedUrl(raw);
    let validHref: string | undefined;
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname) {
        validHref = parsed.toString();
      }
    } catch {
      validHref = undefined;
    }
    if (validHref) {
      segments.push({ type: "link", text: url, href: validHref, start });
      if (trailing) {
        segments.push({ type: "text", text: trailing, start: start + url.length });
      }
    } else {
      segments.push({ type: "text", text: raw, start });
    }
    cursor = start + raw.length;
    match = regex.exec(body);
  }

  if (cursor < body.length) {
    segments.push({ type: "text", text: body.slice(cursor), start: cursor });
  }
  return segments;
}

function statusTone(status: ApprovalStatus): BadgeTone {
  switch (status) {
    case "pending":
      return "warn";
    case "resolved":
      return "success";
    case "cancelled":
      return "danger";
    default:
      return "neutral";
  }
}

export interface ApprovalActionSubmitPayload {
  item: ApprovalPublicView;
  action: ApprovalActionSpec;
  values?: Record<string, unknown>;
}

export function ApprovalItemContent({
  item,
  nowMs,
  scriptLabel,
  currentRunId,
  showStatusBadge = false,
  busy = false,
  onNavigateRun,
  onSubmitAction,
  onRequestConfirmAction,
  onRequestCancel,
  onValidationError,
}: {
  item: ApprovalPublicView;
  nowMs: number;
  scriptLabel?: string;
  currentRunId?: string;
  showStatusBadge?: boolean;
  busy?: boolean;
  onNavigateRun: (runId: string) => void;
  onSubmitAction: (payload: ApprovalActionSubmitPayload) => void;
  onRequestConfirmAction: (payload: ApprovalActionSubmitPayload) => void;
  onRequestCancel: (item: ApprovalPublicView) => void;
  onValidationError?: (message: string) => void;
}) {
  const { t, formatDateTime } = useI18n();
  const hasFields = Boolean(item.fields && item.fields.length > 0);
  const fieldsKey = useMemo(() => JSON.stringify(item.fields ?? []), [item.fields]);
  const fieldsRef = useRef(item.fields);
  fieldsRef.current = item.fields;

  const formContainerRef = useRef<HTMLDivElement | null>(null);
  const [formValues, setFormValues] = useState<ApprovalFormValues>(() =>
    buildInitialFieldValues(item.fields),
  );
  const [formErrors, setFormErrors] = useState<ApprovalFormErrors>({});

  // Reset form state only when approvalId or fields schema actually changes
  useEffect(() => {
    void item.approvalId;
    void fieldsKey;
    setFormValues(buildInitialFieldValues(fieldsRef.current));
    setFormErrors({});
  }, [item.approvalId, fieldsKey]);

  const handleFieldChange = (id: string, nextValue: unknown) => {
    setFormValues((prev) => ({ ...prev, [id]: nextValue }));
    setFormErrors((prev) => {
      if (!prev[id]) return prev;
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const handleActionClick = (action: ApprovalActionSpec) => {
    let valuesToSubmit: Record<string, unknown> | undefined;

    if (hasFields && item.fields && !action.skipValidation) {
      const check = validateApprovalFormFields(item.fields, formValues, t);
      if (!check.valid) {
        setFormErrors(check.errors);
        onValidationError?.(t("approvals.form.fixErrors"));
        const firstInvalid = item.fields.find((f) => Boolean(check.errors[f.id]));
        if (firstInvalid && formContainerRef.current) {
          const esc =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
              ? CSS.escape(firstInvalid.id)
              : firstInvalid.id.replace(/["\\]/g, "\\$&");
          const control = formContainerRef.current.querySelector<HTMLElement>(
            `[data-approval-field-control="${esc}"]`,
          );
          const fieldBox = formContainerRef.current.querySelector<HTMLElement>(
            `[data-approval-field-id="${esc}"]`,
          );
          (fieldBox ?? control)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          control?.focus?.();
        }
        return;
      }
      setFormErrors({});
      valuesToSubmit = check.normalized;
    }

    const needsConfirm = action.confirm ?? action.style === "danger";
    const payload: ApprovalActionSubmitPayload = {
      item,
      action,
      ...(valuesToSubmit ? { values: valuesToSubmit } : {}),
    };

    if (needsConfirm) {
      onRequestConfirmAction(payload);
    } else {
      onSubmitAction(payload);
    }
  };

  const chosenSpec = item.chosenAction
    ? item.actions.find((a) => a.id === item.chosenAction)
    : undefined;

  const { runId, triggeredRunId } = item;
  const showSourceRunBtn = Boolean(runId && runId !== currentRunId);
  const showTriggeredRunBtn = Boolean(triggeredRunId && triggeredRunId !== currentRunId);
  const showCancelBtn = item.status === "pending";

  return (
    <div className="pl-flex-col pl-gap-3">
      <div className="pl-row pl-justify-between pl-items-start pl-gap-2-5">
        <div className="pl-min-w-0 pl-flex-1">
          <div className="pl-row pl-gap-2 pl-flex-wrap">
            <span className="pl-font-semibold pl-text-md">{item.title}</span>
            <span className="pl-row pl-gap-1-5 pl-flex-nowrap pl-shrink-0">
              {showStatusBadge && (
                <Badge tone={statusTone(item.status)}>{t(`approvals.status.${item.status}`)}</Badge>
              )}
              <Badge tone="info">{t(`approvals.mode.${item.mode}`)}</Badge>
            </span>
          </div>
          <div className="pl-row muted pl-gap-3 pl-text-xs pl-mt-1 pl-flex-wrap">
            <span className="pl-row pl-gap-1-5">
              {item.status === "pending" ? (
                <>
                  <span
                    title={t("approvals.createdAt", {
                      time: formatDateTime(item.createdAt),
                    })}
                  >
                    <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    {formatRelativeCreated(item.createdAt, nowMs, t)}
                  </span>
                  <span aria-hidden="true">·</span>
                  {(() => {
                    const expiresRemaining = formatRemainingExpires(item.expiresAt, nowMs, t);
                    return (
                      <span
                        title={t("approvals.expiresAt", {
                          time: formatDateTime(item.expiresAt),
                        })}
                        style={
                          expiresRemaining.urgent
                            ? {
                                color: expiresRemaining.expired
                                  ? "var(--status-danger)"
                                  : "var(--status-warn)",
                                fontWeight: 500,
                              }
                            : undefined
                        }
                      >
                        {expiresRemaining.text}
                      </span>
                    );
                  })()}
                </>
              ) : (
                <>
                  <span>
                    <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    {t("approvals.createdAt", { time: formatDateTime(item.createdAt) })}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{t("approvals.expiresAt", { time: formatDateTime(item.expiresAt) })}</span>
                </>
              )}
            </span>
            {item.scriptId && (
              <span
                className={`pl-row pl-gap-1 pl-flex-nowrap pl-items-start pl-min-w-0 ${scriptLabel ? "" : "mono"}`}
                title={item.scriptId}
              >
                <FileCode2 size={12} style={{ flexShrink: 0, marginTop: 3 }} />
                <span className="pl-min-w-0">{scriptLabel ?? item.scriptId}</span>
              </span>
            )}
          </div>
        </div>

        {(showSourceRunBtn || showTriggeredRunBtn || showCancelBtn) && (
          <div className="pl-row pl-gap-1 pl-shrink-0 pl-approval-header-tools">
            {showSourceRunBtn && runId && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("approvals.sourceRun")}
                title={`${t("approvals.sourceRun")} (${runId})`}
                onClick={() => onNavigateRun(runId)}
              >
                <ExternalLink size={13} />
                <span className="pl-approval-header-tool-label">{t("approvals.sourceRun")}</span>
              </Button>
            )}
            {showTriggeredRunBtn && triggeredRunId && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("approvals.triggeredRun")}
                title={`${t("approvals.triggeredRun")} (${triggeredRunId})`}
                onClick={() => onNavigateRun(triggeredRunId)}
              >
                <ExternalLink size={13} />
                <span className="pl-approval-header-tool-label">{t("approvals.triggeredRun")}</span>
              </Button>
            )}
            {showCancelBtn && (
              <Button
                size="sm"
                variant="ghost"
                className="muted"
                disabled={busy}
                aria-label={t("approvals.cancelBtn")}
                title={t("approvals.cancelBtn")}
                onClick={() => onRequestCancel(item)}
              >
                <XCircle size={13} />
                <span className="pl-approval-header-tool-label">{t("approvals.cancelBtn")}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {item.body && (
        <div className="pl-approval-body">
          {splitApprovalBodySegments(item.body).map((seg) =>
            seg.type === "link" ? (
              <a
                key={`link-${seg.start}`}
                href={seg.href}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="pl-approval-body-link"
              >
                {seg.text}
              </a>
            ) : (
              <Fragment key={`text-${seg.start}`}>{seg.text}</Fragment>
            ),
          )}
        </div>
      )}

      {item.attachments && item.attachments.length > 0 && (
        <ApprovalAttachments
          approvalId={item.approvalId}
          attachments={item.attachments}
          isPending={item.status === "pending"}
          hasForm={item.status === "pending" && hasFields}
        />
      )}

      {item.status === "pending" ? (
        <>
          {hasFields && item.fields && (
            <div ref={formContainerRef}>
              <ApprovalFormFields
                fields={item.fields}
                values={formValues}
                errors={formErrors}
                disabled={busy}
                onChange={handleFieldChange}
              />
            </div>
          )}
          {item.actions.length > 0 && (
            <div className="pl-approval-actions">
              {item.actions.map((action) => (
                <Button
                  key={action.id}
                  size="sm"
                  variant={
                    action.style === "primary"
                      ? "primary"
                      : action.style === "danger"
                        ? "danger"
                        : "default"
                  }
                  disabled={busy}
                  onClick={() => handleActionClick(action)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="muted" style={{ fontSize: "var(--text-sm)" }}>
          {item.chosenAction && item.resolvedAt ? (
            <span>
              {t("approvals.resolvedSummary", {
                action: chosenSpec?.label ?? item.chosenAction,
                time: formatDateTime(item.resolvedAt),
              })}
            </span>
          ) : null}
          {item.note ? <div className="pl-mt-1">{item.note}</div> : null}
          <ApprovalResponseSummary fields={item.fields} responseValues={item.responseValues} />
        </div>
      )}
    </div>
  );
}
