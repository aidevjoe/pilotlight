import { RefreshCw, ShieldAlert } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { AuthScreen } from "./components/auth/AuthScreen.js";
import { AppShell } from "./components/layout/AppShell.js";
import { ErrorBoundary } from "./components/ui/ErrorBoundary.js";
import { Button, Card, Skeleton, Tabs } from "./components/ui/index.js";
import { api } from "./lib/api/client.js";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { I18nProvider, useI18n } from "./lib/i18n/index.js";
import { LogsProvider } from "./lib/logs-context.js";
import { AppStoreProvider, useAppStore } from "./lib/store.js";
import { DashboardPage } from "./pages/DashboardPage.js";

const ApprovalsPage = lazy(() =>
  import("./pages/ApprovalsPage.js").then((m) => ({ default: m.ApprovalsPage })),
);
const DevicesPage = lazy(() =>
  import("./pages/DevicesPage.js").then((m) => ({ default: m.DevicesPage })),
);
const EnvVarsPage = lazy(() =>
  import("./pages/EnvVarsPage.js").then((m) => ({ default: m.EnvVarsPage })),
);
const HistoryPage = lazy(() =>
  import("./pages/HistoryPage.js").then((m) => ({ default: m.HistoryPage })),
);
const MarketPage = lazy(() =>
  import("./pages/MarketPage.js").then((m) => ({ default: m.MarketPage })),
);
const NotificationsPage = lazy(() =>
  import("./pages/NotificationsPage.js").then((m) => ({ default: m.NotificationsPage })),
);
const SchedulesPage = lazy(() =>
  import("./pages/SchedulesPage.js").then((m) => ({ default: m.SchedulesPage })),
);
const ScriptsPage = lazy(() =>
  import("./pages/ScriptsPage.js").then((m) => ({ default: m.ScriptsPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/SettingsPage.js").then((m) => ({ default: m.SettingsPage })),
);

function PageFallback() {
  return (
    <div className="pl-skeleton-page" aria-busy="true">
      <div className="pl-skeleton-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: "1 1 240px" }}>
          <div className="pl-skeleton" style={{ width: 168, height: 26 }} />
          <div className="pl-skeleton" style={{ width: "min(360px, 85%)", height: 14 }} />
        </div>
        <div className="pl-row">
          <div className="pl-skeleton" style={{ width: 96, height: 36, borderRadius: 8 }} />
          <div className="pl-skeleton" style={{ width: 104, height: 36, borderRadius: 8 }} />
        </div>
      </div>
      <Card>
        <div className="pl-skeleton" style={{ width: 180, height: 18 }} />
        <div className="pl-skeleton-list">
          <div className="pl-skeleton-item">
            <div className="pl-flex-col pl-gap-2 pl-flex-1">
              <div className="pl-skeleton" style={{ width: "38%", height: 16 }} />
              <div className="pl-skeleton" style={{ width: "62%", height: 13 }} />
            </div>
            <div className="pl-row pl-shrink-0">
              <div className="pl-skeleton" style={{ width: 40, height: 22, borderRadius: 999 }} />
              <div className="pl-skeleton" style={{ width: 64, height: 30, borderRadius: 8 }} />
            </div>
          </div>
          <div className="pl-skeleton-item">
            <div className="pl-flex-col pl-gap-2 pl-flex-1">
              <div className="pl-skeleton" style={{ width: "32%", height: 16 }} />
              <div className="pl-skeleton" style={{ width: "54%", height: 13 }} />
            </div>
            <div className="pl-row pl-shrink-0">
              <div className="pl-skeleton" style={{ width: 40, height: 22, borderRadius: 999 }} />
              <div className="pl-skeleton" style={{ width: 64, height: 30, borderRadius: 8 }} />
            </div>
          </div>
        </div>
      </Card>
      <Card>
        <div className="pl-skeleton" style={{ width: 150, height: 18 }} />
        <Skeleton rows={4} />
      </Card>
    </div>
  );
}

function AutomationWorkspace() {
  const { subTab, navigate } = useAppStore();
  const { t } = useI18n();
  const active = subTab === "market" || subTab === "dev" ? subTab : "installed";
  return (
    <>
      <Tabs
        value={active}
        onChange={(next) => navigate("automation", next)}
        items={[
          { id: "installed", label: t("automation.tabInstalled") },
          { id: "market", label: t("automation.tabMarket") },
          { id: "dev", label: t("automation.tabDev") },
        ]}
      />
      <ErrorBoundary resetKey={`automation:${active}`}>
        <Suspense fallback={<PageFallback />}>
          {active === "market" ? <MarketPage /> : <ScriptsPage section={active} />}
        </Suspense>
      </ErrorBoundary>
    </>
  );
}

function SettingsWorkspace() {
  const { subTab, isHeadlessMode, statusLoaded } = useAppStore();
  const validSections = [
    "general",
    "casting",
    "recognition",
    "ai",
    "ssh",
    "notifications",
    "runtime",
    "security",
    "audit",
    "about",
  ] as const;
  const normalizedSubTab = subTab === "notifications-digest" ? "notifications" : subTab;
  const rawActive = validSections.includes(normalizedSubTab as (typeof validSections)[number])
    ? (normalizedSubTab as (typeof validSections)[number])
    : "general";
  if (!statusLoaded && (rawActive === "casting" || rawActive === "recognition")) {
    return <PageFallback />;
  }
  const active =
    isHeadlessMode && (rawActive === "casting" || rawActive === "recognition")
      ? "general"
      : rawActive;
  return (
    <Suspense fallback={<PageFallback />}>
      <SettingsPage
        section={active}
        notificationsView={
          <ErrorBoundary resetKey="settings:notifications">
            <Suspense fallback={<PageFallback />}>
              <NotificationsPage />
            </Suspense>
          </ErrorBoundary>
        }
      />
    </Suspense>
  );
}

function ActivePage() {
  const { tab, isHeadlessMode, statusLoaded } = useAppStore();
  let page: ReactNode;
  switch (tab) {
    case "dashboard":
      page = <DashboardPage />;
      break;
    case "devices":
      page = !statusLoaded ? (
        <PageFallback />
      ) : isHeadlessMode ? (
        <DashboardPage />
      ) : (
        <Suspense fallback={<PageFallback />}>
          <DevicesPage />
        </Suspense>
      );
      break;
    case "automation":
      page = <AutomationWorkspace />;
      break;
    case "schedules":
      page = (
        <Suspense fallback={<PageFallback />}>
          <SchedulesPage />
        </Suspense>
      );
      break;
    case "env":
      page = (
        <Suspense fallback={<PageFallback />}>
          <EnvVarsPage />
        </Suspense>
      );
      break;
    case "approvals":
      page = (
        <Suspense fallback={<PageFallback />}>
          <ApprovalsPage />
        </Suspense>
      );
      break;
    case "history":
      page = (
        <Suspense fallback={<PageFallback />}>
          <HistoryPage />
        </Suspense>
      );
      break;
    case "settings":
      page = <SettingsWorkspace />;
      break;
  }
  return <ErrorBoundary resetKey={tab}>{page}</ErrorBoundary>;
}

function ShellBootFallback() {
  return (
    <div className="pl-shell" aria-busy="true">
      <aside className="pl-sidebar">
        <div className="pl-row" style={{ gap: 10, padding: "2px 8px" }}>
          <div className="pl-skeleton" style={{ width: 28, height: 28, borderRadius: 7 }} />
          <div className="pl-skeleton" style={{ width: 92, height: 18 }} />
        </div>
        <div className="pl-nav-list pl-gap-1-5">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <div
              key={`sk-nav-${idx}`}
              className="pl-skeleton"
              style={{ width: "100%", height: 36, borderRadius: 8 }}
            />
          ))}
        </div>
        <div className="pl-sidebar-footer">
          <div className="pl-skeleton" style={{ width: 64, height: 14 }} />
          <div className="pl-skeleton" style={{ width: 48, height: 14 }} />
        </div>
      </aside>
      <div className="pl-main-wrap">
        <header className="pl-topbar">
          <div className="pl-row pl-gap-2">
            <div className="pl-skeleton" style={{ width: 28, height: 28, borderRadius: 7 }} />
            <div className="pl-skeleton" style={{ width: 88, height: 16 }} />
          </div>
          <div className="pl-topbar-actions">
            <div className="pl-skeleton" style={{ width: 140, height: 32, borderRadius: 999 }} />
            <div className="pl-skeleton" style={{ width: 84, height: 32, borderRadius: 999 }} />
            <div className="pl-skeleton" style={{ width: 32, height: 32, borderRadius: 999 }} />
          </div>
        </header>
        <main className="pl-content">
          <PageFallback />
        </main>
      </div>
    </div>
  );
}

function AuthGate() {
  const { authState, canFetchProtected, refreshAuthState } = useAuth();
  const { t, pendingSyncLocale, markLocaleSynced } = useI18n();

  // 统一在鉴权就绪后将用户主动切换过的语言偏好同步至服务端配置
  useEffect(() => {
    if (!canFetchProtected || !pendingSyncLocale) return;
    const target = pendingSyncLocale;
    markLocaleSynced(target);
    void api.saveConfig({ console: { locale: target } }).catch(() => undefined);
  }, [canFetchProtected, pendingSyncLocale, markLocaleSynced]);

  if (!authState.loaded) {
    return <ShellBootFallback />;
  }

  if (authState.error) {
    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
          background: "var(--bg-canvas)",
        }}
      >
        <div
          className="pl-card"
          role="alert"
          style={{
            width: "min(420px, 100%)",
            padding: 28,
            gap: 14,
            boxShadow: "var(--shadow-lg)",
          }}
        >
          <div className="pl-row pl-gap-2-5">
            <ShieldAlert size={20} style={{ color: "var(--status-danger)", flexShrink: 0 }} />
            <h1 className="pl-m-0 pl-text-md pl-font-bold">{t("auth.stateErrorTitle")}</h1>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: "var(--text-sm)", lineHeight: 1.5 }}>
            {t("auth.stateErrorDesc")}
          </p>
          <div
            className="mono"
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              fontSize: "var(--text-xs)",
              background: "var(--status-danger-soft)",
              color: "var(--status-danger)",
              wordBreak: "break-word",
            }}
          >
            {authState.error}
          </div>
          <Button variant="primary" onClick={() => void refreshAuthState()}>
            <RefreshCw size={14} /> {t("auth.retry")}
          </Button>
        </div>
      </div>
    );
  }

  const mustShowAuthScreen =
    authState.needsSetup || (authState.authRequired && !authState.authenticated);
  if (mustShowAuthScreen) {
    return <AuthScreen />;
  }
  return (
    <AppShell>
      <ActivePage />
    </AppShell>
  );
}

export function App() {
  return (
    <I18nProvider>
      <AuthProvider>
        <LogsProvider>
          <AppStoreProvider>
            <AuthGate />
          </AppStoreProvider>
        </LogsProvider>
      </AuthProvider>
    </I18nProvider>
  );
}
