import type { DeviceActionEvent, HumanInterventionEvent, LogEvent } from "@pilot/contracts";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, getStoredToken, setStoredToken } from "./api/client.js";
import type {
  ActiveRunItem,
  FleetDeviceItem,
  QueuedRunItem,
  StatusPayload,
  UpdateCheckPayload,
} from "./api/types.js";
import { translate } from "./i18n/index.js";
import { compareSemver } from "./semver.js";
import { useSseLogStream } from "./sse.js";

/** 运行态查询的作用域：脚本 + 入口 + 设备集合。 */
export interface RunScope {
  scriptId: string;
  entryId?: string;
  deviceIds: string[];
}

function pendingKey(scope: RunScope, deviceId: string): string {
  return `${scope.scriptId}\u0000${scope.entryId ?? ""}\u0000${deviceId}`;
}

/** 按作用域筛出正在运行的实例；entryId 精确匹配（undefined 只匹配 undefined）。 */
export function findScopeRuns(activeRuns: ActiveRunItem[], scope: RunScope): ActiveRunItem[] {
  const devices = new Set(scope.deviceIds);
  return activeRuns.filter(
    (run) =>
      run.scriptId === scope.scriptId &&
      (run.entryId ?? undefined) === (scope.entryId ?? undefined) &&
      devices.has(run.deviceId),
  );
}

export function countScopeRuns(activeRuns: ActiveRunItem[], scope: RunScope): number {
  return findScopeRuns(activeRuns, scope).length;
}

/**
 * 自动化页按「脚本 + 入口」跨所有设备汇总运行实例。
 * 与 findScopeRuns 的区别：不按当前 UI 选中的设备过滤——运行实例是按启动时的设备创建的，
 * 用户之后改选设备也不应影响停止范围，否则会漏停。
 */
export function findAllScriptRuns(
  activeRuns: ActiveRunItem[],
  scriptId: string,
  entryId?: string,
): ActiveRunItem[] {
  return activeRuns.filter(
    (run) => run.scriptId === scriptId && (run.entryId ?? undefined) === (entryId ?? undefined),
  );
}

/** 按作用域筛出排队中的实例。 */
export function findScopeQueuedRuns(queuedRuns: QueuedRunItem[], scope: RunScope): QueuedRunItem[] {
  const devices = new Set(scope.deviceIds);
  return queuedRuns.filter(
    (run) =>
      run.scriptId === scope.scriptId &&
      (run.entryId ?? undefined) === (scope.entryId ?? undefined) &&
      devices.has(run.deviceId),
  );
}

/** 跨所有设备汇总某脚本入口的排队实例。 */
export function findAllScriptQueuedRuns(
  queuedRuns: QueuedRunItem[],
  scriptId: string,
  entryId?: string,
): QueuedRunItem[] {
  return queuedRuns.filter(
    (run) => run.scriptId === scriptId && (run.entryId ?? undefined) === (entryId ?? undefined),
  );
}

/**
 * 按钮文案：启动请求在途显示「启动中...」；有实例在跑时显示「执行中」，
 * 仅当作用域含多台设备且确实多台在跑才附台数（单设备作用域不显示）。
 */
export function runButtonLabel(opts: {
  runningCount: number;
  pending: boolean;
  deviceCount: number;
  baseLabel?: string;
}): string {
  if (opts.pending && opts.runningCount === 0) return translate("store.starting");
  if (opts.runningCount === 0) return opts.baseLabel ?? translate("common.run");
  if (opts.deviceCount > 1 && opts.runningCount > 1) {
    return translate("store.runningCount", { count: opts.runningCount });
  }
  return translate("store.running");
}

/** 停止按钮文案：多设备时附台数。 */
export function stopButtonLabel(count: number): string {
  return count > 1 ? translate("store.stopCount", { count }) : translate("common.stop");
}

/** 排队中取消按钮文案：保持与「停止 / 停止 (N 台)」完全对称。 */
export function cancelQueueButtonLabel(opts: {
  queuedCount: number;
  singleDevice?: boolean;
}): string {
  if (opts.singleDevice) {
    return translate("common.cancel");
  }
  return opts.queuedCount > 1
    ? translate("store.cancelCount", { count: opts.queuedCount })
    : translate("common.cancel");
}

export type NavTab = "dashboard" | "devices" | "automation" | "schedules" | "history" | "settings";

export type ThemePreference = "dark" | "light" | "system";

export interface ToastItem {
  id: string;
  tone: "info" | "success" | "warn" | "danger";
  title: string;
  detail?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface ScheduleDraftHandoff {
  steps: string[];
  deviceId?: string;
  deviceIds?: string[];
}

export interface ScriptUpdateItem {
  scriptId: string;
  name: string;
  currentVersion: string;
  latestVersion: string;
  sourceId: string;
  sourceName: string;
  requiresConfirmation: boolean;
  sensitivePermissions: string[];
  author?: string;
}

export interface AuthState {
  loaded: boolean;
  authRequired: boolean;
  authDisabled: boolean;
  hasAdmin: boolean;
  hasTokens: boolean;
  needsSetup: boolean;
  authenticated: boolean;
  username: string | null;
}

const INITIAL_AUTH_STATE: AuthState = {
  loaded: false,
  authRequired: false,
  authDisabled: false,
  hasAdmin: false,
  hasTokens: false,
  needsSetup: false,
  authenticated: true,
  username: null,
};

export type BeforeNavigateGuard = (nextTab: NavTab, nextSubTab: string | null) => boolean;

interface AppStoreValue {
  tab: NavTab;
  subTab: string | null;
  setTab: (next: NavTab) => void;
  navigate: (nextTab: NavTab, nextSubTab?: string | null, opts?: { force?: boolean }) => void;
  registerBeforeNavigate: (guard: BeforeNavigateGuard | null) => void;
  theme: ThemePreference;
  resolvedTheme: "dark" | "light";
  setTheme: (next: ThemePreference) => void;
  status: StatusPayload | null;
  statusError: string | null;
  activeRuns: ActiveRunItem[];
  queuedRuns: QueuedRunItem[];
  activeInterventions: HumanInterventionEvent[];
  isRunPending: (scope: RunScope) => boolean;
  markRunsPending: (scope: RunScope) => void;
  clearRunsPending: (scope: RunScope) => void;
  stopScopeRuns: (
    runIds: string[],
    reason?: string,
  ) => Promise<{ stopped: number; failed: number }>;
  sseConnected: boolean;
  liveLogs: LogEvent[];
  clearLiveLogs: () => void;
  refreshStatus: () => Promise<void>;
  devices: FleetDeviceItem[];
  devicesLoading: boolean;
  refreshDevices: () => Promise<void>;
  activeDeviceId: string;
  setActiveDeviceId: (id: string) => void;
  resolveTargetDeviceId: () => string;
  scheduleDraftSteps: ScheduleDraftHandoff | null;
  openScheduleWithSteps: (steps: string[], deviceIds?: string | string[]) => void;
  clearScheduleDraftSteps: () => void;
  toasts: ToastItem[];
  pushToast: (
    title: string,
    opts?: { tone?: ToastItem["tone"]; detail?: string; action?: ToastItem["action"] },
  ) => void;
  dismissToast: (id: string) => void;
  notifyRunStarted: (
    title: string,
    runId?: string,
    detail?: string,
    opts?: { status?: "running" | "queued"; queuePosition?: number },
  ) => void;
  authState: AuthState;
  refreshAuthState: () => Promise<void>;
  logout: () => Promise<void>;
  authPromptOpen: boolean;
  setAuthPromptOpen: (open: boolean) => void;
  saveAuthToken: (token: string) => Promise<void>;
  monitorOpen: boolean;
  monitorRunId: string | null;
  openMonitor: (runId?: string) => void;
  closeMonitor: () => void;
  autoOpenMonitor: boolean;
  setAutoOpenMonitor: (next: boolean) => void;
  showScriptOverlay: boolean;
  setShowScriptOverlay: (next: boolean) => void;
  autoCheckUpdates: boolean;
  setAutoCheckUpdates: (next: boolean) => void;
  ignoredUpdateVersion: string;
  setIgnoredUpdateVersion: (version: string) => void;
  updateInfo: UpdateCheckPayload | null;
  updateChecking: boolean;
  hasVisibleUpdate: boolean;
  checkForUpdates: (force?: boolean) => Promise<UpdateCheckPayload | null>;
  scriptUpdates: Record<string, ScriptUpdateItem>;
  scriptUpdateChecking: boolean;
  checkScriptUpdates: (force?: boolean) => Promise<Record<string, ScriptUpdateItem>>;
  clearScriptUpdate: (scriptId: string) => void;
}

const AppStoreContext = createContext<AppStoreValue | null>(null);

const AUTO_OPEN_MONITOR_KEY = "pilot.autoOpenMonitor";
const SHOW_SCRIPT_OVERLAY_KEY = "pilot.showScriptOverlay";
const AUTO_CHECK_UPDATES_KEY = "pilot.autoCheckUpdates";
const IGNORED_UPDATE_VERSION_KEY = "pilot.ignoredUpdateVersion";
const UPDATE_INFO_CACHE_KEY = "pilot.updateInfoCache";
const ACTIVE_DEVICE_KEY = "pilot.activeDeviceId";

function resolveInitialUpdateInfo(): UpdateCheckPayload | null {
  try {
    const raw = localStorage.getItem(UPDATE_INFO_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UpdateCheckPayload> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.currentVersion !== "string" ||
      typeof parsed.checkedAt !== "number" ||
      typeof parsed.status !== "string"
    ) {
      return null;
    }
    return parsed as UpdateCheckPayload;
  } catch {
    return null;
  }
}

function persistUpdateInfo(info: UpdateCheckPayload | null): void {
  try {
    if (info && info.status !== "offline" && info.status !== "error") {
      localStorage.setItem(UPDATE_INFO_CACHE_KEY, JSON.stringify(info));
    } else if (!info) {
      localStorage.removeItem(UPDATE_INFO_CACHE_KEY);
    }
  } catch {
    // ignore
  }
}

function resolveBoolPreference(key: string, fallback: boolean): boolean {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "false") return false;
    if (saved === "true") return true;
  } catch {
    // ignore
  }
  return fallback;
}

function resolveInitialActiveDevice(): string {
  try {
    return localStorage.getItem(ACTIVE_DEVICE_KEY) ?? "";
  } catch {
    return "";
  }
}

function resolveInitialTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem("pilot.theme");
    if (saved === "dark" || saved === "light" || saved === "system") return saved;
  } catch {
    // ignore
  }
  return "system";
}

function normalizeTab(raw: string | undefined): NavTab {
  switch (raw) {
    case "devices":
      return "devices";
    case "automation":
    case "tasks":
    case "scripts":
      return "automation";
    case "schedules":
      return "schedules";
    case "history":
      return "history";
    case "settings":
      return "settings";
    default:
      return "dashboard";
  }
}

function parseLocationHash(): { tab: NavTab; subTab: string | null } {
  if (typeof window === "undefined") {
    return { tab: "dashboard", subTab: null };
  }
  const raw = window.location.hash.replace(/^#\/?/, "").trim();
  if (!raw) {
    return { tab: "dashboard", subTab: null };
  }
  const parts = raw.split("/").filter(Boolean);
  const rawTab = parts[0];
  const tab = normalizeTab(rawTab);
  let sub: string | null = null;
  if (parts[1]) {
    try {
      sub = decodeURIComponent(parts[1]);
    } catch {
      sub = parts[1];
    }
  }
  if (rawTab === "tasks" && sub === "schedules") {
    return { tab: "schedules", subTab: null };
  }
  if (rawTab === "scripts" && (sub === "templates" || sub === "docs")) {
    return { tab: "automation", subTab: "dev" };
  }
  if (rawTab === "settings" && sub === "system") {
    return { tab: "settings", subTab: "general" };
  }
  return { tab, subTab: sub };
}

function buildLocationHash(tab: NavTab, subTab: string | null): string {
  if (subTab) {
    return `#/${tab}/${encodeURIComponent(subTab)}`;
  }
  return `#/${tab}`;
}

function resolveEffectiveTheme(pref: ThemePreference): "dark" | "light" {
  if (pref === "dark" || pref === "light") return pref;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function applyThemeToDom(pref: ThemePreference): "dark" | "light" {
  const effective = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = effective;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    themeMeta?.setAttribute("content", effective === "dark" ? "#0f0d14" : "#f6f2ea");
  }
  try {
    localStorage.setItem("pilot.theme", pref);
  } catch {
    // ignore
  }
  return effective;
}

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const initialRoute = parseLocationHash();
  const [tab, setTabState] = useState<NavTab>(initialRoute.tab);
  const [subTab, setSubTab] = useState<string | null>(initialRoute.subTab);
  const [theme, setThemeState] = useState<ThemePreference>(resolveInitialTheme);
  const [resolvedTheme, setResolvedTheme] = useState<"dark" | "light">(() =>
    resolveEffectiveTheme(resolveInitialTheme()),
  );
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pendingRunKeys, setPendingRunKeys] = useState<Set<string>>(() => new Set());
  const [devices, setDevices] = useState<FleetDeviceItem[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [activeDeviceId, setActiveDeviceIdState] = useState<string>(resolveInitialActiveDevice);
  const [scheduleDraftSteps, setScheduleDraftSteps] = useState<ScheduleDraftHandoff | null>(null);
  const [liveLogs, setLiveLogs] = useState<LogEvent[]>([]);
  const [activeInterventions, setActiveInterventions] = useState<HumanInterventionEvent[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [authState, setAuthState] = useState<AuthState>(INITIAL_AUTH_STATE);
  const authStateRef = useRef<AuthState>(INITIAL_AUTH_STATE);
  const [authPromptOpen, setAuthPromptOpen] = useState(false);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [monitorRunId, setMonitorRunId] = useState<string | null>(null);
  const [autoOpenMonitor, setAutoOpenMonitorState] = useState<boolean>(() =>
    resolveBoolPreference(AUTO_OPEN_MONITOR_KEY, false),
  );
  const [showScriptOverlay, setShowScriptOverlayState] = useState<boolean>(() =>
    resolveBoolPreference(SHOW_SCRIPT_OVERLAY_KEY, true),
  );
  const [autoCheckUpdates, setAutoCheckUpdatesState] = useState<boolean>(() =>
    resolveBoolPreference(AUTO_CHECK_UPDATES_KEY, true),
  );
  const [ignoredUpdateVersion, setIgnoredUpdateVersionState] = useState<string>(() => {
    try {
      return localStorage.getItem(IGNORED_UPDATE_VERSION_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckPayload | null>(resolveInitialUpdateInfo);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [scriptUpdates, setScriptUpdates] = useState<Record<string, ScriptUpdateItem>>({});
  const [scriptUpdateChecking, setScriptUpdateChecking] = useState(false);
  const autoUpdateCheckedRef = useRef(false);
  const beforeNavigateRef = useRef<BeforeNavigateGuard | null>(null);

  const registerBeforeNavigate = useCallback((guard: BeforeNavigateGuard | null) => {
    beforeNavigateRef.current = guard;
  }, []);

  const navigate = useCallback(
    (nextTab: NavTab, nextSubTab?: string | null, opts?: { force?: boolean }) => {
      const cleanSub = nextSubTab ?? null;
      if (
        !opts?.force &&
        beforeNavigateRef.current &&
        !beforeNavigateRef.current(nextTab, cleanSub)
      ) {
        return;
      }
      setTabState(nextTab);
      setSubTab(cleanSub);
      if (typeof window !== "undefined") {
        const targetHash = buildLocationHash(nextTab, cleanSub);
        if (window.location.hash !== targetHash) {
          window.history.pushState(null, "", targetHash);
        }
      }
    },
    [],
  );

  const setTab = useCallback(
    (next: NavTab) => {
      navigate(next, null);
    },
    [navigate],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const parsed = parseLocationHash();
      setTabState(parsed.tab);
      setSubTab(parsed.subTab);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const setActiveDeviceId = useCallback((id: string) => {
    setActiveDeviceIdState(id);
    try {
      localStorage.setItem(ACTIVE_DEVICE_KEY, id);
    } catch {
      // ignore
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const res = await api.listDevices();
      setDevices(res.items);
      setActiveDeviceIdState((prev) => {
        if (prev && !res.items.some((d) => d.deviceId === prev)) {
          try {
            localStorage.setItem(ACTIVE_DEVICE_KEY, "");
          } catch {
            // ignore
          }
          return "";
        }
        return prev;
      });
    } catch {
      // keep existing device cache
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  const resolveTargetDeviceId = useCallback(() => {
    if (activeDeviceId && devices.some((d) => d.deviceId === activeDeviceId)) {
      return activeDeviceId;
    }
    return devices.find((d) => d.enabled)?.deviceId ?? devices[0]?.deviceId ?? "";
  }, [activeDeviceId, devices]);

  const openScheduleWithSteps = useCallback(
    (steps: string[], deviceIds?: string | string[]) => {
      const normalized = Array.isArray(deviceIds)
        ? deviceIds.filter(Boolean)
        : deviceIds
          ? [deviceIds]
          : undefined;
      setScheduleDraftSteps({
        steps,
        deviceId: normalized?.[0],
        deviceIds: normalized,
      });
      navigate("schedules");
    },
    [navigate],
  );

  const clearScheduleDraftSteps = useCallback(() => {
    setScheduleDraftSteps(null);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (
      title: string,
      opts?: { tone?: ToastItem["tone"]; detail?: string; action?: ToastItem["action"] },
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [
        ...prev.slice(-3),
        { id, tone: opts?.tone ?? "info", title, detail: opts?.detail, action: opts?.action },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4800);
    },
    [],
  );

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    setResolvedTheme(applyThemeToDom(next));
  }, []);

  const setAutoOpenMonitor = useCallback((next: boolean) => {
    setAutoOpenMonitorState(next);
    try {
      localStorage.setItem(AUTO_OPEN_MONITOR_KEY, next ? "true" : "false");
    } catch {
      // ignore
    }
  }, []);

  const setShowScriptOverlay = useCallback((next: boolean) => {
    setShowScriptOverlayState(next);
    try {
      localStorage.setItem(SHOW_SCRIPT_OVERLAY_KEY, next ? "true" : "false");
    } catch {
      // ignore
    }
  }, []);

  const setAutoCheckUpdates = useCallback((next: boolean) => {
    setAutoCheckUpdatesState(next);
    try {
      localStorage.setItem(AUTO_CHECK_UPDATES_KEY, next ? "true" : "false");
    } catch {
      // ignore
    }
  }, []);

  const setIgnoredUpdateVersion = useCallback((version: string) => {
    const clean = version.trim();
    setIgnoredUpdateVersionState(clean);
    try {
      if (clean) {
        localStorage.setItem(IGNORED_UPDATE_VERSION_KEY, clean);
      } else {
        localStorage.removeItem(IGNORED_UPDATE_VERSION_KEY);
      }
    } catch {
      // ignore
    }
  }, []);

  const checkForUpdates = useCallback(async (force = false) => {
    setUpdateChecking(true);
    try {
      const res = await api.checkForUpdates(force);
      setUpdateInfo(res);
      persistUpdateInfo(res);
      return res;
    } catch {
      return null;
    } finally {
      setUpdateChecking(false);
    }
  }, []);

  const clearScriptUpdate = useCallback((scriptId: string) => {
    setScriptUpdates((prev) => {
      if (!(scriptId in prev)) return prev;
      const next = { ...prev };
      delete next[scriptId];
      return next;
    });
  }, []);

  const checkScriptUpdates = useCallback(async (force = false) => {
    setScriptUpdateChecking(true);
    try {
      const sourcesRes = await api.listMarketSources({ probe: false });
      const enabledSources = (sourcesRes.items ?? []).filter((s) => s.enabled);
      if (enabledSources.length === 0) {
        setScriptUpdates({});
        return {};
      }
      const [scriptsRes, marketRes] = await Promise.all([
        api.listScripts(),
        api.searchMarket({ refresh: force }),
      ]);
      const installedMap = new Map(
        (scriptsRes.items ?? []).map((sc) => [sc.scriptId, sc] as const),
      );
      const updates: Record<string, ScriptUpdateItem> = {};
      for (const hit of marketRes.items ?? []) {
        const installed = installedMap.get(hit.entry.id);
        if (!installed) continue;
        if (compareSemver(hit.entry.version, installed.version) <= 0) continue;
        const existing = updates[hit.entry.id];
        if (existing && compareSemver(hit.entry.version, existing.latestVersion) <= 0) {
          continue;
        }
        updates[hit.entry.id] = {
          scriptId: hit.entry.id,
          name: installed.name || hit.entry.name,
          currentVersion: installed.version,
          latestVersion: hit.entry.version,
          sourceId: hit.sourceId,
          sourceName: hit.sourceName,
          requiresConfirmation: hit.audit.requiresConfirmation,
          sensitivePermissions: hit.audit.sensitivePermissions,
          author: hit.entry.author,
        };
      }
      setScriptUpdates(updates);
      return updates;
    } catch {
      return {};
    } finally {
      setScriptUpdateChecking(false);
    }
  }, []);

  const openMonitor = useCallback((runId?: string) => {
    if (runId) setMonitorRunId(runId);
    setMonitorOpen(true);
  }, []);

  const closeMonitor = useCallback(() => {
    setMonitorOpen(false);
  }, []);

  const notifyRunStarted = useCallback(
    (
      title: string,
      runId?: string,
      detail?: string,
      opts?: { status?: "running" | "queued"; queuePosition?: number },
    ) => {
      if (opts?.status === "queued") {
        const posText = opts.queuePosition
          ? translate("store.queuePosition", { pos: opts.queuePosition })
          : translate("store.enteredQueue");
        pushToast(title, {
          tone: "info",
          detail: detail ? `${detail} · ${posText}` : posText,
          action: {
            label: translate("store.viewQueue"),
            onClick: () => openMonitor(),
          },
        });
        return;
      }
      if (autoOpenMonitor) {
        openMonitor(runId);
        return;
      }
      pushToast(title, {
        tone: "success",
        detail,
        action: {
          label: translate("store.viewScreen"),
          onClick: () => openMonitor(runId),
        },
      });
    },
    [autoOpenMonitor, openMonitor, pushToast],
  );

  useEffect(() => {
    setResolvedTheme(applyThemeToDom(theme));
    if (theme !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolvedTheme(applyThemeToDom("system"));
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [theme]);

  const isLockedOut =
    authState.needsSetup ||
    (authState.authRequired && authState.hasAdmin && !authState.authenticated);
  const canFetchProtected = authState.loaded && !isLockedOut;

  useEffect(() => {
    if (!canFetchProtected) return;
    void refreshDevices();
  }, [canFetchProtected, refreshDevices]);

  useEffect(() => {
    if (!canFetchProtected || !autoCheckUpdates || autoUpdateCheckedRef.current) return;
    const timer = window.setTimeout(() => {
      autoUpdateCheckedRef.current = true;
      void checkForUpdates(false);
      void checkScriptUpdates(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [canFetchProtected, autoCheckUpdates, checkForUpdates, checkScriptUpdates]);

  const lastRunSignatureRef = useRef<string>("");
  const sseRefreshTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api.getStatus();
      setStatus(next);
      setUpdateInfo((prev) => {
        if (prev && next.version && prev.currentVersion !== next.version) {
          persistUpdateInfo(null);
          return null;
        }
        return prev;
      });
      setActiveInterventions(next.activeInterventions ?? []);
      setStatusError(null);
      // 运行中或排队中的任务集合发生变化时同步刷新设备租约列表，避免设备卡片滞后
      const nextSignature = [
        ...next.activeRuns.map((r) => `a:${r.deviceId}:${r.runId}`),
        ...(next.queuedRuns ?? []).map((r) => `q:${r.deviceId}:${r.runId}:${r.queuePosition}`),
      ].join("|");
      if (lastRunSignatureRef.current !== "" && lastRunSignatureRef.current !== nextSignature) {
        void refreshDevices();
      }
      lastRunSignatureRef.current = nextSignature;
      // 服务端已能返回该实例（运行中或排队中）时，乐观 pending 即可交棒给真实状态
      setPendingRunKeys((prev) => {
        if (prev.size === 0) return prev;
        const keys = new Set(prev);
        for (const run of next.activeRuns) {
          keys.delete(`${run.scriptId ?? ""}\u0000${run.entryId ?? ""}\u0000${run.deviceId}`);
        }
        for (const run of next.queuedRuns ?? []) {
          keys.delete(`${run.scriptId ?? ""}\u0000${run.entryId ?? ""}\u0000${run.deviceId}`);
        }
        return keys.size === prev.size ? prev : keys;
      });
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }, [refreshDevices]);

  const isRunPending = useCallback(
    (scope: RunScope) => scope.deviceIds.some((id) => pendingRunKeys.has(pendingKey(scope, id))),
    [pendingRunKeys],
  );

  const markRunsPending = useCallback((scope: RunScope) => {
    setPendingRunKeys((prev) => {
      const keys = new Set(prev);
      for (const id of scope.deviceIds) keys.add(pendingKey(scope, id));
      return keys;
    });
  }, []);

  const clearRunsPending = useCallback((scope: RunScope) => {
    setPendingRunKeys((prev) => {
      if (prev.size === 0) return prev;
      const keys = new Set(prev);
      for (const id of scope.deviceIds) keys.delete(pendingKey(scope, id));
      return keys.size === prev.size ? prev : keys;
    });
  }, []);

  const stopScopeRuns = useCallback(
    async (runIds: string[], reason = translate("store.defaultStopReason")) => {
      const results = await Promise.allSettled(runIds.map((runId) => api.stopRun(runId, reason)));
      const stopped = results.filter((r) => r.status === "fulfilled").length;
      await refreshStatus();
      return { stopped, failed: results.length - stopped };
    },
    [refreshStatus],
  );

  const refreshAuthState = useCallback(async () => {
    try {
      const res = await api.getAuthState();
      const isValidShape = res && typeof res.authRequired === "boolean";
      const next: AuthState = isValidShape
        ? { ...res, loaded: true }
        : { ...INITIAL_AUTH_STATE, loaded: true };
      authStateRef.current = next;
      setAuthState(next);
      if (next.authenticated || next.hasAdmin || next.needsSetup) {
        setAuthPromptOpen(false);
      }
    } catch {
      // 兼容旧后端或未 mock /api/auth/state 的测试环境
      const next: AuthState = { ...INITIAL_AUTH_STATE, loaded: true };
      authStateRef.current = next;
      setAuthState(next);
    }
  }, []);

  useEffect(() => {
    void refreshAuthState();
  }, [refreshAuthState]);

  const hasActiveRuns =
    (status?.activeRuns.length ?? 0) > 0 || (status?.queuedRuns?.length ?? 0) > 0;
  useEffect(() => {
    if (!canFetchProtected) return;
    const isPageHidden = () => typeof document !== "undefined" && document.hidden;
    if (!isPageHidden()) {
      void refreshStatus();
    }
    const timer = window.setInterval(
      () => {
        if (!isPageHidden()) {
          void refreshStatus();
        }
      },
      hasActiveRuns ? 2000 : 5000,
    );
    const onVisibilityChange = () => {
      if (!isPageHidden()) {
        void refreshStatus();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [refreshStatus, hasActiveRuns, canFetchProtected]);

  useEffect(() => {
    const onUnauth = () => {
      const cur = authStateRef.current;
      if (!cur.loaded) {
        return;
      }
      if (cur.hasAdmin || cur.needsSetup) {
        setAuthPromptOpen(false);
        setAuthState((prev) => {
          const next = { ...prev, authenticated: false };
          authStateRef.current = next;
          return next;
        });
        return;
      }
      setAuthPromptOpen(true);
    };
    window.addEventListener("pilot:unauthorized", onUnauth);
    return () => window.removeEventListener("pilot:unauthorized", onUnauth);
  }, []);

  const onSseLog = useCallback((evt: LogEvent) => {
    setLiveLogs((prev) => [...prev.slice(-199), evt]);
  }, []);

  const onSseDeviceAction = useCallback((evt: DeviceActionEvent) => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<DeviceActionEvent>("pilot:device-action", { detail: evt }),
      );
    }
  }, []);

  const onSseHumanIntervention = useCallback(
    (evt: HumanInterventionEvent) => {
      setActiveInterventions((prev) => {
        const rest = prev.filter((item) => item.runId !== evt.runId);
        return evt.status === "waiting" ? [...rest, evt] : rest;
      });
      if (evt.status === "waiting") {
        pushToast(`${evt.title || translate("store.needIntervention")}`, {
          tone: "warn",
          detail: evt.message,
          action: {
            label: translate("store.goHandle"),
            onClick: () => {
              setActiveDeviceId(evt.deviceId);
              navigate("devices", evt.deviceId);
            },
          },
        });
      }
    },
    [navigate, pushToast, setActiveDeviceId],
  );

  const onSseRunUpdated = useCallback(() => {
    if (sseRefreshTimerRef.current !== null) {
      return;
    }
    sseRefreshTimerRef.current = window.setTimeout(() => {
      sseRefreshTimerRef.current = null;
      void Promise.all([refreshStatus(), refreshDevices()]);
    }, 80);
  }, [refreshDevices, refreshStatus]);

  useEffect(() => {
    return () => {
      if (sseRefreshTimerRef.current !== null) {
        window.clearTimeout(sseRefreshTimerRef.current);
      }
    };
  }, []);

  const sseConnected = useSseLogStream({
    enabled: typeof EventSource !== "undefined" && canFetchProtected,
    onLog: onSseLog,
    onRunUpdated: onSseRunUpdated,
    onDeviceAction: onSseDeviceAction,
    onHumanIntervention: onSseHumanIntervention,
  });

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore network error and force refresh
    }
    await refreshAuthState();
    pushToast(translate("store.loggedOut"), { tone: "info" });
  }, [refreshAuthState, pushToast]);

  const saveAuthToken = useCallback(
    async (token: string) => {
      setStoredToken(token);
      setAuthPromptOpen(false);
      await Promise.all([refreshAuthState(), refreshStatus(), refreshDevices()]);
      pushToast(
        getStoredToken() ? translate("store.tokenUpdated") : translate("store.tokenCleared"),
        { tone: "success" },
      );
    },
    [refreshAuthState, refreshDevices, refreshStatus, pushToast],
  );

  return (
    <AppStoreContext.Provider
      value={{
        tab,
        subTab,
        setTab,
        navigate,
        registerBeforeNavigate,
        theme,
        resolvedTheme,
        setTheme,
        status,
        statusError,
        activeRuns: status?.activeRuns ?? [],
        queuedRuns: status?.queuedRuns ?? [],
        activeInterventions,
        isRunPending,
        markRunsPending,
        clearRunsPending,
        stopScopeRuns,
        sseConnected,
        liveLogs,
        clearLiveLogs: () => setLiveLogs([]),
        refreshStatus,
        devices,
        devicesLoading,
        refreshDevices,
        activeDeviceId,
        setActiveDeviceId,
        resolveTargetDeviceId,
        scheduleDraftSteps,
        openScheduleWithSteps,
        clearScheduleDraftSteps,
        toasts,
        pushToast,
        dismissToast,
        notifyRunStarted,
        authState,
        refreshAuthState,
        logout,
        authPromptOpen,
        setAuthPromptOpen,
        saveAuthToken,
        monitorOpen,
        monitorRunId,
        openMonitor,
        closeMonitor,
        autoOpenMonitor,
        setAutoOpenMonitor,
        showScriptOverlay,
        setShowScriptOverlay,
        autoCheckUpdates,
        setAutoCheckUpdates,
        ignoredUpdateVersion,
        setIgnoredUpdateVersion,
        updateInfo,
        updateChecking,
        hasVisibleUpdate: Boolean(
          updateInfo?.hasUpdate &&
            updateInfo.latestVersion &&
            updateInfo.latestVersion !== ignoredUpdateVersion,
        ),
        checkForUpdates,
        scriptUpdates,
        scriptUpdateChecking,
        checkScriptUpdates,
        clearScriptUpdate,
      }}
    >
      {children}
    </AppStoreContext.Provider>
  );
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error("useAppStore must be used inside AppStoreProvider");
  return ctx;
}

export function useShowScriptOverlay(): boolean {
  const ctx = useContext(AppStoreContext);
  return ctx ? ctx.showScriptOverlay : true;
}
