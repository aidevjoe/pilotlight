import type { AppConfigView, IosCastMode, ScheduleWindow } from "@pilot/contracts";
import {
  Bell,
  Copy,
  Cpu,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanText,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Webhook,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "../components/settings/SettingsControls.js";
import { VisionModelsCard } from "../components/settings/VisionModelsCard.js";
import {
  Badge,
  Button,
  Card,
  CollapsibleSection,
  ConfirmDialog,
  Skeleton,
} from "../components/ui/index.js";
import { type AuthTokenItem, type ScriptListItem, api } from "../lib/api/client.js";
import type {
  AssetCheckReport,
  FleetDeviceItem,
  OcrTestResult,
  WebhookItem,
} from "../lib/api/types.js";
import { type ThemePreference, useAppStore } from "../lib/store.js";

export type SettingsSection =
  | "general"
  | "casting"
  | "recognition"
  | "notifications"
  | "runtime"
  | "security";

const SCRCPY_PRESETS = {
  smooth: { maxSize: 720, maxFps: 15, videoBitRate: 1_000_000, iFrameInterval: 4 },
  balanced: { maxSize: 960, maxFps: 24, videoBitRate: 2_000_000, iFrameInterval: 4 },
  sharp: { maxSize: 1280, maxFps: 30, videoBitRate: 4_000_000, iFrameInterval: 2 },
  ultra: { maxSize: 1080, maxFps: 60, videoBitRate: 4_000_000, iFrameInterval: 2 },
} as const;

type QualityPresetKey = keyof typeof SCRCPY_PRESETS | "custom";

/** 内置测试图：随 Web 产物一起分发，测试连接时无需设备或手动上传。 */
const OCR_TEST_SAMPLE_URL = "/ocr-sample.png";
let ocrTestSampleBase64: string | null = null;

async function loadOcrTestSample(): Promise<string> {
  if (ocrTestSampleBase64) return ocrTestSampleBase64;
  const res = await fetch(OCR_TEST_SAMPLE_URL);
  if (!res.ok) throw new Error(`内置测试图不可用（HTTP ${res.status}）`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  ocrTestSampleBase64 = btoa(binary);
  return ocrTestSampleBase64;
}

function detectQualityPreset(scrcpy: AppConfigView["scrcpy"]): QualityPresetKey {
  for (const [key, preset] of Object.entries(SCRCPY_PRESETS)) {
    if (
      scrcpy.maxSize === preset.maxSize &&
      scrcpy.maxFps === preset.maxFps &&
      scrcpy.videoBitRate === preset.videoBitRate &&
      scrcpy.iFrameInterval === preset.iFrameInterval
    ) {
      return key as keyof typeof SCRCPY_PRESETS;
    }
  }
  return "custom";
}

function serializeServerConfig(
  cfg: AppConfigView | null,
  headersText: string,
  secrets: { apiKey: string; appCode: string; secretKey: string },
): string {
  if (!cfg) return "";
  return JSON.stringify({
    ocr: cfg.ocr,
    patrol: cfg.patrol,
    scrcpy: cfg.scrcpy,
    iosCast: cfg.iosCast,
    console: cfg.console,
    scriptGateway: cfg.scriptGateway,
    retention: cfg.retention,
    watchdog: cfg.watchdog,
    headersText: headersText.trim(),
    secrets,
  });
}

const SETTINGS_NAV_GROUPS: ReadonlyArray<{
  label: string;
  items: ReadonlyArray<{ id: SettingsSection; label: string; icon: typeof SlidersHorizontal }>;
}> = [
  {
    label: "常规",
    items: [{ id: "general", label: "外观与体验", icon: SlidersHorizontal }],
  },
  {
    label: "设备与能力",
    items: [
      { id: "casting", label: "设备投屏", icon: Monitor },
      { id: "recognition", label: "识别与模型", icon: ScanText },
      { id: "notifications", label: "消息通知", icon: Bell },
    ],
  },
  {
    label: "系统与运维",
    items: [
      { id: "runtime", label: "运行与数据", icon: Cpu },
      { id: "security", label: "安全与组件", icon: ShieldCheck },
    ],
  },
];

const SECTION_META: Record<SettingsSection, { title: string; subtitle: string }> = {
  general: {
    title: "外观与体验",
    subtitle: "配置控制台主题、实时监视交互与后台冷却自动调度",
  },
  casting: {
    title: "设备投屏",
    subtitle: "管理 Android Scrcpy 实时流、物理屏看护与 iOS Swipt 投屏解锁策略",
  },
  recognition: {
    title: "识别与模型",
    subtitle: "配置跨平台文字识别 (OCR) 后端与本地端侧视觉图标模型 (ONNX)",
  },
  notifications: {
    title: "消息通知",
    subtitle: "管理告警推送渠道、事件路由规则与投递历史",
  },
  runtime: {
    title: "运行与数据",
    subtitle: "设置历史日志自动清理、画面停滞看门狗与脚本调用安全配额",
  },
  security: {
    title: "安全与组件",
    subtitle: "管理管理员登录密码、API 访问令牌、Webhook 外部触发及端侧核心组件校验",
  },
};

function WebhookSettingsCard() {
  const { pushToast } = useAppStore();
  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleWindow[]>([]);
  const [devices, setDevices] = useState<FleetDeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<"script" | "schedule">("script");
  const [targetId, setTargetId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<WebhookItem | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [whRes, scRes, schRes, devRes] = await Promise.all([
        api.listWebhooks(),
        api.listScripts(),
        api.listSchedules(),
        api.listDevices(),
      ]);
      setItems(whRes.items);
      setScripts(scRes.items);
      setSchedules(schRes.items);
      setDevices(devRes.items);
    } catch (err) {
      pushToast("加载 Webhook 列表失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const targetOptions = useMemo(
    () =>
      targetType === "script"
        ? scripts.map((s) => ({ id: s.scriptId, label: `${s.name} (${s.scriptId})` }))
        : schedules.map((s) => ({ id: s.id, label: `${s.label} (${s.id})` })),
    [targetType, scripts, schedules],
  );

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.some((o) => o.id === targetId)) {
      setTargetId(targetOptions[0]?.id ?? "");
    }
  }, [targetOptions, targetId]);

  useEffect(() => {
    if (devices.length > 0 && !devices.some((d) => d.deviceId === deviceId)) {
      setDeviceId(devices[0]?.deviceId ?? "");
    }
  }, [devices, deviceId]);

  const buildTriggerUrl = (secret: string) =>
    `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(secret)}`;

  const handleCreate = async () => {
    if (!name.trim() || !targetId || !deviceId) {
      pushToast("请填写名称并选择触发目标与执行设备", { tone: "warn" });
      return;
    }
    setCreating(true);
    try {
      await api.createWebhook({
        name: name.trim(),
        targetType,
        scriptId: targetType === "script" ? targetId : undefined,
        scheduleWindowId: targetType === "schedule" ? targetId : undefined,
        deviceId,
      });
      setName("");
      setShowForm(false);
      pushToast("Webhook 触发器已创建", { tone: "success" });
      await loadAll();
    } catch (err) {
      pushToast("创建 Webhook 失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCreating(false);
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast(`已复制 ${label}`, { tone: "success" }))
      .catch(() => pushToast("复制失败，请手动复制", { tone: "warn" }));
  };

  return (
    <Card
      title={
        <span className="pl-row">
          <Webhook size={16} /> Webhook 外部触发
          <Badge tone="neutral">{items.length}</Badge>
        </span>
      }
      action={
        <Button size="sm" variant="primary" onClick={() => setShowForm((v) => !v)}>
          <Plus size={13} /> {showForm ? "收起" : "新建 Webhook"}
        </Button>
      }
    >
      <p className="pl-help-text">
        供 iOS 快捷指令、Home Assistant、n8n 或 Cron 远程一键触发指定脚本或定时队列。支持 POST/GET
        调用，可在请求体或查询参数传入 <code className="mono">deviceId</code>、
        <code className="mono">params</code> 与 <code className="mono">waitSec</code>
        （同步等待结果，最多 60 秒）。
      </p>

      {showForm && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">名称</span>
              <input
                className="pl-input"
                placeholder="例如：快捷指令触发签到"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">触发类型</span>
              <select
                className="pl-select"
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as "script" | "schedule")}
              >
                <option value="script">运行指定脚本</option>
                <option value="schedule">触发定时队列</option>
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">
                {targetType === "script" ? "目标脚本" : "目标定时队列"}
              </span>
              <select
                className="pl-select"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {targetOptions.length === 0 ? (
                  <option value="">暂无可用目标</option>
                ) : (
                  targetOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))
                )}
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">默认执行设备（调用时可通过 deviceId 覆盖）</span>
              <select
                className="pl-select"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                {devices.length === 0 ? (
                  <option value="">暂无已登记设备</option>
                ) : (
                  devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.name} ({d.platform})
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>
          <div className="pl-row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" onClick={() => setShowForm(false)}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={creating || !name.trim() || !targetId || !deviceId}
              onClick={() => void handleCreate()}
            >
              {creating ? "创建中…" : "确认创建"}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <Skeleton rows={2} />
      ) : items.length === 0 ? (
        <div className="muted" style={{ fontSize: 12.5 }}>
          尚未创建 Webhook 触发器
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const curlCmd = `curl -X POST ${JSON.stringify(url)} -H "Content-Type: application/json" -d '{"waitSec":0}'`;
            const targetLabel =
              wh.targetType === "script"
                ? (scripts.find((s) => s.scriptId === wh.scriptId)?.name ?? wh.scriptId ?? "-")
                : (schedules.find((s) => s.id === wh.scheduleWindowId)?.label ??
                  wh.scheduleWindowId ??
                  "-");
            const devLabel = devices.find((d) => d.deviceId === wh.deviceId)?.name ?? wh.deviceId;
            return (
              <div key={wh.webhookId} className="pl-webhook-row">
                <div className="pl-between" style={{ gap: 8 }}>
                  <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
                    <strong>{wh.name}</strong>
                    <Badge tone={wh.enabled ? "success" : "neutral"}>
                      {wh.enabled ? "启用" : "已停用"}
                    </Badge>
                    <Badge tone="info">
                      {wh.targetType === "script" ? "脚本" : "队列"} · {targetLabel}
                    </Badge>
                    <Badge tone="neutral">{devLabel}</Badge>
                  </div>
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
                    <ToggleSwitch
                      ariaLabel={`启用或停用 Webhook ${wh.name}`}
                      checked={wh.enabled}
                      onChange={(checked) => {
                        void api
                          .updateWebhook(wh.webhookId, { enabled: checked })
                          .then(() => loadAll())
                          .catch((err) =>
                            pushToast("更新状态失败", {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      title="轮换触发密钥（旧 URL 将立即失效）"
                      aria-label={`轮换密钥 ${wh.name}`}
                      onClick={() => {
                        void api
                          .rotateWebhookSecret(wh.webhookId)
                          .then(() => {
                            pushToast(`已轮换「${wh.name}」的触发密钥`, { tone: "success" });
                            return loadAll();
                          })
                          .catch((err) =>
                            pushToast("轮换密钥失败", {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                      }}
                    >
                      <RefreshCw size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`删除 Webhook ${wh.name}`}
                      onClick={() => setConfirmDelete(wh)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>

                <div className="pl-webhook-url">
                  <code
                    className="mono"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {url}
                  </code>
                  <Button size="sm" onClick={() => copyText(url, "触发 URL")}>
                    <Copy size={11} /> URL
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => copyText(curlCmd, "curl 命令")}>
                    curl
                  </Button>
                </div>

                <div className="muted tabular" style={{ fontSize: 11.5 }}>
                  已触发 {wh.triggerCount} 次
                  {wh.lastTriggeredAt
                    ? ` · 最近触发 ${new Date(wh.lastTriggeredAt).toLocaleString("zh-CN", { hour12: false })}`
                    : " · 尚未触发"}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={`删除 Webhook「${confirmDelete?.name ?? ""}」？`}
        message="删除后，外部快捷指令或系统调用该 URL 将返回 404，此操作不可撤销。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDelete;
          if (!target) return;
          void api
            .deleteWebhook(target.webhookId)
            .then(() => {
              pushToast(`已删除 Webhook「${target.name}」`, { tone: "info" });
              return loadAll();
            })
            .catch((err) =>
              pushToast("删除失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />
    </Card>
  );
}

export function SettingsPage({
  section = "general",
  notificationsView,
}: {
  section?: SettingsSection;
  notificationsView?: ReactNode;
} = {}) {
  const {
    theme,
    setTheme,
    pushToast,
    navigate,
    setFloatingMonitorEnabled,
    autoOpenMonitor,
    setAutoOpenMonitor,
    showScriptOverlay,
    setShowScriptOverlay,
    authState,
    refreshAuthState,
    logout,
  } = useAppStore();

  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [savedConfig, setSavedConfig] = useState<AppConfigView | null>(null);
  const [savedHeadersText, setSavedHeadersText] = useState("{}");
  const [assets, setAssets] = useState<AssetCheckReport | null>(null);
  const [tokens, setTokens] = useState<AuthTokenItem[]>([]);
  const [authRequired, setAuthRequired] = useState(false);

  const [newTokenName, setNewTokenName] = useState("");
  const [createdRawToken, setCreatedRawToken] = useState("");
  const [confirmDeleteToken, setConfirmDeleteToken] = useState<AuthTokenItem | null>(null);
  const [setupUsername, setSetupUsername] = useState("admin");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [customQualitySelected, setCustomQualitySelected] = useState(false);

  // OCR API：请求头以 JSON 文本编辑，凭据只写不回显
  const [ocrHeadersText, setOcrHeadersText] = useState("{}");
  const [ocrSecrets, setOcrSecrets] = useState({
    apiKey: "",
    appCode: "",
    secretKey: "",
  });
  const [ocrTestResult, setOcrTestResult] = useState<OcrTestResult | null>(null);
  const [ocrTesting, setOcrTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [cfg, ast, tok] = await Promise.all([
        api.getConfig(),
        api.getAssets(),
        api.listTokens(),
      ]);
      const headersStr = JSON.stringify(cfg.ocr.api.headers, null, 2);
      setConfig(cfg);
      setSavedConfig(cfg);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setAssets(ast);
      setTokens(tok.items);
      setAuthRequired(tok.authRequired);
    } catch (err) {
      pushToast("加载系统设置失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const isDirty = useMemo(() => {
    if (!config || !savedConfig) return false;
    const currentSig = serializeServerConfig(config, ocrHeadersText, ocrSecrets);
    const savedSig = serializeServerConfig(savedConfig, savedHeadersText, {
      apiKey: "",
      appCode: "",
      secretKey: "",
    });
    return currentSig !== savedSig;
  }, [config, savedConfig, ocrHeadersText, savedHeadersText, ocrSecrets]);

  const discardChanges = () => {
    if (!savedConfig) return;
    setConfig(savedConfig);
    setCustomQualitySelected(false);
    setOcrHeadersText(savedHeadersText);
    setOcrSecrets({ apiKey: "", appCode: "", secretKey: "" });
    setFloatingMonitorEnabled(savedConfig.console?.floatingMonitorEnabled ?? true);
    pushToast("已还原未保存的更改", { tone: "info" });
  };

  const parseOcrHeaders = (): Record<string, string> | null => {
    try {
      const parsed = JSON.parse(ocrHeadersText.trim() || "{}") as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("必须是 JSON 对象");
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value !== "string") {
          throw new Error(`${key} 的值必须是字符串`);
        }
        headers[key] = value;
      }
      return headers;
    } catch (err) {
      pushToast("OCR 请求头不是合法的 JSON 对象", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  const saveAllConfig = async () => {
    if (!config) return;
    const headers = parseOcrHeaders();
    if (!headers) return;
    const usesApi =
      config.ocr.mode === "api" ||
      config.ocr.platform.android === "api" ||
      config.ocr.platform.ios === "api";
    if (usesApi && !config.ocr.api.url.trim()) {
      pushToast("已选择 OCR API 后端，请先填写服务地址", {
        tone: "warn",
        detail: "填写后可点「测试连接」确认能返回坐标，再保存生效",
      });
      return;
    }
    const apiRest = {
      url: config.ocr.api.url,
      timeoutMs: config.ocr.api.timeoutMs,
      coordSpace: config.ocr.api.coordSpace,
      maxResponseBytes: config.ocr.api.maxResponseBytes,
    };
    const secrets = {
      ...(ocrSecrets.apiKey.trim() ? { apiKey: ocrSecrets.apiKey.trim() } : {}),
      ...(ocrSecrets.appCode.trim() ? { appCode: ocrSecrets.appCode.trim() } : {}),
      ...(ocrSecrets.secretKey.trim() ? { secretKey: ocrSecrets.secretKey.trim() } : {}),
    };
    setSaving(true);
    try {
      const saved = await api.saveConfig({
        ocr: { ...config.ocr, api: { ...apiRest, headers, ...secrets } },
        patrol: config.patrol,
        scrcpy: config.scrcpy,
        iosCast: config.iosCast,
        console: config.console,
        scriptGateway: config.scriptGateway,
        retention: config.retention,
        watchdog: config.watchdog,
      });
      const headersStr = JSON.stringify(saved.ocr.api.headers, null, 2);
      setConfig(saved);
      setSavedConfig(saved);
      setCustomQualitySelected(false);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setOcrSecrets({ apiKey: "", appCode: "", secretKey: "" });
      setFloatingMonitorEnabled(saved.console?.floatingMonitorEnabled ?? true);
      pushToast("设置已保存并生效", { tone: "success" });
    } catch (err) {
      pushToast("保存配置失败", { tone: "danger", detail: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const runOcrConnectionTest = async () => {
    if (!config) return;
    const headers = parseOcrHeaders();
    if (!headers) return;
    setOcrTesting(true);
    try {
      const res = await api.testOcr({
        url: config.ocr.api.url.trim(),
        provider: config.ocr.provider,
        headers,
        timeoutMs: config.ocr.api.timeoutMs,
        coordSpace: config.ocr.api.coordSpace,
        imageBase64: await loadOcrTestSample(),
      });
      setOcrTestResult(res);
      if (!res.ok) {
        pushToast("OCR 服务连接失败", { tone: "danger", detail: res.error?.message });
      } else if (res.hasCoordinates) {
        pushToast(`连接成功，返回 ${res.nodeCount} 条带坐标文本`, { tone: "success" });
      } else {
        pushToast("连接成功，但服务未返回坐标（只能做文本识别）", { tone: "warn" });
      }
    } catch (err) {
      pushToast("OCR 连接测试失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOcrTesting(false);
    }
  };

  const createToken = async () => {
    if (!newTokenName.trim()) return;
    try {
      const res = await api.createToken(newTokenName.trim(), "admin");
      setCreatedRawToken(res.token);
      setNewTokenName("");
      pushToast("API 访问令牌已生成，请立即复制保存", { tone: "success" });
      await load();
    } catch (err) {
      pushToast("生成令牌失败", { tone: "danger", detail: String(err) });
    }
  };

  const handleSetupAdmin = async () => {
    const cleanUser = setupUsername.trim();
    if (cleanUser.length < 2) {
      pushToast("用户名至少需要 2 个字符", { tone: "warn" });
      return;
    }
    if (setupPassword.length < 6) {
      pushToast("密码至少需要 6 个字符", { tone: "warn" });
      return;
    }
    if (setupPassword !== setupConfirm) {
      pushToast("两次输入的密码不一致", { tone: "warn" });
      return;
    }
    setSetupBusy(true);
    try {
      await api.setupAdmin(cleanUser, setupPassword);
      setSetupPassword("");
      setSetupConfirm("");
      await Promise.all([refreshAuthState(), load()]);
      pushToast("管理员登录保护已启用", { tone: "success" });
    } catch (err) {
      pushToast("启用管理员登录失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSetupBusy(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || newPassword.length < 6) {
      pushToast("请填写当前密码，且新密码不少于 6 位", { tone: "warn" });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      pushToast("两次输入的新密码不一致", { tone: "warn" });
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      await refreshAuthState();
      pushToast("管理员密码已更新，其他设备会话已自动失效", { tone: "success" });
    } catch (err) {
      pushToast("修改密码失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  const detectedQualityPreset = config?.scrcpy ? detectQualityPreset(config.scrcpy) : "balanced";
  const qualityPreset: QualityPresetKey = customQualitySelected ? "custom" : detectedQualityPreset;
  const ocrUsesApi = Boolean(
    config &&
      (config.ocr.mode === "api" ||
        config.ocr.platform.android === "api" ||
        config.ocr.platform.ios === "api"),
  );
  const meta = SECTION_META[section];

  return (
    <div className="pl-settings-shell">
      {/* 左侧分组目录（窄屏自动折叠为横向胶囊栏） */}
      <nav className="pl-settings-nav" role="tablist" aria-label="设置分组导航">
        {SETTINGS_NAV_GROUPS.map((group) => (
          <div key={group.label} className="pl-settings-nav-group">
            <div className="pl-settings-nav-group-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active || undefined}
                  className="pl-settings-nav-item"
                  onClick={() => navigate("settings", item.id)}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* 右侧单列居中内容区 */}
      <div className="pl-settings-content" data-wide={section === "notifications" || undefined}>
        {section === "notifications" ? (
          notificationsView
        ) : (
          <>
            <header className="pl-page-head" style={{ minHeight: 0 }}>
              <div className="pl-page-head-text">
                <h1 className="pl-page-title">{meta.title}</h1>
                <p className="pl-page-sub">{meta.subtitle}</p>
              </div>
            </header>

            {loading ? (
              <Card>
                <Skeleton rows={4} />
              </Card>
            ) : section === "general" ? (
              <>
                <Card title="界面与执行体验">
                  <div className="pl-setting-list">
                    <SettingRow
                      title="外观主题"
                      description="切换控制台配色方案，支持跟随操作系统明暗模式实时切换"
                      badge={<Badge tone="neutral">即时生效</Badge>}
                      stackOnMobile
                      control={
                        <SegmentedControl<ThemePreference>
                          ariaLabel="外观主题"
                          value={theme}
                          onChange={setTheme}
                          options={[
                            { value: "light", label: "浅色" },
                            { value: "dark", label: "深色" },
                            { value: "system", label: "跟随系统" },
                          ]}
                        />
                      }
                    />
                    <SettingRow
                      title="启动脚本后自动弹出实时监视舱"
                      description="触发运行后立即打开同屏日志与画面监视舱"
                      badge={<Badge tone="neutral">即时生效</Badge>}
                      control={
                        <ToggleSwitch
                          ariaLabel="启动脚本后自动弹出实时监视舱"
                          checked={autoOpenMonitor}
                          onChange={setAutoOpenMonitor}
                        />
                      }
                    />
                    <SettingRow
                      title="投屏画面显示脚本手势轨迹"
                      description="脚本运行期间在投屏画面上实时叠加点击波纹、滑动轨迹与按键提示，与人工操作视觉区分"
                      badge={<Badge tone="neutral">即时生效</Badge>}
                      control={
                        <ToggleSwitch
                          ariaLabel="投屏画面显示脚本手势轨迹"
                          checked={showScriptOverlay}
                          onChange={setShowScriptOverlay}
                        />
                      }
                    />
                    {config && (
                      <SettingRow
                        title="右下角迷你进度浮窗"
                        description="在非设备工作台页面运行时，于右下角展示紧凑任务进度条"
                        control={
                          <ToggleSwitch
                            ariaLabel="任务运行时在右下角显示迷你进度浮窗"
                            checked={config.console?.floatingMonitorEnabled ?? true}
                            onChange={(checked) => {
                              setFloatingMonitorEnabled(checked);
                              setConfig({
                                ...config,
                                console: { ...config.console, floatingMonitorEnabled: checked },
                              });
                            }}
                          />
                        }
                      />
                    )}
                  </div>
                </Card>

                {config && (
                  <Card title="后台调度">
                    <div className="pl-setting-list">
                      <SettingRow
                        title="启用后台自动冷却复跑调度"
                        description="按冷却模式脚本返回的下次执行时间自动唤醒设备执行，无需人工值守"
                        control={
                          <ToggleSwitch
                            ariaLabel="启用后台自动冷却复跑调度"
                            checked={config.patrol.enabled}
                            onChange={(checked) =>
                              setConfig({
                                ...config,
                                patrol: { ...config.patrol, enabled: checked },
                              })
                            }
                          />
                        }
                      />
                    </div>
                  </Card>
                )}
              </>
            ) : section === "casting" && config ? (
              <>
                <Card
                  title={
                    <span className="pl-row">
                      <Monitor size={15} /> Android 投屏与物理屏控制 (Scrcpy)
                    </span>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title="连接策略"
                      description="按需连接在看屏或执行任务时自动建立，常驻模式保持 24 小时连接"
                      stackOnMobile
                      control={
                        <select
                          aria-label="Android 连接策略"
                          className="pl-select pl-setting-control-select"
                          value={config.scrcpy.mode}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                mode: e.target.value as AppConfigView["scrcpy"]["mode"],
                              },
                            })
                          }
                        >
                          <option value="on_demand">按需连接（推荐）</option>
                          <option value="resident">常驻连接（24h）</option>
                          <option value="off">不投屏</option>
                        </select>
                      }
                    />
                    <SettingRow
                      title="画质预设"
                      description="控制投屏分辨率、帧率与码率；选择「自定义参数」可直接微调具体数值"
                      stackOnMobile
                      control={
                        <select
                          aria-label="Android 画质预设"
                          className="pl-select pl-setting-control-select"
                          value={qualityPreset}
                          onChange={(e) => {
                            const val = e.target.value as QualityPresetKey;
                            if (val === "custom") {
                              setCustomQualitySelected(true);
                              return;
                            }
                            setCustomQualitySelected(false);
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, ...SCRCPY_PRESETS[val] },
                            });
                          }}
                        >
                          <option value="smooth">流畅省电 (720p · 15fps)</option>
                          <option value="balanced">均衡推荐 (960p · 24fps)</option>
                          <option value="sharp">高清优先 (1280p · 30fps)</option>
                          <option value="ultra">高刷丝滑 (1080p · 60fps)</option>
                          <option value="custom">自定义参数</option>
                        </select>
                      }
                    />
                    <SettingRow
                      title="视频编码"
                      description="自动模式会优先使用 H.265 (HEVC) 省带宽提画质，浏览器或手机不支持时自动无缝回退 H.264"
                      stackOnMobile
                      control={
                        <SegmentedControl<"auto" | "h264" | "h265">
                          ariaLabel="Android 视频编码"
                          value={config.scrcpy.videoCodec ?? "auto"}
                          onChange={(videoCodec) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, videoCodec },
                            })
                          }
                          options={[
                            { value: "auto", label: "自动（推荐）" },
                            { value: "h264", label: "H.264" },
                            { value: "h265", label: "H.265" },
                          ]}
                        />
                      }
                    />
                    {qualityPreset === "custom" && (
                      <div
                        style={{
                          padding: 12,
                          margin: "4px 0 8px",
                          borderRadius: 10,
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="pl-grid pl-grid-2">
                          <label className="pl-field">
                            <span className="pl-label">分辨率上限 (px)</span>
                            <input
                              type="number"
                              min={320}
                              max={4096}
                              step={16}
                              className="pl-input mono"
                              value={config.scrcpy.maxSize}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    maxSize: Math.max(320, Number(e.target.value) || 960),
                                  },
                                })
                              }
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">帧率上限 (FPS)</span>
                            <input
                              type="number"
                              min={1}
                              max={120}
                              className="pl-input mono"
                              value={config.scrcpy.maxFps}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    maxFps: Math.max(1, Number(e.target.value) || 24),
                                  },
                                })
                              }
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">视频码率 (Mbps)</span>
                            <input
                              type="number"
                              min={0.2}
                              max={20}
                              step={0.2}
                              className="pl-input mono"
                              value={Number((config.scrcpy.videoBitRate / 1_000_000).toFixed(2))}
                              onChange={(e) => {
                                const mbps = Number(e.target.value) || 2;
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    videoBitRate: Math.max(100_000, Math.round(mbps * 1_000_000)),
                                  },
                                });
                              }}
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">关键帧间隔 (秒)</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              className="pl-input mono"
                              value={config.scrcpy.iFrameInterval}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    iFrameInterval: Math.max(1, Number(e.target.value) || 4),
                                  },
                                })
                              }
                            />
                          </label>
                        </div>
                      </div>
                    )}
                    <SettingRow
                      title="连接及运行前自动上滑解锁"
                      description="适用于无密码锁屏的 Android 设备"
                      control={
                        <ToggleSwitch
                          ariaLabel="连接及运行前自动上滑解锁"
                          checked={config.scrcpy.autoUnlock}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, autoUnlock: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title="投屏时自动熄灭手机物理屏"
                      description="仅熄灭物理 OLED 屏幕省电，Scrcpy 已启用 stay_awake 保持后台唤醒"
                      control={
                        <ToggleSwitch
                          ariaLabel="投屏时自动熄灭手机物理屏"
                          checked={config.scrcpy.turnScreenOffOnConnect ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, turnScreenOffOnConnect: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title="断开投屏后自动锁灭物理屏"
                      description="关闭画面后自动熄屏，避免设备长时间亮屏发热"
                      control={
                        <ToggleSwitch
                          ariaLabel="断开投屏后自动锁灭物理屏"
                          checked={config.scrcpy.powerOffOnClose ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, powerOffOnClose: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title="后台熄屏看护（防误触亮屏）"
                      description="检测到设备被通知或误触点亮后自动重新熄灭物理屏"
                      control={
                        <ToggleSwitch
                          ariaLabel="启用后台熄屏看护"
                          checked={config.scrcpy.screenGuard}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, screenGuard: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title="网页与手机剪贴板双向同步"
                      description="在控制台操作投屏画面时自动同步复制粘贴内容"
                      control={
                        <ToggleSwitch
                          ariaLabel="开启网页与手机剪贴板双向同步"
                          checked={config.scrcpy.clipboardSync !== false}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, clipboardSync: checked },
                            })
                          }
                        />
                      }
                    />
                  </div>

                  <CollapsibleSection
                    title="高级连接与看护参数"
                    subtitle="提前建连、空闲释放与熄屏看护间隔"
                    defaultOpen={false}
                  >
                    <div className="pl-grid pl-grid-2">
                      <label className="pl-field">
                        <span className="pl-label">排期提前建连 (秒)</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.preconnectLeadSeconds}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                preconnectLeadSeconds: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">空闲后释放 (秒)</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.idleReleaseDelaySeconds}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                idleReleaseDelaySeconds: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">手动点亮熄回 (秒)</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.screenGuardHold}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                screenGuardHold: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">看护检查间隔 (秒)</span>
                        <input
                          type="number"
                          min={1}
                          max={3600}
                          className="pl-input mono"
                          value={config.scrcpy.screenGuardInterval}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                screenGuardInterval: Math.max(1, Number(e.target.value) || 5),
                              },
                            })
                          }
                        />
                      </label>
                    </div>
                  </CollapsibleSection>
                </Card>

                <Card
                  title={
                    <span className="pl-row">
                      <Smartphone size={15} /> iOS 投屏与解锁 (Swipt)
                    </span>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title="iOS 投屏模式"
                      description="截图轮询资源占用最低，MJPEG 适合实时交互看屏"
                      stackOnMobile
                      control={
                        <SegmentedControl<IosCastMode>
                          ariaLabel="iOS 投屏模式"
                          value={config.iosCast?.mode ?? "poll"}
                          onChange={(mode) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                autoUnlock: config.iosCast?.autoUnlock ?? true,
                                autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                                mode,
                              },
                            })
                          }
                          options={[
                            { value: "poll", label: "截图轮询" },
                            { value: "realtime", label: "实时流" },
                            { value: "off", label: "关闭" },
                          ]}
                        />
                      }
                    />
                    <SettingRow
                      title="投屏连接及执行任务前自动解锁 iPhone"
                      description="需先在 iPhone 端 Swipt App 设置中开启「自动解锁」功能"
                      control={
                        <ToggleSwitch
                          ariaLabel="投屏连接及执行任务前自动解锁 iPhone"
                          checked={config.iosCast?.autoUnlock ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                mode: config.iosCast?.mode ?? "poll",
                                autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                                autoUnlock: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title="任务执行结束后自动锁屏息屏"
                      description="队列空闲且未处于人工投屏看护时自动锁定 iPhone"
                      control={
                        <ToggleSwitch
                          ariaLabel="任务执行结束后自动锁屏息屏"
                          checked={config.iosCast?.autoLockAfterRun ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                mode: config.iosCast?.mode ?? "poll",
                                autoUnlock: config.iosCast?.autoUnlock ?? true,
                                autoLockAfterRun: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <p className="pl-help-text">
                    防息屏建议：iOS 无 ADB 常亮锁，跑长视频或长时间看屏建议在 iPhone「设置 →
                    显示与亮度 → 自动锁定」中调长锁屏时间；若自动息屏，平台也会自动检测并唤醒解锁。
                  </p>
                </Card>
              </>
            ) : section === "recognition" && config ? (
              <>
                <Card title="文字识别 (OCR)">
                  <div className="pl-grid pl-grid-3">
                    <label className="pl-field">
                      <span className="pl-label">默认后端</span>
                      <select
                        className="pl-select"
                        value={config.ocr.mode}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              mode: e.target.value as AppConfigView["ocr"]["mode"],
                            },
                          })
                        }
                      >
                        <option value="device">端侧内置 OCR</option>
                        <option value="api">OCR API 服务</option>
                      </select>
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">Android</span>
                      <select
                        className="pl-select"
                        value={config.ocr.platform.android}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              platform: {
                                ...config.ocr.platform,
                                android: e.target
                                  .value as AppConfigView["ocr"]["platform"]["android"],
                              },
                            },
                          })
                        }
                      >
                        <option value="inherit">跟随默认</option>
                        <option value="device">端侧 OCR Service</option>
                        <option value="api">OCR API</option>
                      </select>
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">iOS</span>
                      <select
                        className="pl-select"
                        value={config.ocr.platform.ios}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              platform: {
                                ...config.ocr.platform,
                                ios: e.target.value as AppConfigView["ocr"]["platform"]["ios"],
                              },
                            },
                          })
                        }
                      >
                        <option value="inherit">跟随默认</option>
                        <option value="device">端侧 Swipt OCR</option>
                        <option value="api">OCR API</option>
                      </select>
                    </label>
                  </div>
                  <p className="pl-help-text">
                    端侧：Android 走设备内 OCR Service，iOS 走 Swipt 设备侧
                    Vision。平台选「跟随默认」即沿用左侧设置。
                  </p>

                  {ocrUsesApi ? (
                    <div
                      style={{
                        marginTop: 8,
                        paddingTop: 14,
                        borderTop: "1px solid var(--border-subtle)",
                        display: "grid",
                        gap: 12,
                      }}
                    >
                      <div className="pl-between">
                        <span style={{ fontSize: 13, fontWeight: 600 }}>OCR API 接入</span>
                        <span className="pl-help-text">
                          兼容 PaddleOCR / RapidOCR / Umi-OCR / easyocr 及自建服务
                        </span>
                      </div>

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">服务地址（POST 图片，返回 JSON）</span>
                          <input
                            type="url"
                            className="pl-input mono"
                            placeholder="http://127.0.0.1:8766/ocr"
                            value={config.ocr.api.url}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: { ...config.ocr.api, url: e.target.value },
                                },
                              })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">服务类型</span>
                          <select
                            className="pl-select"
                            value={config.ocr.provider}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  provider: e.target.value as AppConfigView["ocr"]["provider"],
                                },
                              })
                            }
                          >
                            <option value="custom">自建/开源服务（自动识别结构）</option>
                            <option value="native">nodes 协议（Apple Vision 等）</option>
                            <option value="baidu" disabled>
                              百度 OCR（暂未接入）
                            </option>
                            <option value="aliyun" disabled>
                              阿里云 OCR（暂未接入）
                            </option>
                          </select>
                        </label>
                      </div>
                      {!config.ocr.api.url.trim() ? (
                        <p className="pl-help-text" style={{ color: "var(--status-warn)" }}>
                          服务地址为空将无法保存：先填地址，再测试连接。
                        </p>
                      ) : null}

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">超时 (ms)</span>
                          <input
                            type="number"
                            min={500}
                            max={120000}
                            className="pl-input mono"
                            value={config.ocr.api.timeoutMs}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: {
                                    ...config.ocr.api,
                                    timeoutMs: Math.max(500, Number(e.target.value) || 8000),
                                  },
                                },
                              })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">返回坐标空间</span>
                          <select
                            className="pl-select"
                            value={config.ocr.api.coordSpace}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: {
                                    ...config.ocr.api,
                                    coordSpace: e.target
                                      .value as AppConfigView["ocr"]["api"]["coordSpace"],
                                  },
                                },
                              })
                            }
                          >
                            <option value="auto">自动判断</option>
                            <option value="pixel">截图像素</option>
                            <option value="normalized">归一化 (0–1)</option>
                          </select>
                        </label>
                      </div>

                      <label className="pl-field">
                        <span className="pl-label">自定义请求头（JSON，可选）</span>
                        <textarea
                          className="pl-input mono"
                          rows={3}
                          spellCheck={false}
                          placeholder={'{ "Authorization": "Bearer ..." }'}
                          value={ocrHeadersText}
                          onChange={(e) => setOcrHeadersText(e.target.value)}
                        />
                      </label>

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">
                            API Key{" "}
                            {config.ocr.api.hasApiKey ? <Badge tone="success">已配置</Badge> : null}
                          </span>
                          <input
                            type="password"
                            className="pl-input mono"
                            placeholder={config.ocr.api.hasApiKey ? "如需更换请输入新值" : "可选"}
                            value={ocrSecrets.apiKey}
                            onChange={(e) =>
                              setOcrSecrets({ ...ocrSecrets, apiKey: e.target.value })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">
                            AppCode{" "}
                            {config.ocr.api.hasAppCode ? (
                              <Badge tone="success">已配置</Badge>
                            ) : null}
                          </span>
                          <input
                            type="password"
                            className="pl-input mono"
                            placeholder={config.ocr.api.hasAppCode ? "如需更换请输入新值" : "可选"}
                            value={ocrSecrets.appCode}
                            onChange={(e) =>
                              setOcrSecrets({ ...ocrSecrets, appCode: e.target.value })
                            }
                          />
                        </label>
                      </div>
                      <p className="pl-help-text">
                        凭据只写不回显，保存后仅显示「已配置」；留空表示不修改当前值。
                      </p>

                      <div className="pl-row" style={{ gap: 12 }}>
                        <Button
                          variant="primary"
                          onClick={() => void runOcrConnectionTest()}
                          disabled={ocrTesting || !config.ocr.api.url.trim()}
                        >
                          {ocrTesting ? "测试中…" : "测试连接"}
                        </Button>
                        <span className="pl-help-text">
                          用内置测试图真实调用一次，确认服务能返回坐标。
                        </span>
                      </div>

                      {ocrTestResult ? (
                        <div className="pl-field">
                          {ocrTestResult.ok ? (
                            <>
                              <div className="pl-row">
                                <Badge tone={ocrTestResult.hasCoordinates ? "success" : "warn"}>
                                  {ocrTestResult.hasCoordinates
                                    ? `返回 ${ocrTestResult.nodeCount} 条带坐标文本`
                                    : "服务未返回坐标"}
                                </Badge>
                                <span className="pl-help-text">
                                  {ocrTestResult.engine?.name ?? "未知引擎"} ·{" "}
                                  {ocrTestResult.latencyMs}ms
                                  {typeof ocrTestResult.unpositionedCount === "number" &&
                                  ocrTestResult.unpositionedCount > 0
                                    ? ` · 无坐标 ${ocrTestResult.unpositionedCount} 条`
                                    : ""}
                                </span>
                              </div>
                              {ocrTestResult.warnings?.length ? (
                                <ul className="pl-help-text" style={{ paddingLeft: 18 }}>
                                  {ocrTestResult.warnings.map((w) => (
                                    <li key={w.code}>
                                      <code>{w.code}</code>：{w.message}
                                      {typeof w.count === "number" ? `（${w.count} 条）` : ""}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                              {ocrTestResult.sample?.length ? (
                                <pre
                                  className="pl-input mono"
                                  style={{ whiteSpace: "pre-wrap", margin: 0, fontSize: 12 }}
                                >
                                  {ocrTestResult.sample
                                    .map((n) =>
                                      n.bounds
                                        ? `${n.text}  [${n.bounds.join(",")}]  ${(n.score ?? 0).toFixed(2)}`
                                        : n.text,
                                    )
                                    .join("\n")}
                                </pre>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <Badge tone="danger">连接失败 · {ocrTestResult.error?.code}</Badge>
                              <p className="pl-help-text">{ocrTestResult.error?.message}</p>
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </Card>

                <VisionModelsCard onNotify={pushToast} />
              </>
            ) : section === "runtime" && config ? (
              <>
                <Card
                  title="历史数据保留"
                  action={
                    <Button
                      size="sm"
                      onClick={() => {
                        void api
                          .pruneHistory({
                            keepDays: config.retention?.keepDays ?? 14,
                            maxRuns: config.retention?.maxRuns ?? 500,
                          })
                          .then((res) =>
                            pushToast(
                              `已清理 ${res.deletedRuns} 条历史记录与 ${res.deletedEvents} 条日志`,
                              { tone: "success" },
                            ),
                          )
                          .catch((err) =>
                            pushToast("清理失败", {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                      }}
                    >
                      <Trash2 size={12} /> 立即清理过期记录
                    </Button>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title="启用 SQLite 运行历史与日志自动定时清理"
                      description="定期按保留天数与最大条数裁剪旧记录，防止本地数据库无限膨胀"
                      control={
                        <ToggleSwitch
                          ariaLabel="启用 SQLite 运行历史与日志自动定时清理"
                          checked={config.retention?.enabled ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              retention: {
                                keepDays: config.retention?.keepDays ?? 14,
                                maxRuns: config.retention?.maxRuns ?? 500,
                                enabled: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <div className="pl-grid pl-grid-2">
                    <label className="pl-field">
                      <span className="pl-label">保留天数</span>
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        className="pl-input mono"
                        value={config.retention?.keepDays ?? 14}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            retention: {
                              enabled: config.retention?.enabled ?? true,
                              maxRuns: config.retention?.maxRuns ?? 500,
                              keepDays: Math.max(1, Number(e.target.value) || 14),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">最多保留条数</span>
                      <input
                        type="number"
                        min={10}
                        max={100000}
                        className="pl-input mono"
                        value={config.retention?.maxRuns ?? 500}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            retention: {
                              enabled: config.retention?.enabled ?? true,
                              keepDays: config.retention?.keepDays ?? 14,
                              maxRuns: Math.max(10, Number(e.target.value) || 500),
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                </Card>

                <Card title="画面停滞看门狗">
                  <div className="pl-setting-list">
                    <SettingRow
                      title="启用画面停滞看门狗"
                      description="连续检测到设备画面无变化超过阈值时自动告警或中止卡死任务"
                      control={
                        <ToggleSwitch
                          ariaLabel="启用画面停滞看门狗"
                          checked={config.watchdog?.enabled ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              watchdog: {
                                maxStaleScreenSeconds:
                                  config.watchdog?.maxStaleScreenSeconds ?? 300,
                                action: config.watchdog?.action ?? "warn",
                                enabled: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <div className="pl-grid pl-grid-2">
                    <label className="pl-field">
                      <span className="pl-label">停滞超时（秒）</span>
                      <input
                        type="number"
                        min={15}
                        max={7200}
                        className="pl-input mono"
                        value={config.watchdog?.maxStaleScreenSeconds ?? 300}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            watchdog: {
                              enabled: config.watchdog?.enabled ?? true,
                              action: config.watchdog?.action ?? "warn",
                              maxStaleScreenSeconds: Math.max(15, Number(e.target.value) || 300),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">触发动作</span>
                      <select
                        className="pl-select"
                        value={config.watchdog?.action ?? "warn"}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            watchdog: {
                              enabled: config.watchdog?.enabled ?? true,
                              maxStaleScreenSeconds: config.watchdog?.maxStaleScreenSeconds ?? 300,
                              action: e.target.value as "warn" | "stop",
                            },
                          })
                        }
                      >
                        <option value="warn">仅发送告警通知</option>
                        <option value="stop">告警并自动中止任务</option>
                      </select>
                    </label>
                  </div>
                </Card>

                <Card title="脚本能力网关限制">
                  <p className="pl-help-text">
                    限制单次脚本运行的设备调用频率与日志保留上限；达到日志上限后会写入一条截断提示，后续日志仍会实时推送但不入库。
                  </p>
                  <div className="pl-grid pl-grid-3">
                    <label className="pl-field">
                      <span className="pl-label">每秒最大调用</span>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxCallsPerSecond}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxCallsPerSecond: Math.max(1, Number(e.target.value) || 120),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">单次运行总调用上限</span>
                      <input
                        type="number"
                        min={1}
                        max={1000000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxCallsTotal}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxCallsTotal: Math.max(1, Number(e.target.value) || 5000),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">单次运行保留日志条数</span>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxLogEntries}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxLogEntries: Math.max(1, Number(e.target.value) || 5000),
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                </Card>
              </>
            ) : section === "security" ? (
              <>
                <Card
                  title={
                    <span className="pl-row">
                      <Lock size={16} /> 管理员登录安全
                      {authState.authDisabled ? (
                        <Badge tone="warn">已由环境变量关闭</Badge>
                      ) : authState.hasAdmin ? (
                        <Badge tone="success">已启用 · {authState.username ?? "admin"}</Badge>
                      ) : (
                        <Badge>未启用登录保护</Badge>
                      )}
                    </span>
                  }
                  action={
                    authState.hasAdmin && authState.authenticated ? (
                      <Button size="sm" onClick={() => void logout()}>
                        <LogOut size={13} /> 退出登录
                      </Button>
                    ) : undefined
                  }
                >
                  {!authState.hasAdmin ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSetupAdmin();
                      }}
                      style={{ display: "flex", flexDirection: "column", gap: 12 }}
                    >
                      <p className="pl-help-text">
                        创建单管理员账号后，浏览器控制台将自动启用 HttpOnly Session
                        登录保护；外部脚本与 CLI 仍可使用下方的 API 访问令牌。
                      </p>
                      <div className="pl-grid pl-grid-3">
                        <label className="pl-field">
                          <span className="pl-label">管理员用户名</span>
                          <input
                            className="pl-input"
                            autoComplete="username"
                            value={setupUsername}
                            onChange={(e) => setSetupUsername(e.target.value)}
                            placeholder="admin"
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">设置密码（至少 6 位）</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={setupPassword}
                            onChange={(e) => setSetupPassword(e.target.value)}
                            placeholder="请输入密码"
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">确认密码</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={setupConfirm}
                            onChange={(e) => setSetupConfirm(e.target.value)}
                            placeholder="再次输入密码"
                          />
                        </label>
                      </div>
                      <div>
                        <Button type="submit" size="sm" variant="primary" disabled={setupBusy}>
                          <ShieldCheck size={14} /> {setupBusy ? "启用中…" : "启用管理员登录"}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleChangePassword();
                      }}
                      style={{ display: "flex", flexDirection: "column", gap: 12 }}
                    >
                      <div className="pl-grid pl-grid-3">
                        <label className="pl-field">
                          <span className="pl-label">当前密码</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="current-password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            placeholder="输入当前密码"
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">新密码（至少 6 位）</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="输入新密码"
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">确认新密码</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={confirmNewPassword}
                            onChange={(e) => setConfirmNewPassword(e.target.value)}
                            placeholder="再次输入新密码"
                          />
                        </label>
                      </div>
                      <div className="pl-between" style={{ flexWrap: "wrap" }}>
                        <Button type="submit" size="sm" variant="primary" disabled={passwordBusy}>
                          <Save size={13} /> {passwordBusy ? "更新中…" : "修改密码"}
                        </Button>
                        <span className="pl-help-text" style={{ overflowWrap: "anywhere" }}>
                          忘记密码可在宿主机执行{" "}
                          <code className="mono">
                            node apps/cli/dist/index.js auth:reset-password --password 新密码
                          </code>
                        </span>
                      </div>
                    </form>
                  )}
                </Card>

                <Card
                  title={
                    <span className="pl-row">
                      <KeyRound size={16} /> API 访问令牌 (
                      {authRequired ? "已启用鉴权" : "未开启鉴权"})
                    </span>
                  }
                >
                  <div className="pl-row">
                    <input
                      className="pl-input"
                      style={{ flex: 1 }}
                      placeholder="新令牌备注名（如 macbook-cli）"
                      value={newTokenName}
                      onChange={(e) => setNewTokenName(e.target.value)}
                    />
                    <Button size="sm" variant="primary" onClick={() => void createToken()}>
                      <Plus size={13} /> 生成
                    </Button>
                  </div>
                  {createdRawToken && (
                    <div
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        background: "var(--accent-soft)",
                        border: "1px solid var(--border-strong)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div className="pl-between">
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          明文令牌（仅显示一次）：
                        </div>
                        <Button
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard
                              ?.writeText(createdRawToken)
                              .then(() => pushToast("已复制访问令牌", { tone: "success" }))
                              .catch(() => pushToast("复制失败，请手动复制", { tone: "warn" }))
                          }
                        >
                          <Copy size={12} /> 复制令牌
                        </Button>
                      </div>
                      <div className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
                        {createdRawToken}
                      </div>
                    </div>
                  )}
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {tokens.length === 0 ? (
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        尚未生成外部访问令牌
                      </div>
                    ) : (
                      tokens.map((t) => (
                        <div
                          key={t.tokenId}
                          className="pl-between"
                          style={{
                            padding: "8px 10px",
                            borderRadius: 8,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div>
                            <div className="pl-row" style={{ gap: 6 }}>
                              <strong>{t.name}</strong> <Badge>{t.role}</Badge>
                            </div>
                            <div className="muted tabular" style={{ fontSize: 11.5, marginTop: 2 }}>
                              创建于{" "}
                              {new Date(t.createdAt).toLocaleString("zh-CN", { hour12: false })}
                              {t.lastUsedAt
                                ? ` · 最近使用 ${new Date(t.lastUsedAt).toLocaleString("zh-CN", { hour12: false })}`
                                : " · 尚未使用"}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="danger"
                            aria-label={`删除令牌 ${t.name}`}
                            onClick={() => setConfirmDeleteToken(t)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </Card>

                <WebhookSettingsCard />

                <Card
                  title={
                    <span className="pl-row">
                      <ShieldCheck size={16} /> 端侧核心组件校验 (SHA-256)
                    </span>
                  }
                >
                  {assets ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div className="muted mono" style={{ fontSize: 12 }}>
                        {assets.assetsDir}
                      </div>
                      {assets.items.map((a) => (
                        <div
                          key={a.id}
                          className="pl-between"
                          style={{ padding: 8, borderRadius: 8, background: "var(--bg-elevated)" }}
                        >
                          <div>
                            <strong>{a.filename}</strong>{" "}
                            <span className="muted mono" style={{ fontSize: 12 }}>
                              v{a.version}
                            </span>
                          </div>
                          <Badge tone={a.ok ? "success" : "danger"}>
                            {a.ok ? "校验通过" : (a.reason ?? "缺失")}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="muted">无法获取组件报告</div>
                  )}
                </Card>
              </>
            ) : null}
          </>
        )}
      </div>

      {/* 仅在服务端配置存在未保存改动时浮现的底部居中操作条 */}
      {isDirty && (
        <aside className="pl-dirty-bar" aria-label="未保存设置提示" aria-live="polite">
          <span style={{ fontSize: 13, fontWeight: 500, whiteSpace: "nowrap" }}>
            有未保存的设置更改
          </span>
          <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
            <Button size="sm" variant="ghost" disabled={saving} onClick={discardChanges}>
              <RotateCcw size={13} /> 放弃
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving}
              onClick={() => void saveAllConfig()}
            >
              <Save size={13} /> {saving ? "保存中..." : "保存更改"}
            </Button>
          </div>
        </aside>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteToken)}
        title={`删除访问令牌「${confirmDeleteToken?.name ?? ""}」？`}
        message="删除后，使用该 Bearer Token 的外部脚本或 CLI 将立即失去访问权限，此操作不可撤销。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteToken;
          if (!target) return;
          void api
            .deleteToken(target.tokenId)
            .then(() => {
              pushToast(`已删除令牌「${target.name}」`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("删除令牌失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteToken(null)}
      />
    </div>
  );
}
