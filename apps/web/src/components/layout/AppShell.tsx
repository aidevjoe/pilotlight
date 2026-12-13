import {
  Activity,
  Bell,
  BookOpen,
  CalendarClock,
  Cast,
  Code2,
  Cpu,
  ExternalLink,
  History,
  Info,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Moon,
  RefreshCw,
  ScanText,
  ScrollText,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Store,
  Sun,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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
} from "../ui/index.js";

interface NavItemDef {
  id: NavTab;
  labelKey: StaticMessageKey;
  shortLabelKey: StaticMessageKey;
  icon: ReactNode;
  mobilePrimary?: boolean;
  pinnedBottom?: boolean;
}

const NAV_ITEMS: NavItemDef[] = [
  {
    id: "dashboard",
    labelKey: "nav.dashboard",
    shortLabelKey: "nav.dashboardShort",
    icon: <LayoutDashboard size={18} />,
    mobilePrimary: true,
  },
  {
    id: "devices",
    labelKey: "nav.devices",
    shortLabelKey: "nav.devicesShort",
    icon: <Smartphone size={18} />,
    mobilePrimary: true,
  },
  {
    id: "automation",
    labelKey: "nav.automation",
    shortLabelKey: "nav.automationShort",
    icon: <Code2 size={18} />,
    mobilePrimary: true,
  },
  {
    id: "schedules",
    labelKey: "nav.schedules",
    shortLabelKey: "nav.schedulesShort",
    icon: <CalendarClock size={18} />,
    mobilePrimary: true,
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
    mobilePrimary: true,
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
  const mobilePrimary = visibleNavItems.filter((i) => i.mobilePrimary);
  const hasScriptUpdates = Object.keys(scriptUpdates).length > 0;
  const expiredEnvCount = status?.env?.expiredCount ?? 0;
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
              onClick={() => setCmdOpen(true)}
              title={t("nav.quickSearchTitle")}
            >
              <Search size={13} />
              <span>{t("nav.quickSearch")}</span>
              <kbd className="pl-kbd">⌘K</kbd>
            </button>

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

      <nav className="pl-bottom-nav" aria-label={t("nav.bottomAria")}>
        {mobilePrimary.map((item) => (
          <button
            key={item.id}
            type="button"
            className="pl-bottom-item"
            data-active={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            <span className="pl-bottom-icon-wrap">
              {item.icon}
              {((item.id === "settings" && hasVisibleUpdate) ||
                (item.id === "automation" && hasScriptUpdates)) && (
                <span className="pl-update-dot pl-bottom-update-dot" aria-hidden="true" />
              )}
            </span>
            <span>{t(item.shortLabelKey)}</span>
          </button>
        ))}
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
