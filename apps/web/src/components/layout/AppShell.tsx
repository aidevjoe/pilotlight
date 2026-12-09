import {
  CalendarClock,
  Code2,
  Command,
  History,
  LayoutDashboard,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  User,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { formatPlatform } from "../../lib/labels.js";
import { type NavTab, useAppStore } from "../../lib/store.js";
import { RunMonitorDock } from "../monitor/RunMonitorDock.js";
import { Button, CommandPalette, Modal, ToastHost } from "../ui/index.js";

interface NavItemDef {
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: ReactNode;
  mobilePrimary?: boolean;
  pinnedBottom?: boolean;
}

const NAV_ITEMS: NavItemDef[] = [
  {
    id: "dashboard",
    label: "概览",
    shortLabel: "概览",
    icon: <LayoutDashboard size={18} />,
    mobilePrimary: true,
  },
  {
    id: "devices",
    label: "设备工作台",
    shortLabel: "设备",
    icon: <Smartphone size={18} />,
    mobilePrimary: true,
  },
  {
    id: "automation",
    label: "自动化",
    shortLabel: "自动化",
    icon: <Code2 size={18} />,
    mobilePrimary: true,
  },
  {
    id: "schedules",
    label: "定时计划",
    shortLabel: "定时",
    icon: <CalendarClock size={18} />,
    mobilePrimary: true,
  },
  {
    id: "history",
    label: "运行记录",
    shortLabel: "记录",
    icon: <History size={18} />,
  },
  {
    id: "settings",
    label: "设置",
    shortLabel: "设置",
    icon: <Settings size={18} />,
    mobilePrimary: true,
    pinnedBottom: true,
  },
];

interface QuickJumpItem {
  id: string;
  label: string;
  hint: string;
  tab: NavTab;
  subTab?: string | null;
}

const QUICK_JUMP_ITEMS: QuickJumpItem[] = [
  { id: "dashboard", label: "概览", hint: "dashboard / overview", tab: "dashboard" },
  { id: "devices", label: "设备工作台", hint: "devices / screen", tab: "devices" },
  {
    id: "automation.installed",
    label: "自动化 · 我的脚本",
    hint: "scripts / run / queue",
    tab: "automation",
    subTab: "installed",
  },
  {
    id: "automation.market",
    label: "自动化 · 脚本市场",
    hint: "market",
    tab: "automation",
    subTab: "market",
  },
  {
    id: "automation.dev",
    label: "自动化 · 开发工具",
    hint: "templates / sdk docs",
    tab: "automation",
    subTab: "dev",
  },
  {
    id: "schedules",
    label: "定时计划与冷却任务",
    hint: "schedules / cooldown",
    tab: "schedules",
  },
  { id: "history", label: "运行记录", hint: "history / logs", tab: "history" },
  {
    id: "settings.general",
    label: "设置 · 外观与体验",
    hint: "settings / theme / patrol",
    tab: "settings",
    subTab: "general",
  },
  {
    id: "settings.casting",
    label: "设置 · 设备投屏",
    hint: "scrcpy / ios / swipt",
    tab: "settings",
    subTab: "casting",
  },
  {
    id: "settings.recognition",
    label: "设置 · 识别与模型",
    hint: "ocr / onnx / vision",
    tab: "settings",
    subTab: "recognition",
  },
  {
    id: "settings.notifications",
    label: "设置 · 消息通知",
    hint: "notifications / bark / webhook",
    tab: "settings",
    subTab: "notifications",
  },
  {
    id: "settings.runtime",
    label: "设置 · 运行与数据",
    hint: "retention / watchdog / gateway",
    tab: "settings",
    subTab: "runtime",
  },
  {
    id: "settings.security",
    label: "设置 · 安全与组件",
    hint: "password / tokens / assets",
    tab: "settings",
    subTab: "security",
  },
];

export function AppShell({ children }: { children: ReactNode }) {
  const {
    tab,
    setTab,
    navigate,
    theme,
    setTheme,
    status,
    queuedRuns,
    sseConnected,
    devices,
    activeDeviceId,
    setActiveDeviceId,
    toasts,
    dismissToast,
    authState,
    logout,
    authPromptOpen,
    setAuthPromptOpen,
    saveAuthToken,
    openMonitor,
  } = useAppStore();
  const [cmdOpen, setCmdOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [isStandalone, setIsStandalone] = useState(false);
  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== "undefined" && window.matchMedia?.("(max-width: 1023px)").matches === true,
  );

  useEffect(() => {
    const standaloneNav = (window.navigator as Navigator & { standalone?: boolean }).standalone;
    const displayStandalone = window.matchMedia?.("(display-mode: standalone)").matches === true;
    setIsStandalone(standaloneNav === true || displayStandalone);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.("(max-width: 1023px)");
    if (!mq) return;
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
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

  const currentItem = NAV_ITEMS.find((i) => i.id === tab) ?? NAV_ITEMS[0];
  const primaryNav = NAV_ITEMS.filter((i) => !i.pinnedBottom);
  const pinnedNav = NAV_ITEMS.filter((i) => i.pinnedBottom);
  const mobilePrimary = NAV_ITEMS.filter((i) => i.mobilePrimary);
  const activeRunCount = status?.activeRuns.length ?? 0;
  const queuedRunCount = queuedRuns.length;
  const runPillLabel =
    activeRunCount > 0
      ? queuedRunCount > 0
        ? `运行中 ${activeRunCount} · 排队 ${queuedRunCount}`
        : `运行中 ${activeRunCount} · 实时监视`
      : queuedRunCount > 0
        ? `排队 ${queuedRunCount}`
        : "空闲";

  return (
    <div className="pl-shell">
      <aside className="pl-sidebar" aria-label="主导航">
        <div className="pl-between" style={{ padding: "4px 8px" }}>
          <div className="pl-brand-inline">
            <img src="/logo.svg" alt="Pilotlight Logo" />
            <div>
              <div style={{ fontSize: 15 }}>Pilotlight</div>
              <div className="muted" style={{ fontSize: 11, fontWeight: 400 }}>
                设备自动化控制台
              </div>
            </div>
          </div>
          <span
            className="pl-row muted"
            style={{ fontSize: 11.5, gap: 5 }}
            title={sseConnected ? "实时事件流已连接" : "实时事件流重连中"}
          >
            <span className="pl-status-dot" data-state={sseConnected ? "online" : "offline"} />
            {sseConnected ? "已连接" : "重连中"}
          </span>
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
              <span>{item.label}</span>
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
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div
          style={{
            padding: "10px 8px 4px",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {authState.hasAdmin && authState.authenticated && (
            <div
              className="pl-between"
              style={{
                padding: "5px 6px 5px 8px",
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                gap: 6,
              }}
            >
              <div className="pl-row" style={{ gap: 7, minWidth: 0, flex: 1, flexWrap: "nowrap" }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: "50%",
                    background: "var(--accent-soft)",
                    color: "var(--accent-primary)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <User size={12} />
                </span>
                <span
                  className="mono truncate"
                  style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-primary)" }}
                  title={`当前登录：${authState.username ?? "admin"}`}
                >
                  {authState.username ?? "admin"}
                </span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                title="退出登录"
                aria-label="退出登录"
                style={{ minHeight: 26, padding: "2px 8px", fontSize: 12, flexShrink: 0 }}
                onClick={() => void logout()}
              >
                <LogOut size={12} /> 退出
              </Button>
            </div>
          )}
          <div className="pl-row">
            <Button size="sm" onClick={() => setCmdOpen(true)} style={{ flex: 1 }}>
              <Command size={14} /> 快速搜索 ⌘K
            </Button>
            <Button
              size="sm"
              aria-label="切换明暗主题"
              title={theme === "dark" ? "切换到日间主题" : "切换到暗黑主题"}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
            </Button>
          </div>
        </div>
      </aside>

      <div className="pl-main-wrap">
        <header className="pl-topbar">
          <div className="pl-row" style={{ minWidth: 0 }}>
            <div className="pl-brand-inline pl-mobile-only">
              <img src="/logo.svg" alt="Pilotlight Logo" />
              <span>Pilotlight</span>
            </div>
            <span className="secondary pl-desktop-only" style={{ fontWeight: 600 }}>
              {currentItem?.label}
            </span>
          </div>

          <div className="pl-topbar-actions">
            <select
              className="pl-select pl-device-switcher"
              aria-label="当前焦点设备"
              value={activeDeviceId}
              onChange={(e) => setActiveDeviceId(e.target.value)}
            >
              <option value="">全部设备 ({devices.length})</option>
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {isMobile ? d.name : `${d.name} · ${formatPlatform(d.platform)}`}
                </option>
              ))}
            </select>

            {status && (
              <button
                type="button"
                className="pl-run-pill"
                data-active={activeRunCount > 0 || queuedRunCount > 0}
                onClick={() => openMonitor()}
                title="打开实时监视"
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
                title="刷新页面"
                aria-label="刷新页面"
                onClick={() => window.location.reload()}
              >
                <RefreshCw size={14} />
              </Button>
            )}
            {authState.hasAdmin && authState.authenticated && (
              <Button
                size="sm"
                className="pl-mobile-only"
                aria-label="退出登录"
                title={`退出登录 (${authState.username ?? "admin"})`}
                onClick={() => void logout()}
              >
                <LogOut size={14} />
              </Button>
            )}
          </div>
        </header>

        <main className="pl-content">{children}</main>
      </div>

      <nav className="pl-bottom-nav" aria-label="底部导航">
        {mobilePrimary.map((item) => (
          <button
            key={item.id}
            type="button"
            className="pl-bottom-item"
            data-active={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            <span>{item.shortLabel}</span>
          </button>
        ))}
      </nav>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        items={QUICK_JUMP_ITEMS.map((item) => ({
          id: item.id,
          label: item.label,
          hint: item.hint,
          onSelect: () => navigate(item.tab, item.subTab),
        }))}
      />

      <Modal
        open={authPromptOpen}
        title="需要 API 访问令牌"
        onClose={() => setAuthPromptOpen(false)}
        footer={
          <>
            <Button onClick={() => setAuthPromptOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveAuthToken(tokenInput)}>
              保存并重连
            </Button>
          </>
        }
      >
        <p className="secondary" style={{ margin: 0 }}>
          服务端已启用 API Token 鉴权（HTTP 401）。请输入有效 Bearer Token：
        </p>
        <input
          className="pl-input mono"
          placeholder="plt_..."
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
        />
      </Modal>

      <RunMonitorDock />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
