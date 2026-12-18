import type { ApprovalActionSpec, ApprovalPublicView, ApprovalStatus } from "@pilot/contracts";
import { Clock, ExternalLink, FileCode2, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

        {(showSourceRunBtn || showTriggeredRunBtn) && (
          <div className="pl-row pl-gap-1-5 pl-shrink-0">
            {showSourceRunBtn && runId && (
              <Button size="sm" variant="ghost" onClick={() => onNavigateRun(runId)} title={runId}>
                <ExternalLink size={13} />
                {t("approvals.sourceRun")}
              </Button>
            )}
            {showTriggeredRunBtn && triggeredRunId && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onNavigateRun(triggeredRunId)}
                title={triggeredRunId}
              >
                <ExternalLink size={13} />
                {t("approvals.triggeredRun")}
              </Button>
            )}
          </div>
        )}
      </div>

      {item.body && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: 8,
            background: "var(--bg-sunken)",
            border: "1px solid var(--border-subtle)",
            fontSize: "var(--text-sm)",
            lineHeight: 1.55,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {item.body}
        </div>
      )}

      {item.attachments && item.attachments.length > 0 && (
        <ApprovalAttachments
          approvalId={item.approvalId}
          attachments={item.attachments}
          isPending={item.status === "pending"}
        />
      )}

      {item.status === "pending" ? (
        <>
          {hasFields && item.fields && (
            <ApprovalFormFields
              fields={item.fields}
              values={formValues}
              errors={formErrors}
              disabled={busy}
              onChange={handleFieldChange}
            />
          )}
          <div>
            <div className="pl-row pl-gap-2 pl-flex-wrap">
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
              <Button
                size="sm"
                variant="ghost"
                className="muted"
                disabled={busy}
                onClick={() => onRequestCancel(item)}
                style={{ marginLeft: "auto" }}
              >
                <XCircle size={13} />
                {t("approvals.cancelBtn")}
              </Button>
            </div>
          </div>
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
