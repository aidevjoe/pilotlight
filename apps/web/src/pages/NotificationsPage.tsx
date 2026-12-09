import type { NotificationChannelConfig, NotificationDeliveryLog } from "@pilot/contracts";
import { Edit3, Plus, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  Modal,
  PageHeader,
  Skeleton,
  ToggleSwitch,
} from "../components/ui/index.js";
import { type NotificationRuleItem, api } from "../lib/api/client.js";
import type { FleetDeviceItem } from "../lib/api/types.js";
import { useAppStore } from "../lib/store.js";

const COMMON_RULE_EVENTS = [
  { id: "run.failed", label: "任务失败" },
  { id: "run.finished", label: "任务完成" },
  { id: "patrol.blocked", label: "巡检受阻" },
  { id: "device.offline", label: "设备离线" },
  { id: "script.notify", label: "脚本主动推送" },
  { id: "asset.invalid", label: "资产异常" },
] as const;

const CHANNEL_TYPE_LABELS: Record<NotificationChannelConfig["type"], string> = {
  bark: "Bark",
  feishu: "飞书",
  dingtalk: "钉钉",
  wecom: "企业微信",
  telegram: "Telegram",
  webhook: "通用 Webhook",
};

const SEVERITY_META: Record<
  string,
  { label: string; tone: "neutral" | "info" | "warn" | "danger" }
> = {
  info: { label: "普通", tone: "info" },
  warn: { label: "警告", tone: "warn" },
  error: { label: "错误", tone: "danger" },
  critical: { label: "严重", tone: "danger" },
};

function formatDeliveryStatus(status: string): {
  label: string;
  tone: "success" | "danger" | "neutral";
} {
  if (status === "sent") return { label: "已送达", tone: "success" };
  if (status === "failed") return { label: "失败", tone: "danger" };
  if (status === "skipped") return { label: "已跳过", tone: "neutral" };
  return { label: status, tone: "neutral" };
}

function strVal(cfg: Record<string, unknown>, key: string): string {
  const v = cfg[key];
  return typeof v === "string" ? v : "";
}

function summarizeChannelTarget(ch: NotificationChannelConfig): string {
  const cfg = ch.config ?? {};
  switch (ch.type) {
    case "bark": {
      const endpoint = strVal(cfg, "endpoint");
      if (endpoint) return endpoint;
      const serverUrl = strVal(cfg, "serverUrl");
      const hasKey = Boolean(cfg.hasDeviceKey) || Boolean(strVal(cfg, "deviceKey"));
      if (serverUrl && hasKey) return `${serverUrl.replace(/\/+$/, "")} (Key 已配置)`;
      return serverUrl || (hasKey ? "Device Key 已配置" : "未配置地址");
    }
    case "feishu":
    case "dingtalk":
    case "wecom":
      return strVal(cfg, "webhookUrl") || "未配置 Webhook URL";
    case "telegram": {
      const chatId = strVal(cfg, "chatId");
      const apiBase = strVal(cfg, "apiBase") || "https://api.telegram.org";
      return chatId ? `Chat ID: ${chatId} · ${apiBase}` : "未配置 Chat ID";
    }
    case "webhook":
      return strVal(cfg, "url") || "未配置 URL";
  }
}

export function NotificationsPage() {
  const { pushToast } = useAppStore();
  const [channels, setChannels] = useState<NotificationChannelConfig[]>([]);
  const [rules, setRules] = useState<NotificationRuleItem[]>([]);
  const [devices, setDevices] = useState<FleetDeviceItem[]>([]);
  const [logs, setLogs] = useState<NotificationDeliveryLog[]>([]);
  const [loading, setLoading] = useState(true);

  // 推送渠道弹窗状态
  const [chModal, setChModal] = useState(false);
  const [editingChannel, setEditingChannel] = useState(false);
  const [editingSecretFlags, setEditingSecretFlags] = useState({
    hasSecret: false,
    hasBotToken: false,
    hasDeviceKey: false,
  });
  const [confirmDeleteChannel, setConfirmDeleteChannel] =
    useState<NotificationChannelConfig | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<NotificationRuleItem | null>(null);
  const [chId, setChId] = useState("");
  const [chType, setChType] = useState<NotificationChannelConfig["type"]>("bark");
  const [chName, setChName] = useState("");
  const [chEnabled, setChEnabled] = useState(true);

  // Bark 参数
  const [barkUrlInput, setBarkUrlInput] = useState("");
  const [barkDeviceKey, setBarkDeviceKey] = useState("");
  const [barkGroup, setBarkGroup] = useState("");
  const [barkSound, setBarkSound] = useState("");

  // 飞书 / 钉钉 / 企微 参数
  const [botWebhookUrl, setBotWebhookUrl] = useState("");
  const [botSecret, setBotSecret] = useState("");

  // Telegram 参数
  const [tgBotToken, setTgBotToken] = useState("");
  const [tgChatId, setTgChatId] = useState("");
  const [tgApiBase, setTgApiBase] = useState("");

  // 通用 Webhook 参数
  const [genericUrl, setGenericUrl] = useState("");
  const [genericHeadersJson, setGenericHeadersJson] = useState("");

  // 过滤 / 免打扰规则弹窗状态
  const [ruleModal, setRuleModal] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [ruleId, setRuleId] = useState("");
  const [ruleName, setRuleName] = useState("");
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleEvents, setRuleEvents] = useState("run.failed,patrol.blocked,script.notify");
  const [minSeverity, setMinSeverity] = useState<NotificationRuleItem["minSeverity"]>("warn");
  const [cooldownSeconds, setCooldownSeconds] = useState(60);
  const [quietStart, setQuietStart] = useState("23:30");
  const [quietEnd, setQuietEnd] = useState("07:30");
  const [ruleChannelIds, setRuleChannelIds] = useState<string[]>([]);
  const [ruleDeviceIds, setRuleDeviceIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const [cRes, rRes, lRes, dRes] = await Promise.all([
        api.listChannels(),
        api.listNotifyRules(),
        api.listNotifyLogs(50),
        api.listDevices(),
      ]);
      setChannels(cRes.items);
      setRules(rRes.items);
      setLogs(lRes.items);
      setDevices(dRes.items);
    } catch (err) {
      pushToast("加载通知配置失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const resetChannelFields = () => {
    setBarkUrlInput("https://api.day.app/");
    setBarkDeviceKey("");
    setBarkGroup("Pilotlight");
    setBarkSound("");
    setBotWebhookUrl("");
    setBotSecret("");
    setTgBotToken("");
    setTgChatId("");
    setTgApiBase("");
    setGenericUrl("");
    setGenericHeadersJson("");
  };

  const openCreateChannel = () => {
    setEditingChannel(false);
    setEditingSecretFlags({ hasSecret: false, hasBotToken: false, hasDeviceKey: false });
    setChId(`ch-${Date.now().toString(36)}`);
    setChType("bark");
    setChName("Bark 主设备");
    setChEnabled(true);
    resetChannelFields();
    setChModal(true);
  };

  const openEditChannel = (ch: NotificationChannelConfig) => {
    const cfg = ch.config ?? {};
    setEditingChannel(true);
    setEditingSecretFlags({
      hasSecret: Boolean(cfg.hasSecret),
      hasBotToken: Boolean(cfg.hasBotToken),
      hasDeviceKey: Boolean(cfg.hasDeviceKey),
    });
    setChId(ch.channelId);
    setChType(ch.type);
    setChName(ch.name);
    setChEnabled(ch.enabled);
    resetChannelFields();

    if (ch.type === "bark") {
      setBarkUrlInput(strVal(cfg, "endpoint") || strVal(cfg, "serverUrl") || "https://api.day.app");
      setBarkDeviceKey(strVal(cfg, "deviceKey"));
      setBarkGroup(strVal(cfg, "group"));
      setBarkSound(strVal(cfg, "sound"));
    } else if (ch.type === "feishu" || ch.type === "dingtalk" || ch.type === "wecom") {
      setBotWebhookUrl(strVal(cfg, "webhookUrl"));
      setBotSecret(strVal(cfg, "secret"));
    } else if (ch.type === "telegram") {
      setTgBotToken(strVal(cfg, "botToken"));
      setTgChatId(strVal(cfg, "chatId"));
      setTgApiBase(strVal(cfg, "apiBase"));
    } else if (ch.type === "webhook") {
      setGenericUrl(strVal(cfg, "url"));
      const headers = cfg.headers;
      setGenericHeadersJson(
        headers && typeof headers === "object" ? JSON.stringify(headers, null, 2) : "",
      );
    }
    setChModal(true);
  };

  const buildChannelConfig = (): Record<string, unknown> => {
    if (chType === "bark") {
      const rawUrl = barkUrlInput.trim().replace(/\/+$/, "");
      const rawKey = barkDeviceKey.trim();
      const group = barkGroup.trim();
      const sound = barkSound.trim();
      const extra: Record<string, unknown> = {};
      if (group) extra.group = group;
      if (sound) extra.sound = sound;

      if (rawKey || (editingChannel && editingSecretFlags.hasDeviceKey)) {
        return {
          serverUrl: rawUrl || "https://api.day.app",
          ...(rawKey ? { deviceKey: rawKey } : {}),
          ...extra,
        };
      }
      // 未填独立 deviceKey 时，检查推送地址是否已自带路径 Key（如 https://api.day.app/xxx）
      let hasPathKey = false;
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          hasPathKey = parsed.pathname.replace(/^\/+|\/+$/g, "").length > 0;
        } catch {
          hasPathKey = false;
        }
      }
      if (!hasPathKey) {
        throw new Error(
          "请填写包含 Device Key 的完整 Bark 推送地址（如 https://api.day.app/YOUR_KEY），或填写独立的 Device Key",
        );
      }
      return { endpoint: rawUrl, ...extra };
    }

    if (chType === "feishu" || chType === "dingtalk") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) throw new Error("请填写机器人 Webhook 地址");
      const out: Record<string, unknown> = { webhookUrl };
      if (botSecret.trim()) out.secret = botSecret.trim();
      return out;
    }

    if (chType === "wecom") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) throw new Error("请填写企业微信机器人 Webhook 地址");
      return { webhookUrl };
    }

    if (chType === "telegram") {
      const botToken = tgBotToken.trim();
      const chatId = tgChatId.trim();
      const hasToken = Boolean(botToken) || (editingChannel && editingSecretFlags.hasBotToken);
      if (!hasToken || !chatId) throw new Error("请填写 Telegram Bot Token 与 Chat ID");
      const out: Record<string, unknown> = { chatId, ...(botToken ? { botToken } : {}) };
      if (tgApiBase.trim()) out.apiBase = tgApiBase.trim();
      return out;
    }

    const url = genericUrl.trim();
    if (!url) throw new Error("请填写 Webhook 回调 URL");
    const out: Record<string, unknown> = { url };
    if (genericHeadersJson.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(genericHeadersJson.trim());
      } catch {
        throw new Error("自定义请求头必须为合法 JSON 对象");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("自定义请求头 JSON 必须为键值对对象");
      }
      out.headers = parsed;
    }
    return out;
  };

  const saveChannel = async () => {
    try {
      if (!chId.trim()) throw new Error("渠道 ID 不能为空");
      const config = buildChannelConfig();
      await api.saveChannel({
        channelId: chId.trim(),
        type: chType,
        name: chName.trim() || chId.trim(),
        enabled: chEnabled,
        config,
      });
      pushToast(editingChannel ? "推送渠道已更新" : "推送渠道已保存", { tone: "success" });
      setChModal(false);
      await load();
    } catch (err) {
      pushToast("保存渠道失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const openCreateRule = () => {
    setEditingRule(false);
    setRuleId(`rule-${Date.now().toString(36)}`);
    setRuleName("故障即时告警");
    setRuleEnabled(true);
    setRuleEvents("run.failed,patrol.blocked,script.notify");
    setMinSeverity("warn");
    setCooldownSeconds(60);
    setQuietStart("23:30");
    setQuietEnd("07:30");
    setRuleChannelIds([]);
    setRuleDeviceIds([]);
    setRuleModal(true);
  };

  const openEditRule = (rule: NotificationRuleItem) => {
    setEditingRule(true);
    setRuleId(rule.ruleId);
    setRuleName(rule.name);
    setRuleEnabled(rule.enabled);
    setRuleEvents(rule.events.join(","));
    setMinSeverity(rule.minSeverity);
    setCooldownSeconds(rule.cooldownSeconds);
    setQuietStart(rule.quietStart ?? "");
    setQuietEnd(rule.quietEnd ?? "");
    setRuleChannelIds(rule.channelIds ?? []);
    setRuleDeviceIds(rule.deviceIds ?? []);
    setRuleModal(true);
  };

  const toggleRuleEventChip = (eventId: string) => {
    const cur = ruleEvents
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const next = cur.includes(eventId) ? cur.filter((x) => x !== eventId) : [...cur, eventId];
    setRuleEvents(next.join(","));
  };

  const saveRule = async () => {
    try {
      if (!ruleId.trim()) throw new Error("规则 ID 不能为空");
      await api.saveNotifyRule({
        ruleId: ruleId.trim(),
        name: ruleName.trim() || ruleId.trim(),
        enabled: ruleEnabled,
        events: ruleEvents
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        minSeverity,
        deviceIds: ruleDeviceIds,
        channelIds: ruleChannelIds,
        cooldownSeconds,
        quietStart: quietStart.trim() || undefined,
        quietEnd: quietEnd.trim() || undefined,
      });
      pushToast(editingRule ? "告警规则已更新" : "告警规则已保存", { tone: "success" });
      setRuleModal(false);
      await load();
    } catch (err) {
      pushToast("保存规则失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const toggleChannelEnabled = async (c: NotificationChannelConfig, next: boolean) => {
    try {
      await api.saveChannel({
        channelId: c.channelId,
        type: c.type,
        name: c.name,
        enabled: next,
        config: c.config ?? {},
      });
      pushToast(next ? `已启用渠道「${c.name}」` : `已停用渠道「${c.name}」`, { tone: "info" });
      await load();
    } catch (err) {
      pushToast("更新渠道状态失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const toggleRuleEnabled = async (r: NotificationRuleItem, next: boolean) => {
    try {
      await api.saveNotifyRule({ ...r, enabled: next });
      pushToast(next ? `已启用规则「${r.name}」` : `已停用规则「${r.name}」`, { tone: "info" });
      await load();
    } catch (err) {
      pushToast("更新规则状态失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const selectedEventSet = new Set(
    ruleEvents
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

  return (
    <>
      <PageHeader
        title="消息推送"
        subtitle="配置多渠道告警通知、冷却节流与免打扰时段"
        actions={
          <>
            <Button onClick={openCreateRule}>
              <Plus size={14} /> 新建规则
            </Button>
            <Button variant="primary" onClick={openCreateChannel}>
              <Plus size={14} /> 添加渠道
            </Button>
          </>
        }
      />

      {loading ? (
        <Card>
          <Skeleton rows={4} />
        </Card>
      ) : (
        <>
          <Card title={`已配置推送渠道 (${channels.length})`}>
            {channels.length === 0 ? (
              <EmptyState title="暂无推送渠道" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {channels.map((c) => (
                  <div
                    key={c.channelId}
                    className="pl-between"
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="pl-row" style={{ flexWrap: "wrap" }}>
                        <strong>{c.name}</strong>
                        <Badge tone="amber">{CHANNEL_TYPE_LABELS[c.type] ?? c.type}</Badge>
                      </div>
                      <div className="muted mono truncate" style={{ fontSize: 12, marginTop: 2 }}>
                        {summarizeChannelTarget(c)}
                      </div>
                    </div>
                    <div className="pl-row" style={{ flexShrink: 0 }}>
                      <ToggleSwitch
                        checked={c.enabled}
                        ariaLabel={c.enabled ? `停用渠道 ${c.name}` : `启用渠道 ${c.name}`}
                        onChange={(next) => void toggleChannelEnabled(c, next)}
                      />
                      <Button size="sm" onClick={() => openEditChannel(c)}>
                        <Edit3 size={12} /> 编辑
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          void api
                            .testChannel(c.channelId, "Pilotlight 测试通知")
                            .then((res) =>
                              pushToast(res.result.ok ? "测试消息已投递" : "投递失败", {
                                tone: res.result.ok ? "success" : "danger",
                                detail: res.result.error,
                              }),
                            )
                            .catch((err) =>
                              pushToast("测试消息发送失败", {
                                tone: "danger",
                                detail: err instanceof Error ? err.message : String(err),
                              }),
                            )
                        }
                      >
                        <Send size={12} /> 测试
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        aria-label={`删除渠道 ${c.name}`}
                        onClick={() => setConfirmDeleteChannel(c)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title={`触发过滤与免打扰规则 (${rules.length})`}>
            {rules.length === 0 ? (
              <EmptyState title="暂无自定义过滤规则" detail="未配置规则时默认广播全部告警通知。" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {rules.map((r) => {
                  const sev = SEVERITY_META[r.minSeverity] ?? {
                    label: r.minSeverity,
                    tone: "info" as const,
                  };
                  return (
                    <div
                      key={r.ruleId}
                      className="pl-between"
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="pl-row" style={{ flexWrap: "wrap" }}>
                          <strong>{r.name}</strong>
                          <Badge tone={sev.tone}>最低 {sev.label}</Badge>
                          {r.quietStart && r.quietEnd && (
                            <Badge tone="neutral">
                              静音 {r.quietStart}–{r.quietEnd}
                            </Badge>
                          )}
                        </div>
                        <div className="muted mono" style={{ fontSize: 12, marginTop: 2 }}>
                          事件: {r.events.join(", ") || "全部"} · 冷却 {r.cooldownSeconds}s
                          {r.channelIds.length > 0 ? ` · 指定 ${r.channelIds.length} 渠道` : ""}
                          {r.deviceIds.length > 0 ? ` · 指定 ${r.deviceIds.length} 设备` : ""}
                        </div>
                      </div>
                      <div className="pl-row" style={{ flexShrink: 0 }}>
                        <ToggleSwitch
                          checked={r.enabled}
                          ariaLabel={r.enabled ? `停用规则 ${r.name}` : `启用规则 ${r.name}`}
                          onChange={(next) => void toggleRuleEnabled(r, next)}
                        />
                        <Button size="sm" onClick={() => openEditRule(r)}>
                          <Edit3 size={12} /> 编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          aria-label={`删除规则 ${r.name}`}
                          onClick={() => setConfirmDeleteRule(r)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}

      <Card title="最近投递记录">
        {logs.length === 0 ? (
          <EmptyState title="暂无推送投递记录" />
        ) : (
          <div className="pl-table-wrap">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>标题</th>
                  <th>渠道</th>
                  <th>级别</th>
                  <th>状态</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => {
                  const sev = SEVERITY_META[l.severity] ?? {
                    label: l.severity,
                    tone: "neutral" as const,
                  };
                  const st = formatDeliveryStatus(l.status);
                  return (
                    <tr key={l.id}>
                      <td>{l.title}</td>
                      <td className="mono">{l.channelId}</td>
                      <td>
                        <Badge tone={sev.tone}>{sev.label}</Badge>
                      </td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td className="tabular muted">
                        {new Date(l.createdAt).toLocaleTimeString("zh-CN", { hour12: false })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={chModal}
        title={editingChannel ? "编辑消息推送渠道" : "配置消息推送渠道"}
        onClose={() => setChModal(false)}
        footer={
          <>
            <Button onClick={() => setChModal(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveChannel()}>
              保存
            </Button>
          </>
        }
      >
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">渠道 ID</span>
            <input
              className="pl-input mono"
              value={chId}
              disabled={editingChannel}
              onChange={(e) => setChId(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">渠道类型</span>
            <select
              className="pl-select"
              value={chType}
              onChange={(e) => setChType(e.target.value as NotificationChannelConfig["type"])}
            >
              <option value="bark">Bark</option>
              <option value="feishu">飞书机器人</option>
              <option value="dingtalk">钉钉机器人</option>
              <option value="wecom">企业微信</option>
              <option value="telegram">Telegram Bot</option>
              <option value="webhook">通用 Webhook</option>
            </select>
          </label>
        </div>
        <label className="pl-field">
          <span className="pl-label">显示名称</span>
          <input className="pl-input" value={chName} onChange={(e) => setChName(e.target.value)} />
        </label>
        <div className="pl-between">
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>启用此推送渠道</span>
          <ToggleSwitch checked={chEnabled} ariaLabel="启用此推送渠道" onChange={setChEnabled} />
        </div>

        {chType === "bark" && (
          <>
            <label className="pl-field">
              <span className="pl-label">Bark 推送地址 / 服务器地址</span>
              <input
                className="pl-input mono"
                placeholder="https://api.day.app/YOUR_KEY 或 https://bark.example.com"
                value={barkUrlInput}
                onChange={(e) => setBarkUrlInput(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">
                Device Key（若上方地址已含 Key 可留空）{" "}
                {editingSecretFlags.hasDeviceKey && <Badge tone="success">已配置</Badge>}
              </span>
              <input
                type="password"
                className="pl-input mono"
                placeholder={
                  editingSecretFlags.hasDeviceKey
                    ? "如需更换请输入新值（留空保留原值）"
                    : "例如: t4LX5TNBTiNzyG6XPFCVHH"
                }
                value={barkDeviceKey}
                onChange={(e) => setBarkDeviceKey(e.target.value)}
              />
            </label>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">通知分组 Group（可选）</span>
                <input
                  className="pl-input"
                  placeholder="Pilotlight"
                  value={barkGroup}
                  onChange={(e) => setBarkGroup(e.target.value)}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">提示铃声 Sound（可选）</span>
                <input
                  className="pl-input mono"
                  placeholder="例如: bell / minuet"
                  value={barkSound}
                  onChange={(e) => setBarkSound(e.target.value)}
                />
              </label>
            </div>
          </>
        )}

        {(chType === "feishu" || chType === "dingtalk" || chType === "wecom") && (
          <>
            <label className="pl-field">
              <span className="pl-label">机器人 Webhook 地址</span>
              <input
                className="pl-input mono"
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                value={botWebhookUrl}
                onChange={(e) => setBotWebhookUrl(e.target.value)}
              />
            </label>
            {chType !== "wecom" && (
              <label className="pl-field">
                <span className="pl-label">
                  签名密钥 Secret（若机器人开启加签则填写）{" "}
                  {editingSecretFlags.hasSecret && <Badge tone="success">已配置</Badge>}
                </span>
                <input
                  type="password"
                  className="pl-input mono"
                  placeholder={
                    editingSecretFlags.hasSecret ? "如需更换请输入新值（留空保留原值）" : "SEC..."
                  }
                  value={botSecret}
                  onChange={(e) => setBotSecret(e.target.value)}
                />
              </label>
            )}
          </>
        )}

        {chType === "telegram" && (
          <>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">
                  Bot Token {editingSecretFlags.hasBotToken && <Badge tone="success">已配置</Badge>}
                </span>
                <input
                  type="password"
                  className="pl-input mono"
                  placeholder={
                    editingSecretFlags.hasBotToken
                      ? "如需更换请输入新值（留空保留原值）"
                      : "123456:ABC-DEF..."
                  }
                  value={tgBotToken}
                  onChange={(e) => setTgBotToken(e.target.value)}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">Chat ID</span>
                <input
                  className="pl-input mono"
                  placeholder="-1001234567890"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                />
              </label>
            </div>
            <label className="pl-field">
              <span className="pl-label">API Base URL（可选，默认官方 API）</span>
              <input
                className="pl-input mono"
                placeholder="https://api.telegram.org"
                value={tgApiBase}
                onChange={(e) => setTgApiBase(e.target.value)}
              />
            </label>
          </>
        )}

        {chType === "webhook" && (
          <>
            <label className="pl-field">
              <span className="pl-label">回调 URL</span>
              <input
                className="pl-input mono"
                placeholder="https://example.com/webhook"
                value={genericUrl}
                onChange={(e) => setGenericUrl(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">自定义请求头 JSON（可选）</span>
              <textarea
                className="pl-textarea mono"
                style={{ minHeight: 80 }}
                placeholder={'{"Authorization": "Bearer ..."}'}
                value={genericHeadersJson}
                onChange={(e) => setGenericHeadersJson(e.target.value)}
              />
            </label>
          </>
        )}
      </Modal>

      <Modal
        open={ruleModal}
        title={editingRule ? "编辑通知过滤规则" : "配置通知过滤规则"}
        onClose={() => setRuleModal(false)}
        footer={
          <>
            <Button onClick={() => setRuleModal(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveRule()}>
              保存
            </Button>
          </>
        }
      >
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">规则 ID</span>
            <input
              className="pl-input mono"
              value={ruleId}
              disabled={editingRule}
              onChange={(e) => setRuleId(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">规则名称</span>
            <input
              className="pl-input"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
            />
          </label>
        </div>
        <div className="pl-between">
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>启用此通知过滤规则</span>
          <ToggleSwitch
            checked={ruleEnabled}
            ariaLabel="启用此通知过滤规则"
            onChange={setRuleEnabled}
          />
        </div>
        <div className="pl-field">
          <span className="pl-label">常用事件点选（全不选 = 匹配全部事件）</span>
          <div className="pl-row" style={{ flexWrap: "wrap" }}>
            {COMMON_RULE_EVENTS.map((ev) => (
              <FilterChip
                key={ev.id}
                active={selectedEventSet.has(ev.id)}
                onClick={() => toggleRuleEventChip(ev.id)}
              >
                {ev.label}
              </FilterChip>
            ))}
          </div>
        </div>
        <label className="pl-field">
          <span className="pl-label">匹配事件（逗号分隔，支持自定义通配符）</span>
          <input
            className="pl-input mono"
            value={ruleEvents}
            onChange={(e) => setRuleEvents(e.target.value)}
          />
        </label>
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">最低级别</span>
            <select
              className="pl-select"
              value={minSeverity}
              onChange={(e) =>
                setMinSeverity(e.target.value as NotificationRuleItem["minSeverity"])
              }
            >
              <option value="info">普通 (info)</option>
              <option value="warn">警告 (warn)</option>
              <option value="error">错误 (error)</option>
              <option value="critical">严重 (critical)</option>
            </select>
          </label>
          <label className="pl-field">
            <span className="pl-label">去重冷却秒数</span>
            <input
              type="number"
              className="pl-input"
              value={cooldownSeconds}
              onChange={(e) => setCooldownSeconds(Number(e.target.value) || 0)}
            />
          </label>
        </div>
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">静音开始</span>
            <input
              type="time"
              className="pl-input mono"
              value={quietStart}
              onChange={(e) => setQuietStart(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">静音结束</span>
            <input
              type="time"
              className="pl-input mono"
              value={quietEnd}
              onChange={(e) => setQuietEnd(e.target.value)}
            />
          </label>
        </div>
        {channels.length > 0 && (
          <div className="pl-field">
            <span className="pl-label">限定投递渠道（全不选 = 全部启用渠道）</span>
            <div className="pl-row" style={{ flexWrap: "wrap" }}>
              {channels.map((ch) => (
                <FilterChip
                  key={ch.channelId}
                  active={ruleChannelIds.includes(ch.channelId)}
                  onClick={() =>
                    setRuleChannelIds((prev) =>
                      prev.includes(ch.channelId)
                        ? prev.filter((id) => id !== ch.channelId)
                        : [...prev, ch.channelId],
                    )
                  }
                >
                  {ch.name} ({CHANNEL_TYPE_LABELS[ch.type] ?? ch.type})
                </FilterChip>
              ))}
            </div>
          </div>
        )}
        {devices.length > 0 && (
          <div className="pl-field">
            <span className="pl-label">限定目标设备（全不选 = 全部设备）</span>
            <div className="pl-row" style={{ flexWrap: "wrap" }}>
              {devices.map((dev) => (
                <FilterChip
                  key={dev.deviceId}
                  active={ruleDeviceIds.includes(dev.deviceId)}
                  onClick={() =>
                    setRuleDeviceIds((prev) =>
                      prev.includes(dev.deviceId)
                        ? prev.filter((id) => id !== dev.deviceId)
                        : [...prev, dev.deviceId],
                    )
                  }
                >
                  {dev.name} ({dev.platform})
                </FilterChip>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteChannel)}
        title={`删除推送渠道「${confirmDeleteChannel?.name ?? ""}」？`}
        message="删除后该渠道将停止接收告警通知，此操作不可撤销。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteChannel;
          if (!target) return;
          void api
            .deleteChannel(target.channelId)
            .then(() => {
              pushToast(`已删除渠道「${target.name}」`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("删除推送渠道失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteChannel(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteRule)}
        title={`删除过滤规则「${confirmDeleteRule?.name ?? ""}」？`}
        message="删除后该告警过滤与静音规则将失效。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteRule;
          if (!target) return;
          void api
            .deleteNotifyRule(target.ruleId)
            .then(() => {
              pushToast(`已删除规则「${target.name}」`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("删除过滤规则失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteRule(null)}
      />
    </>
  );
}
