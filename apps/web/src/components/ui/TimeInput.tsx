import { Clock } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../lib/i18n/index.js";

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
const QUICK_MINUTES = ["00", "15", "30", "45"] as const;

export interface TimeInputProps {
  value: string;
  onChange: (next: string) => void;
  variant?: "inline" | "field";
  allowEmpty?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
}

function parseTime(value: string): { hh: string; mm: string } | null {
  const m = HHMM_RE.exec(value.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { hh: m[1], mm: m[2] };
}

export function TimeInput({
  value,
  onChange,
  variant = "inline",
  allowEmpty = false,
  ariaLabel,
  disabled = false,
}: TimeInputProps) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const parsed = parseTime(value);
  const [hourText, setHourText] = useState(parsed?.hh ?? (allowEmpty ? "" : "09"));
  const [minuteText, setMinuteText] = useState(parsed?.mm ?? (allowEmpty ? "" : "00"));
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hourRef = useRef<HTMLInputElement | null>(null);
  const minuteRef = useRef<HTMLInputElement | null>(null);
  const hourColRef = useRef<HTMLDivElement | null>(null);
  const minuteColRef = useRef<HTMLDivElement | null>(null);
  const focusedPartRef = useRef<"hour" | "minute" | null>(null);

  // Sync external value updates without clobbering an in-progress 1-digit edit
  useEffect(() => {
    const next = parseTime(value);
    if (next) {
      if (focusedPartRef.current !== "hour") setHourText(next.hh);
      if (focusedPartRef.current !== "minute") setMinuteText(next.mm);
    } else if (allowEmpty && value.trim() === "") {
      if (focusedPartRef.current !== "hour") setHourText("");
      if (focusedPartRef.current !== "minute") setMinuteText("");
    }
  }, [value, allowEmpty]);

  const commit = useCallback(
    (hh: string, mm: string) => {
      setHourText(hh);
      setMinuteText(mm);
      onChange(`${hh}:${mm}`);
    },
    [onChange],
  );

  const focusMinute = () => {
    window.requestAnimationFrame(() => {
      minuteRef.current?.focus();
      minuteRef.current?.select();
    });
  };

  const focusHour = () => {
    window.requestAnimationFrame(() => {
      hourRef.current?.focus();
      hourRef.current?.select();
    });
  };

  const handleHourChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    if (digits.length === 0) {
      setHourText("");
      if (allowEmpty && minuteText === "") onChange("");
      return;
    }
    const mm = parsed?.mm ?? (minuteText.length === 2 ? minuteText : "00");
    if (digits.length === 1) {
      const d = Number(digits);
      if (d >= 3) {
        commit(`0${d}`, mm);
        focusMinute();
      } else {
        setHourText(digits);
      }
      return;
    }
    const clamped = Math.min(23, Number(digits));
    const hh = String(clamped).padStart(2, "0");
    commit(hh, mm);
    focusMinute();
  };

  const handleHourBlur = () => {
    focusedPartRef.current = null;
    if (hourText === "") {
      if (allowEmpty && minuteText === "") {
        onChange("");
      } else {
        setHourText(parsed?.hh ?? (allowEmpty ? "" : "09"));
      }
      return;
    }
    const clamped = Math.min(23, Number(hourText) || 0);
    const hh = String(clamped).padStart(2, "0");
    const mm =
      parsed?.mm ??
      (minuteText ? String(Math.min(59, Number(minuteText) || 0)).padStart(2, "0") : "00");
    commit(hh, mm);
  };

  const handleMinuteChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    if (digits.length === 0) {
      setMinuteText("");
      if (allowEmpty && hourText === "") onChange("");
      return;
    }
    const hh =
      parsed?.hh ??
      (hourText ? String(Math.min(23, Number(hourText) || 0)).padStart(2, "0") : "00");
    if (digits.length === 1) {
      const d = Number(digits);
      if (d >= 6) {
        commit(hh, `0${d}`);
      } else {
        setMinuteText(digits);
      }
      return;
    }
    const clamped = Math.min(59, Number(digits));
    const mm = String(clamped).padStart(2, "0");
    commit(hh, mm);
  };

  const handleMinuteBlur = () => {
    focusedPartRef.current = null;
    if (minuteText === "") {
      if (allowEmpty && hourText === "") {
        onChange("");
      } else {
        setMinuteText(parsed?.mm ?? (allowEmpty ? "" : "00"));
      }
      return;
    }
    const clamped = Math.min(59, Number(minuteText) || 0);
    const mm = String(clamped).padStart(2, "0");
    const hh =
      parsed?.hh ??
      (hourText ? String(Math.min(23, Number(hourText) || 0)).padStart(2, "0") : "00");
    commit(hh, mm);
  };

  const handleHourKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === ":" || e.key === "ArrowRight") {
      const el = e.currentTarget;
      const atEnd =
        el.selectionStart === el.value.length ||
        (el.selectionStart === 0 && el.selectionEnd === el.value.length);
      if (e.key === ":" || atEnd) {
        e.preventDefault();
        focusMinute();
      }
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const curH = Number(hourText || parsed?.hh || "0");
      const nextH = e.key === "ArrowUp" ? (curH + 1) % 24 : (curH + 23) % 24;
      const mm = parsed?.mm ?? "00";
      commit(String(nextH).padStart(2, "0"), mm);
      window.requestAnimationFrame(() => hourRef.current?.select());
      return;
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const handleMinuteKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowLeft") {
      if (e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
        e.preventDefault();
        focusHour();
      }
      return;
    }
    if (e.key === "Backspace" && minuteText === "") {
      e.preventDefault();
      focusHour();
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = e.shiftKey ? 5 : 1;
      const curM = Number(minuteText || parsed?.mm || "0");
      const nextM = e.key === "ArrowUp" ? (curM + step) % 60 : (curM - step + 60) % 60;
      const hh = parsed?.hh ?? "09";
      commit(hh, String(nextM).padStart(2, "0"));
      window.requestAnimationFrame(() => minuteRef.current?.select());
      return;
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const updatePopoverPosition = useCallback(() => {
    const anchor = rootRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const popWidth = 188;
    const popHeight = 258;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= popHeight + margin || spaceBelow >= rect.top
        ? Math.min(rect.bottom + 6, window.innerHeight - popHeight - margin)
        : Math.max(margin, rect.top - popHeight - 6);
    const left = Math.min(Math.max(margin, rect.left), window.innerWidth - popWidth - margin);
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePopoverPosition();
  }, [open, updatePopoverPosition]);

  // Auto-scroll active hour & minute into view when popover opens
  useEffect(() => {
    if (!open || !pos) return;
    const scrollActive = (col: HTMLDivElement | null) => {
      if (!col) return;
      const activeEl = col.querySelector<HTMLElement>('[data-active="true"]');
      if (!activeEl) return;
      col.scrollTop = Math.max(
        0,
        activeEl.offsetTop - col.clientHeight / 2 + activeEl.clientHeight / 2,
      );
    };
    scrollActive(hourColRef.current);
    scrollActive(minuteColRef.current);
  }, [open, pos]);

  // Close on outside click, Escape, or viewport resize
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => updatePopoverPosition();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, updatePopoverPosition]);

  const activeH = parsed?.hh ?? (hourText.length === 2 ? hourText : "09");
  const activeM = parsed?.mm ?? (minuteText.length === 2 ? minuteText : "00");

  return (
    <div
      ref={rootRef}
      className={variant === "field" ? "pl-time-input pl-time-input--field" : "pl-time-input"}
      data-open={open || undefined}
      data-disabled={disabled || undefined}
    >
      <div className="pl-time-segments mono tabular">
        <input
          ref={hourRef}
          type="text"
          inputMode="numeric"
          maxLength={2}
          disabled={disabled}
          className="pl-time-seg"
          aria-label={ariaLabel ? `${ariaLabel} (${isZh ? "时" : "Hour"})` : isZh ? "时" : "Hour"}
          placeholder="--"
          value={hourText}
          onFocus={(e) => {
            focusedPartRef.current = "hour";
            e.currentTarget.select();
          }}
          onBlur={handleHourBlur}
          onChange={(e) => handleHourChange(e.target.value)}
          onKeyDown={handleHourKeyDown}
        />
        <span className="pl-time-colon" aria-hidden="true">
          :
        </span>
        <input
          ref={minuteRef}
          type="text"
          inputMode="numeric"
          maxLength={2}
          disabled={disabled}
          className="pl-time-seg"
          aria-label={
            ariaLabel ? `${ariaLabel} (${isZh ? "分" : "Minute"})` : isZh ? "分" : "Minute"
          }
          placeholder="--"
          value={minuteText}
          onFocus={(e) => {
            focusedPartRef.current = "minute";
            e.currentTarget.select();
          }}
          onBlur={handleMinuteBlur}
          onChange={(e) => handleMinuteChange(e.target.value)}
          onKeyDown={handleMinuteKeyDown}
        />
      </div>

      <button
        type="button"
        className="pl-time-clock-btn"
        disabled={disabled}
        aria-label={ariaLabel ?? (isZh ? "选择时间" : "Pick time")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <Clock size={13} />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popoverRef}
            className="pl-time-popover"
            style={{ top: pos.top, left: pos.left }}
          >
            <div className="pl-time-popover-heads">
              <span>{isZh ? "时" : "Hr"}</span>
              <span>{isZh ? "分" : "Min"}</span>
            </div>
            <div className="pl-time-popover-cols">
              <div ref={hourColRef} className="pl-time-popover-col">
                {HOURS.map((h) => {
                  const active = h === activeH && Boolean(parsed || hourText);
                  return (
                    <button
                      key={h}
                      type="button"
                      className="pl-time-opt mono tabular"
                      data-active={active || undefined}
                      onClick={() => commit(h, activeM)}
                    >
                      {h}
                    </button>
                  );
                })}
              </div>
              <div ref={minuteColRef} className="pl-time-popover-col">
                {MINUTES.map((m) => {
                  const active = m === activeM && Boolean(parsed || minuteText);
                  return (
                    <button
                      key={m}
                      type="button"
                      className="pl-time-opt mono tabular"
                      data-active={active || undefined}
                      onClick={() => {
                        commit(activeH, m);
                        setOpen(false);
                      }}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="pl-time-popover-foot">
              {QUICK_MINUTES.map((qm) => (
                <button
                  key={qm}
                  type="button"
                  className="pl-time-quick-btn mono tabular"
                  data-active={activeM === qm || undefined}
                  onClick={() => {
                    commit(activeH, qm);
                    setOpen(false);
                  }}
                >
                  :{qm}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
