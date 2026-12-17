import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Modal,
  PageHeader,
  Skeleton,
  ToggleSwitch,
} from "../components/ui/index.js";
import {
  api,
  type MarketSearchHitItem,
  type MarketSourceItem,
  type ScriptListItem,
} from "../lib/api/client.js";
import { useAuth } from "../lib/auth-context.js";
import { type StaticMessageKey, useI18n } from "../lib/i18n/index.js";
import { resolveEffectiveMarketHit } from "../lib/market-compat.js";
import { compareSemver } from "../lib/semver.js";
import { useAppStore } from "../lib/store.js";

const RISK_LABEL_KEYS: Record<string, StaticMessageKey> = {
  low: "market.risk.low",
  medium: "market.risk.medium",
  high: "market.risk.high",
};

function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function normalizeClientLocation(kind: "local" | "http", raw: string): string {
  const trimmed = raw.trim();
  if (kind === "local") {
    const stripped = trimmed.replace(/\/+$/, "");
    return stripped || (trimmed.startsWith("/") ? "/" : "");
  }
  try {
    return new URL(trimmed).toString();
  } catch {
    return trimmed;
  }
}

const RISK_ORDER: Record<string, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const MARKET_PAGE_SIZES = [12, 24, 48] as const;

function buildPaginationItems(
  current: number,
  total: number,
): Array<number | "ellipsis-left" | "ellipsis-right"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const items: Array<number | "ellipsis-left" | "ellipsis-right"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push("ellipsis-left");
  for (let p = start; p <= end; p += 1) items.push(p);
  if (end < total - 1) items.push("ellipsis-right");
  items.push(total);
  return items;
}

let marketPageCache: {
  sources: MarketSourceItem[];
  hits: MarketSearchHitItem[];
  installedScripts: ScriptListItem[];
} | null = null;

export function MarketPage() {
  const { t } = useI18n();
  const { canFetchProtected } = useAuth();
  const { isHeadlessMode, pushToast, navigate, clearScriptUpdate } = useAppStore();
  const [sources, setSources] = useState<MarketSourceItem[]>(() => marketPageCache?.sources ?? []);
  const [hits, setHits] = useState<MarketSearchHitItem[]>(() => marketPageCache?.hits ?? []);
  const [installedScripts, setInstalledScripts] = useState<ScriptListItem[]>(
    () => marketPageCache?.installedScripts ?? [],
  );
  const [query, setQuery] = useState("");
  const [maxRisk, setMaxRisk] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | "android" | "ios" | "headless">(() =>
    isHeadlessMode ? "headless" : "",
  );
  const [platformFilterTouched, setPlatformFilterTouched] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(24);
  const listTopRef = useRef<HTMLDivElement | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(() => marketPageCache === null);
  const [hitsLoading, setHitsLoading] = useState(() => marketPageCache === null);
  const [refreshing, setRefreshing] = useState(false);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);

  const [srcModal, setSrcModal] = useState(false);
  const [editingSource, setEditingSource] = useState(false);
  const [srcId, setSrcId] = useState("");
  const [srcName, setSrcName] = useState("");
  const [srcKind, setSrcKind] = useState<"local" | "http">("http");
  const [srcLoc, setSrcLoc] = useState("");
  const [srcEnabled, setSrcEnabled] = useState(true);
  const [savingSource, setSavingSource] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [srcLocError, setSrcLocError] = useState<string | null>(null);
  const srcLocInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmOverwriteHit, setConfirmOverwriteHit] = useState<MarketSearchHitItem | null>(null);
  const [confirmSensitiveHit, setConfirmSensitiveHit] = useState<MarketSearchHitItem | null>(null);
  const [confirmDeleteSource, setConfirmDeleteSource] = useState<MarketSourceItem | null>(null);
  const [expandedPkgKeys, setExpandedPkgKeys] = useState<Set<string>>(() => new Set());

  const togglePkgDetails = (key: string) => {
    setExpandedPkgKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const load = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      const forceRefresh = opts?.forceRefresh === true;
      if (forceRefresh) {
        setRefreshing(true);
      }

      const fastSourcesPromise = !forceRefresh
        ? api
            .listMarketSources({ probe: false })
            .then((sRes) => {
              setSources((prev) => {
                if (prev.length === 0) return sRes.items;
                const prevById = new Map(prev.map((item) => [item.id, item]));
                return sRes.items.map((item) => {
                  const existing = prevById.get(item.id);
                  return item.status === undefined && existing?.status
                    ? {
                        ...item,
                        status: existing.status,
                        packageCount: existing.packageCount,
                        error: existing.error,
                      }
                    : item;
                });
              });
              setSourcesLoading(false);
            })
            .catch(() => {
              setSourcesLoading(false);
            })
        : Promise.resolve();

      setLoadError(null);
      try {
        const [hRes, scRes] = await Promise.all([
          api.searchMarket({ refresh: forceRefresh }),
          api.listScripts(),
        ]);
        setHits(hRes.items);
        setInstalledScripts(scRes.items);
        setHitsLoading(false);
        const probedSources = await api.listMarketSources();
        setSources(probedSources.items);
        setSourcesLoading(false);
        marketPageCache = {
          sources: probedSources.items,
          hits: hRes.items,
          installedScripts: scRes.items,
        };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        setLoadError(detail);
        pushToast(t("market.loadFailed"), { tone: "danger", detail });
        setHitsLoading(false);
        api
          .listMarketSources()
          .then((probed) => setSources(probed.items))
          .catch(() => undefined)
          .finally(() => setSourcesLoading(false));
      } finally {
        await fastSourcesPromise;
        if (forceRefresh) {
          setRefreshing(false);
        }
      }
    },
    [pushToast, t],
  );

  const installedMap = useMemo(
    () => new Map(installedScripts.map((s) => [s.scriptId, s])),
    [installedScripts],
  );

  const filteredHits = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const maxRiskRank = maxRisk ? (RISK_ORDER[maxRisk] ?? 99) : 99;
    return hits.filter((hit) => {
      if (needle) {
        const hay =
          `${hit.entry.id} ${hit.entry.name} ${hit.entry.description} ${hit.entry.author} ${(hit.entry.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      const resolved = resolveEffectiveMarketHit(hit);
      if (maxRisk && (RISK_ORDER[resolved.effectiveRiskLevel] ?? 99) > maxRiskRank) {
        return false;
      }
      if (platformFilter) {
        const plats = hit.entry.platforms ?? [];
        if (!plats.includes(platformFilter)) return false;
      }
      return true;
    });
  }, [hits, maxRisk, platformFilter, query]);

  const totalPages = Math.max(1, Math.ceil(filteredHits.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedHits = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredHits.slice(start, start + pageSize);
  }, [filteredHits, safePage, pageSize]);
  const paginationItems = useMemo(
    () => buildPaginationItems(safePage, totalPages),
    [safePage, totalPages],
  );
  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      setPage(clamped);
      listTopRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
    [totalPages],
  );

  useEffect(() => {
    if (isHeadlessMode && !platformFilterTouched) {
      setPlatformFilter("headless");
    }
  }, [isHeadlessMode, platformFilterTouched]);

  useEffect(() => {
    if (!canFetchProtected) {
      marketPageCache = null;
      setSources([]);
      setHits([]);
      setInstalledScripts([]);
      return;
    }
    void load();
  }, [canFetchProtected, load]);

  const openCreateSource = () => {
    setEditingSource(false);
    setSrcId(`src-${Date.now().toString(36)}`);
    setSrcName(t("market.defaultSourceName"));
    setSrcKind("http");
    setSrcLoc("");
    setSrcLocError(null);
    setSrcEnabled(true);
    setSrcModal(true);
  };

  const openEditSource = (s: MarketSourceItem) => {
    setEditingSource(true);
    setSrcId(s.id);
    setSrcName(s.name);
    setSrcKind(s.kind);
    setSrcLoc(s.location);
    setSrcLocError(null);
    setSrcEnabled(s.enabled);
    setSrcModal(true);
  };

  const saveSource = async () => {
    if (savingSource) return;
    const cleanId = srcId.trim();
    const cleanLoc = srcLoc.trim();
    if (!cleanId || !cleanLoc) {
      setSrcLocError(t("market.errSourceRequired"));
      srcLocInputRef.current?.focus();
      return;
    }
    if (srcKind === "http" && !safeExternalUrl(cleanLoc)) {
      setSrcLocError(t("market.errInvalidHttpUrl"));
      srcLocInputRef.current?.focus();
      return;
    }
    setSrcLocError(null);
    const normalizedInput = normalizeClientLocation(srcKind, cleanLoc);
    const duplicate = sources.find(
      (s) =>
        s.id !== cleanId &&
        s.kind === srcKind &&
        normalizeClientLocation(s.kind, s.location) === normalizedInput,
    );
    if (duplicate) {
      pushToast(t("market.errDuplicate"), {
        tone: "warn",
        detail: t("market.errDuplicateDetail", {
          name: duplicate.name,
          location: duplicate.location,
        }),
      });
      return;
    }
    setSavingSource(true);
    try {
      await api.saveMarketSource({
        id: cleanId,
        name: srcName.trim() || cleanId,
        kind: srcKind,
        location: cleanLoc,
        enabled: srcEnabled,
      });
      pushToast(editingSource ? t("market.sourceUpdated") : t("market.sourceAdded"), {
        tone: "success",
      });
      setSrcModal(false);
      await load();
    } catch (err) {
      pushToast(t("market.saveSourceFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingSource(false);
    }
  };

  const toggleSourceEnabled = async (s: MarketSourceItem, next: boolean) => {
    if (busySourceId) return;
    setBusySourceId(s.id);
    try {
      await api.saveMarketSource({ ...s, enabled: next });
      pushToast(
        next
          ? t("market.sourceEnabled", { name: s.name })
          : t("market.sourceDisabled", { name: s.name }),
        { tone: "info" },
      );
      await load();
    } catch (err) {
      pushToast(t("market.toggleSourceFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setBusySourceId(null);
    }
  };

  const installPkg = async (hit: MarketSearchHitItem, confirmUnsafe = false) => {
    const resolved = resolveEffectiveMarketHit(hit);
    if (resolved.isCompletelyIncompatible) return;
    const targetVersion = resolved.effectiveVersion;
    const key = `${hit.sourceId}:${hit.entry.id}:${targetVersion}`;
    if (installingKey) return;
    setInstallingKey(key);
    try {
      const res = await api.installMarketPackage({
        packageId: hit.entry.id,
        version: targetVersion,
        sourceId: hit.sourceId,
        confirmUnsafe,
      });
      clearScriptUpdate(hit.entry.id);
      if (res.upgraded && res.previousVersion) {
        pushToast(t("market.upgradedToast", { name: hit.entry.name, version: targetVersion }), {
          tone: "success",
          detail: resolved.fallbackRelease
            ? t("market.upgradedFallbackDetail", {
                prev: res.previousVersion,
                fallback: targetVersion,
                latest: hit.entry.version,
                required: resolved.requiredPilotVersion ?? "-",
              })
            : t("market.upgradedDetail", { prev: res.previousVersion }),
        });
      } else {
        pushToast(t("market.installedToast", { name: hit.entry.name }), {
          tone: "success",
          detail: resolved.fallbackRelease
            ? t("market.fallbackInstalledDetail", {
                fallback: targetVersion,
                latest: hit.entry.version,
                required: resolved.requiredPilotVersion ?? "-",
              })
            : undefined,
        });
      }
      const scRes = await api.listScripts();
      setInstalledScripts(scRes.items);
      if (marketPageCache) {
        marketPageCache = { ...marketPageCache, installedScripts: scRes.items };
      }
    } catch (err) {
      pushToast(t("market.installFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setInstallingKey(null);
    }
  };

  return (
    <>
      <PageHeader
        title={t("market.title")}
        subtitle={t("market.subtitle")}
        actions={
          <>
            <Button onClick={() => navigate("automation", "installed")}>
              {t("market.viewInstalledBtn")}
            </Button>
            <Button onClick={openCreateSource}>
              <Plus size={14} /> {t("market.addSourceBtn")}
            </Button>
          </>
        }
      />

      <Card
        title={
          <span className="pl-row pl-gap-2">
            <span>{t("market.searchCardTitle")}</span>
            {!hitsLoading && hits.length > 0 && (
              <Badge tone="neutral">
                {filteredHits.length === hits.length
                  ? String(hits.length)
                  : `${filteredHits.length} / ${hits.length}`}
              </Badge>
            )}
          </span>
        }
        action={
          <div className="pl-market-toolbar">
            <div className="pl-market-search-wrap">
              <Search size={14} className="muted pl-market-search-icon" />
              <input
                className="pl-input pl-market-search-input"
                aria-label={t("market.searchAria")}
                placeholder={t("market.searchPlaceholder")}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <select
              className="pl-select pl-market-risk-select"
              aria-label={t("market.platformAria")}
              value={platformFilter}
              onChange={(e) => {
                setPlatformFilterTouched(true);
                setPlatformFilter(e.target.value as "" | "android" | "ios" | "headless");
                setPage(1);
              }}
            >
              <option value="">{t("market.platformAll")}</option>
              {!isHeadlessMode && (
                <>
                  <option value="android">Android</option>
                  <option value="ios">iOS</option>
                </>
              )}
              <option value="headless">{t("schedules.headlessBadge")}</option>
            </select>
            <select
              className="pl-select pl-market-risk-select"
              aria-label={t("market.riskAria")}
              value={maxRisk}
              onChange={(e) => {
                setMaxRisk(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t("market.riskAll")}</option>
              <option value="low">{t("market.riskLowOnly")}</option>
              <option value="medium">{t("market.riskLowMedium")}</option>
            </select>
            <Button
              className="pl-market-refresh-btn"
              loading={refreshing}
              onClick={() => void load({ forceRefresh: true })}
            >
              <RefreshCw size={13} /> {refreshing ? t("common.refreshing") : t("common.refresh")}
            </Button>
          </div>
        }
      >
        {hitsLoading ? (
          <Skeleton rows={4} />
        ) : loadError && hits.length === 0 ? (
          <ErrorState
            title={t("market.loadFailedTitle")}
            detail={loadError}
            onRetry={() => void load({ forceRefresh: true })}
          />
        ) : filteredHits.length === 0 ? (
          <EmptyState
            title={t("market.hitsEmptyTitle")}
            detail={t("market.hitsEmptyDetail")}
            action={
              hits.length > 0 ? (
                <Button
                  onClick={() => {
                    setQuery("");
                    setMaxRisk("");
                    setPlatformFilter("");
                    setPlatformFilterTouched(true);
                    setPage(1);
                  }}
                >
                  {t("market.resetFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div ref={listTopRef} />
            <div className="pl-grid pl-grid-2">
              {pagedHits.map((hit) => {
                const installed = installedMap.get(hit.entry.id);
                const resolved = resolveEffectiveMarketHit(hit);
                const isUpgrade =
                  !resolved.isCompletelyIncompatible &&
                  installed !== undefined &&
                  compareSemver(resolved.effectiveVersion, installed.version) > 0;
                const riskKey = RISK_LABEL_KEYS[resolved.effectiveRiskLevel];
                const hitKey = `${hit.sourceId}:${hit.entry.id}:${hit.entry.version}`;
                const installKey = `${hit.sourceId}:${hit.entry.id}:${resolved.effectiveVersion}`;
                const isInstallingThis = installingKey === installKey;
                const hasSensitive = resolved.effectiveSensitivePermissions.length > 0;
                const isExpanded = expandedPkgKeys.has(hitKey);
                const authorHref = safeExternalUrl(hit.entry.authorUrl);
                const repoHref = safeExternalUrl(hit.entry.repository);
                const platforms =
                  hit.entry.platforms && hit.entry.platforms.length > 0 ? hit.entry.platforms : [];
                const metaItems: Array<{ key: string; node: React.ReactNode }> = [];
                if (hit.entry.targetApp?.name) {
                  metaItems.push({ key: "app", node: <span>{hit.entry.targetApp.name}</span> });
                }
                if ((hit.entry.entriesCount ?? 0) > 1) {
                  metaItems.push({
                    key: "entries",
                    node: (
                      <span>
                        {t("market.entriesCount", { count: hit.entry.entriesCount ?? 0 })}
                      </span>
                    ),
                  });
                }
                if (hit.entry.author) {
                  metaItems.push({
                    key: "author",
                    node: authorHref ? (
                      <a
                        href={authorHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pl-market-pkg-link"
                      >
                        {hit.entry.author}
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{hit.entry.author}</span>
                    ),
                  });
                }
                if (repoHref) {
                  metaItems.push({
                    key: "repo",
                    node: (
                      <a
                        href={repoHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pl-market-pkg-link"
                      >
                        {t("market.sourceLink")}
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    ),
                  });
                }
                const isIncompatibleHeadless =
                  isHeadlessMode && platforms.length > 0 && !platforms.includes("headless");
                return (
                  <div key={hitKey} className="pl-market-pkg-card">
                    <div className="pl-market-pkg-head">
                      <div className="pl-market-pkg-title-group">
                        <strong className="pl-market-pkg-name">{hit.entry.name}</strong>
                        <span className="pl-market-pkg-ver mono">v{hit.entry.version}</span>
                        {resolved.isCompletelyIncompatible && (
                          <span
                            title={t("market.incompatiblePilotHint", {
                              required: resolved.requiredPilotVersion ?? "-",
                              current: resolved.currentPilotVersion ?? "-",
                            })}
                          >
                            <Badge tone="danger">
                              {t("market.incompatiblePilotBadge", {
                                required: resolved.requiredPilotVersion ?? "-",
                              })}
                            </Badge>
                          </span>
                        )}
                        {!resolved.isLatestCompatible && resolved.fallbackRelease && (
                          <span
                            title={t("market.fallbackReleaseHint", {
                              latest: hit.entry.version,
                              required: resolved.requiredPilotVersion ?? "-",
                              current: resolved.currentPilotVersion ?? "-",
                              fallback: resolved.fallbackRelease.version,
                            })}
                          >
                            <Badge tone="warn">
                              {t("market.fallbackReleaseBadge", {
                                version: resolved.fallbackRelease.version,
                              })}
                            </Badge>
                          </span>
                        )}
                        {isIncompatibleHeadless && (
                          <span title={t("market.fullModeOnlyHint")}>
                            <Badge tone="warn">{t("market.fullModeOnlyBadge")}</Badge>
                          </span>
                        )}
                      </div>
                      {installed && isUpgrade ? (
                        <Badge tone="info">
                          {t("market.upgradeAvailable", {
                            from: installed.version,
                            to: resolved.effectiveVersion,
                          })}
                        </Badge>
                      ) : installed ? (
                        <Badge tone="success">
                          {t("market.installedBadge", { version: installed.version })}
                        </Badge>
                      ) : null}
                    </div>

                    {hit.entry.description && (
                      <div className="pl-market-pkg-desc" title={hit.entry.description}>
                        {hit.entry.description}
                      </div>
                    )}

                    {(platforms.length > 0 || metaItems.length > 0) && (
                      <div className="pl-market-pkg-meta">
                        {platforms.length > 0 && (
                          <span className="pl-market-pkg-platforms">
                            {platforms.map((p) => (
                              <span key={p} className="pl-market-platform-chip" data-platform={p}>
                                {p === "ios"
                                  ? "iOS"
                                  : p === "headless"
                                    ? t("schedules.headlessBadge")
                                    : "Android"}
                              </span>
                            ))}
                          </span>
                        )}
                        {metaItems.map((item, idx) => (
                          <span
                            key={item.key}
                            className="pl-inline-flex pl-items-center pl-gap-1-5"
                          >
                            {idx > 0 && <span className="pl-market-pkg-meta-sep">·</span>}
                            {item.node}
                          </span>
                        ))}
                      </div>
                    )}

                    {isExpanded && (
                      <div className="pl-market-pkg-details">
                        <div className="pl-market-pkg-details-meta mono">
                          <span>ID: {hit.entry.id}</span>
                          <span className="pl-market-pkg-meta-sep">·</span>
                          <span>{riskKey ? t(riskKey) : resolved.effectiveRiskLevel}</span>
                          {resolved.fallbackRelease ? (
                            <>
                              {resolved.effectiveMinPilotVersion && (
                                <>
                                  <span className="pl-market-pkg-meta-sep">·</span>
                                  <span>
                                    {t("market.minPilotVersionMeta", {
                                      version: resolved.effectiveMinPilotVersion,
                                    })}
                                  </span>
                                </>
                              )}
                              {resolved.requiredPilotVersion && (
                                <>
                                  <span className="pl-market-pkg-meta-sep">·</span>
                                  <span>
                                    {t("market.latestMinPilotVersionMeta", {
                                      latest: hit.entry.version,
                                      version: resolved.requiredPilotVersion,
                                    })}
                                  </span>
                                </>
                              )}
                            </>
                          ) : (
                            hit.entry.minPilotVersion && (
                              <>
                                <span className="pl-market-pkg-meta-sep">·</span>
                                <span>
                                  {t("market.minPilotVersionMeta", {
                                    version: hit.entry.minPilotVersion,
                                  })}
                                </span>
                              </>
                            )
                          )}
                        </div>
                        {resolved.effectivePermissions.length > 0 && (
                          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                            {resolved.effectivePermissions.map((p) => (
                              <Badge
                                key={p}
                                tone={
                                  resolved.effectiveSensitivePermissions.includes(p)
                                    ? "warn"
                                    : "neutral"
                                }
                              >
                                {p}
                              </Badge>
                            ))}
                          </div>
                        )}
                        {((hit.entry.allowedEnv && hit.entry.allowedEnv.length > 0) ||
                          hit.entry.accountEnv) && (
                          <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-items-center">
                            <span className="muted pl-text-xs">
                              {t("market.envAllowlistLabel")}:
                            </span>
                            {Array.from(
                              new Set([
                                ...(hit.entry.accountEnv ? [hit.entry.accountEnv] : []),
                                ...(hit.entry.allowedEnv ?? []),
                              ]),
                            ).map((envName) => {
                              const isAccountEnv = hit.entry.accountEnv === envName;
                              return (
                                <Badge key={envName} tone={isAccountEnv ? "amber" : "info"}>
                                  {isAccountEnv
                                    ? `${envName} · ${t("market.accountEnvTag")}`
                                    : envName}
                                </Badge>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="pl-market-pkg-foot">
                      <button
                        type="button"
                        className="pl-market-pkg-perm-toggle"
                        data-sensitive={hasSensitive ? "true" : "false"}
                        aria-expanded={isExpanded}
                        onClick={() => togglePkgDetails(hitKey)}
                      >
                        {hasSensitive ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}
                        <span>
                          {hasSensitive ? t("market.sensitivePerms") : t("market.normalPerms")}
                        </span>
                        {resolved.effectivePermissions.length > 0 && (
                          <span className="pl-market-pkg-perm-count">
                            ({resolved.effectivePermissions.length})
                          </span>
                        )}
                        <ChevronDown size={13} className="pl-market-pkg-chevron" />
                      </button>

                      <Button
                        size="sm"
                        className="pl-market-pkg-action"
                        variant={
                          resolved.isCompletelyIncompatible || (installed && !isUpgrade)
                            ? "default"
                            : "primary"
                        }
                        loading={isInstallingThis}
                        disabled={Boolean(installingKey) || resolved.isCompletelyIncompatible}
                        title={
                          resolved.isCompletelyIncompatible
                            ? t("market.incompatiblePilotHint", {
                                required: resolved.requiredPilotVersion ?? "-",
                                current: resolved.currentPilotVersion ?? "-",
                              })
                            : undefined
                        }
                        onClick={() => {
                          if (resolved.isCompletelyIncompatible) return;
                          if (installed) {
                            setConfirmOverwriteHit(hit);
                          } else if (resolved.effectiveRequiresConfirmation) {
                            setConfirmSensitiveHit(hit);
                          } else {
                            void installPkg(hit, false);
                          }
                        }}
                      >
                        <Download size={12} />{" "}
                        {resolved.isCompletelyIncompatible
                          ? t("market.btnNeedUpgradePilot")
                          : isInstallingThis
                            ? isUpgrade
                              ? t("market.btnUpgrading")
                              : installed
                                ? t("market.btnReinstalling")
                                : t("market.btnInstalling")
                            : resolved.effectiveRequiresConfirmation
                              ? isUpgrade
                                ? t("market.btnAuthorizeUpgrade")
                                : installed
                                  ? t("market.btnAuthorizeReinstall")
                                  : t("market.btnAuthorizeInstall")
                              : isUpgrade
                                ? t("market.btnUpgrade")
                                : installed
                                  ? t("market.btnReinstall")
                                  : t("market.btnInstall")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
            {(totalPages > 1 || filteredHits.length > MARKET_PAGE_SIZES[0]) && (
              <nav className="pl-market-pagination" aria-label={t("market.paginationAria")}>
                <span className="pl-market-pagination-info">
                  {t("market.paginationSummary", {
                    page: safePage,
                    totalPages,
                    total: filteredHits.length,
                  })}
                </span>
                <div className="pl-market-pagination-controls">
                  <select
                    className="pl-select pl-market-pagination-size"
                    aria-label={t("market.paginationPageSizeAria")}
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                  >
                    {MARKET_PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {t("market.paginationPerPage", { count: size })}
                      </option>
                    ))}
                  </select>
                  {totalPages > 1 && (
                    <div className="pl-market-pagination-pages">
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        disabled={safePage <= 1}
                        aria-label={t("market.paginationPrev")}
                        title={t("market.paginationPrev")}
                        onClick={() => goToPage(safePage - 1)}
                      >
                        <ChevronLeft size={14} />
                      </Button>
                      {paginationItems.map((item) =>
                        typeof item === "number" ? (
                          <Button
                            key={item}
                            size="sm"
                            variant={item === safePage ? "primary" : "ghost"}
                            aria-label={t("market.paginationPageAria", { page: item })}
                            aria-current={item === safePage ? "page" : undefined}
                            onClick={() => goToPage(item)}
                          >
                            {item}
                          </Button>
                        ) : (
                          <span
                            key={item}
                            className="pl-market-pagination-ellipsis"
                            aria-hidden="true"
                          >
                            …
                          </span>
                        ),
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        disabled={safePage >= totalPages}
                        aria-label={t("market.paginationNext")}
                        title={t("market.paginationNext")}
                        onClick={() => goToPage(safePage + 1)}
                      >
                        <ChevronRight size={14} />
                      </Button>
                    </div>
                  )}
                </div>
              </nav>
            )}
          </>
        )}
      </Card>

      <Card title={t("market.sourcesCardTitle")}>
        {sourcesLoading && sources.length === 0 ? (
          <Skeleton rows={2} />
        ) : sources.length === 0 ? (
          <EmptyState
            title={t("market.sourcesEmptyTitle")}
            detail={t("market.sourcesEmptyDetail")}
          />
        ) : (
          <div className="pl-grid pl-grid-2">
            {sources.map((s) => (
              <div key={s.id} className="pl-source-card">
                <div className="pl-source-card-body">
                  <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-min-w-0">
                    <strong>{s.name}</strong>
                    <Badge tone="amber">
                      {s.kind === "local" ? t("market.kindLocal") : t("market.kindHttp")}
                    </Badge>
                    {s.status === "ok" && (
                      <Badge tone="success">
                        {t("market.packageCount", { count: s.packageCount ?? 0 })}
                      </Badge>
                    )}
                    {s.status === "error" && (
                      <span title={s.error ?? t("market.indexUnavailable")}>
                        <Badge tone="danger">{t("market.indexUnavailable")}</Badge>
                      </span>
                    )}
                  </div>
                  <div
                    className="muted mono truncate pl-text-xs pl-min-w-0"
                    title={
                      s.status === "error" && s.error ? `${s.location} (${s.error})` : s.location
                    }
                  >
                    {s.location}
                  </div>
                </div>
                <div className="pl-source-card-foot">
                  <ToggleSwitch
                    checked={s.enabled}
                    disabled={busySourceId === s.id}
                    ariaLabel={
                      s.enabled
                        ? t("market.disableSourceAria", { name: s.name })
                        : t("market.enableSourceAria", { name: s.name })
                    }
                    onChange={(next) => void toggleSourceEnabled(s, next)}
                  />
                  <div className="pl-source-card-actions">
                    <Button
                      size="sm"
                      disabled={busySourceId === s.id}
                      onClick={() => openEditSource(s)}
                    >
                      <Edit3 size={13} /> {t("common.edit")}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      iconOnly
                      disabled={busySourceId === s.id}
                      aria-label={t("market.deleteSourceAria", { name: s.name })}
                      title={t("market.deleteSourceAria", { name: s.name })}
                      onClick={() => setConfirmDeleteSource(s)}
                    >
                      <Trash2 size={13} />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal
        open={srcModal}
        title={editingSource ? t("market.modalEditTitle") : t("market.modalAddTitle")}
        onClose={() => {
          if (!savingSource) setSrcModal(false);
        }}
        footer={
          <Button variant="primary" loading={savingSource} onClick={() => void saveSource()}>
            {savingSource ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <label className="pl-field">
          <span className="pl-label">{t("market.fieldDisplayName")}</span>
          <input
            className="pl-input"
            value={srcName}
            onChange={(e) => setSrcName(e.target.value)}
          />
        </label>
        <div className="pl-between">
          <span className="pl-text-base pl-font-medium">{t("market.fieldEnableSource")}</span>
          <ToggleSwitch
            checked={srcEnabled}
            ariaLabel={t("market.fieldEnableSource")}
            onChange={setSrcEnabled}
          />
        </div>
        <label className="pl-field">
          <span className="pl-label">{t("market.fieldType")}</span>
          <select
            className="pl-select"
            value={srcKind}
            onChange={(e) => {
              setSrcKind(e.target.value as "local" | "http");
              setSrcLocError(null);
            }}
          >
            <option value="http">{t("market.typeHttpOption")}</option>
            <option value="local">{t("market.typeLocalOption")}</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">
            {srcKind === "local" ? t("market.fieldLocalDir") : t("market.fieldRemoteUrl")}
          </span>
          <input
            ref={srcLocInputRef}
            className="pl-input mono"
            aria-invalid={Boolean(srcLocError)}
            value={srcLoc}
            onChange={(e) => {
              setSrcLoc(e.target.value);
              if (srcLocError) setSrcLocError(null);
            }}
            placeholder={
              srcKind === "local" ? "/path/to/scripts-repo/dist" : "https://github.com/owner/repo"
            }
          />
          {srcLocError && (
            <div role="alert" className="pl-field-error">
              {srcLocError}
            </div>
          )}
          <span className="muted pl-text-xs">
            {srcKind === "local" ? t("market.localHint") : t("market.httpHint")}
          </span>
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmOverwriteHit)}
        title={t("market.confirmOverwriteTitle")}
        message={
          confirmOverwriteHit
            ? (() => {
                const resolved = resolveEffectiveMarketHit(confirmOverwriteHit);
                const declaredEnvs = Array.from(
                  new Set([
                    ...(confirmOverwriteHit.entry.accountEnv
                      ? [confirmOverwriteHit.entry.accountEnv]
                      : []),
                    ...(confirmOverwriteHit.entry.allowedEnv ?? []),
                  ]),
                );
                return t("market.confirmOverwriteMsg", {
                  installedName:
                    installedMap.get(confirmOverwriteHit.entry.id)?.name ??
                    confirmOverwriteHit.entry.id,
                  installedVersion: installedMap.get(confirmOverwriteHit.entry.id)?.version ?? "-",
                  sourceName: confirmOverwriteHit.sourceName,
                  sourceKind:
                    confirmOverwriteHit.sourceKind === "local"
                      ? t("market.kindLocal")
                      : t("market.kindHttp"),
                  nextVersion: resolved.effectiveVersion,
                  sensitiveSuffix:
                    resolved.effectiveSensitivePermissions.length > 0
                      ? t("market.confirmOverwriteSensitiveSuffix", {
                          perms: resolved.effectiveSensitivePermissions.join(", "),
                        })
                      : "",
                  envSuffix:
                    declaredEnvs.length > 0
                      ? t("market.confirmEnvSuffix", { envs: declaredEnvs.join(", ") })
                      : "",
                });
              })()
            : ""
        }
        confirmLabel={t("market.confirmOverwriteBtn")}
        onConfirm={() => {
          if (!confirmOverwriteHit) return;
          const resolved = resolveEffectiveMarketHit(confirmOverwriteHit);
          void installPkg(confirmOverwriteHit, resolved.effectiveRequiresConfirmation);
          setConfirmOverwriteHit(null);
        }}
        onClose={() => setConfirmOverwriteHit(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmSensitiveHit)}
        title={t("market.confirmSensitiveTitle", {
          name: confirmSensitiveHit?.entry.name ?? "",
        })}
        message={
          confirmSensitiveHit
            ? (() => {
                const resolved = resolveEffectiveMarketHit(confirmSensitiveHit);
                const declaredEnvs = Array.from(
                  new Set([
                    ...(confirmSensitiveHit.entry.accountEnv
                      ? [confirmSensitiveHit.entry.accountEnv]
                      : []),
                    ...(confirmSensitiveHit.entry.allowedEnv ?? []),
                  ]),
                );
                return t("market.confirmSensitiveMsg", {
                  version: resolved.effectiveVersion,
                  sourceName: confirmSensitiveHit.sourceName,
                  perms:
                    resolved.effectiveSensitivePermissions.join(", ") ||
                    t("market.highRiskFallback"),
                  envSuffix:
                    declaredEnvs.length > 0
                      ? t("market.confirmEnvSuffix", { envs: declaredEnvs.join(", ") })
                      : "",
                  author: confirmSensitiveHit.entry.author,
                });
              })()
            : ""
        }
        danger
        confirmLabel={t("market.btnAuthorizeInstall")}
        onConfirm={() => {
          if (!confirmSensitiveHit) return;
          void installPkg(confirmSensitiveHit, true);
          setConfirmSensitiveHit(null);
        }}
        onClose={() => setConfirmSensitiveHit(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteSource)}
        title={t("market.confirmDeleteSourceTitle", { name: confirmDeleteSource?.name ?? "" })}
        message={t("market.confirmDeleteSourceMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteSource;
          if (!target) return;
          void api
            .deleteMarketSource(target.id)
            .then(() => {
              pushToast(t("market.sourceDeleted", { name: target.name }), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("market.sourceDeleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteSource(null)}
      />
    </>
  );
}
