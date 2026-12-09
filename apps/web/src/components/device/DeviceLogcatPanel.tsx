import { Copy, Pause, Play, RefreshCw, Terminal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { LogcatEntryItem } from "../../lib/api/types.js";
import { Badge, Button } from "../ui/index.js";

const LEVELS = ["V", "D", "I", "W", "E"] as const;
const MAX_LINES = 1200;

export interface DeviceLogcatPanelProps {
  deviceId: string;
  onClose: () => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

export function DeviceLogcatPanel({ deviceId, onClose, onNotify }: DeviceLogcatPanelProps) {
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
                : `${data.packageName} (未查到 PID，显示全部)`
              : "全部进程",
          );
        } else if (data.state === "closed") {
          setStatus("closed");
        } else if (data.state === "error") {
          setStatus("error");
          setStatusNote(data.message || "流连接异常");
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
  }, [deviceId, level, foregroundOnly, foregroundPkg, foregroundReady, reconnectKey]);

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
      onNotify?.("已清空设备 Logcat 缓冲区", { tone: "info" });
    } catch (err) {
      onNotify?.("清空设备日志失败", {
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
      .then(() => onNotify?.(`已复制 ${filtered.length} 行 Logcat`, { tone: "success" }))
      .catch(() => onNotify?.("复制失败，请手动复制", { tone: "info" }));
  };

  return (
    <div className="pl-logcat-panel" aria-label="Android 实时 Logcat 过滤面板">
      <div className="pl-between" style={{ gap: 6 }}>
        <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
          <Terminal size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
          <strong style={{ fontSize: 12.5 }}>实时 Logcat</strong>
          <Badge
            tone={status === "connected" ? "success" : status === "error" ? "danger" : "neutral"}
            dot
          >
            {status === "connected"
              ? statusNote || "已连接"
              : status === "connecting"
                ? "连接中"
                : status === "error"
                  ? "断开"
                  : "已结束"}
          </Badge>
        </div>
        <div className="pl-row" style={{ gap: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            title={paused ? "恢复滚动接收" : "暂停接收"}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <Play size={11} /> : <Pause size={11} />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="重连 Logcat"
            onClick={() => {
              if (foregroundOnly) void refreshForegroundPkg();
              setReconnectKey((k) => k + 1);
            }}
          >
            <RefreshCw size={11} />
          </Button>
          <Button size="sm" variant="ghost" title="复制当前过滤日志" onClick={handleCopy}>
            <Copy size={11} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="清空屏幕并执行 adb logcat -c"
            onClick={() => void handleClearDevice()}
          >
            <Trash2 size={11} />
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            <X size={12} />
          </Button>
        </div>
      </div>

      <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
        <div className="pl-logcat-levels" aria-label="日志级别">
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
          <span>仅前台 App</span>
        </label>

        <input
          className="pl-input mono"
          style={{ flex: "1 1 130px", height: 26, fontSize: 11.5 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="过滤 Tag / 关键词 / PID…"
          aria-label="Logcat 过滤关键词"
        />
      </div>

      <div ref={listRef} className="pl-logcat-stream mono">
        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: 10, fontSize: 11.5 }}>
            {status === "connecting" ? "正在连接 adb logcat…" : "暂无匹配的日志输出"}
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
    </div>
  );
}
