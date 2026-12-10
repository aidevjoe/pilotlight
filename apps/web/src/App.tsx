import { type ReactNode, Suspense, lazy } from "react";
import { AuthScreen } from "./components/auth/AuthScreen.js";
import { AppShell } from "./components/layout/AppShell.js";
import { ErrorBoundary } from "./components/ui/ErrorBoundary.js";
import { Card, Skeleton, Tabs } from "./components/ui/index.js";
import { I18nProvider, useI18n } from "./lib/i18n/index.js";
import { AppStoreProvider, useAppStore } from "./lib/store.js";
import { DashboardPage } from "./pages/DashboardPage.js";

const DevicesPage = lazy(() =>
  import("./pages/DevicesPage.js").then((m) => ({ default: m.DevicesPage })),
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
  const { authState } = useAppStore();
  const mustShowAuthScreen =
    authState.needsSetup ||
    (authState.authRequired && authState.hasAdmin && !authState.authenticated);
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
      <AppStoreProvider>
        <AuthGate />
      </AppStoreProvider>
    </I18nProvider>
  );
}
