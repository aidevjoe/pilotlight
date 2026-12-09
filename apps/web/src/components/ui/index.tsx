import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Info, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../lib/i18n/index.js";
import type { ToastItem } from "../../lib/store.js";
export { SortableChips, type SortableChipItem, type SortableChipsProps } from "./SortableChips.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "danger" | "ghost";
  size?: "md" | "sm";
}

export function Button({
  variant = "default",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  const cls = [
    "pl-btn",
    variant === "primary"
      ? "pl-btn-primary"
      : variant === "danger"
        ? "pl-btn-danger"
        : variant === "ghost"
          ? "pl-btn-ghost"
          : "",
    size === "sm" ? "pl-btn-sm" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={cls} {...props} />;
}

export function Badge({
  tone = "neutral",
  dot = false,
  pulse = false,
  children,
}: {
  tone?: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
  dot?: boolean;
  pulse?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="pl-badge" data-tone={tone}>
      {dot && <span className="pl-badge-dot" data-pulse={pulse || undefined} aria-hidden="true" />}
      {children}
    </span>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className="pl-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="pl-switch-thumb" aria-hidden="true" />
    </button>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (next: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  ariaLabel?: string;
}) {
  return (
    <fieldset className="pl-segmented" aria-label={ariaLabel} style={{ margin: 0 }}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            className="pl-segmented-btn"
            data-active={active || undefined}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </fieldset>
  );
}

export function FilterChip({
  active,
  selected,
  onClick,
  disabled = false,
  title,
  children,
}: {
  active?: boolean;
  selected?: boolean;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  children: ReactNode;
}) {
  const isActive = Boolean(active ?? selected);
  return (
    <button
      type="button"
      className="pl-filter-chip"
      aria-pressed={isActive}
      data-active={isActive || undefined}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function SettingRow({
  title,
  description,
  badge,
  control,
  stackOnMobile = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  control: ReactNode;
  stackOnMobile?: boolean;
}) {
  return (
    <div className="pl-setting-row" data-stack={stackOnMobile || undefined}>
      <div className="pl-setting-row-info">
        <div className="pl-row" style={{ gap: 6 }}>
          <span className="pl-setting-row-title">{title}</span>
          {badge}
        </div>
        {description && <div className="pl-setting-row-desc">{description}</div>}
      </div>
      <div className="pl-setting-row-control">{control}</div>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="pl-page-head">
      <div className="pl-page-head-text">
        <h1 className="pl-page-title">{title}</h1>
        {subtitle && <p className="pl-page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="pl-page-actions">{actions}</div>}
    </header>
  );
}

export function Card({
  title,
  action,
  children,
  className = "",
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`pl-card ${className}`.trim()}>
      {(title || action) && (
        <header className="pl-card-head">
          {title && <h2 className="pl-card-title">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
}: {
  value: T;
  onChange: (next: T) => void;
  items: ReadonlyArray<{ id: T; label: string }>;
}) {
  return (
    <div className="pl-tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          data-active={value === item.id}
          className="pl-tab"
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="pl-backdrop">
      <button
        type="button"
        aria-label={t("ui.closeModalBackdrop")}
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        open
        className="pl-modal"
        aria-label={title}
        style={{ position: "relative", margin: 0, color: "inherit" }}
      >
        <div className="pl-between">
          <h3 className="pl-card-title">{title}</h3>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("ui.closeModal")}>
            <X size={16} />
          </Button>
        </div>
        {children}
        {footer && (
          <div className="pl-row" style={{ justifyContent: "flex-end" }}>
            {footer}
          </div>
        )}
      </dialog>
    </div>
  );
}

export function Drawer({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="pl-drawer-backdrop">
      <button
        type="button"
        aria-label={t("ui.closeDrawerBackdrop")}
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        open
        className="pl-drawer"
        aria-label={title}
        style={{ position: "relative", margin: 0, color: "inherit" }}
      >
        <div className="pl-between">
          <h3 className="pl-card-title">{title}</h3>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("ui.closeDrawer")}>
            <X size={16} />
          </Button>
        </div>
        {children}
      </dialog>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  danger = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel ?? t("common.confirmAction")}
          </Button>
        </>
      }
    >
      <p className="secondary" style={{ margin: 0 }}>
        {message}
      </p>
    </Modal>
  );
}

export function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <div className="pl-empty">
      <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 4 }}>{title}</div>
      {detail && <div style={{ fontSize: 13, marginBottom: action ? 12 : 0 }}>{detail}</div>}
      {action}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  const keys = Array.from({ length: rows }, (_, idx) => `sk-${rows}-${idx}`);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {keys.map((k, idx) => (
        <div key={k} className="pl-skeleton" style={{ width: idx === rows - 1 ? "65%" : "100%" }} />
      ))}
    </div>
  );
}

export function ToastHost({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  const { t: tr } = useI18n();
  if (toasts.length === 0) return null;
  const renderIcon = (tone: ToastItem["tone"]) => {
    switch (tone) {
      case "success":
        return <CheckCircle2 size={16} className="pl-toast-icon" aria-hidden="true" />;
      case "danger":
        return <AlertCircle size={16} className="pl-toast-icon" aria-hidden="true" />;
      case "warn":
        return <AlertTriangle size={16} className="pl-toast-icon" aria-hidden="true" />;
      default:
        return <Info size={16} className="pl-toast-icon" aria-hidden="true" />;
    }
  };
  return (
    <div className="pl-toast-host" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pl-toast"
          data-tone={t.tone}
          data-multiline={t.detail ? "true" : undefined}
        >
          {renderIcon(t.tone)}
          <div className="pl-toast-body">
            <div className="pl-toast-title">{t.title}</div>
            {t.detail && <div className="pl-toast-detail">{t.detail}</div>}
          </div>
          <div className="pl-toast-actions">
            {t.action && (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  t.action?.onClick();
                  onDismiss(t.id);
                }}
              >
                {t.action.label}
              </Button>
            )}
            <button
              type="button"
              className="pl-toast-close"
              onClick={() => onDismiss(t.id)}
              aria-label={tr("ui.closeToast")}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function CollapsibleSection({
  title,
  subtitle,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="pl-collapsible">
      <button
        type="button"
        className="pl-collapsible-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight
          size={15}
          style={{
            transform: open ? "rotate(90deg)" : "rotate(0deg)",
            transition: "transform var(--transition-fast)",
            flexShrink: 0,
          }}
        />
        <span style={{ fontWeight: 600 }}>{title}</span>
        {subtitle && (
          <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
            {subtitle}
          </span>
        )}
      </button>
      {open && <div className="pl-collapsible-body">{children}</div>}
    </div>
  );
}

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: ReadonlyArray<{ id: string; label: string; hint?: string; onSelect: () => void }>;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || (i.hint ?? "").toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setQuery("");
    }
  }, [open]);

  const selectItem = (item: { onSelect: () => void }) => {
    item.onSelect();
    setQuery("");
    onClose();
  };

  return (
    <Modal open={open} title={t("ui.commandPaletteTitle")} onClose={onClose}>
      <input
        ref={inputRef}
        className="pl-input"
        placeholder={t("ui.commandPalettePlaceholder")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActiveIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIndex((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIndex((idx) =>
              filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0,
            );
          } else if (e.key === "Enter") {
            e.preventDefault();
            const target = filtered[activeIndex] ?? filtered[0];
            if (target) selectItem(target);
          }
        }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          maxHeight: 280,
          overflowY: "auto",
        }}
      >
        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: "10px 8px", fontSize: 13 }}>
            {t("ui.commandPaletteEmpty")}
          </div>
        ) : (
          filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className="pl-nav-item"
              data-active={idx === activeIndex}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => selectItem(item)}
            >
              <span style={{ flex: 1 }}>{item.label}</span>
              {item.hint && (
                <span className="muted" style={{ fontSize: 12 }}>
                  {item.hint}
                </span>
              )}
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}
