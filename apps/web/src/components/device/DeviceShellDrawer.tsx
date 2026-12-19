import { Check, Copy, Eraser, Play, Terminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { StaticMessageKey } from "../../lib/i18n/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import { Badge, Button, Drawer, Input } from "../ui/index.js";

interface ShellEntry {
  id: number;
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
  error?: string;
}

const QUICK_COMMANDS: ReadonlyArray<{ labelKey: StaticMessageKey; command: string }> = [
  { labelKey: "devices.shell.presetBattery", command: "dumpsys battery" },
  {
    labelKey: "devices.shell.presetForeground",
    command: "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'",
  },
  {
    labelKey: "devices.shell.presetPackages",
    command: "pm list packages -3 2>/dev/null | head -n 50",
  },
  { labelKey: "devices.shell.presetScreen", command: "wm size && wm density" },
  { labelKey: "devices.shell.presetIp", command: "ip -f inet addr show wlan0 | grep inet" },
  { labelKey: "devices.shell.presetMem", command: "dumpsys meminfo 2>/dev/null | head -n 25" },
];

export interface DeviceShellDrawerProps {
  open: boolean;
  deviceId: string;
  deviceName: string;
  onClose: () => void;
}

export function DeviceShellDrawer({ open, deviceId, deviceName, onClose }: DeviceShellDrawerProps) {
  const { t } = useI18n();
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ShellEntry[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const seqRef = useRef(0);
  const deviceEpochRef = useRef(0);
  const focusTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const outputRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void deviceId;
    deviceEpochRef.current += 1;
    setRunning(false);
    setEntries([]);
    setHistoryIdx(-1);
    setCopiedId(null);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, [deviceId]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const el = outputRef.current;
    if (!el || entries.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [entries]);

  const executeCommand = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || running) return;
      const runEpoch = deviceEpochRef.current;
      setRunning(true);
      setHistoryIdx(-1);
      setCmdHistory((prev) => {
        const next = prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed];
        return next;
      });
      const id = ++seqRef.current;
      try {
        const res = await api.runDeviceShell(deviceId, trimmed);
        if (deviceEpochRef.current !== runEpoch) return;
        setEntries((prev) => [
          ...prev.slice(-49),
          {
            id,
            command: trimmed,
            exitCode: res.exitCode,
            stdout: res.stdout,
            stderr: res.stderr,
            truncated: res.truncated,
            durationMs: res.durationMs,
          },
        ]);
      } catch (err) {
        if (deviceEpochRef.current !== runEpoch) return;
        setEntries((prev) => [
          ...prev.slice(-49),
          {
            id,
            command: trimmed,
            exitCode: null,
            stdout: "",
            stderr: "",
            truncated: false,
            durationMs: 0,
            error: err instanceof Error ? err.message : String(err),
          },
        ]);
      } finally {
        if (deviceEpochRef.current === runEpoch) {
          setRunning(false);
          if (focusTimerRef.current !== null) {
            window.clearTimeout(focusTimerRef.current);
          }
          focusTimerRef.current = window.setTimeout(() => {
            focusTimerRef.current = null;
            inputRef.current?.focus();
          }, 20);
        }
      }
    },
    [deviceId, running],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const toRun = command.trim();
    if (!toRun || running) return;
    setCommand("");
    void executeCommand(toRun);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (cmdHistory.length === 0) return;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const nextIdx = historyIdx < 0 ? cmdHistory.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCommand(cmdHistory[nextIdx] ?? "");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx < 0) return;
      if (historyIdx >= cmdHistory.length - 1) {
        setHistoryIdx(-1);
        setCommand("");
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setCommand(cmdHistory[nextIdx] ?? "");
      }
    }
  };

  const handleCopy = (entry: ShellEntry) => {
    const text = [entry.stdout, entry.stderr, entry.error].filter(Boolean).join("\n").trim();
    if (!text) return;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedId(entry.id);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedId((prev) => (prev === entry.id ? null : prev));
        }, 1400);
      })
      .catch(() => {});
  };

  return (
    <Drawer
      open={open}
      wide
      title={t("devices.shell.title")}
      subtitle={deviceName}
      onClose={onClose}
      headerActions={
        entries.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setEntries([])}
            title={t("devices.shell.clear")}
          >
            <Eraser size={13} />
            <span>{t("devices.shell.clear")}</span>
          </Button>
        ) : undefined
      }
      footer={
        <form className="pl-shell-input-row" onSubmit={handleSubmit}>
          <span className="pl-shell-prompt mono" aria-hidden="true">
            $
          </span>
          <Input
            ref={inputRef}
            type="text"
            mono
            className="pl-shell-input"
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              setHistoryIdx(-1);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t("devices.shell.placeholder")}
            aria-label={t("devices.shell.inputAria")}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={running}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={running || !command.trim()}
            aria-label={t("devices.shell.run")}
          >
            <Play size={12} />
            <span>{running ? t("devices.shell.running") : t("devices.shell.run")}</span>
          </Button>
        </form>
      }
    >
      <div className="pl-shell-presets" role="toolbar" aria-label={t("devices.shell.presetsAria")}>
        {QUICK_COMMANDS.map((preset) => (
          <button
            key={preset.command}
            type="button"
            className="pl-shell-preset-chip"
            disabled={running}
            title={preset.command}
            onClick={() => void executeCommand(preset.command)}
          >
            {t(preset.labelKey)}
          </button>
        ))}
      </div>

      <div
        ref={outputRef}
        className="pl-shell-output"
        role="log"
        aria-label={t("devices.shell.outputAria")}
      >
        {entries.length === 0 ? (
          <div className="pl-shell-empty">
            <Terminal size={20} aria-hidden="true" />
            <span>{t("devices.shell.empty")}</span>
          </div>
        ) : (
          entries.map((entry) => {
            const hasText = Boolean(entry.stdout || entry.stderr || entry.error);
            return (
              <div key={entry.id} className="pl-shell-entry">
                <div className="pl-shell-entry-head">
                  <code className="pl-shell-entry-cmd mono">$ {entry.command}</code>
                  <div className="pl-shell-entry-meta">
                    {entry.exitCode !== null ? (
                      <Badge tone={entry.exitCode === 0 ? "success" : "danger"}>
                        {t("devices.shell.exitCode", { code: entry.exitCode })}
                      </Badge>
                    ) : (
                      <Badge tone="danger">{t("devices.shell.errorBadge")}</Badge>
                    )}
                    {entry.durationMs > 0 && (
                      <span className="muted mono tabular">{entry.durationMs}ms</span>
                    )}
                    {entry.truncated && <Badge tone="warn">{t("devices.shell.truncated")}</Badge>}
                    {hasText && (
                      <button
                        type="button"
                        className="pl-diag-copy-btn"
                        title={t("common.copy")}
                        aria-label={t("common.copy")}
                        onClick={() => handleCopy(entry)}
                      >
                        {copiedId === entry.id ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    )}
                  </div>
                </div>
                {entry.error && (
                  <pre className="pl-shell-pre pl-shell-pre--err mono">{entry.error}</pre>
                )}
                {entry.stdout && <pre className="pl-shell-pre mono">{entry.stdout}</pre>}
                {entry.stderr && (
                  <pre className="pl-shell-pre pl-shell-pre--err mono">{entry.stderr}</pre>
                )}
                {!hasText && (
                  <div className="pl-shell-no-output">{t("devices.shell.noOutput")}</div>
                )}
              </div>
            );
          })
        )}
      </div>
    </Drawer>
  );
}
