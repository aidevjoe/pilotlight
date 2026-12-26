import {
  type ApprovalPublicView,
  DEFAULT_HEADLESS_POOL_ID,
  type DeviceActionEvent,
  type HumanInterventionEvent,
  isHeadlessTargetId,
  type TargetKind,
} from "@pilot/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "./api/client.js";
import type {
  ActiveRunItem,
  FleetDeviceItem,
  QueuedRunItem,
  StatusPayload,
  UpdateCheckPayload,
} from "./api/types.js";
import { useAuth } from "./auth-context.js";
import { emitDeviceAction } from "./device-action-bus.js";
import { getActiveLocale, translate } from "./i18n/index.js";
import { useLogsActions } from "./logs-context.js";
import { resolveEffectiveMarketHit } from "./market-compat.js";
import { compareSemver } from "./semver.js";
import { type ScriptUpdatedEvent, useSseLogStream } from "./sse.js";

/** 运行态查询的作用域：脚本 + 入口 + 目标集合（物理设备 ID 或默认 Headless 执行池 ID）。 */
export interface RunScope {
  scriptId: string;
  entryId?: string;
  targetIds: string[];
}

function pendingKey(scope: RunScope, targetId: string): string {
  return `${scope.scriptId}\u0000${scope.entryId ?? ""}\u0000${targetId}`;
}

/** 归一化运行实例的目标标识（无设备任务映射为 DEFAULT_HEADLESS_POOL_ID，与后端契约一致）。 */
function resolveRunTargetKey(run: { targetKind?: TargetKind; targetId?: string }): string {
  if (run.targetKind === "headless" || !run.targetId || isHeadlessTargetId(run.targetId)) {
    return run.targetId && isHeadlessTargetId(run.targetId)
      ? run.targetId
      : DEFAULT_HEADLESS_POOL_ID;
  }
  return run.targetId;
}

/** 按作用域筛出正在运行的实例；entryId 精确匹配（undefined 只匹配 undefined）。 */
export function findScopeRuns(activeRuns: ActiveRunItem[], scope: RunScope): ActiveRunItem[] {
  const targets = new Set(scope.targetIds);
  return activeRuns.filter(
    (run) =>
      run.scriptId === scope.scriptId &&
      (run.entryId ?? undefined) === (scope.entryId ?? undefined) &&
      targets.has(resolveRunTargetKey(run)),
  );
}

export function countScopeRuns(activeRuns: ActiveRunItem[], scope: RunScope): number {
  return findScopeRuns(activeRuns, scope).length;
}

/**
 * 自动化页按「脚本 + 入口」跨所有目标汇总运行实例。
 * 与 findScopeRuns 的区别：不按当前 UI 选中的目标过滤——运行实例是按启动时的目标创建的，
 * 用户之后改选目标也不应影响停止范围，否则会漏停。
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
  const targets = new Set(scope.targetIds);
  return queuedRuns.filter(
    (run) =>
      run.scriptId === scope.scriptId &&
      (run.entryId ?? undefined) === (scope.entryId ?? undefined) &&
      targets.has(resolveRunTargetKey(run)),
  );
}

/** 跨所有目标汇总某脚本入口的排队实例。 */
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

export type NavTab =
  | "dashboard"
  | "devices"
  | "automation"
  | "schedules"
  | "approvals"
  | "env"
  | "history"
  | "settings";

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
  targetIds?: string[];
  targetKind?: TargetKind;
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
  fallbackRelease?: boolean;
  latestUpstreamVersion?: string;
  requiredPilotVersion?: string;
}

export type BeforeNavigateGuard = (nextTab: NavTab, nextSubTab: string | null) => boolean;

interface AppStoreValue {
  tab: NavTab;
  subTab: string | null;
  setTab: (next: NavTab) => void;
  navigate: (
    nextTab: NavTab,
    nextSubTab?: string | null,
    opts?: { force?: boolean; query?: string },
  ) => void;
  registerBeforeNavigate: (guard: BeforeNavigateGuard | null) => void;
  theme: ThemePreference;
  resolvedTheme: "dark" | "light";
  setTheme: (next: ThemePreference) => void;
  status: StatusPayload | null;
  statusLoaded: boolean;
  isHeadlessMode: boolean;
  statusError: string | null;
  activeRuns: ActiveRunItem[];
  queuedRuns: QueuedRunItem[];
  activeInterventions: HumanInterventionEvent[];
  pendingApprovalsCount: number;
  approvalVersion: number;
  isRunPending: (scope: RunScope) => boolean;
  markRunsPending: (scope: RunScope) => void;
  clearRunsPending: (scope: RunScope) => void;
  stopScopeRuns: (
    runIds: string[],
    reason?: string,
  ) => Promise<{ stopped: number; failed: number }>;
  sseConnected: boolean;
  refreshStatus: () => Promise<void>;
  devices: FleetDeviceItem[];
  devicesLoading: boolean;
  refreshDevices: () => Promise<void>;
  activeDeviceId: string;
  setActiveDeviceId: (id: string) => void;
  resolveTargetDeviceId: () => string;
  syncTargetIds: string[];
  setSyncTargetIds: (next: string[] | ((prev: string[]) => string[])) => void;
  toggleSyncTarget: (deviceId: string) => void;
  clearSyncTargets: () => void;
  scheduleDraftSteps: ScheduleDraftHandoff | null;
  openScheduleWithSteps: (
    steps: string[],
    targetIds?: string | string[],
    opts?: { targetKind?: TargetKind },
  ) => void;
  clearScheduleDraftSteps: () => void;
  pushToast: (
    title: string,
    opts?: { tone?: ToastItem["tone"]; detail?: string; action?: ToastItem["action"] },
  ) => void;
  dismissToast: (id: string) => void;
  notifyRunStarted: (
    title: string,
    runId?: string,
    detail?: string,
    opts?: {
      status?: "running" | "queued";
      queuePosition?: number;
      targetKind?: TargetKind;
    },
  ) => void;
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
  ignoredScriptVersions: Record<string, string>;
  ignoreScriptUpdateVersion: (scriptId: string, version: string) => void;
  unignoreScriptUpdateVersion: (scriptId: string) => void;
  scriptUpdates: Record<string, ScriptUpdateItem>;
  visibleScriptUpdates: Record<string, ScriptUpdateItem>;
  hasVisibleScriptUpdates: boolean;
  scriptUpdateChecking: boolean;
  checkScriptUpdates: (force?: boolean) => Promise<Record<string, ScriptUpdateItem>>;
  clearScriptUpdate: (scriptId: string) => void;
}

const AppStoreContext = createContext<AppStoreValue | null>(null);
const ToastContext = createContext<ToastItem[]>([]);

const AUTO_OPEN_MONITOR_KEY = "pilot.autoOpenMonitor";
const SHOW_SCRIPT_OVERLAY_KEY = "pilot.showScriptOverlay";
const UPDATE_INFO_CACHE_KEY = "pilot.updateInfoCache";
const ACTIVE_DEVICE_KEY = "pilot.activeDeviceId";

interface SavedTabRoute {
  subTab: string | null;
  query?: string;
}

const EMPTY_ACTIVE_RUNS: ActiveRunItem[] = [];
const EMPTY_QUEUED_RUNS: QueuedRunItem[] = [];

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
    case "automation":
    case "schedules":
    case "approvals":
    case "env":
    case "history":
    case "settings":
      return raw;
    default:
      return "dashboard";
  }
}

function parseHashString(hashOrUrl: string): { tab: NavTab; subTab: string | null } {
  let raw = hashOrUrl.trim();
  const hashIdx = raw.indexOf("#");
  if (hashIdx >= 0) {
    raw = raw.slice(hashIdx + 1);
  }
  raw = raw.replace(/^\/+/, "").trim();
  if (!raw) {
    return { tab: "dashboard", subTab: null };
  }
  const [pathPart = "", queryPart = ""] = raw.split("?", 2);
  const parts = pathPart.split("/").filter(Boolean);
  const tab = normalizeTab(parts[0]);
  let sub: string | null = null;
  if (parts[1]) {
    try {
      sub = decodeURIComponent(parts[1]);
    } catch {
      sub = parts[1];
    }
  } else if (queryPart) {
    const params = new URLSearchParams(queryPart);
    const fromQuery =
      (tab === "history" ? params.get("runId") : null) ??
      (tab === "devices" ? params.get("deviceId") : null) ??
      (tab === "approvals" ? params.get("approvalId") : null) ??
      params.get("id");
    const trimmed = fromQuery?.trim();
    if (trimmed) {
      sub = trimmed;
    }
  }
  return { tab, subTab: sub };
}

function parseLocationHash(): { tab: NavTab; subTab: string | null } {
  if (typeof window === "undefined") {
    return { tab: "dashboard", subTab: null };
  }
  return parseHashString(window.location.hash);
}

function extractHashQueryString(hashOrUrl?: string): string {
  const raw = hashOrUrl ?? (typeof window !== "undefined" ? window.location.hash : "");
  const qIdx = raw.indexOf("?");
  return qIdx >= 0 ? raw.slice(qIdx + 1).trim() : "";
}

function buildLocationHash(tab: NavTab, subTab: string | null, query?: string): string {
  const base = subTab ? `#/${tab}/${encodeURIComponent(subTab)}` : `#/${tab}`;
  const cleanQuery = query ? query.replace(/^\?+/, "").trim() : "";
  return cleanQuery ? `${base}?${cleanQuery}` : base;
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

/** 检测页面上是否已有除实时监控弹窗之外的其他打开态弹窗/抽屉，避免后台任务自动弹窗打断当前操作。 */
function hasOtherOpenDialog(): boolean {
  return (
    typeof document !== "undefined" &&
    Boolean(document.querySelector("dialog[open]:not(.pl-monitor-modal)"))
  );
}

function applyThemeToDom(pref: ThemePreference): "dark" | "light" {
  const effective = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = effective;
    const color = effective === "dark" ? "#09080e" : "#f6f5f2";
    for (const themeMeta of document.querySelectorAll('meta[name="theme-color"]')) {
      themeMeta.setAttribute("content", color);
    }
  }
  try {
    localStorage.setItem("pilot.theme", pref);
  } catch {
    // ignore
  }
  return effective;
}

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const { canFetchProtected } = useAuth();
  const { appendLiveLog, getLastSeq } = useLogsActions();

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
  const devicesRef = useRef<FleetDeviceItem[]>(devices);
  devicesRef.current = devices;
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [activeDeviceId, setActiveDeviceIdState] = useState<string>(resolveInitialActiveDevice);
  const activeDeviceIdRef = useRef<string>(activeDeviceId);
  activeDeviceIdRef.current = activeDeviceId;
  const [syncTargetIds, setSyncTargetIdsState] = useState<string[]>([]);
  const [scheduleDraftSteps, setScheduleDraftSteps] = useState<ScheduleDraftHandoff | null>(null);
  const [activeInterventions, setActiveInterventions] = useState<HumanInterventionEvent[]>([]);
  const [approvalVersion, setApprovalVersion] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const monitorOpenRef = useRef(false);
  monitorOpenRef.current = monitorOpen;
  const [monitorRunId, setMonitorRunId] = useState<string | null>(null);
  const monitorRunIdRef = useRef<string | null>(null);
  monitorRunIdRef.current = monitorRunId;
  const [autoOpenMonitor, setAutoOpenMonitorState] = useState<boolean>(() =>
    resolveBoolPreference(AUTO_OPEN_MONITOR_KEY, false),
  );
  const autoOpenMonitorRef = useRef(autoOpenMonitor);
  autoOpenMonitorRef.current = autoOpenMonitor;
  const hasSeededActiveRunsRef = useRef(false);
  const seenActiveRunIdsRef = useRef<Set<string>>(new Set());
  const [showScriptOverlay, setShowScriptOverlayState] = useState<boolean>(() =>
    resolveBoolPreference(SHOW_SCRIPT_OVERLAY_KEY, true),
  );
  const [autoCheckUpdates, setAutoCheckUpdatesState] = useState<boolean>(true);
  const autoCheckUpdatesRef = useRef(true);
  autoCheckUpdatesRef.current = autoCheckUpdates;
  const [ignoredUpdateVersion, setIgnoredUpdateVersionState] = useState<string>("");
  const [ignoredScriptVersions, setIgnoredScriptVersionsState] = useState<Record<string, string>>(
    {},
  );
  const ignoredScriptVersionsRef = useRef<Record<string, string>>({});
  ignoredScriptVersionsRef.current = ignoredScriptVersions;
  const committedIgnoredScriptVersionsRef = useRef<Record<string, string>>({});
  const ignoredScriptVersionsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const ignoredScriptVersionsRevisionRef = useRef(0);
  const [consoleConfigLoaded, setConsoleConfigLoaded] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckPayload | null>(resolveInitialUpdateInfo);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [scriptUpdates, setScriptUpdates] = useState<Record<string, ScriptUpdateItem>>({});
  const scriptUpdatesRef = useRef<Record<string, ScriptUpdateItem>>({});
  scriptUpdatesRef.current = scriptUpdates;
  const [scriptUpdateChecking, setScriptUpdateChecking] = useState(false);
  const autoUpdateCheckedRef = useRef(false);
  const beforeNavigateRef = useRef<BeforeNavigateGuard | null>(null);

  const registerBeforeNavigate = useCallback((guard: BeforeNavigateGuard | null) => {
    beforeNavigateRef.current = guard;
  }, []);

  const routeRef = useRef<{ tab: NavTab; subTab: string | null }>({ tab, subTab });
  routeRef.current = { tab, subTab };

  const [initialSavedRoutes] = useState<Partial<Record<NavTab, SavedTabRoute>>>(() => {
    const initQuery = extractHashQueryString();
    return {
      [initialRoute.tab]: initQuery
        ? { subTab: initialRoute.subTab, query: initQuery }
        : { subTab: initialRoute.subTab },
    };
  });
  const lastRoutesRef = useRef<Partial<Record<NavTab, SavedTabRoute>>>(initialSavedRoutes);

  const navigate = useCallback(
    (nextTab: NavTab, nextSubTab?: string | null, opts?: { force?: boolean; query?: string }) => {
      const cleanSub = nextSubTab ?? null;
      const cleanQuery = opts?.query ? opts.query.replace(/^\?+/, "").trim() : "";
      if (
        !opts?.force &&
        beforeNavigateRef.current &&
        !beforeNavigateRef.current(nextTab, cleanSub)
      ) {
        return;
      }
      const routes = lastRoutesRef.current ?? {};
      const current = routeRef.current;
      if (current.tab !== nextTab) {
        const currentQuery = extractHashQueryString();
        routes[current.tab] = currentQuery
          ? { subTab: current.subTab, query: currentQuery }
          : { subTab: current.subTab };
      }
      routes[nextTab] = cleanQuery ? { subTab: cleanSub, query: cleanQuery } : { subTab: cleanSub };
      lastRoutesRef.current = routes;

      routeRef.current = { tab: nextTab, subTab: cleanSub };
      setTabState(nextTab);
      setSubTab(cleanSub);
      if (typeof window !== "undefined") {
        const targetHash = buildLocationHash(nextTab, cleanSub, cleanQuery);
        if (window.location.hash !== targetHash) {
          window.history.pushState(null, "", targetHash);
        }
      }
    },
    [],
  );

  const setTab = useCallback(
    (next: NavTab) => {
      const current = routeRef.current;
      if (next === current.tab) {
        navigate(next, null, { query: "" });
        return;
      }
      const saved = lastRoutesRef.current?.[next];
      navigate(next, saved?.subTab ?? null, { query: saved?.query ?? "" });
    },
    [navigate],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onRouteChange = () => {
      const parsed = parseLocationHash();
      const nextQuery = extractHashQueryString();
      const current = routeRef.current;
      const routes = lastRoutesRef.current ?? {};
      if (parsed.tab === current.tab && parsed.subTab === current.subTab) {
        routes[parsed.tab] = nextQuery
          ? { subTab: parsed.subTab, query: nextQuery }
          : { subTab: parsed.subTab };
        lastRoutesRef.current = routes;
        return;
      }
      if (beforeNavigateRef.current && !beforeNavigateRef.current(parsed.tab, parsed.subTab)) {
        const prevSaved = routes[current.tab];
        const restoreHash = buildLocationHash(current.tab, current.subTab, prevSaved?.query);
        if (window.location.hash !== restoreHash) {
          window.history.replaceState(null, "", restoreHash);
        }
        return;
      }
      routes[parsed.tab] = nextQuery
        ? { subTab: parsed.subTab, query: nextQuery }
        : { subTab: parsed.subTab };
      lastRoutesRef.current = routes;
      routeRef.current = { tab: parsed.tab, subTab: parsed.subTab };
      setTabState(parsed.tab);
      setSubTab(parsed.subTab);
    };
    window.addEventListener("hashchange", onRouteChange);
    window.addEventListener("popstate", onRouteChange);
    return () => {
      window.removeEventListener("hashchange", onRouteChange);
      window.removeEventListener("popstate", onRouteChange);
    };
  }, []);

  // 接收 Service Worker 通知点击发来的深链跳转指令
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== "pilotlight:navigate" || typeof data.url !== "string") {
        return;
      }
      const parsed = parseHashString(data.url);
      navigate(parsed.tab, parsed.subTab, { query: extractHashQueryString(data.url) });
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onSwMessage);
  }, [navigate]);

  const setActiveDeviceId = useCallback((id: string) => {
    setActiveDeviceIdState(id);
    try {
      localStorage.setItem(ACTIVE_DEVICE_KEY, id);
    } catch {
      // ignore
    }
  }, []);

  const statusLoaded = status !== null;
  const isHeadlessMode = status?.mode === "headless" || status?.devices?.enabled === false;
  const isHeadlessModeRef = useRef(false);
  isHeadlessModeRef.current = isHeadlessMode;
  const initialDevicesSyncedRef = useRef(false);

  const setSyncTargetIds = useCallback((next: string[] | ((prev: string[]) => string[])) => {
    setSyncTargetIdsState((prev) => {
      const raw = typeof next === "function" ? next(prev) : next;
      const seen = new Set<string>();
      const deduped: string[] = [];
      for (const id of raw) {
        if (id && !seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      return deduped;
    });
  }, []);

  const toggleSyncTarget = useCallback((deviceId: string) => {
    setSyncTargetIdsState((prev) =>
      prev.includes(deviceId) ? prev.filter((id) => id !== deviceId) : [...prev, deviceId],
    );
  }, []);

  const clearSyncTargets = useCallback(() => {
    setSyncTargetIdsState([]);
  }, []);

  const devicesReqIdRef = useRef(0);
  const statusReqIdRef = useRef(0);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const refreshDevices = useCallback(async () => {
    if (isHeadlessModeRef.current) {
      setDevices([]);
      setSyncTargetIdsState([]);
      setDevicesLoading(false);
      return;
    }
    if (!initialDevicesSyncedRef.current) {
      return;
    }
    const reqId = ++devicesReqIdRef.current;
    try {
      const res = await api.listDevices();
      if (reqId !== devicesReqIdRef.current) return;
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
      setSyncTargetIdsState((prev) => {
        if (prev.length === 0) return prev;
        const valid = prev.filter((id) => res.items.some((d) => d.deviceId === id));
        return valid.length === prev.length ? prev : valid;
      });
    } catch {
      // keep existing device cache
    } finally {
      if (reqId === devicesReqIdRef.current) {
        setDevicesLoading(false);
      }
    }
  }, []);

  const resolveTargetDeviceId = useCallback(() => {
    if (activeDeviceId && devices.some((d) => d.deviceId === activeDeviceId)) {
      return activeDeviceId;
    }
    return devices.find((d) => d.enabled)?.deviceId ?? devices[0]?.deviceId ?? "";
  }, [activeDeviceId, devices]);

  const openScheduleWithSteps = useCallback(
    (steps: string[], targetIds?: string | string[], opts?: { targetKind?: TargetKind }) => {
      const normalized = Array.isArray(targetIds)
        ? targetIds.filter(Boolean)
        : targetIds
          ? [targetIds]
          : undefined;
      setScheduleDraftSteps({
        steps,
        targetIds: normalized,
        targetKind: opts?.targetKind,
      });
      navigate("schedules");
    },
    [navigate],
  );

  const clearScheduleDraftSteps = useCallback(() => {
    setScheduleDraftSteps(null);
  }, []);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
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
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4800);
      toastTimersRef.current.set(id, timer);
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

  const setAutoCheckUpdates = useCallback(
    (next: boolean) => {
      let prev = true;
      setAutoCheckUpdatesState((cur) => {
        prev = cur;
        return next;
      });
      void api.saveConfig({ console: { autoCheckUpdates: next } }).catch((err) => {
        setAutoCheckUpdatesState(prev);
        pushToast(translate("settings.saveFailed"), { tone: "danger", detail: String(err) });
      });
    },
    [pushToast],
  );

  const setIgnoredUpdateVersion = useCallback(
    (version: string) => {
      const clean = version.trim();
      let prev = "";
      setIgnoredUpdateVersionState((cur) => {
        prev = cur;
        return clean;
      });
      void api.saveConfig({ console: { ignoredUpdateVersion: clean } }).catch((err) => {
        setIgnoredUpdateVersionState(prev);
        pushToast(translate("settings.saveFailed"), { tone: "danger", detail: String(err) });
      });
    },
    [pushToast],
  );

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

  const mutateIgnoredScriptVersions = useCallback(
    (updater: (prev: Record<string, string>) => Record<string, string> | null) => {
      const optimistic = updater(ignoredScriptVersionsRef.current);
      if (!optimistic) return;
      const rev = ++ignoredScriptVersionsRevisionRef.current;
      ignoredScriptVersionsRef.current = optimistic;
      setIgnoredScriptVersionsState(optimistic);
      ignoredScriptVersionsSaveChainRef.current = ignoredScriptVersionsSaveChainRef.current.then(
        async () => {
          const prevCommitted = committedIgnoredScriptVersionsRef.current;
          const nextToSave = updater(prevCommitted);
          if (!nextToSave) return;
          try {
            await api.saveConfig({ console: { ignoredScriptVersions: nextToSave } });
            committedIgnoredScriptVersionsRef.current = nextToSave;
            if (ignoredScriptVersionsRevisionRef.current === rev) {
              ignoredScriptVersionsRef.current = nextToSave;
              setIgnoredScriptVersionsState(nextToSave);
            }
          } catch (err) {
            if (ignoredScriptVersionsRevisionRef.current === rev) {
              ignoredScriptVersionsRef.current = prevCommitted;
              setIgnoredScriptVersionsState(prevCommitted);
            }
            pushToast(translate("settings.saveFailed"), { tone: "danger", detail: String(err) });
          }
        },
      );
    },
    [pushToast],
  );

  const ignoreScriptUpdateVersion = useCallback(
    (scriptId: string, version: string) => {
      const cleanId = scriptId.trim();
      const cleanVersion = version.trim();
      if (!cleanId || !cleanVersion) return;
      mutateIgnoredScriptVersions((prev) => {
        if (prev[cleanId] === cleanVersion) return null;
        return { ...prev, [cleanId]: cleanVersion };
      });
    },
    [mutateIgnoredScriptVersions],
  );

  const unignoreScriptUpdateVersion = useCallback(
    (scriptId: string) => {
      const cleanId = scriptId.trim();
      if (!cleanId) return;
      mutateIgnoredScriptVersions((prev) => {
        if (!(cleanId in prev)) return null;
        const next = { ...prev };
        delete next[cleanId];
        return next;
      });
    },
    [mutateIgnoredScriptVersions],
  );

  const clearScriptUpdate = useCallback(
    (scriptId: string) => {
      setScriptUpdates((prev) => {
        if (!(scriptId in prev)) return prev;
        const next = { ...prev };
        delete next[scriptId];
        return next;
      });
      if (scriptId in ignoredScriptVersionsRef.current) {
        unignoreScriptUpdateVersion(scriptId);
      }
    },
    [unignoreScriptUpdateVersion],
  );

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
        const resolved = resolveEffectiveMarketHit(hit);
        if (resolved.isCompletelyIncompatible) continue;
        if (compareSemver(resolved.effectiveVersion, installed.version) <= 0) continue;
        const existing = updates[hit.entry.id];
        if (existing && compareSemver(resolved.effectiveVersion, existing.latestVersion) <= 0) {
          continue;
        }
        updates[hit.entry.id] = {
          scriptId: hit.entry.id,
          name: installed.name || hit.entry.name,
          currentVersion: installed.version,
          latestVersion: resolved.effectiveVersion,
          sourceId: hit.sourceId,
          sourceName: hit.sourceName,
          requiresConfirmation: resolved.effectiveRequiresConfirmation,
          sensitivePermissions: resolved.effectiveSensitivePermissions,
          author: hit.entry.author,
          ...(resolved.fallbackRelease
            ? {
                fallbackRelease: true,
                latestUpstreamVersion: hit.entry.version,
                requiredPilotVersion: resolved.requiredPilotVersion,
              }
            : {}),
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
    monitorOpenRef.current = true;
    monitorRunIdRef.current = runId ?? null;
    setMonitorRunId(runId ?? null);
    setMonitorOpen(true);
  }, []);

  const closeMonitor = useCallback(() => {
    monitorOpenRef.current = false;
    monitorRunIdRef.current = null;
    setMonitorOpen(false);
    setMonitorRunId(null);
  }, []);

  const notifyRunStarted = useCallback(
    (
      title: string,
      runId?: string,
      detail?: string,
      opts?: {
        status?: "running" | "queued";
        queuePosition?: number;
        targetKind?: TargetKind;
      },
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
        if (runId) {
          seenActiveRunIdsRef.current.add(runId);
        }
        openMonitor(runId);
        return;
      }
      const isHeadless = opts?.targetKind === "headless";
      pushToast(title, {
        tone: "success",
        detail,
        action: {
          label: translate(isHeadless ? "store.viewLogs" : "store.viewScreen"),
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

  useEffect(() => {
    if (!canFetchProtected) {
      initialDevicesSyncedRef.current = false;
      hasSeededActiveRunsRef.current = false;
      seenActiveRunIdsRef.current.clear();
      return;
    }
    let cancelled = false;
    void api
      .getConfig()
      .then((cfg) => {
        if (cancelled) return;
        if (typeof cfg?.console?.autoCheckUpdates === "boolean") {
          setAutoCheckUpdatesState(cfg.console.autoCheckUpdates);
        }
        if (typeof cfg?.console?.ignoredUpdateVersion === "string") {
          setIgnoredUpdateVersionState(cfg.console.ignoredUpdateVersion);
        }
        if (
          cfg?.console?.ignoredScriptVersions &&
          typeof cfg.console.ignoredScriptVersions === "object"
        ) {
          const sanitized: Record<string, string> = {};
          for (const [k, v] of Object.entries(cfg.console.ignoredScriptVersions)) {
            if (typeof k === "string" && typeof v === "string" && k.trim() && v.trim()) {
              sanitized[k] = v;
            }
          }
          committedIgnoredScriptVersionsRef.current = sanitized;
          ignoredScriptVersionsRef.current = sanitized;
          setIgnoredScriptVersionsState(sanitized);
        }
        const activeLocale = getActiveLocale();
        if (cfg?.console?.locale !== activeLocale) {
          void api.saveConfig({ console: { locale: activeLocale } }).catch(() => {
            // 忽略后台语言同步失败
          });
        }
      })
      .catch(() => {
        // 忽略未提供 /api/config 或短暂网络异常
      })
      .finally(() => {
        if (!cancelled) setConsoleConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [canFetchProtected]);

  useEffect(() => {
    if (
      !canFetchProtected ||
      !consoleConfigLoaded ||
      !autoCheckUpdates ||
      autoUpdateCheckedRef.current
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      autoUpdateCheckedRef.current = true;
      void checkForUpdates(false);
      void checkScriptUpdates(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [
    canFetchProtected,
    consoleConfigLoaded,
    autoCheckUpdates,
    checkForUpdates,
    checkScriptUpdates,
  ]);

  const lastRunSignatureRef = useRef<string>("");
  const sseRefreshTimerRef = useRef<number | null>(null);
  const sseApprovalRefreshTimerRef = useRef<number | null>(null);
  const sseScriptRefreshTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    const reqId = ++statusReqIdRef.current;
    try {
      const next = await api.getStatus();
      if (reqId !== statusReqIdRef.current) return;
      const headless = next.mode === "headless" || next.devices?.enabled === false;
      isHeadlessModeRef.current = headless;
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
      if (!hasSeededActiveRunsRef.current) {
        hasSeededActiveRunsRef.current = true;
        seenActiveRunIdsRef.current = new Set(next.activeRuns.map((r) => r.runId));
      } else {
        const seen = seenActiveRunIdsRef.current;
        const newlyActiveRuns = next.activeRuns.filter((r) => !seen.has(r.runId));
        for (const run of next.activeRuns) {
          seen.add(run.runId);
        }
        if (seen.size > 500) {
          seenActiveRunIdsRef.current = new Set(next.activeRuns.map((r) => r.runId));
        }
        const resolveViewedDeviceId = (): string => {
          const currentSubTab = routeRef.current.subTab;
          const candidateSubTab = currentSubTab && currentSubTab !== "wall" ? currentSubTab : "";
          const deviceList = devicesRef.current;
          if (deviceList.length > 0) {
            if (candidateSubTab && deviceList.some((d) => d.deviceId === candidateSubTab)) {
              return candidateSubTab;
            }
            if (
              activeDeviceIdRef.current &&
              deviceList.some((d) => d.deviceId === activeDeviceIdRef.current)
            ) {
              return activeDeviceIdRef.current;
            }
            return deviceList[0]?.deviceId ?? "";
          }
          return candidateSubTab || activeDeviceIdRef.current || "";
        };
        const isWatchedOnDevicesPage = (run: ActiveRunItem): boolean => {
          if (routeRef.current.tab !== "devices" || run.targetKind !== "device") return false;
          if (routeRef.current.subTab === "wall") return true;
          const viewedDeviceId = resolveViewedDeviceId();
          return Boolean(viewedDeviceId && run.targetId === viewedDeviceId);
        };
        const autoOpenCandidates = newlyActiveRuns.filter((r) => !isWatchedOnDevicesPage(r));
        const newlyActiveIds = new Set(newlyActiveRuns.map((r) => r.runId));
        const isMonitorViewingActiveRun =
          monitorOpenRef.current &&
          (monitorRunIdRef.current
            ? next.activeRuns.some((r) => r.runId === monitorRunIdRef.current)
            : next.activeRuns.some((r) => !newlyActiveIds.has(r.runId)));
        if (
          autoOpenMonitorRef.current &&
          autoOpenCandidates.length > 0 &&
          !isMonitorViewingActiveRun &&
          !hasOtherOpenDialog()
        ) {
          const targetRun = autoOpenCandidates.reduce((latest, cur) =>
            cur.startedAt > latest.startedAt ? cur : latest,
          );
          openMonitor(targetRun.runId);
        }
      }
      const nextSignature = [
        ...next.activeRuns.map((r) => `a:${r.targetKind}:${r.targetId}:${r.runId}`),
        ...(next.queuedRuns ?? []).map(
          (r) => `q:${r.targetKind}:${r.targetId}:${r.runId}:${r.queuePosition}`,
        ),
      ].join("|");
      if (!initialDevicesSyncedRef.current) {
        initialDevicesSyncedRef.current = true;
        if (headless) {
          setDevices([]);
          setDevicesLoading(false);
        } else {
          void refreshDevices();
        }
      } else if (
        !headless &&
        lastRunSignatureRef.current !== "" &&
        lastRunSignatureRef.current !== nextSignature
      ) {
        void refreshDevices();
      }
      lastRunSignatureRef.current = nextSignature;
      setPendingRunKeys((prev) => {
        if (prev.size === 0) return prev;
        const keys = new Set(prev);
        const deleteForRun = (run: {
          scriptId?: string;
          entryId?: string;
          targetKind?: TargetKind;
          targetId?: string;
        }) => {
          const targetKey = resolveRunTargetKey(run);
          keys.delete(`${run.scriptId ?? ""}\u0000${run.entryId ?? ""}\u0000${targetKey}`);
        };
        for (const run of next.activeRuns) {
          deleteForRun(run);
        }
        for (const run of next.queuedRuns ?? []) {
          deleteForRun(run);
        }
        return keys.size === prev.size ? prev : keys;
      });
    } catch (err) {
      if (reqId !== statusReqIdRef.current) return;
      setStatusError(err instanceof Error ? err.message : String(err));
      if (!initialDevicesSyncedRef.current) {
        setDevicesLoading(false);
      }
    }
  }, [openMonitor, refreshDevices]);

  const isRunPending = useCallback(
    (scope: RunScope) => scope.targetIds.some((id) => pendingRunKeys.has(pendingKey(scope, id))),
    [pendingRunKeys],
  );

  const markRunsPending = useCallback((scope: RunScope) => {
    setPendingRunKeys((prev) => {
      const keys = new Set(prev);
      for (const id of scope.targetIds) keys.add(pendingKey(scope, id));
      return keys;
    });
  }, []);

  const clearRunsPending = useCallback((scope: RunScope) => {
    setPendingRunKeys((prev) => {
      if (prev.size === 0) return prev;
      const keys = new Set(prev);
      for (const id of scope.targetIds) keys.delete(pendingKey(scope, id));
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

  const onSseDeviceAction = useCallback((evt: DeviceActionEvent) => {
    emitDeviceAction(evt);
  }, []);

  const onSseHumanIntervention = useCallback(
    (evt: HumanInterventionEvent) => {
      setActiveInterventions((prev) => {
        const rest = prev.filter((item) => item.runId !== evt.runId);
        return evt.status === "waiting" ? [...rest, evt] : rest;
      });
      if (evt.status === "waiting") {
        const isHeadlessIntervention =
          isHeadlessModeRef.current || !evt.deviceId || isHeadlessTargetId(evt.deviceId);
        pushToast(`${evt.title || translate("store.needIntervention")}`, {
          tone: "warn",
          detail: evt.message,
          action: {
            label: translate("store.goHandle"),
            onClick: () => {
              if (isHeadlessIntervention) {
                openMonitor(evt.runId);
              } else {
                setActiveDeviceId(evt.deviceId);
                navigate("devices", evt.deviceId);
              }
            },
          },
        });
      }
    },
    [navigate, openMonitor, pushToast, setActiveDeviceId],
  );

  const onSseRunUpdated = useCallback(() => {
    if (sseRefreshTimerRef.current !== null) {
      return;
    }
    sseRefreshTimerRef.current = window.setTimeout(() => {
      sseRefreshTimerRef.current = null;
      if (isHeadlessModeRef.current || !initialDevicesSyncedRef.current) {
        void refreshStatus();
      } else {
        void Promise.all([refreshStatus(), refreshDevices()]);
      }
    }, 80);
  }, [refreshDevices, refreshStatus]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      if (sseRefreshTimerRef.current !== null) {
        window.clearTimeout(sseRefreshTimerRef.current);
      }
      if (sseApprovalRefreshTimerRef.current !== null) {
        window.clearTimeout(sseApprovalRefreshTimerRef.current);
      }
      if (sseScriptRefreshTimerRef.current !== null) {
        window.clearTimeout(sseScriptRefreshTimerRef.current);
      }
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const onSseApprovalUpdated = useCallback(
    (evt: ApprovalPublicView) => {
      setApprovalVersion((v) => v + 1);
      if (sseApprovalRefreshTimerRef.current === null) {
        sseApprovalRefreshTimerRef.current = window.setTimeout(() => {
          sseApprovalRefreshTimerRef.current = null;
          void refreshStatus();
        }, 80);
      }
      if (evt.status === "pending") {
        pushToast(evt.title || translate("store.newApproval"), {
          tone: "warn",
          detail: evt.body ? evt.body.slice(0, 120) : undefined,
          action: {
            label: translate("store.goHandle"),
            onClick: () => navigate("approvals", evt.approvalId),
          },
        });
      }
    },
    [navigate, pushToast, refreshStatus],
  );

  const onSseScriptUpdated = useCallback(
    (evt: ScriptUpdatedEvent) => {
      if (evt.action === "deleted") {
        clearScriptUpdate(evt.scriptId);
        return;
      }
      const nextVersion = evt.version;
      if (nextVersion) {
        const existingItem = scriptUpdatesRef.current[evt.scriptId];
        const shouldClear = Boolean(
          existingItem && compareSemver(existingItem.latestVersion, nextVersion) <= 0,
        );
        setScriptUpdates((prev) => {
          const item = prev[evt.scriptId];
          if (!item) return prev;
          if (compareSemver(item.latestVersion, nextVersion) <= 0) {
            const next = { ...prev };
            delete next[evt.scriptId];
            return next;
          }
          if (item.currentVersion === nextVersion) return prev;
          return { ...prev, [evt.scriptId]: { ...item, currentVersion: nextVersion } };
        });
        if (shouldClear && evt.scriptId in ignoredScriptVersionsRef.current) {
          unignoreScriptUpdateVersion(evt.scriptId);
        }
      }
      if (autoCheckUpdatesRef.current && sseScriptRefreshTimerRef.current === null) {
        sseScriptRefreshTimerRef.current = window.setTimeout(() => {
          sseScriptRefreshTimerRef.current = null;
          void checkScriptUpdates(false);
        }, 150);
      }
    },
    [checkScriptUpdates, clearScriptUpdate, unignoreScriptUpdateVersion],
  );

  const onSseReconnected = useCallback(() => {
    if (autoCheckUpdatesRef.current) {
      void checkScriptUpdates(false);
    }
  }, [checkScriptUpdates]);

  const sseConnected = useSseLogStream({
    enabled: typeof EventSource !== "undefined" && canFetchProtected,
    getLastSeq,
    onLog: appendLiveLog,
    onRunUpdated: onSseRunUpdated,
    onDeviceAction: onSseDeviceAction,
    onHumanIntervention: onSseHumanIntervention,
    onApprovalUpdated: onSseApprovalUpdated,
    onScriptUpdated: onSseScriptUpdated,
    onReconnected: onSseReconnected,
  });

  const hasActiveRuns =
    (status?.activeRuns.length ?? 0) > 0 || (status?.queuedRuns?.length ?? 0) > 0;

  // SSE 建连期间依赖服务端事件推送驱动即时刷新，大幅降低兜底轮询频率；断连时回退为高频轮询。
  const pollIntervalMs = sseConnected
    ? hasActiveRuns
      ? 10_000
      : 30_000
    : hasActiveRuns
      ? 2_000
      : 5_000;

  useEffect(() => {
    if (!canFetchProtected) return;
    const isPageHidden = () => typeof document !== "undefined" && document.hidden;
    if (!isPageHidden()) {
      void refreshStatus();
    }
    const timer = window.setInterval(() => {
      if (!isPageHidden()) {
        void refreshStatus();
      }
    }, pollIntervalMs);
    const onVisibilityChange = () => {
      if (!isPageHidden()) {
        void refreshStatus();
        if (!isHeadlessModeRef.current && initialDevicesSyncedRef.current) {
          void refreshDevices();
        }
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
  }, [refreshStatus, refreshDevices, pollIntervalMs, canFetchProtected]);

  const activeRuns = status?.activeRuns ?? EMPTY_ACTIVE_RUNS;
  const queuedRuns = status?.queuedRuns ?? EMPTY_QUEUED_RUNS;
  const pendingApprovalsCount = status?.pendingApprovalsCount ?? 0;
  const hasVisibleUpdate = Boolean(
    updateInfo?.hasUpdate &&
      updateInfo.latestVersion &&
      updateInfo.latestVersion !== ignoredUpdateVersion,
  );
  const visibleScriptUpdates = useMemo(() => {
    const next: Record<string, ScriptUpdateItem> = {};
    for (const [id, item] of Object.entries(scriptUpdates)) {
      const ignoredVer = ignoredScriptVersions[id];
      if (ignoredVer && compareSemver(item.latestVersion, ignoredVer) <= 0) {
        continue;
      }
      next[id] = item;
    }
    return next;
  }, [scriptUpdates, ignoredScriptVersions]);
  const hasVisibleScriptUpdates = Object.keys(visibleScriptUpdates).length > 0;

  const contextValue = useMemo<AppStoreValue>(
    () => ({
      tab,
      subTab,
      setTab,
      navigate,
      registerBeforeNavigate,
      theme,
      resolvedTheme,
      setTheme,
      status,
      statusLoaded,
      isHeadlessMode,
      statusError,
      activeRuns,
      queuedRuns,
      activeInterventions,
      pendingApprovalsCount,
      approvalVersion,
      isRunPending,
      markRunsPending,
      clearRunsPending,
      stopScopeRuns,
      sseConnected,
      refreshStatus,
      devices,
      devicesLoading,
      refreshDevices,
      activeDeviceId,
      setActiveDeviceId,
      resolveTargetDeviceId,
      syncTargetIds,
      setSyncTargetIds,
      toggleSyncTarget,
      clearSyncTargets,
      scheduleDraftSteps,
      openScheduleWithSteps,
      clearScheduleDraftSteps,
      pushToast,
      dismissToast,
      notifyRunStarted,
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
      hasVisibleUpdate,
      checkForUpdates,
      ignoredScriptVersions,
      ignoreScriptUpdateVersion,
      unignoreScriptUpdateVersion,
      scriptUpdates,
      visibleScriptUpdates,
      hasVisibleScriptUpdates,
      scriptUpdateChecking,
      checkScriptUpdates,
      clearScriptUpdate,
    }),
    [
      tab,
      subTab,
      setTab,
      navigate,
      registerBeforeNavigate,
      theme,
      resolvedTheme,
      setTheme,
      status,
      statusLoaded,
      isHeadlessMode,
      statusError,
      activeRuns,
      queuedRuns,
      activeInterventions,
      pendingApprovalsCount,
      approvalVersion,
      isRunPending,
      markRunsPending,
      clearRunsPending,
      stopScopeRuns,
      sseConnected,
      refreshStatus,
      devices,
      devicesLoading,
      refreshDevices,
      activeDeviceId,
      setActiveDeviceId,
      resolveTargetDeviceId,
      syncTargetIds,
      setSyncTargetIds,
      toggleSyncTarget,
      clearSyncTargets,
      scheduleDraftSteps,
      openScheduleWithSteps,
      clearScheduleDraftSteps,
      pushToast,
      dismissToast,
      notifyRunStarted,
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
      hasVisibleUpdate,
      checkForUpdates,
      ignoredScriptVersions,
      ignoreScriptUpdateVersion,
      unignoreScriptUpdateVersion,
      scriptUpdates,
      visibleScriptUpdates,
      hasVisibleScriptUpdates,
      scriptUpdateChecking,
      checkScriptUpdates,
      clearScriptUpdate,
    ],
  );

  return (
    <AppStoreContext.Provider value={contextValue}>
      <ToastContext.Provider value={toasts}>{children}</ToastContext.Provider>
    </AppStoreContext.Provider>
  );
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error("useAppStore must be used inside AppStoreProvider");
  return ctx;
}

export function useToasts(): ToastItem[] {
  return useContext(ToastContext);
}

export function useShowScriptOverlay(): boolean {
  const ctx = useContext(AppStoreContext);
  return ctx ? ctx.showScriptOverlay : true;
}
