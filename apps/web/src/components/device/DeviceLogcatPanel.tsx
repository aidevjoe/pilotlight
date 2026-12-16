import {
  AlertTriangle,
  AppWindow,
  Check,
  Copy,
  Pause,
  Play,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { LogcatEntryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, FilterChip } from "../ui/index.js";

const LEVELS = ["V", "D", "I", "W", "E"] as const;
const MAX_LINES = 1200;

export interface DeviceLogcatPanelProps {
  deviceId: string;
  embedded?: boolean;
  onClose?: () => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

export function DeviceLogcatPanel({
  deviceId,
  embedded = false,
  onClose,
  onNotify,
}: DeviceLogcatPanelProps) {
  const { t } = useI18n();
  const [level, setLevel] = useState<(typeof LEVELS)[number]>("I");
  const [foregroundOnly, setForegroundOnly] = useState(false);
  const [foregroundPkg, setForegroundPkg] = useState<string>("");
  const [foregroundReady, setForegroundReady] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<"connecting" | "connected" | "closed" | "error">(
    "connecting",
  );
  const [statusNote, setStatusNote] = useState("");
  const [entries, setEntries] = useState<Array<LogcatEntryItem & { id: number }>>([]);
  const [reconnectKey, setReconnectKey] = useState(0);

  const seqRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const statusRef = useRef(status);
  statusRef.current = status;
  const listRef = useRef<HTMLDivElement | null>(null);

  const refreshForegroundPkg = useCallback(async () => {
    setForegroundReady(false);
    try {
      const info = await api.getDeviceForeground(deviceId);
      const pkg = info.packageName || "";
      setForegroundPkg(pkg);
      return pkg;
    } catch {
      setForegroundPkg("");
      return "";
    } finally {
      setForegroundReady(true);
    }
  }, [deviceId]);

  useEffect(() => {
    if (!foregroundOnly) {
      setForegroundReady(true);
      return;
    }
    void refreshForegroundPkg();
  }, [foregroundOnly, refreshForegroundPkg]);

  useEffect(() => {
    if (!deviceId || reconnectKey < 0) return;
    if (foregroundOnly && !foregroundReady) return;
    setStatus("connecting");
    setStatusNote("");
    const url = api.getDeviceLogcatStreamUrl(deviceId, {
      level,
      tail: 120,
      packageName: foregroundOnly && foregroundPkg ? foregroundPkg : undefined,
    });
    const es = new EventSource(url, { withCredentials: true });

    es.addEventListener("status", (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          state?: string;
          pid?: string | null;
          packageName?: string | null;
          message?: string;
        };
        if (data.state === "connected") {
          setStatus("connected");
          setStatusNote(
            data.packageName
              ? data.pid
                ? `${data.packageName} (PID ${data.pid})`
                : t("devices.logcat.noPidShowAll", { pkg: data.packageName })
              : t("devices.logcat.allProcesses"),
          );
        } else if (data.state === "closed") {
          setStatus("closed");
        } else if (data.state === "error") {
          setStatus("error");
          setStatusNote(data.message || t("devices.logcat.streamError"));
        } else if (data.message) {
          setStatusNote(data.message);
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener("log", (ev) => {
      if (pausedRef.current) return;
      try {
        const item = JSON.parse((ev as MessageEvent).data) as LogcatEntryItem;
        const nextId = ++seqRef.current;
        setEntries((prev) => {
          const next = [...prev, { ...item, id: nextId }];
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
        });
      } catch {
        // ignore
      }
    });

    es.onerror = () => {
      setStatus("error");
    };

    const maybeReconnect = () => {
      if (
        document.visibilityState === "visible" &&
        (es.readyState === EventSource.CLOSED ||
          statusRef.current === "error" ||
          statusRef.current === "closed")
      ) {
        setReconnectKey((k) => k + 1);
      }
    };
    document.addEventListener("visibilitychange", maybeReconnect);
    window.addEventListener("online", maybeReconnect);

    return () => {
      document.removeEventListener("visibilitychange", maybeReconnect);
      window.removeEventListener("online", maybeReconnect);
      es.close();
    };
  }, [deviceId, level, foregroundOnly, foregroundPkg, foregroundReady, reconnectKey, t]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.tag.toLowerCase().includes(q) || e.message.toLowerCase().includes(q) || e.pid.includes(q),
    );
  }, [entries, keyword]);

  // 自动滚动到底部
  useEffect(() => {
    if (paused || filtered.length === 0) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filtered.length, paused]);

  const handleReconnect = () => {
    if (foregroundOnly) void refreshForegroundPkg();
    setReconnectKey((k) => k + 1);
  };

  const handleClearDevice = async () => {
    try {
      await api.clearDeviceLogcat(deviceId);
      setEntries([]);
      onNotify?.(t("devices.logcat.clearedToast"), { tone: "info" });
    } catch (err) {
      onNotify?.(t("devices.logcat.clearFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleCopy = () => {
    const text = filtered.map((e) => e.raw).join("\n");
    if (!text) return;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
        onNotify?.(t("devices.logcat.copiedToast", { count: filtered.length }), {
          tone: "success",
        });
      })
      .catch(() => onNotify?.(t("devices.logcat.copyFailedToast"), { tone: "info" }));
  };

  return (
    <section
      className={embedded ? "pl-logcat-panel pl-logcat-panel--embedded" : "pl-logcat-panel"}
      aria-label={t("devices.logcat.panelAria")}
    >
      <div className="pl-between pl-gap-1-5 pl-flex-wrap">
        <div className="pl-row pl-gap-1-5 pl-min-w-0">
          {!embedded && (
            <>
              <Terminal size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
              <strong className="pl-text-sm">{t("devices.logcat.title")}</strong>
            </>
          )}
          <Badge
            tone={
              status === "connected"
                ? "success"
                : status === "error"
                  ? "danger"
                  : status === "closed"
                    ? "warn"
                    : "info"
            }
            dot
            pulse={status === "connecting"}
          >
            {status === "connected"
              ? statusNote || t("devices.logcat.statusConnected")
              : status === "connecting"
                ? t("devices.logcat.statusConnecting")
                : status === "error"
                  ? t("devices.logcat.statusError")
                  : t("devices.logcat.statusClosed")}
          </Badge>
          {entries.length > 0 && (
            <span className="muted mono tabular pl-text-2xs">
              {t("devices.logcat.lineCount", { shown: filtered.length, total: entries.length })}
            </span>
          )}
        </div>
        <div className="pl-row pl-gap-1">
          <Button
            size="sm"
            variant={paused ? "primary" : "ghost"}
            iconOnly
            title={paused ? t("devices.logcat.resumeTitle") : t("devices.logcat.pauseTitle")}
            aria-label={paused ? t("devices.logcat.resumeTitle") : t("devices.logcat.pauseTitle")}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <Play size={11} /> : <Pause size={11} />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            title={t("devices.logcat.reconnectTitle")}
            aria-label={t("devices.logcat.reconnectTitle")}
            onClick={handleReconnect}
          >
            <RefreshCw size={11} className={status === "connecting" ? "pl-spin" : undefined} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            disabled={filtered.length === 0}
            title={t("devices.logcat.copyTitle")}
            aria-label={t("devices.logcat.copyTitle")}
            onClick={handleCopy}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            title={t("devices.logcat.clearTitle")}
            aria-label={t("devices.logcat.clearTitle")}
            onClick={() => void handleClearDevice()}
          >
            <Trash2 size={11} />
          </Button>
          {!embedded && onClose && (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              onClick={onClose}
              aria-label={t("common.close")}
              title={t("common.close")}
            >
              <X size={12} />
            </Button>
          )}
        </div>
      </div>

      <div className="pl-row pl-gap-1-5 pl-flex-wrap">
        <div
          role="toolbar"
          className="pl-logcat-levels"
          aria-label={t("devices.logcat.levelsAria")}
        >
          {LEVELS.map((lv) => (
            <button
              key={lv}
              type="button"
              className="pl-logcat-lv-btn"
              data-level={lv}
              data-active={level === lv ? "true" : undefined}
              onClick={() => {
                setEntries([]);
                setLevel(lv);
              }}
            >
              {lv}
            </button>
          ))}
        </div>

        <FilterChip
          active={foregroundOnly}
          title={
            foregroundOnly && foregroundPkg
              ? t("devices.logcat.foregroundPkgTitle", { pkg: foregroundPkg })
              : t("devices.logcat.foregroundOnly")
          }
          onClick={() => {
            setEntries([]);
            setForegroundOnly((v) => !v);
          }}
        >
          <AppWindow size={11} aria-hidden="true" />
          <span>{t("devices.logcat.foregroundOnly")}</span>
        </FilterChip>

        <input
          type="search"
          className="pl-input mono"
          style={{ flex: "1 1 130px", height: 28, fontSize: "var(--text-xs)" }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder={t("devices.logcat.keywordPlaceholder")}
          aria-label={t("devices.logcat.keywordAria")}
        />
      </div>

      {paused && (
        <div className="pl-logcat-banner" data-tone="warn">
          <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-nowrap pl-items-start">
            <Pause size={12} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <span className="pl-min-w-0">{t("devices.logcat.pausedBanner")}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setPaused(false)}>
            <Play size={11} /> {t("devices.logcat.resumeBtn")}
          </Button>
        </div>
      )}

      {(status === "error" || status === "closed") && (
        <div className="pl-logcat-banner" data-tone={status === "error" ? "danger" : "warn"}>
          <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-1 pl-flex-nowrap">
            <AlertTriangle size={12} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span className="pl-min-w-0" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {statusNote ||
                (status === "error"
                  ? t("devices.logcat.errorBannerTitle")
                  : t("devices.logcat.closedBannerTitle"))}
            </span>
          </div>
          <Button size="sm" onClick={handleReconnect}>
            <RefreshCw size={11} /> {t("devices.logcat.reconnectBtn")}
          </Button>
        </div>
      )}

      <div ref={listRef} className="pl-logcat-stream mono">
        {filtered.length === 0 ? (
          <div className="pl-logcat-empty">
            {status === "connecting" ? (
              <>
                <RefreshCw size={16} className="pl-spin muted" aria-hidden="true" />
                <span>{t("devices.logcat.connectingMsg")}</span>
              </>
            ) : entries.length > 0 && keyword.trim() ? (
              <>
                <Terminal size={16} className="muted" aria-hidden="true" />
                <span>{t("devices.logcat.noMatchMsg", { keyword: keyword.trim() })}</span>
                <Button size="sm" variant="ghost" onClick={() => setKeyword("")}>
                  {t("devices.logcat.clearFilterBtn")}
                </Button>
              </>
            ) : (
              <>
                <Terminal size={16} className="muted" aria-hidden="true" />
                <span>{t("devices.logcat.emptyMsg")}</span>
              </>
            )}
          </div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="pl-logcat-line" data-level={item.level}>
              <span className="pl-logcat-ts">{item.ts.slice(6) || "--:--:--"}</span>
              <span className="pl-logcat-lv" data-level={item.level}>
                {item.level}
              </span>
              <span className="pl-logcat-tag">{item.tag}</span>
              <span className="pl-logcat-msg">{item.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
