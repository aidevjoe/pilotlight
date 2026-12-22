import { Camera, ChevronRight, Paperclip } from "lucide-react";
import type { RunSummaryItem } from "../../lib/api/types.js";
import { type Locale, useI18n } from "../../lib/i18n/index.js";
import {
  formatDuration,
  formatRunKind,
  formatRunStatus,
  formatRunTarget,
} from "../../lib/labels.js";
import { Badge, Button } from "../ui/index.js";
import type { RunDetailDrawerTab } from "./RunDetailDrawer.js";
import { extractInlineOutputEntries } from "./RunOutputPanel.js";

export interface RunHistoryTableProps {
  runs: readonly RunSummaryItem[];
  deviceNameMap: ReadonlyMap<string, string>;
  waitingApprovalRunIds?: ReadonlySet<string>;
  onSelectRun: (run: RunSummaryItem, tab: RunDetailDrawerTab) => void;
}

const mobileSameYearFormatters = new Map<Locale, Intl.DateTimeFormat>();
const mobileOtherYearFormatters = new Map<Locale, Intl.DateTimeFormat>();

function formatMobileRunTime(
  ts: number | undefined,
  locale: Locale,
  formatTime: (value?: string | number | Date | null) => string,
): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return formatTime(d);
  }
  if (d.getFullYear() === now.getFullYear()) {
    let fmt = mobileSameYearFormatters.get(locale);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
      mobileSameYearFormatters.set(locale, fmt);
    }
    return fmt.format(d);
  }
  let fmt = mobileOtherYearFormatters.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    mobileOtherYearFormatters.set(locale, fmt);
  }
  return fmt.format(d);
}

export function RunHistoryTable({
  runs,
  deviceNameMap,
  waitingApprovalRunIds,
  onSelectRun,
}: RunHistoryTableProps) {
  const { locale, t, formatDateTime, formatTime } = useI18n();

  const resolveStatus = (r: RunSummaryItem) => {
    const isWaitingApproval =
      r.status === "running" && Boolean(waitingApprovalRunIds?.has(r.runId));
    const st = isWaitingApproval
      ? { tone: "warn" as const, label: t("dashboard.waitingApprovalBadge") }
      : formatRunStatus(r.status);
    return { isWaitingApproval, st };
  };

  const renderRunRow = (r: RunSummaryItem) => {
    const { isWaitingApproval, st } = resolveStatus(r);
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    return (
      <tr
        key={r.runId}
        tabIndex={0}
        style={{ cursor: "pointer" }}
        onClick={() => onSelectRun(r, "overview")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectRun(r, "overview");
          }
        }}
      >
        <td>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <span>{r.label}</span>
            {r.artifactCount ? (
              <Badge tone="neutral">
                <Paperclip size={10} /> {r.artifactCount}
              </Badge>
            ) : null}
          </div>
          {(() => {
            if (r.summary.headline) {
              return (
                <div
                  className="muted truncate pl-text-xs"
                  style={{ marginTop: 2, maxWidth: 420 }}
                  title={r.summary.headline}
                >
                  {r.summary.headline}
                </div>
              );
            }
            const kvs = extractInlineOutputEntries(r.output, 4);
            if (kvs.length === 0) return null;
            return (
              <div className="pl-output-inline-list">
                {kvs.map(([k, v]) => (
                  <span key={k} className="pl-output-pill mono">
                    <span className="pl-output-pill-key">{k}</span>
                    <span className="pl-output-pill-val">{v}</span>
                  </span>
                ))}
              </div>
            );
          })()}
        </td>
        <td>{formatRunTarget(r, deviceNameMap)}</td>
        <td>{formatRunKind(r.runKind)}</td>
        <td>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <Badge tone={st.tone} dot={isWaitingApproval} pulse={isWaitingApproval}>
              {st.label}
            </Badge>
            {r.summary.hasFailureSnapshot && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                className="pl-text-danger"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRun(r, "replay");
                }}
              >
                <Camera size={13} />
              </Button>
            )}
          </div>
        </td>
        <td className="tabular muted">{formatDuration(dur)}</td>
        <td className="tabular muted">{formatDateTime(r.startedAt)}</td>
        <td style={{ width: 32, textAlign: "right" }}>
          <ChevronRight size={15} className="muted" aria-hidden="true" />
        </td>
      </tr>
    );
  };

  const renderMobileRunCard = (r: RunSummaryItem) => {
    const { isWaitingApproval, st } = resolveStatus(r);
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    const kvs = extractInlineOutputEntries(r.output, 3);
    return (
      <div key={r.runId} className="pl-run-mobile-card">
        <div className="pl-run-mobile-head">
          <div className="pl-run-mobile-title-wrap">
            <button
              type="button"
              className="pl-run-mobile-trigger"
              onClick={() => onSelectRun(r, "overview")}
            >
              {r.label}
            </button>
            {r.artifactCount ? (
              <span className="pl-run-mobile-artifact">
                <Paperclip size={11} aria-hidden="true" />
                {r.artifactCount}
              </span>
            ) : null}
          </div>
          <div className="pl-row pl-gap-1-5 pl-shrink-0 pl-items-center">
            {r.summary.hasFailureSnapshot && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                className="pl-text-danger pl-run-mobile-replay"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRun(r, "replay");
                }}
              >
                <Camera size={13} />
              </Button>
            )}
            <span className="pl-fleet-last-run-status" data-tone={st.tone}>
              <span
                className="pl-fleet-last-run-dot"
                data-pulse={isWaitingApproval ? "true" : undefined}
                aria-hidden="true"
              />
              <span>{st.label}</span>
            </span>
            <ChevronRight size={14} className="muted" aria-hidden="true" />
          </div>
        </div>

        {r.summary.headline ? (
          <div className="muted truncate pl-text-xs" title={r.summary.headline}>
            {r.summary.headline}
          </div>
        ) : kvs.length > 0 ? (
          <div className="pl-output-inline-list">
            {kvs.map(([k, v]) => (
              <span key={k} className="pl-output-pill mono">
                <span className="pl-output-pill-key">{k}</span>
                <span className="pl-output-pill-val">{v}</span>
              </span>
            ))}
          </div>
        ) : null}

        <div className="pl-run-mobile-meta">
          <span className="truncate">
            {formatRunTarget(r, deviceNameMap)} · {formatRunKind(r.runKind)}
          </span>
          <span className="tabular pl-shrink-0">
            {formatDuration(dur)} · {formatMobileRunTime(r.startedAt, locale, formatTime)}
          </span>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="pl-table-wrap pl-desktop-table">
        <table className="pl-table">
          <thead>
            <tr>
              <th>{t("history.colTask")}</th>
              <th>{t("history.colDevice")}</th>
              <th>{t("history.colKind")}</th>
              <th>{t("history.colStatus")}</th>
              <th>{t("history.colDuration")}</th>
              <th>{t("history.colStartedAt")}</th>
              <th style={{ width: 32 }} aria-label={t("history.colActions")} />
            </tr>
          </thead>
          <tbody>{runs.map((r) => renderRunRow(r))}</tbody>
        </table>
      </div>

      <div className="pl-mobile-cards">{runs.map((r) => renderMobileRunCard(r))}</div>
    </>
  );
}
