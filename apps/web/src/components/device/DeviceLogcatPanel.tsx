import { Copy, Pause, Play, RefreshCw, Terminal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { LogcatEntryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button } from "../ui/index.js";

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
  const [status, setStatus] = useState<"connecting" | "connected" | "closed" | "error">(
    "connecting",
  );
  const [statusNote, setStatusNote] = useState("");
  const [entries, setEntries] = useState<Array<LogcatEntryItem & { id: number }>>([]);
  const [reconnectKey, setReconnectKey] = useState(0);

  const seqRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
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

    return () => {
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
      .then(() =>
        onNotify?.(t("devices.logcat.copiedToast", { count: filtered.length }), {
          tone: "success",
        }),
      )
      .catch(() => onNotify?.(t("devices.logcat.copyFailedToast"), { tone: "info" }));
  };

  return (
    <section
      className={embedded ? "pl-logcat-panel pl-logcat-panel--embedded" : "pl-logcat-panel"}
      aria-label={t("devices.logcat.panelAria")}
    >
      <div className="pl-between" style={{ gap: 6 }}>
        <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
          {!embedded && (
            <>
              <Terminal size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
              <strong style={{ fontSize: 12.5 }}>{t("devices.logcat.title")}</strong>
            </>
          )}
          <Badge
            tone={status === "connected" ? "success" : status === "error" ? "danger" : "neutral"}
            dot
          >
            {status === "connected"
              ? statusNote || t("devices.logcat.statusConnected")
              : status === "connecting"
                ? t("devices.logcat.statusConnecting")
                : status === "error"
                  ? t("devices.logcat.statusError")
                  : t("devices.logcat.statusClosed")}
          </Badge>
        </div>
        <div className="pl-row" style={{ gap: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            title={paused ? t("devices.logcat.resumeTitle") : t("devices.logcat.pauseTitle")}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <Play size={11} /> : <Pause size={11} />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={t("devices.logcat.reconnectTitle")}
            onClick={() => {
              if (foregroundOnly) void refreshForegroundPkg();
              setReconnectKey((k) => k + 1);
            }}
          >
            <RefreshCw size={11} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={t("devices.logcat.copyTitle")}
            onClick={handleCopy}
          >
            <Copy size={11} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={t("devices.logcat.clearTitle")}
            onClick={() => void handleClearDevice()}
          >
            <Trash2 size={11} />
          </Button>
          {!embedded && onClose && (
            <Button size="sm" variant="ghost" onClick={onClose}>
              <X size={12} />
            </Button>
          )}
        </div>
      </div>

      <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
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

        <label className="pl-row" style={{ gap: 4, fontSize: 11.5, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={foregroundOnly}
            onChange={(e) => {
              setEntries([]);
              setForegroundOnly(e.target.checked);
            }}
          />
          <span>{t("devices.logcat.foregroundOnly")}</span>
        </label>

        <input
          className="pl-input mono"
          style={{ flex: "1 1 130px", height: 26, fontSize: 11.5 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder={t("devices.logcat.keywordPlaceholder")}
          aria-label={t("devices.logcat.keywordAria")}
        />
      </div>

      <div ref={listRef} className="pl-logcat-stream mono">
        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: 10, fontSize: 11.5 }}>
            {status === "connecting"
              ? t("devices.logcat.connectingMsg")
              : t("devices.logcat.emptyMsg")}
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
