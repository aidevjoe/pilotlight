import { RefreshCw, ShieldAlert } from "lucide-react";
import { type ReactNode, Suspense, lazy } from "react";
import { AuthScreen } from "./components/auth/AuthScreen.js";
import { AppShell } from "./components/layout/AppShell.js";
import { ErrorBoundary } from "./components/ui/ErrorBoundary.js";
import { Button, Card, Skeleton, Tabs } from "./components/ui/index.js";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { I18nProvider, useI18n } from "./lib/i18n/index.js";
import { LogsProvider } from "./lib/logs-context.js";
import { AppStoreProvider, useAppStore } from "./lib/store.js";
import { DashboardPage } from "./pages/DashboardPage.js";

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
    <Card>
      <Skeleton rows={4} />
    </Card>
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
  const { subTab } = useAppStore();
  const validSections = [
    "general",
    "casting",
    "recognition",
    "notifications",
    "runtime",
    "security",
    "about",
  ] as const;
  const active = validSections.includes(subTab as (typeof validSections)[number])
    ? (subTab as (typeof validSections)[number])
    : "general";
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
  const { tab } = useAppStore();
  let page: ReactNode;
  switch (tab) {
    case "dashboard":
      page = <DashboardPage />;
      break;
    case "devices":
      page = (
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

function AuthGate() {
  const { authState, refreshAuthState } = useAuth();
  const { t } = useI18n();

  if (!authState.loaded) {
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
        <div className="pl-card" style={{ width: "min(360px, 100%)", padding: 24 }}>
          <Skeleton rows={3} />
        </div>
      </div>
    );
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
          <div className="pl-row" style={{ gap: 10 }}>
            <ShieldAlert size={20} style={{ color: "var(--status-danger)", flexShrink: 0 }} />
            <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              {t("auth.stateErrorTitle")}
            </h1>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            {t("auth.stateErrorDesc")}
          </p>
          <div
            className="mono"
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              fontSize: 12,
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
