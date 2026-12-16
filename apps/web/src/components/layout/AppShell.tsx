import {
  Activity,
  Bell,
  BookOpen,
  CalendarClock,
  Cast,
  CheckSquare,
  Code2,
  Cpu,
  ExternalLink,
  History,
  Info,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Moon,
  MoreHorizontal,
  RefreshCw,
  ScanText,
  ScrollText,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Store,
  Sun,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useAuth } from "../../lib/auth-context.js";
import { type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { type NavTab, useAppStore } from "../../lib/store.js";
import { APP_VERSION } from "../../lib/version.js";
import { RunMonitorDock } from "../monitor/RunMonitorDock.js";
import {
  Button,
  CommandPalette,
  type CommandPaletteItem,
  ConfirmDialog,
  ToastHost,
  useDialogLayer,
  useSheetSwipeDismiss,
} from "../ui/index.js";

interface NavItemDef {
  id: NavTab;
  labelKey: StaticMessageKey;
  shortLabelKey: StaticMessageKey;
  icon: ReactNode;
  pinnedBottom?: boolean;
}

const NAV_ITEMS: NavItemDef[] = [
  {
    id: "dashboard",
    labelKey: "nav.dashboard",
    shortLabelKey: "nav.dashboardShort",
    icon: <LayoutDashboard size={18} />,
  },
  {
    id: "devices",
    labelKey: "nav.devices",
    shortLabelKey: "nav.devicesShort",
    icon: <Smartphone size={18} />,
  },
  {
    id: "automation",
    labelKey: "nav.automation",
    shortLabelKey: "nav.automationShort",
    icon: <Code2 size={18} />,
  },
  {
    id: "schedules",
    labelKey: "nav.schedules",
    shortLabelKey: "nav.schedulesShort",
    icon: <CalendarClock size={18} />,
  },
  {
    id: "approvals",
    labelKey: "nav.approvals",
    shortLabelKey: "nav.approvalsShort",
    icon: <CheckSquare size={18} />,
  },
  {
    id: "env",
    labelKey: "nav.env",
    shortLabelKey: "nav.envShort",
    icon: <KeyRound size={18} />,
  },
  {
    id: "history",
    labelKey: "nav.history",
    shortLabelKey: "nav.historyShort",
    icon: <History size={18} />,
  },
  {
    id: "settings",
    labelKey: "nav.settings",
    shortLabelKey: "nav.settingsShort",
    icon: <Settings size={18} />,
    pinnedBottom: true,
  },
];

interface QuickJumpItem {
  id: string;
  labelKey: StaticMessageKey;
  groupKey: StaticMessageKey;
  icon: ReactNode;
  hint: string;
  tab: NavTab;
  subTab?: string | null;
}

const QUICK_JUMP_ITEMS: QuickJumpItem[] = [
  {
    id: "dashboard",
    labelKey: "quickJump.dashboard",
    groupKey: "quickJump.groupNav",
    icon: <LayoutDashboard size={15} />,
    hint: "dashboard / overview",
    tab: "dashboard",
  },
  {
    id: "devices",
    labelKey: "quickJump.devices",
    groupKey: "quickJump.groupNav",
    icon: <Smartphone size={15} />,
    hint: "devices / screen",
    tab: "devices",
  },
  {
    id: "schedules",
    labelKey: "quickJump.schedules",
    groupKey: "quickJump.groupNav",
    icon: <CalendarClock size={15} />,
    hint: "schedules / cooldown",
    tab: "schedules",
  },
  {
    id: "approvals",
    labelKey: "quickJump.approvals",
    groupKey: "quickJump.groupNav",
    icon: <CheckSquare size={15} />,
    hint: "approvals / push / action",
    tab: "approvals",
  },
  {
    id: "env",
    labelKey: "quickJump.env",
    groupKey: "quickJump.groupNav",
    icon: <KeyRound size={15} />,
    hint: "env / cookie / token / credentials",
    tab: "env",
  },
  {
    id: "history",
    labelKey: "quickJump.history",
    groupKey: "quickJump.groupNav",
    icon: <History size={15} />,
    hint: "history / logs",
    tab: "history",
  },
  {
    id: "automation.installed",
    labelKey: "quickJump.automationInstalled",
    groupKey: "quickJump.groupAutomation",
    icon: <Code2 size={15} />,
    hint: "scripts / run / queue",
    tab: "automation",
    subTab: "installed",
  },
  {
    id: "automation.market",
    labelKey: "quickJump.automationMarket",
    groupKey: "quickJump.groupAutomation",
    icon: <Store size={15} />,
    hint: "market",
    tab: "automation",
    subTab: "market",
  },
  {
    id: "automation.dev",
    labelKey: "quickJump.automationDev",
    groupKey: "quickJump.groupAutomation",
    icon: <BookOpen size={15} />,
    hint: "templates / sdk docs",
    tab: "automation",
    subTab: "dev",
  },
  {
    id: "settings.general",
    labelKey: "quickJump.settingsGeneral",
    groupKey: "quickJump.groupSettings",
    icon: <SlidersHorizontal size={15} />,
    hint: "settings / language / theme / patrol",
    tab: "settings",
    subTab: "general",
  },
  {
    id: "settings.casting",
    labelKey: "quickJump.settingsCasting",
    groupKey: "quickJump.groupSettings",
    icon: <Cast size={15} />,
    hint: "scrcpy / ios / swipt",
    tab: "settings",
    subTab: "casting",
  },
  {
    id: "settings.recognition",
    labelKey: "quickJump.settingsRecognition",
    groupKey: "quickJump.groupSettings",
    icon: <ScanText size={15} />,
    hint: "ocr / template / vision",
    tab: "settings",
    subTab: "recognition",
  },
  {
    id: "settings.ai",
    labelKey: "quickJump.settingsAi",
    groupKey: "quickJump.groupSettings",
    icon: <Sparkles size={15} />,
    hint: "ai / llm / byok / openai / vision",
    tab: "settings",
    subTab: "ai",
  },
  {
    id: "settings.notifications",
    labelKey: "quickJump.settingsNotifications",
    groupKey: "quickJump.groupSettings",
    icon: <Bell size={15} />,
    hint: "notifications / bark / webhook",
    tab: "settings",
    subTab: "notifications",
  },
  {
    id: "settings.runtime",
    labelKey: "quickJump.settingsRuntime",
    groupKey: "quickJump.groupSettings",
    icon: <Cpu size={15} />,
    hint: "retention / watchdog / gateway",
    tab: "settings",
    subTab: "runtime",
  },
  {
    id: "settings.security",
    labelKey: "quickJump.settingsSecurity",
    groupKey: "quickJump.groupSettings",
    icon: <Shield size={15} />,
    hint: "password / tokens / assets",
    tab: "settings",
    subTab: "security",
  },
  {
    id: "settings.audit",
    labelKey: "quickJump.settingsAudit",
    groupKey: "quickJump.groupSettings",
    icon: <ScrollText size={15} />,
    hint: "audit / log / security / history / export",
    tab: "settings",
    subTab: "audit",
  },
  {
    id: "settings.about",
    labelKey: "quickJump.settingsAbout",
    groupKey: "quickJump.groupSettings",
    icon: <Info size={15} />,
    hint: "about / version / github / update",
    tab: "settings",
    subTab: "about",
  },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { authState, logout } = useAuth();
  const {
    tab,
    setTab,
    navigate,
    resolvedTheme,
    setTheme,
    status,
    isHeadlessMode,
    queuedRuns,
    pendingApprovalsCount,
    sseConnected,
    toasts,
    pushToast,
    dismissToast,
    openMonitor,
    updateInfo,
    hasVisibleUpdate,
    scriptUpdates,
  } = useAppStore();
  const [cmdOpen, setCmdOpen] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreSheetRef = useRef<HTMLElement | null>(null);
  const closeMore = () => setMoreOpen(false);
  const openCommandPalette = useCallback(() => {
    flushSync(() => {
      setMoreOpen(false);
      setCmdOpen(true);
    });
    document.querySelector<HTMLInputElement>(".pl-cmd-input")?.focus({ preventScroll: true });
  }, []);
  useDialogLayer(moreOpen, moreSheetRef, closeMore);
  useSheetSwipeDismiss(moreSheetRef, closeMore, moreOpen, 1023);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [sseBannerVisible, setSseBannerVisible] = useState(false);
  const sseEverConnectedRef = useRef(false);

  useEffect(() => {
    if (sseConnected) {
      sseEverConnectedRef.current = true;
      setSseBannerVisible(false);
      return;
    }
    const delayMs = sseEverConnectedRef.current ? 600 : 2500;
    const timer = window.setTimeout(() => setSseBannerVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [sseConnected]);

  useEffect(() => {
    const standaloneNav = (window.navigator as Navigator & { standalone?: boolean }).standalone;
    const displayStandalone = window.matchMedia?.("(display-mode: standalone)").matches === true;
    setIsStandalone(standaloneNav === true || displayStandalone);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setMoreOpen(false);
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const visibleNavItems = useMemo(
    () => (isHeadlessMode ? NAV_ITEMS.filter((i) => i.id !== "devices") : NAV_ITEMS),
    [isHeadlessMode],
  );
  const currentItem = visibleNavItems.find((i) => i.id === tab) ?? visibleNavItems[0];
  const primaryNav = visibleNavItems.filter((i) => !i.pinnedBottom);
  const pinnedNav = visibleNavItems.filter((i) => i.pinnedBottom);
  const mobilePrimaryIds: NavTab[] = isHeadlessMode
    ? ["dashboard", "env", "automation", "schedules"]
    : ["dashboard", "devices", "automation", "schedules"];
  const mobilePrimary = mobilePrimaryIds
    .map((id) => visibleNavItems.find((i) => i.id === id))
    .filter((i): i is NavItemDef => Boolean(i));
  const mobilePrimarySet = new Set(mobilePrimary.map((i) => i.id));
  const mobileOverflow = visibleNavItems.filter((i) => !mobilePrimarySet.has(i.id));
  const hasScriptUpdates = Object.keys(scriptUpdates).length > 0;
  const expiredEnvCount = status?.env?.expiredCount ?? 0;
  const overflowHasActive = mobileOverflow.some((i) => i.id === tab);
  const overflowExpiredEnvCount = mobileOverflow.some((i) => i.id === "env") ? expiredEnvCount : 0;
  const overflowPendingApprovalsCount = mobileOverflow.some((i) => i.id === "approvals")
    ? pendingApprovalsCount
    : 0;
  const overflowHasUpdate =
    (mobileOverflow.some((i) => i.id === "settings") && hasVisibleUpdate) ||
    (mobileOverflow.some((i) => i.id === "automation") && hasScriptUpdates);
  const activeRunCount = status?.activeRuns.length ?? 0;
  const queuedRunCount = queuedRuns.length;
  const runPillLabel =
    activeRunCount > 0
      ? queuedRunCount > 0
        ? t("nav.runPillRunningQueued", { running: activeRunCount, queued: queuedRunCount })
        : t("nav.runPillRunning", { running: activeRunCount })
      : queuedRunCount > 0
        ? t("nav.runPillQueued", { queued: queuedRunCount })
        : t("nav.runPillIdle");

  const quickJumpItems = useMemo<CommandPaletteItem[]>(() => {
    const navItems: CommandPaletteItem[] = QUICK_JUMP_ITEMS.filter(
      (item) =>
        !isHeadlessMode ||
        (item.id !== "devices" &&
          item.id !== "settings.casting" &&
          item.id !== "settings.recognition"),
    ).map((item) => ({
      id: item.id,
      label: t(item.labelKey),
      group: t(item.groupKey),
      icon: item.icon,
      hint: item.hint,
      onSelect: () => navigate(item.tab, item.subTab),
    }));

    const actionItems: CommandPaletteItem[] = [
      {
        id: "action.toggleTheme",
        label: t("quickJump.actionToggleTheme"),
        group: t("quickJump.groupActions"),
        icon: resolvedTheme === "dark" ? <Sun size={15} /> : <Moon size={15} />,
        hint: resolvedTheme === "dark" ? "light" : "dark",
        keywords: "theme dark light appearance 主题 深色 浅色",
        onSelect: () => setTheme(resolvedTheme === "dark" ? "light" : "dark"),
      },
      ...(status
        ? [
            {
              id: "action.openMonitor",
              label: t("quickJump.actionOpenMonitor"),
              group: t("quickJump.groupActions"),
              icon: <Activity size={15} />,
              hint: runPillLabel,
              keywords: "monitor live run queue 监视 运行 队列",
              onSelect: () => openMonitor(),
            },
          ]
        : []),
    ];

    return [...navItems, ...actionItems];
  }, [t, navigate, isHeadlessMode, resolvedTheme, setTheme, status, runPillLabel, openMonitor]);

  return (
    <div className="pl-shell">
      <aside className="pl-sidebar" aria-label={t("nav.mainAria")}>
        <div style={{ padding: "4px 8px" }}>
          <div className="pl-brand-inline">
            <img src="/logo.svg" alt="Pilotlight Logo" />
            <div>
              <div className="pl-row" style={{ gap: 6 }}>
                <span style={{ fontSize: 15 }}>Pilotlight</span>
                {isHeadlessMode && (
                  <span
                    className="pl-badge"
                    data-tone="info"
                    style={{ fontSize: 10, padding: "1px 6px", lineHeight: 1.4 }}
                  >
                    {t("schedules.headlessBadge")}
                  </span>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>
                {t("app.subtitle")}
              </div>
            </div>
          </div>
        </div>

        <nav className="pl-nav-list">
          {primaryNav.map((item) => (
            <button
              key={item.id}
              type="button"
              className="pl-nav-item"
              data-active={tab === item.id}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
              {item.id === "automation" && hasScriptUpdates && (
                <span className="pl-update-dot" style={{ marginLeft: "auto" }} aria-hidden="true" />
              )}
              {item.id === "approvals" && pendingApprovalsCount > 0 && (
                <span
                  className="pl-badge"
                  data-tone="warn"
                  style={{
                    marginLeft: "auto",
                    fontSize: 10.5,
                    padding: "1px 6px",
                    lineHeight: 1.4,
                  }}
                  title={t("nav.approvalsPendingTitle", { count: pendingApprovalsCount })}
                >
                  {pendingApprovalsCount}
                </span>
              )}
              {item.id === "env" && expiredEnvCount > 0 && (
                <span
                  className="pl-badge"
                  data-tone="danger"
                  style={{
                    marginLeft: "auto",
                    fontSize: 10.5,
                    padding: "1px 6px",
                    lineHeight: 1.4,
                  }}
                  title={t("nav.envExpiredTitle", { count: expiredEnvCount })}
                >
                  {expiredEnvCount}
                </span>
              )}
            </button>
          ))}
          <div className="pl-nav-divider" />
          {pinnedNav.map((item) => (
            <button
              key={item.id}
              type="button"
              className="pl-nav-item"
              data-active={tab === item.id}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
              {item.id === "settings" && hasVisibleUpdate && (
                <span className="pl-update-dot" style={{ marginLeft: "auto" }} aria-hidden="true" />
              )}
            </button>
          ))}
        </nav>

        <footer className="pl-sidebar-footer">
          <button
            type="button"
            className="pl-sidebar-footer-btn mono"
            onClick={() => navigate("settings", "about")}
            title={
              hasVisibleUpdate && updateInfo?.latestVersion
                ? t("nav.sidebarUpdateAvailableTitle", { version: updateInfo.latestVersion })
                : t("nav.sidebarVersionTitle")
            }
          >
            <span>v{status?.version ?? updateInfo?.currentVersion ?? APP_VERSION}</span>
            {hasVisibleUpdate && <span className="pl-update-dot" aria-hidden="true" />}
          </button>
          <a
            className="pl-sidebar-footer-link"
            href={updateInfo?.repoUrl ?? "https://github.com/aidevjoe/pilotlight"}
            target="_blank"
            rel="noopener noreferrer"
            title={t("nav.sidebarGithubTitle")}
          >
            <span>GitHub</span>
            <ExternalLink size={11} />
          </a>
        </footer>
      </aside>

      <div className="pl-main-wrap">
        <header className="pl-topbar">
          <div className="pl-row" style={{ minWidth: 0 }}>
            <div className="pl-brand-inline pl-mobile-only">
              <img src="/logo.svg" alt="Pilotlight Logo" />
              <span>Pilotlight</span>
              {isHeadlessMode && (
                <span
                  className="pl-badge"
                  data-tone="info"
                  style={{ fontSize: 10, padding: "1px 6px", lineHeight: 1.4 }}
                >
                  {t("schedules.headlessBadge")}
                </span>
              )}
            </div>
            <span className="secondary pl-desktop-only" style={{ fontWeight: 600 }}>
              {currentItem ? t(currentItem.labelKey) : ""}
            </span>
          </div>

          <div className="pl-topbar-actions">
            {sseBannerVisible && (
              <output
                className="pl-badge"
                data-tone="warn"
                aria-live="polite"
                title={t("nav.sseReconnectingTitle")}
                style={{ fontSize: 11.5 }}
              >
                <span className="pl-badge-dot" data-pulse="true" />
                <span>{t("nav.sseReconnecting")}</span>
              </output>
            )}

            <button
              type="button"
              className="pl-topbar-search pl-desktop-only"
              onClick={openCommandPalette}
              title={t("nav.quickSearchTitle")}
            >
              <Search size={13} />
              <span>{t("nav.quickSearch")}</span>
              <kbd className="pl-kbd">⌘K</kbd>
            </button>

            <Button
              size="sm"
              variant="ghost"
              className="pl-topbar-icon-btn pl-mobile-only"
              aria-label={t("nav.quickSearch")}
              title={t("nav.quickSearchTitle")}
              onClick={openCommandPalette}
            >
              <Search size={15} />
            </Button>

            {status && (
              <button
                type="button"
                className="pl-run-pill"
                data-active={activeRunCount > 0 || queuedRunCount > 0}
                onClick={() => openMonitor()}
                title={t("nav.openMonitorTitle")}
              >
                <span
                  className="pl-status-dot"
                  data-state={activeRunCount > 0 ? "running" : undefined}
                />
                <span>{runPillLabel}</span>
              </button>
            )}

            {isStandalone && (
              <Button
                size="sm"
                variant="ghost"
                className="pl-topbar-icon-btn"
                title={t("nav.refreshPage")}
                aria-label={t("nav.refreshPage")}
                onClick={() => window.location.reload()}
              >
                <RefreshCw size={15} />
              </Button>
            )}

            <Button
              size="sm"
              variant="ghost"
              className="pl-topbar-icon-btn"
              aria-label={t("nav.toggleThemeAria")}
              title={resolvedTheme === "dark" ? t("nav.switchToLight") : t("nav.switchToDark")}
              onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            >
              {resolvedTheme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </Button>

            {authState.hasAdmin && authState.authenticated && (
              <Button
                size="sm"
                variant="ghost"
                className="pl-topbar-icon-btn"
                aria-label={t("nav.logout")}
                title={t("nav.logoutWithUser", { username: authState.username ?? "admin" })}
                onClick={() => setConfirmLogoutOpen(true)}
              >
                <LogOut size={15} />
              </Button>
            )}
          </div>
        </header>

        <main className="pl-content">{children}</main>
      </div>

      {moreOpen && mobileOverflow.length > 0 && (
        <>
          <button
            type="button"
            className="pl-bottom-more-backdrop"
            aria-label={t("common.close")}
            onClick={() => setMoreOpen(false)}
          />
          <section
            ref={moreSheetRef}
            id="pl-bottom-more-sheet"
            tabIndex={-1}
            className="pl-bottom-more-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t("nav.moreAria")}
            style={{ outline: "none" }}
          >
            <div className="pl-bottom-more-header">
              <span className="pl-bottom-more-title">{t("nav.moreTitle")}</span>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label={t("common.close")}
                onClick={() => setMoreOpen(false)}
              >
                <X size={15} />
              </Button>
            </div>
            <div className="pl-bottom-more-list">
              {mobileOverflow.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="pl-bottom-more-item"
                  data-active={tab === item.id}
                  onClick={() => {
                    setTab(item.id);
                    setMoreOpen(false);
                  }}
                >
                  <span className="pl-bottom-more-item-icon">{item.icon}</span>
                  <span className="pl-bottom-more-item-label">{t(item.labelKey)}</span>
                  {item.id === "approvals" && pendingApprovalsCount > 0 && (
                    <span
                      className="pl-badge"
                      data-tone="warn"
                      style={{ marginLeft: "auto", fontSize: 11, padding: "1px 7px" }}
                      title={t("nav.approvalsPendingTitle", { count: pendingApprovalsCount })}
                    >
                      {pendingApprovalsCount > 99 ? "99+" : pendingApprovalsCount}
                    </span>
                  )}
                  {item.id === "env" && expiredEnvCount > 0 && (
                    <span
                      className="pl-badge"
                      data-tone="danger"
                      style={{ marginLeft: "auto", fontSize: 11, padding: "1px 7px" }}
                      title={t("nav.envExpiredTitle", { count: expiredEnvCount })}
                    >
                      {expiredEnvCount > 99 ? "99+" : expiredEnvCount}
                    </span>
                  )}
                  {((item.id === "settings" && hasVisibleUpdate) ||
                    (item.id === "automation" && hasScriptUpdates)) && (
                    <span
                      className="pl-update-dot"
                      style={{ marginLeft: "auto" }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              ))}
            </div>
          </section>
        </>
      )}

      <nav className="pl-bottom-nav" aria-label={t("nav.bottomAria")}>
        {mobilePrimary.map((item) => (
          <button
            key={item.id}
            type="button"
            className="pl-bottom-item"
            data-active={!moreOpen && tab === item.id}
            onClick={() => {
              setMoreOpen(false);
              setTab(item.id);
            }}
          >
            <span className="pl-bottom-icon-wrap">
              {item.icon}
              {item.id === "env" && expiredEnvCount > 0 && (
                <span
                  className="pl-bottom-badge"
                  title={t("nav.envExpiredTitle", { count: expiredEnvCount })}
                >
                  {expiredEnvCount > 99 ? "99+" : expiredEnvCount}
                </span>
              )}
              {((item.id === "settings" && hasVisibleUpdate) ||
                (item.id === "automation" && hasScriptUpdates)) && (
                <span className="pl-update-dot pl-bottom-update-dot" aria-hidden="true" />
              )}
            </span>
            <span>{t(item.shortLabelKey)}</span>
          </button>
        ))}
        {mobileOverflow.length > 0 && (
          <button
            type="button"
            className="pl-bottom-item"
            data-active={moreOpen || overflowHasActive}
            aria-expanded={moreOpen}
            aria-controls="pl-bottom-more-sheet"
            aria-label={t("nav.moreAria")}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <span className="pl-bottom-icon-wrap">
              <MoreHorizontal size={18} />
              {overflowPendingApprovalsCount + overflowExpiredEnvCount > 0 ? (
                <span
                  className="pl-bottom-badge"
                  title={
                    overflowPendingApprovalsCount > 0
                      ? t("nav.approvalsPendingTitle", { count: overflowPendingApprovalsCount })
                      : t("nav.envExpiredTitle", { count: overflowExpiredEnvCount })
                  }
                >
                  {overflowPendingApprovalsCount + overflowExpiredEnvCount > 99
                    ? "99+"
                    : overflowPendingApprovalsCount + overflowExpiredEnvCount}
                </span>
              ) : overflowHasUpdate ? (
                <span className="pl-update-dot pl-bottom-update-dot" aria-hidden="true" />
              ) : null}
            </span>
            <span>{t("nav.moreShort")}</span>
          </button>
        )}
      </nav>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} items={quickJumpItems} />

      <ConfirmDialog
        open={confirmLogoutOpen}
        title={t("nav.logoutConfirmTitle")}
        message={t("nav.logoutConfirmMsg")}
        danger
        confirmLabel={t("nav.logout")}
        onConfirm={() => {
          setConfirmLogoutOpen(false);
          void logout().then(() => pushToast(t("store.loggedOut"), { tone: "info" }));
        }}
        onClose={() => setConfirmLogoutOpen(false)}
      />

      <RunMonitorDock />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
