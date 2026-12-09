import {
  Download,
  Edit3,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Modal,
  PageHeader,
  Skeleton,
  ToggleSwitch,
} from "../components/ui/index.js";

const RISK_LABELS: Record<string, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
};
import {
  type MarketSearchHitItem,
  type MarketSourceItem,
  type ScriptListItem,
  api,
} from "../lib/api/client.js";
import { useAppStore } from "../lib/store.js";

function compareSemver(a: string, b: string): number {
  const pa = a
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  const pb = b
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function normalizeClientLocation(kind: "local" | "http", raw: string): string {
  const trimmed = raw.trim();
  if (kind === "local") {
    const stripped = trimmed.replace(/\/+$/, "");
    return stripped || (trimmed.startsWith("/") ? "/" : "");
  }
  try {
    return new URL(trimmed).toString();
  } catch {
    return trimmed;
  }
}

export function MarketPage() {
  const { pushToast, navigate } = useAppStore();
  const [sources, setSources] = useState<MarketSourceItem[]>([]);
  const [hits, setHits] = useState<MarketSearchHitItem[]>([]);
  const [installedScripts, setInstalledScripts] = useState<ScriptListItem[]>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [maxRisk, setMaxRisk] = useState("");
  const [loading, setLoading] = useState(true);

  const [srcModal, setSrcModal] = useState(false);
  const [editingSource, setEditingSource] = useState(false);
  const [srcId, setSrcId] = useState("");
  const [srcName, setSrcName] = useState("");
  const [srcKind, setSrcKind] = useState<"local" | "http">("http");
  const [srcLoc, setSrcLoc] = useState("");
  const [srcEnabled, setSrcEnabled] = useState(true);
  const [confirmOverwriteHit, setConfirmOverwriteHit] = useState<MarketSearchHitItem | null>(null);
  const [confirmSensitiveHit, setConfirmSensitiveHit] = useState<MarketSearchHitItem | null>(null);
  const [confirmDeleteSource, setConfirmDeleteSource] = useState<MarketSourceItem | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    try {
      const [sRes, hRes, scRes] = await Promise.all([
        api.listMarketSources(),
        api.searchMarket({ q: debouncedQuery || undefined, maxRisk: maxRisk || undefined }),
        api.listScripts(),
      ]);
      setSources(sRes.items);
      setHits(hRes.items);
      setInstalledScripts(scRes.items);
    } catch (err) {
      pushToast("加载脚本市场失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, maxRisk, pushToast]);

  const installedMap = useMemo(
    () => new Map(installedScripts.map((s) => [s.scriptId, s])),
    [installedScripts],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const openCreateSource = () => {
    setEditingSource(false);
    setSrcId(`src-${Date.now().toString(36)}`);
    setSrcName("自定义市场源");
    setSrcKind("http");
    setSrcLoc("");
    setSrcEnabled(true);
    setSrcModal(true);
  };

  const openEditSource = (s: MarketSourceItem) => {
    setEditingSource(true);
    setSrcId(s.id);
    setSrcName(s.name);
    setSrcKind(s.kind);
    setSrcLoc(s.location);
    setSrcEnabled(s.enabled);
    setSrcModal(true);
  };

  const saveSource = async () => {
    const cleanId = srcId.trim();
    const cleanLoc = srcLoc.trim();
    if (!cleanId || !cleanLoc) {
      pushToast("请填写完整的源 ID 与地址", { tone: "warn" });
      return;
    }
    const normalizedInput = normalizeClientLocation(srcKind, cleanLoc);
    const duplicate = sources.find(
      (s) =>
        s.id !== cleanId &&
        s.kind === srcKind &&
        normalizeClientLocation(s.kind, s.location) === normalizedInput,
    );
    if (duplicate) {
      pushToast("该市场源已存在，请勿重复添加", {
        tone: "warn",
        detail: `与已有市场源「${duplicate.name}」(${duplicate.location}) 地址重复`,
      });
      return;
    }
    try {
      const res = await api.saveMarketSource({
        id: cleanId,
        name: srcName.trim() || cleanId,
        kind: srcKind,
        location: cleanLoc,
        enabled: srcEnabled,
      });
      pushToast(editingSource ? "市场源已更新" : "市场源已添加", {
        tone: "success",
        ...(res.autoResolvedDist
          ? { detail: `已自动识别并指向构建目录：${res.item.location}` }
          : {}),
      });
      setSrcModal(false);
      await load();
    } catch (err) {
      pushToast("保存市场源失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const toggleSourceEnabled = async (s: MarketSourceItem, next: boolean) => {
    try {
      await api.saveMarketSource({ ...s, enabled: next });
      pushToast(next ? `已启用市场源「${s.name}」` : `已停用市场源「${s.name}」`, { tone: "info" });
      await load();
    } catch (err) {
      pushToast("更新市场源状态失败", { tone: "danger", detail: String(err) });
    }
  };

  const installPkg = async (hit: MarketSearchHitItem, confirmUnsafe = false) => {
    try {
      const res = await api.installMarketPackage({
        packageId: hit.entry.id,
        version: hit.entry.version,
        sourceId: hit.sourceId,
        confirmUnsafe,
      });
      if (res.upgraded && res.previousVersion) {
        pushToast(`已升级「${hit.entry.name}」至 v${hit.entry.version}`, {
          tone: "success",
          detail: `已从 v${res.previousVersion} 覆盖更新（保留原有启用状态，不重复建任务）`,
        });
      } else {
        pushToast(`已校验 SHA-256 并安装「${hit.entry.name}」`, { tone: "success" });
      }
      navigate("automation", "installed");
    } catch (err) {
      pushToast("安装被拒绝或失败", { tone: "danger", detail: String(err) });
    }
  };

  return (
    <>
      <PageHeader
        title="脚本市场"
        subtitle="从本地目录或远程索引源发现并安装自动化脚本"
        actions={
          <Button variant="primary" onClick={openCreateSource}>
            <Plus size={14} /> 添加市场源
          </Button>
        }
      />

      <Card title="已订阅市场源">
        {sources.length === 0 ? (
          <EmptyState
            title="暂无已订阅市场源"
            detail="点击右上角「添加市场源」，填写本地目录路径或 HTTPS JSON 索引 URL 即可。"
          />
        ) : (
          <div className="pl-grid pl-grid-2">
            {sources.map((s) => (
              <div
                key={s.id}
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
                  <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <strong>{s.name}</strong>
                    <Badge tone="amber">{s.kind === "local" ? "本地源" : "远程源"}</Badge>
                    {s.status === "ok" && (
                      <Badge tone="success">{s.packageCount ?? 0} 个脚本包</Badge>
                    )}
                    {s.status === "error" && (
                      <span title={s.error ?? "索引不可用"}>
                        <Badge tone="danger">索引不可用</Badge>
                      </span>
                    )}
                  </div>
                  <div
                    className="muted mono truncate"
                    style={{ fontSize: 12, marginTop: 2 }}
                    title={
                      s.status === "error" && s.error ? `${s.location}（${s.error}）` : s.location
                    }
                  >
                    {s.location}
                  </div>
                </div>
                <div className="pl-row" style={{ flexShrink: 0 }}>
                  <ToggleSwitch
                    checked={s.enabled}
                    ariaLabel={s.enabled ? `停用市场源 ${s.name}` : `启用市场源 ${s.name}`}
                    onChange={(next) => void toggleSourceEnabled(s, next)}
                  />
                  <Button size="sm" onClick={() => openEditSource(s)}>
                    <Edit3 size={12} /> 编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={`删除市场源 ${s.name}`}
                    onClick={() => setConfirmDeleteSource(s)}
                  >
                    <Trash2 size={12} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="搜索脚本包"
        action={
          <div className="pl-row" style={{ gap: 8, alignItems: "center" }}>
            <div style={{ position: "relative", width: 210 }}>
              <Search
                size={14}
                className="muted"
                style={{
                  position: "absolute",
                  left: 10,
                  top: "50%",
                  transform: "translateY(-50%)",
                  pointerEvents: "none",
                }}
              />
              <input
                className="pl-input"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 10px 0 30px",
                  fontSize: 13,
                }}
                placeholder="搜索名称或标签..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className="pl-select"
              style={{
                width: 124,
                height: 34,
                minHeight: 34,
                padding: "0 10px",
                fontSize: 13,
              }}
              value={maxRisk}
              onChange={(e) => setMaxRisk(e.target.value)}
            >
              <option value="">全部风险</option>
              <option value="low">仅低风险</option>
              <option value="medium">低/中风险</option>
            </select>
            <Button
              onClick={() => void load()}
              style={{ height: 34, minHeight: 34, padding: "0 12px" }}
            >
              <RefreshCw size={13} /> 刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <Skeleton rows={4} />
        ) : hits.length === 0 ? (
          <EmptyState title="未检索到匹配脚本包" detail="请先添加有效市场源或调整过滤条件。" />
        ) : (
          <div className="pl-grid pl-grid-2">
            {hits.map((hit) => {
              const installed = installedMap.get(hit.entry.id);
              const isUpgrade =
                installed !== undefined && compareSemver(hit.entry.version, installed.version) > 0;
              return (
                <div
                  key={`${hit.sourceId}-${hit.entry.id}-${hit.entry.version}`}
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div className="pl-between">
                    <div className="pl-row" style={{ flexWrap: "wrap" }}>
                      <strong>{hit.entry.name}</strong>
                      <Badge tone="amber">v{hit.entry.version}</Badge>
                      {hit.entry.targetApp && <Badge tone="info">{hit.entry.targetApp.name}</Badge>}
                      {hit.entry.platforms && hit.entry.platforms.length > 0 && (
                        <Badge tone="neutral">
                          {hit.entry.platforms
                            .map((p) => (p === "ios" ? "iOS" : "Android"))
                            .join(" / ")}
                        </Badge>
                      )}
                      {(hit.entry.entriesCount ?? 0) > 1 && (
                        <Badge tone="success">含 {hit.entry.entriesCount} 个子任务</Badge>
                      )}
                      {installed && isUpgrade && (
                        <Badge tone="info">
                          可升级 v{installed.version} → v{hit.entry.version}
                        </Badge>
                      )}
                    </div>
                    <Badge tone={hit.audit.sensitivePermissions.length > 0 ? "warn" : "success"}>
                      {hit.audit.sensitivePermissions.length > 0 ? (
                        <>
                          <ShieldAlert size={12} /> 含敏感权限
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={12} /> 常规权限
                        </>
                      )}
                    </Badge>
                  </div>
                  <div className="secondary" style={{ fontSize: 12.5 }}>
                    {hit.entry.description}
                  </div>
                  <div className="pl-row muted mono" style={{ fontSize: 12, gap: 6 }}>
                    <span>ID: {hit.entry.id}</span>
                    <span>·</span>
                    <span>
                      作者:{" "}
                      {safeExternalUrl(hit.entry.authorUrl) ? (
                        <a
                          href={safeExternalUrl(hit.entry.authorUrl) ?? undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            color: "var(--accent-primary)",
                            textDecoration: "none",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          {hit.entry.author}
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      ) : (
                        hit.entry.author
                      )}
                    </span>
                    {safeExternalUrl(hit.entry.repository) && (
                      <>
                        <span>·</span>
                        <a
                          href={safeExternalUrl(hit.entry.repository) ?? undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            color: "var(--accent-primary)",
                            textDecoration: "none",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          源码
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      </>
                    )}
                    <span>·</span>
                    <span>{RISK_LABELS[hit.audit.riskLevel] ?? hit.audit.riskLevel}</span>
                  </div>
                  <div className="pl-row">
                    {hit.entry.permissions.map((p) => (
                      <Badge
                        key={p}
                        tone={hit.audit.sensitivePermissions.includes(p) ? "warn" : "neutral"}
                      >
                        {p}
                      </Badge>
                    ))}
                  </div>
                  <div className="pl-row" style={{ marginTop: "auto", gap: 8 }}>
                    <Button
                      size="sm"
                      variant={installed && !isUpgrade ? "default" : "primary"}
                      onClick={() => {
                        if (installed) {
                          setConfirmOverwriteHit(hit);
                        } else if (hit.audit.requiresConfirmation) {
                          setConfirmSensitiveHit(hit);
                        } else {
                          void installPkg(hit, false);
                        }
                      }}
                    >
                      <Download size={12} />{" "}
                      {hit.audit.requiresConfirmation
                        ? isUpgrade
                          ? "确认授权并升级"
                          : installed
                            ? "确认授权并重装"
                            : "确认授权并安装"
                        : isUpgrade
                          ? "一键升级"
                          : installed
                            ? "覆盖重装"
                            : "安装"}
                    </Button>
                    {installed && !isUpgrade && (
                      <Badge tone="success">已安装 v{installed.version}</Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={srcModal}
        title={editingSource ? "编辑脚本市场源" : "添加脚本市场源"}
        onClose={() => setSrcModal(false)}
        footer={
          <>
            <Button onClick={() => setSrcModal(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveSource()}>
              保存
            </Button>
          </>
        }
      >
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">源 ID</span>
            <input
              className="pl-input mono"
              value={srcId}
              disabled={editingSource}
              onChange={(e) => setSrcId(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">显示名称</span>
            <input
              className="pl-input"
              value={srcName}
              onChange={(e) => setSrcName(e.target.value)}
            />
          </label>
        </div>
        <div className="pl-between">
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>启用此市场源</span>
          <ToggleSwitch checked={srcEnabled} ariaLabel="启用此市场源" onChange={setSrcEnabled} />
        </div>
        <label className="pl-field">
          <span className="pl-label">类型</span>
          <select
            className="pl-select"
            value={srcKind}
            onChange={(e) => setSrcKind(e.target.value as "local" | "http")}
          >
            <option value="http">HTTP/HTTPS 索引 (index.json)</option>
            <option value="local">本地目录路径</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">{srcKind === "local" ? "本地市场目录" : "远程索引 URL"}</span>
          <input
            className="pl-input mono"
            value={srcLoc}
            onChange={(e) => setSrcLoc(e.target.value)}
            placeholder={
              srcKind === "local" ? "/path/to/scripts-repo/dist" : "https://example.com/index.json"
            }
          />
          <span className="muted" style={{ fontSize: 12 }}>
            {srcKind === "local"
              ? "指向含 index.json 的目录（填写项目根目录且存在 dist/index.json 时会自动识别）"
              : "指向符合市场规范的远程 JSON 索引地址（需包含 packages 数组）"}
          </span>
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmOverwriteHit)}
        title="确认覆盖已安装脚本？"
        message={
          confirmOverwriteHit
            ? `本地已存在同 ID 脚本「${installedMap.get(confirmOverwriteHit.entry.id)?.name ?? confirmOverwriteHit.entry.id}」(v${installedMap.get(confirmOverwriteHit.entry.id)?.version ?? "-"})，从「${confirmOverwriteHit.sourceName} (${confirmOverwriteHit.sourceKind === "local" ? "local" : "http"})」安装 v${confirmOverwriteHit.entry.version} 将覆盖当前激活版本（会保留原有开关设置并支持版本回滚）${confirmOverwriteHit.audit.sensitivePermissions.length > 0 ? `；该版本包含敏感权限：${confirmOverwriteHit.audit.sensitivePermissions.join("、")}` : ""}。是否继续？`
            : ""
        }
        confirmLabel="确认覆盖安装"
        onConfirm={() => {
          if (!confirmOverwriteHit) return;
          void installPkg(confirmOverwriteHit, confirmOverwriteHit.audit.requiresConfirmation);
          setConfirmOverwriteHit(null);
        }}
        onClose={() => setConfirmOverwriteHit(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmSensitiveHit)}
        title={`授权敏感权限并安装「${confirmSensitiveHit?.entry.name ?? ""}」？`}
        message={
          confirmSensitiveHit
            ? `该脚本包（v${confirmSensitiveHit.entry.version}，来源：${confirmSensitiveHit.sourceName}）申请了敏感权限：${confirmSensitiveHit.audit.sensitivePermissions.join("、") || "高风险能力"}。请确认你信任脚本作者「${confirmSensitiveHit.entry.author}」后再安装。`
            : ""
        }
        danger
        confirmLabel="确认授权并安装"
        onConfirm={() => {
          if (!confirmSensitiveHit) return;
          void installPkg(confirmSensitiveHit, true);
          setConfirmSensitiveHit(null);
        }}
        onClose={() => setConfirmSensitiveHit(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteSource)}
        title={`删除市场源「${confirmDeleteSource?.name ?? ""}」？`}
        message="删除后将不再从该源检索脚本包，已安装的脚本不受影响。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteSource;
          if (!target) return;
          void api
            .deleteMarketSource(target.id)
            .then(() => {
              pushToast(`已删除市场源「${target.name}」`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("删除市场源失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteSource(null)}
      />
    </>
  );
}
