import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Database,
  FolderArchive,
  HardDrive,
  Image as ImageIcon,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Skeleton,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { StorageHealthReport, ZombieScheduleReason } from "../../lib/api/types.js";
import { formatBytes } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export interface StorageHealthCardProps {
  refreshKey?: number;
}

export function StorageHealthCard({ refreshKey = 0 }: StorageHealthCardProps) {
  const { t, locale } = useI18n();
  const { pushToast, navigate } = useAppStore();

  const [report, setReport] = useState<StorageHealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reclaiming, setReclaiming] = useState(false);
  const [confirmReclaimOpen, setConfirmReclaimOpen] = useState(false);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getStorageHealth();
      setReport(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshKey;
    void loadHealth();
  }, [loadHealth, refreshKey]);

  const handleReclaim = async () => {
    if (reclaiming) return;
    setReclaiming(true);
    try {
      const res = await api.reclaimStorage({ pruneHistory: true });
      setReport(res.health);
      pushToast(
        t("settings.runtime.healthReclaimDone", {
          size: formatBytes(res.reclaimedBytes),
          runs: res.prunedRuns,
          artifacts: res.removedOrphanArtifacts + res.removedOrphanApprovals,
          kv: res.prunedExpiredKv,
        }),
        { tone: "success" },
      );
    } catch (err) {
      pushToast(t("settings.runtime.healthReclaimFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setReclaiming(false);
    }
  };

  const getZombieReasonLabel = (reason: ZombieScheduleReason) => {
    switch (reason) {
      case "empty_steps":
        return t("settings.runtime.zombieReason.empty_steps");
      case "missing_script":
        return t("settings.runtime.zombieReason.missing_script");
      case "disabled_script":
        return t("settings.runtime.zombieReason.disabled_script");
      case "missing_device":
        return t("settings.runtime.zombieReason.missing_device");
      case "disabled_device":
        return t("settings.runtime.zombieReason.disabled_device");
      case "stale_no_runs":
        return t("settings.runtime.zombieReason.stale_no_runs");
    }
  };

  const segments = report
    ? [
        {
          id: "sqlite",
          bytes: report.sqlite.totalBytes,
          color: "var(--accent-primary)",
          label: t("settings.runtime.healthSqliteLabel"),
        },
        {
          id: "artifacts",
          bytes: report.directories.artifacts.bytes,
          color: "var(--status-info)",
          label: t("settings.runtime.healthArtifactsLabel"),
        },
        {
          id: "approvals",
          bytes: report.directories.approvalAttachments.bytes,
          color: "var(--status-warn)",
          label: t("settings.runtime.healthApprovalsLabel"),
        },
        {
          id: "scripts",
          bytes: report.directories.scripts.bytes,
          color: "var(--status-success)",
          label: t("settings.runtime.healthScriptsLabel"),
        },
      ]
    : [];

  const totalBarBytes = Math.max(1, report?.totalTrackedBytes ?? 0);

  return (
    <>
      <Card
        title={t("settings.runtime.healthCard")}
        action={
          <Button
            size="sm"
            variant="primary"
            loading={reclaiming}
            disabled={loading || reclaiming || !report}
            onClick={() => setConfirmReclaimOpen(true)}
          >
            {!reclaiming && <Sparkles size={12} />} {t("settings.runtime.healthReclaimBtn")}
          </Button>
        }
      >
        {loading && !report ? (
          <Skeleton rows={4} />
        ) : loadError && !report ? (
          <ErrorState
            title={t("settings.runtime.healthLoadFailed")}
            detail={loadError}
            onRetry={() => void loadHealth()}
          />
        ) : report ? (
          <div className="pl-stack pl-stack-md">
            {/* 4 项磁盘占用明细 */}
            <div className="pl-grid pl-grid-kpi">
              <div className="pl-drawer-kv-cell">
                <div className="pl-row pl-gap-1 pl-drawer-kv-label">
                  <Database size={12} style={{ color: "var(--accent-primary)" }} />
                  <span>{t("settings.runtime.healthSqliteLabel")}</span>
                </div>
                <div className="pl-drawer-kv-val mono tabular">
                  {formatBytes(report.sqlite.totalBytes)}
                </div>
                <div className="muted pl-text-2xs pl-mt-0-5">
                  {report.sqlite.walBytes > 0
                    ? t("settings.runtime.healthSqliteWal", {
                        size: formatBytes(report.sqlite.walBytes),
                      })
                    : null}
                  {report.sqlite.walBytes > 0 && report.sqlite.reclaimableBytes > 0 ? " · " : null}
                  {report.sqlite.reclaimableBytes > 0
                    ? t("settings.runtime.healthSqliteReclaimable", {
                        size: formatBytes(report.sqlite.reclaimableBytes),
                      })
                    : null}
                </div>
              </div>

              <div className="pl-drawer-kv-cell">
                <div className="pl-row pl-gap-1 pl-drawer-kv-label">
                  <ImageIcon size={12} style={{ color: "var(--status-info)" }} />
                  <span>{t("settings.runtime.healthArtifactsLabel")}</span>
                </div>
                <div className="pl-drawer-kv-val mono tabular">
                  {formatBytes(report.directories.artifacts.bytes)}
                </div>
                <div className="muted pl-text-2xs pl-mt-0-5 tabular">
                  {t("settings.runtime.healthFilesCount", {
                    count: report.directories.artifacts.fileCount,
                  })}
                </div>
              </div>

              <div className="pl-drawer-kv-cell">
                <div className="pl-row pl-gap-1 pl-drawer-kv-label">
                  <HardDrive size={12} style={{ color: "var(--status-warn)" }} />
                  <span>{t("settings.runtime.healthApprovalsLabel")}</span>
                </div>
                <div className="pl-drawer-kv-val mono tabular">
                  {formatBytes(report.directories.approvalAttachments.bytes)}
                </div>
                <div className="muted pl-text-2xs pl-mt-0-5 tabular">
                  {t("settings.runtime.healthFilesCount", {
                    count: report.directories.approvalAttachments.fileCount,
                  })}
                </div>
              </div>

              <div className="pl-drawer-kv-cell">
                <div className="pl-row pl-gap-1 pl-drawer-kv-label">
                  <FolderArchive size={12} style={{ color: "var(--status-success)" }} />
                  <span>{t("settings.runtime.healthScriptsLabel")}</span>
                </div>
                <div className="pl-drawer-kv-val mono tabular">
                  {formatBytes(report.directories.scripts.bytes)}
                </div>
                <div className="muted pl-text-2xs pl-mt-0-5 tabular">
                  {t("settings.runtime.healthFilesCount", {
                    count: report.directories.scripts.fileCount,
                  })}
                </div>
              </div>
            </div>

            {/* 空间分布条 + 行数摘要 */}
            <div className="pl-stack pl-stack-xs">
              <div
                style={{
                  display: "flex",
                  width: "100%",
                  height: 8,
                  borderRadius: 999,
                  overflow: "hidden",
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
                aria-hidden="true"
              >
                {segments.map((seg) => {
                  const pct = (seg.bytes / totalBarBytes) * 100;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={seg.id}
                      title={`${seg.label}: ${formatBytes(seg.bytes)}`}
                      style={{
                        width: `${Math.max(pct, 1.5)}%`,
                        background: seg.color,
                      }}
                    />
                  );
                })}
              </div>
              <div className="pl-between pl-gap-2 pl-flex-wrap pl-text-xs muted">
                <span className="mono tabular">
                  {t("settings.runtime.healthTotalTracked", {
                    size: formatBytes(report.totalTrackedBytes),
                  })}
                </span>
              </div>
            </div>

            {/* 本地数据库记录明细 */}
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div className="pl-between pl-gap-2 pl-flex-wrap">
                <strong className="pl-text-sm">{t("settings.runtime.healthDbRecordsTitle")}</strong>
                {report.tables.expiredKvEntries > 0 && (
                  <Badge tone="warn">
                    {t("settings.runtime.healthDbExpiredKv", {
                      count: report.tables.expiredKvEntries,
                    })}
                  </Badge>
                )}
              </div>
              <div className="pl-row pl-flex-wrap pl-gap-2">
                {[
                  {
                    id: "runs",
                    label: t("settings.runtime.healthDbRuns"),
                    count: report.tables.runs,
                  },
                  {
                    id: "events",
                    label: t("settings.runtime.healthDbEvents"),
                    count: report.tables.runEvents,
                  },
                  {
                    id: "artifacts",
                    label: t("settings.runtime.healthDbArtifacts"),
                    count: report.tables.runArtifacts,
                  },
                  {
                    id: "kv",
                    label: t("settings.runtime.healthDbKv"),
                    count: report.tables.kvEntries,
                  },
                  {
                    id: "audit",
                    label: t("settings.runtime.healthDbAudit"),
                    count: report.tables.auditLogs,
                  },
                ].map((item) => (
                  <div
                    key={item.id}
                    className="pl-row pl-gap-1-5 pl-text-xs"
                    style={{
                      padding: "4px 10px",
                      borderRadius: 6,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <span className="muted">{item.label}</span>
                    <strong className="mono tabular">
                      {t("settings.runtime.healthDbCountUnit", {
                        count: item.count.toLocaleString(locale),
                      })}
                    </strong>
                  </div>
                ))}
              </div>
            </div>

            {/* 异常定时计划检查 */}
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div className="pl-between pl-gap-2 pl-flex-wrap">
                <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                  {report.schedules.zombieCount > 0 ? (
                    <AlertTriangle
                      size={14}
                      style={{ color: "var(--status-warn)" }}
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      size={14}
                      style={{ color: "var(--status-success)" }}
                      aria-hidden="true"
                    />
                  )}
                  <strong className="pl-text-sm">
                    {t("settings.runtime.healthSchedulesTitle")}
                  </strong>
                  {report.schedules.zombieCount > 0 ? (
                    <Badge tone="warn">
                      {t("settings.runtime.healthSchedulesWarnCount", {
                        count: report.schedules.zombieCount,
                      })}
                    </Badge>
                  ) : (
                    <Badge tone={report.schedules.enabledCount > 0 ? "success" : "neutral"}>
                      {report.schedules.enabledCount > 0
                        ? t("settings.runtime.healthSchedulesOk", {
                            count: report.schedules.enabledCount,
                          })
                        : t("settings.runtime.healthSchedulesNone")}
                    </Badge>
                  )}
                </div>
                <Button size="sm" variant="ghost" onClick={() => navigate("schedules")}>
                  {t("settings.runtime.healthSchedulesManageBtn")} <ArrowUpRight size={12} />
                </Button>
              </div>

              {report.schedules.zombies.length > 0 && (
                <div className="pl-stack pl-stack-xs">
                  {report.schedules.zombies.map((z) => (
                    <div
                      key={z.scheduleId}
                      className="pl-between pl-gap-2 pl-flex-wrap"
                      style={{
                        padding: "6px 8px",
                        borderRadius: 6,
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "var(--text-xs)",
                      }}
                    >
                      <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-min-w-0">
                        <span className="pl-font-semibold">{z.label}</span>
                        <Badge tone="warn">{getZombieReasonLabel(z.reason)}</Badge>
                        {z.detail && <span className="muted mono">{z.detail}</span>}
                      </div>
                      <span className="muted pl-text-2xs tabular pl-shrink-0">
                        {z.lastFiredAt
                          ? t("settings.runtime.zombieLastFired", {
                              date: new Date(z.lastFiredAt).toLocaleDateString(locale),
                            })
                          : t("settings.runtime.zombieNeverFired")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Card>

      <ConfirmDialog
        open={confirmReclaimOpen}
        title={t("settings.runtime.healthReclaimConfirmTitle")}
        message={t("settings.runtime.healthReclaimConfirmMsg")}
        confirmLabel={t("settings.runtime.healthReclaimBtn")}
        onConfirm={() => void handleReclaim()}
        onClose={() => setConfirmReclaimOpen(false)}
      />
    </>
  );
}
