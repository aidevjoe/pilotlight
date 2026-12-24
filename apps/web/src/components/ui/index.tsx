import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CornerDownLeft,
  Info,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  forwardRef,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../lib/i18n/index.js";
import type { ToastItem } from "../../lib/store.js";
import { CopyButton } from "./CopyButton.js";

/** 将模态/抽屉挂载到 document.body，避免被移动端内滚容器 (.pl-main-scroll) 的层叠上下文裁切或压在顶栏/底栏下方 */
function portalToBody(node: ReactNode): ReactNode {
  if (typeof document === "undefined") return node;
  return createPortal(node, document.body);
}

export { CopyButton, type CopyButtonProps } from "./CopyButton.js";
export { Input, type InputProps } from "./Input.js";
export { NumberInput, type NumberInputProps } from "./NumberInput.js";
export { SearchInput, type SearchInputProps } from "./SearchInput.js";
export { SecretInput, type SecretInputProps } from "./SecretInput.js";
export { Select, type SelectProps } from "./Select.js";
export { type SortableChipItem, SortableChips, type SortableChipsProps } from "./SortableChips.js";
export { Textarea, type TextareaProps } from "./Textarea.js";
export { TimeInput, type TimeInputProps } from "./TimeInput.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "danger" | "ghost" | "accent-soft";
  size?: "md" | "sm";
  iconOnly?: boolean;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "default",
    size = "md",
    iconOnly = false,
    loading = false,
    disabled,
    className = "",
    type = "button",
    children,
    ...props
  },
  ref,
) {
  const cls = [
    "pl-btn",
    variant === "primary"
      ? "pl-btn-primary"
      : variant === "danger"
        ? "pl-btn-danger"
        : variant === "ghost"
          ? "pl-btn-ghost"
          : variant === "accent-soft"
            ? "pl-btn-accent-soft"
            : "",
    size === "sm" ? "pl-btn-sm" : "",
    iconOnly ? "pl-btn-icon" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Loader2 size={14} className="pl-spin" aria-hidden="true" />}
      {children}
    </button>
  );
});

export function Badge({
  tone = "neutral",
  dot = false,
  pulse = false,
  icon = false,
  className = "",
  title,
  children,
}: {
  tone?: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
  dot?: boolean;
  pulse?: boolean;
  icon?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const renderToneIcon = () => {
    if (!icon) return null;
    switch (tone) {
      case "success":
        return <CheckCircle2 size={12} aria-hidden="true" />;
      case "warn":
        return <AlertTriangle size={12} aria-hidden="true" />;
      case "danger":
        return <AlertCircle size={12} aria-hidden="true" />;
      case "info":
        return <Info size={12} aria-hidden="true" />;
      default:
        return null;
    }
  };
  return (
    <span className={`pl-badge ${className}`.trim()} data-tone={tone} title={title}>
      {dot && !icon && (
        <span className="pl-badge-dot" data-pulse={pulse || undefined} aria-hidden="true" />
      )}
      {renderToneIcon()}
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

/** 分隔启用开关与同行操作按钮的细竖线，避免误触开关 */
export function ActionDivider({ className = "" }: { className?: string }) {
  return <span className={`pl-action-divider ${className}`.trim()} aria-hidden="true" />;
}

/** 统一实体卡片/行操作栏：桌面端「开关 | 按钮组」，移动端或 footer 模式自动切为「顶实线 + 左开关 + 右紧凑按钮组」 */
export function EntityActionBar({
  toggle,
  children,
  footer = false,
  bottomOnMobile = false,
  className = "",
}: {
  toggle?: ReactNode;
  children: ReactNode;
  footer?: boolean;
  bottomOnMobile?: boolean;
  className?: string;
}) {
  const cls = [
    "pl-entity-actions",
    footer ? "pl-entity-actions--footer" : "",
    bottomOnMobile ? "pl-entity-actions--bottom" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls}>
      {toggle && <div className="pl-entity-actions-toggle">{toggle}</div>}
      {toggle && !footer && <ActionDivider />}
      <div className="pl-entity-actions-btns">{children}</div>
    </div>
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  indeterminate?: boolean;
}

export function Checkbox({ className = "", indeterminate, ...props }: CheckboxProps) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = Boolean(indeterminate);
    }
  }, [indeterminate]);
  return (
    <input ref={ref} type="checkbox" className={`pl-checkbox ${className}`.trim()} {...props} />
  );
}

export function SegmentedControl<T extends string | number>({
  value,
  onChange,
  options,
  ariaLabel,
  compact = false,
  className = "",
}: {
  value: T;
  onChange: (next: T) => void;
  options: ReadonlyArray<{ value: T; label: ReactNode }>;
  ariaLabel?: string;
  compact?: boolean;
  className?: string;
}) {
  const cls = ["pl-segmented", compact ? "pl-segmented--compact" : "", "pl-m-0", className]
    .filter(Boolean)
    .join(" ");
  return (
    <fieldset className={cls} aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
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

export interface FilterChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  active?: boolean;
  selected?: boolean;
  size?: "md" | "sm";
  tone?: "default" | "warn" | "danger";
  mono?: boolean;
}

export function FilterChip({
  active,
  selected,
  size = "md",
  tone = "default",
  mono = false,
  className = "",
  children,
  ...props
}: FilterChipProps) {
  const isActive = Boolean(active ?? selected);
  const cls = [
    "pl-filter-chip",
    size === "sm" ? "pl-filter-chip--sm" : "",
    mono ? "mono" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type="button"
      className={cls}
      aria-pressed={isActive}
      data-active={isActive || undefined}
      data-tone={tone !== "default" ? tone : undefined}
      {...props}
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
        <div className="pl-row pl-gap-1-5">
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

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  title?: string;
  tabId?: string;
  controls?: string;
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  variant = "segmented",
  compact = false,
  className = "",
}: {
  value: T;
  onChange: (next: T) => void;
  items: ReadonlyArray<TabItem<T>>;
  ariaLabel?: string;
  variant?: "segmented" | "underline" | "pills";
  compact?: boolean;
  className?: string;
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (items.length <= 1) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % items.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const target = items[nextIdx];
      if (target) {
        onChange(target.id);
        tabRefs.current[nextIdx]?.focus();
      }
    }
  };
  const cls = [
    "pl-tabs",
    variant === "underline" ? "pl-tabs--underline" : variant === "pills" ? "pl-tabs--pills" : "",
    compact ? "pl-tabs--compact" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls} role="tablist" aria-label={ariaLabel}>
      {items.map((item, idx) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            id={item.tabId}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            aria-controls={item.controls}
            data-active={active}
            title={item.title}
            className="pl-tab"
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

interface DialogLayerEntry {
  token: symbol;
  ref: { current: HTMLElement | null };
}

const dialogLayerStack: DialogLayerEntry[] = [];
let bodyLockCount = 0;

/**
 * 统一管理弹窗/抽屉的层级栈：
 * - 通过根元素 class 引用计数锁定背景滚动（避免 iOS PWA 下 body overflow:hidden 裁切底部安全区）
 * - 仅栈顶弹层响应 Escape，避免嵌套 ConfirmDialog 一次把外层一起关掉
 * - Tab / Shift+Tab 焦点循环限制在当前 dialog 内
 * - 关闭后恢复打开前的触发焦点；若触发元素已卸载且仍有上层弹窗，则回退聚焦上层弹窗
 */
export function useDialogLayer(
  open: boolean,
  dialogRef: { current: HTMLElement | null },
  onClose: () => void,
  options?: { closeOnEscape?: boolean },
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeOnEscapeRef = useRef(options?.closeOnEscape ?? true);
  closeOnEscapeRef.current = options?.closeOnEscape ?? true;

  useEffect(() => {
    if (!open) return;
    const token = Symbol("dialog-layer");
    dialogLayerStack.push({ token, ref: dialogRef });

    if (bodyLockCount === 0) {
      document.documentElement.classList.add("pl-dialog-open");
    }
    bodyLockCount += 1;

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      const container = dialogRef.current;
      if (!container) return;
      if (document.activeElement && container.contains(document.activeElement)) {
        return;
      }
      container.focus({ preventScroll: true });
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      if (dialogLayerStack[dialogLayerStack.length - 1]?.token !== token) {
        return;
      }
      if (e.key === "Escape") {
        if (!closeOnEscapeRef.current || e.defaultPrevented) {
          return;
        }
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab") {
        const container = dialogRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          e.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !container.contains(active)) {
            e.preventDefault();
            last?.focus();
          }
        } else if (!active || active === last || !container.contains(active)) {
          e.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      const idx = dialogLayerStack.findIndex((entry) => entry.token === token);
      if (idx >= 0) {
        dialogLayerStack.splice(idx, 1);
      }
      bodyLockCount = Math.max(0, bodyLockCount - 1);
      if (bodyLockCount === 0) {
        document.documentElement.classList.remove("pl-dialog-open");
      }
      if (previousFocus?.isConnected) {
        previousFocus.focus({ preventScroll: true });
      } else {
        const parentTop = dialogLayerStack[dialogLayerStack.length - 1]?.ref.current;
        if (parentTop?.isConnected) {
          parentTop.focus({ preventScroll: true });
        }
      }
    };
  }, [open, dialogRef]);
}

const SHEET_DISMISS_INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="switch"], [contenteditable="true"]';
const SHEET_DISMISS_HEADER_SELECTOR =
  ".pl-modal-header, .pl-drawer-header, .pl-popover-sheet-head, .pl-screen-tools-header, .pl-monitor-header, .pl-editor-header, .pl-bottom-more-header";

/**
 * 移动端 Bottom Sheet 下拉关闭手势：
 * 仅响应顶部抓手区与标题栏（忽略内部按钮/输入框），避免与正文滚动或画布拖拽冲突。
 */
export function useSheetSwipeDismiss(
  sheetRef: React.RefObject<HTMLElement | null>,
  onClose: () => void,
  enabled: boolean,
  maxWidth = 767,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!enabled) return;
    const el = sheetRef.current;
    if (!el || typeof window === "undefined") return;

    let tracking = false;
    let dragging = false;
    let startY = 0;
    let startX = 0;
    let startTime = 0;
    let lastDy = 0;
    let timerId: number | null = null;

    const resetTimers = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const clearInlineStyles = () => {
      el.style.transform = "";
      el.style.transition = "";
      el.style.opacity = "";
    };

    const isMobileSheet = () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(`(max-width: ${maxWidth}px)`).matches;

    const onTouchStart = (e: TouchEvent) => {
      if (!isMobileSheet() || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(SHEET_DISMISS_INTERACTIVE_SELECTOR)) return;

      const touch = e.touches[0];
      if (!touch) return;
      const rect = el.getBoundingClientRect();
      const inTopHandleZone = touch.clientY - rect.top <= 56;
      const inHeader = Boolean(target?.closest(SHEET_DISMISS_HEADER_SELECTOR));
      if (!inTopHandleZone && !inHeader) return;

      resetTimers();
      tracking = true;
      dragging = false;
      startY = touch.clientY;
      startX = touch.clientX;
      startTime = Date.now();
      lastDy = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (!touch) return;
      const dy = touch.clientY - startY;
      const dx = touch.clientX - startX;

      if (!dragging) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          tracking = false;
          return;
        }
        if (dy < -10) {
          tracking = false;
          return;
        }
        if (dy >= 6 && dy > Math.abs(dx)) {
          dragging = true;
          el.style.transition = "none";
        } else {
          return;
        }
      }

      e.preventDefault();
      lastDy = Math.max(0, dy);
      el.style.transform = `translateY(${lastDy}px)`;
    };

    const finishGesture = (cancelled: boolean) => {
      if (!tracking) return;
      const wasDragging = dragging;
      tracking = false;
      dragging = false;
      if (!wasDragging) return;

      const elapsed = Math.max(1, Date.now() - startTime);
      const velocity = lastDy / elapsed;
      const shouldClose = !cancelled && (lastDy >= 72 || (lastDy >= 36 && velocity >= 0.45));

      if (shouldClose) {
        el.style.transition = "transform 160ms cubic-bezier(0.32, 0.72, 0, 1), opacity 160ms ease";
        el.style.transform = "translateY(100%)";
        el.style.opacity = "0";
        timerId = window.setTimeout(() => {
          timerId = null;
          clearInlineStyles();
          onCloseRef.current();
        }, 150);
      } else {
        el.style.transition = "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)";
        el.style.transform = "";
        timerId = window.setTimeout(() => {
          timerId = null;
          el.style.transition = "";
        }, 210);
      }
    };

    const onTouchEnd = () => finishGesture(false);
    const onTouchCancel = () => finishGesture(true);

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      resetTimers();
      clearInlineStyles();
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [enabled, maxWidth, sheetRef]);
}

export interface ModalProps {
  open: boolean;
  title?: string;
  subtitle?: ReactNode;
  ariaLabel?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "md" | "lg";
  bare?: boolean;
  noBackdrop?: boolean;
  backdropClassName?: string;
  className?: string;
  backdropAriaLabel?: string;
  closeOnEscape?: boolean;
  swipeDismiss?: boolean;
}

export function Modal({
  open,
  title,
  subtitle,
  ariaLabel,
  onClose,
  children,
  footer,
  size = "md",
  bare = false,
  noBackdrop = false,
  backdropClassName = "",
  className = "",
  backdropAriaLabel,
  closeOnEscape = true,
  swipeDismiss = true,
}: ModalProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLayer(open, dialogRef, onClose, { closeOnEscape });
  useSheetSwipeDismiss(dialogRef, onClose, open && swipeDismiss);

  if (!open) return null;

  const dialogCls = bare
    ? className
    : ["pl-modal", "pl-modal--shell", size === "lg" ? "pl-modal-lg" : "", className]
        .filter(Boolean)
        .join(" ");

  const dialogEl = (
    <dialog
      ref={dialogRef}
      open
      tabIndex={-1}
      aria-modal="true"
      className={dialogCls}
      aria-label={ariaLabel ?? title}
      style={
        noBackdrop
          ? undefined
          : { position: "relative", margin: 0, color: "inherit", outline: "none" }
      }
    >
      {bare ? (
        children
      ) : (
        <>
          <header className="pl-modal-header">
            <div className="pl-modal-header-text">
              <h3 className="pl-modal-title">{title}</h3>
              {subtitle && <div className="pl-modal-subtitle">{subtitle}</div>}
            </div>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={onClose}
              aria-label={t("ui.closeModal")}
            >
              <X size={16} />
            </Button>
          </header>
          <div className="pl-modal-body">{children}</div>
          {footer && <footer className="pl-modal-footer">{footer}</footer>}
        </>
      )}
    </dialog>
  );

  if (noBackdrop) return portalToBody(dialogEl);

  return portalToBody(
    <div className={["pl-backdrop", backdropClassName].filter(Boolean).join(" ")}>
      <button
        type="button"
        aria-label={backdropAriaLabel ?? t("ui.closeModalBackdrop")}
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      {dialogEl}
    </div>,
  );
}

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  containerRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  placement?: "bottom" | "top";
  align?: "end" | "start";
  role?: "menu" | "dialog";
  ariaLabel?: string;
  /** 传入后在移动端 (<768px) 自动以底部 Sheet 抽屉呈现，桌面端仍保持浮层菜单 */
  mobileSheetTitle?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function Popover({
  open,
  onClose,
  containerRef,
  returnFocusRef,
  placement = "bottom",
  align = "end",
  role = "menu",
  ariaLabel,
  mobileSheetTitle,
  className = "",
  style,
  children,
}: PopoverProps) {
  const { t } = useI18n();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [isMobileSheetViewport, setIsMobileSheetViewport] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 767px)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobileSheetViewport(e.matches);
    setIsMobileSheetViewport(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const sheetLayerActive = open && Boolean(mobileSheetTitle) && isMobileSheetViewport;

  useDialogLayer(sheetLayerActive, popoverRef, onClose);
  useSheetSwipeDismiss(popoverRef, onClose, open && Boolean(mobileSheetTitle));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (containerRef?.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sheetLayerActive) {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        returnFocusRef?.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, containerRef, returnFocusRef, sheetLayerActive]);

  if (!open) return null;
  const cls = [
    "pl-popover",
    placement === "top" ? "pl-popover--top" : "",
    align === "start" ? "pl-popover--start" : "",
    mobileSheetTitle ? "pl-popover--sheet" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const sheetHead = mobileSheetTitle ? (
    <div className="pl-popover-sheet-head">
      <span className="pl-popover-sheet-title">{mobileSheetTitle}</span>
      <Button variant="ghost" size="sm" iconOnly aria-label={t("ui.closeModal")} onClick={onClose}>
        <X size={16} />
      </Button>
    </div>
  ) : null;

  const panel =
    role === "dialog" || sheetLayerActive ? (
      <div
        ref={popoverRef}
        role="dialog"
        tabIndex={sheetLayerActive ? -1 : undefined}
        aria-modal={sheetLayerActive ? true : undefined}
        aria-label={ariaLabel ?? mobileSheetTitle}
        className={cls}
        style={style}
      >
        {sheetHead}
        {children}
      </div>
    ) : (
      <div
        ref={popoverRef}
        role="menu"
        aria-label={ariaLabel ?? mobileSheetTitle}
        className={cls}
        style={style}
      >
        {sheetHead}
        {children}
      </div>
    );

  if (!mobileSheetTitle) return panel;

  const sheetOverlay = (
    <>
      <button
        type="button"
        className="pl-popover-backdrop"
        aria-label={t("ui.closeModalBackdrop")}
        onClick={onClose}
      />
      {panel}
    </>
  );

  return sheetLayerActive ? portalToBody(sheetOverlay) : sheetOverlay;
}

type PopoverMenuItemBaseProps = {
  active?: boolean;
  tone?: "default" | "danger";
  badge?: ReactNode;
  role?: "menuitem" | "menuitemradio" | "menuitemcheckbox";
  className?: string;
  children: ReactNode;
};

export type PopoverMenuItemProps =
  | (PopoverMenuItemBaseProps &
      Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role"> & {
        href?: undefined;
      })
  | (PopoverMenuItemBaseProps &
      Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "role"> & {
        href: string;
      });

export function PopoverMenuItem({
  active = false,
  tone = "default",
  badge,
  role = "menuitem",
  className = "",
  children,
  ...rest
}: PopoverMenuItemProps) {
  const cls = ["pl-popover-item", className].filter(Boolean).join(" ");
  const dataActive = active ? "true" : undefined;
  const dataTone = tone !== "default" ? tone : undefined;
  if ("href" in rest && rest.href !== undefined) {
    const anchorProps = rest as Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "role">;
    return (
      <a
        role="menuitem"
        className={cls}
        data-active={dataActive}
        data-tone={dataTone}
        {...anchorProps}
      >
        {children}
        {badge && <span className="pl-popover-item-badge">{badge}</span>}
      </a>
    );
  }

  const buttonProps = rest as Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role">;
  if (role === "menuitemradio") {
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={active}
        className={cls}
        data-active={dataActive}
        data-tone={dataTone}
        {...buttonProps}
      >
        {children}
        {badge && <span className="pl-popover-item-badge">{badge}</span>}
      </button>
    );
  }
  if (role === "menuitemcheckbox") {
    return (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={active}
        className={cls}
        data-active={dataActive}
        data-tone={dataTone}
        {...buttonProps}
      >
        {children}
        {badge && <span className="pl-popover-item-badge">{badge}</span>}
      </button>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      className={cls}
      data-active={dataActive}
      data-tone={dataTone}
      {...buttonProps}
    >
      {children}
      {badge && <span className="pl-popover-item-badge">{badge}</span>}
    </button>
  );
}

export function PopoverMenuDivider() {
  return <hr className="pl-popover-divider" />;
}

export function PopoverMenuLabel({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`pl-popover-label ${className}`.trim()} role="presentation">
      {children}
    </div>
  );
}

export function Drawer({
  open,
  title,
  subtitle,
  headerActions,
  footer,
  onClose,
  children,
  elevated = false,
  aboveModal = false,
  wide = false,
}: {
  open: boolean;
  title: string;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  elevated?: boolean;
  aboveModal?: boolean;
  wide?: boolean;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useDialogLayer(open, dialogRef, onClose);
  useSheetSwipeDismiss(dialogRef, onClose, open);

  if (!open) return null;
  const backdropCls = [
    "pl-drawer-backdrop",
    elevated ? "pl-drawer-backdrop--elevated" : "",
    aboveModal ? "pl-drawer-backdrop--above-modal" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return portalToBody(
    <div className={backdropCls}>
      <button
        type="button"
        aria-label={t("ui.closeDrawerBackdrop")}
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        ref={dialogRef}
        open
        tabIndex={-1}
        aria-modal="true"
        className={wide ? "pl-drawer pl-drawer--wide" : "pl-drawer"}
        aria-label={title}
        style={{ position: "relative", margin: 0, color: "inherit", outline: "none" }}
      >
        <header className="pl-drawer-header">
          <div className="pl-drawer-header-text">
            <h3 className="pl-drawer-title">{title}</h3>
            {subtitle && <div className="pl-drawer-subtitle">{subtitle}</div>}
          </div>
          <div className="pl-drawer-header-actions">
            {headerActions}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={onClose}
              aria-label={t("ui.closeDrawer")}
            >
              <X size={16} />
            </Button>
          </div>
        </header>
        <div className="pl-drawer-body">{children}</div>
        {footer && <footer className="pl-drawer-footer">{footer}</footer>}
      </dialog>
    </div>,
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
      <p className="secondary pl-m-0">{message}</p>
    </Modal>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  surface?: "default" | "dashed" | "borderless";
  compact?: boolean;
  fill?: boolean;
  align?: "center" | "start";
  iconTone?: "neutral" | "accent" | "danger";
  className?: string;
}

export function EmptyState({
  icon,
  title,
  detail,
  action,
  children,
  surface = "default",
  compact = false,
  fill = false,
  align = "center",
  iconTone = "neutral",
  className = "",
}: EmptyStateProps) {
  const cls = [
    "pl-empty",
    surface === "dashed"
      ? "pl-empty--dashed"
      : surface === "borderless"
        ? "pl-empty--borderless"
        : "",
    compact ? "pl-empty--compact" : "",
    fill ? "pl-empty--fill" : "",
    align === "start" ? "pl-empty--start" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls}>
      {icon && (
        <div
          className="pl-empty-icon"
          data-tone={iconTone !== "neutral" ? iconTone : undefined}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      {title && <div className="pl-empty-title">{title}</div>}
      {detail && <div className="pl-empty-detail">{detail}</div>}
      {children}
      {action && <div className="pl-empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title,
  detail,
  onRetry,
  retryLabel,
}: {
  title: string;
  detail?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="pl-error-state" role="alert">
      <AlertCircle size={22} className="pl-error-state-icon" aria-hidden="true" />
      <div className="pl-error-state-title">{title}</div>
      {detail && <div className="pl-error-state-detail">{detail}</div>}
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          <RefreshCw size={13} aria-hidden="true" />
          {retryLabel ?? t("common.retry")}
        </Button>
      )}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  const keys = Array.from({ length: rows }, (_, idx) => `sk-${rows}-${idx}`);
  return (
    <div className="pl-stack pl-stack-md pl-w-full">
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
  forceOpen = false,
  forceOpenSeq = 0,
  children,
}: {
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  forceOpenSeq?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen || forceOpen);

  useEffect(() => {
    if (forceOpen && forceOpenSeq >= 0) {
      setOpen(true);
    }
  }, [forceOpen, forceOpenSeq]);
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
        <span className="pl-collapsible-title">{title}</span>
        {subtitle && (
          <span className="pl-collapsible-sub" title={subtitle}>
            {subtitle}
          </span>
        )}
      </button>
      {open && <div className="pl-collapsible-body">{children}</div>}
    </div>
  );
}

export interface CommandPaletteItem {
  id: string;
  label: string;
  hint?: string;
  group?: string;
  icon?: ReactNode;
  keywords?: string;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: ReadonlyArray<CommandPaletteItem>;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useDialogLayer(open, dialogRef, onClose);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        (i.hint ?? "").toLowerCase().includes(q) ||
        (i.group ?? "").toLowerCase().includes(q) ||
        (i.keywords ?? "").toLowerCase().includes(q),
    );
  }, [items, query]);

  const grouped = useMemo(() => {
    const sections: Array<{
      group: string;
      items: Array<{ item: CommandPaletteItem; idx: number }>;
    }> = [];
    const byGroup = new Map<string, Array<{ item: CommandPaletteItem; idx: number }>>();
    filtered.forEach((item, idx) => {
      const g = item.group ?? "";
      let bucket = byGroup.get(g);
      if (!bucket) {
        bucket = [];
        byGroup.set(g, bucket);
        sections.push({ group: g, items: bucket });
      }
      bucket.push({ item, idx });
    });
    return sections;
  }, [filtered]);

  useLayoutEffect(() => {
    if (open) {
      setActiveIndex(0);
      inputRef.current?.focus({ preventScroll: true });
    } else {
      setQuery("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-cmd-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  const selectItem = (item: CommandPaletteItem) => {
    item.onSelect();
    setQuery("");
    onClose();
  };

  if (!open) return null;
  return portalToBody(
    <div className="pl-backdrop pl-cmd-backdrop">
      <button
        type="button"
        aria-label={t("ui.closeModalBackdrop")}
        onClick={onClose}
        style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
      />
      <dialog
        ref={dialogRef}
        open
        tabIndex={-1}
        aria-modal="true"
        aria-label={t("ui.commandPaletteTitle")}
        className="pl-cmd-dialog"
        style={{ position: "relative", margin: 0, color: "inherit", outline: "none" }}
      >
        <div className="pl-cmd-search">
          <Search size={16} className="pl-cmd-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="pl-cmd-input"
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
          {query && (
            <button
              type="button"
              className="pl-cmd-clear"
              aria-label={t("ui.commandPaletteClear")}
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
            >
              <X size={13} />
            </button>
          )}
          <kbd className="pl-kbd">ESC</kbd>
        </div>

        <div ref={listRef} className="pl-cmd-list" role="listbox">
          {filtered.length === 0 ? (
            <EmptyState
              surface="borderless"
              compact
              icon={<Search size={20} />}
              title={t("ui.commandPaletteEmpty")}
              detail={t("ui.commandPaletteEmptyHint")}
            />
          ) : (
            grouped.map((sec) => (
              <div key={sec.group || "_default"} className="pl-cmd-group">
                {sec.group && <div className="pl-cmd-group-label">{sec.group}</div>}
                {sec.items.map(({ item, idx }) => {
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className="pl-cmd-item"
                      data-cmd-idx={idx}
                      data-active={isActive ? "true" : undefined}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem(item)}
                    >
                      {item.icon && <span className="pl-cmd-item-icon">{item.icon}</span>}
                      <span className="pl-cmd-item-label">{item.label}</span>
                      {item.hint && <span className="pl-cmd-item-hint">{item.hint}</span>}
                      {isActive && (
                        <span className="pl-cmd-item-enter" aria-hidden="true">
                          <CornerDownLeft size={12} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <footer className="pl-cmd-footer">
          <div className="pl-cmd-hints">
            <span>
              <kbd className="pl-kbd">↑↓</kbd> {t("ui.commandPaletteHintNav")}
            </span>
            <span>
              <kbd className="pl-kbd">↵</kbd> {t("ui.commandPaletteHintOpen")}
            </span>
            <span>
              <kbd className="pl-kbd">ESC</kbd> {t("ui.commandPaletteHintClose")}
            </span>
          </div>
          <span className="muted tabular pl-text-xs">
            {t("ui.commandPaletteCount", { count: filtered.length })}
          </span>
        </footer>
      </dialog>
    </div>,
  );
}

export interface InternalIdMetaProps {
  id: string;
  label?: string;
  hint?: string;
  copyLabel?: string;
  copiedLabel?: string;
  onCopied?: (id: string) => void;
}

export function InternalIdMeta({
  id,
  label,
  hint,
  copyLabel,
  copiedLabel,
  onCopied,
}: InternalIdMetaProps) {
  const { t } = useI18n();

  return (
    <div className="pl-id-meta">
      <div className="pl-id-meta-row">
        <span className="pl-id-meta-val mono">
          <span>{label ?? t("schedules.internalIdLabel")}:</span>
          <span>{id}</span>
        </span>
        <CopyButton
          value={id}
          variant="ghost"
          size="sm"
          iconSize={13}
          className="pl-id-meta-copy"
          label={copyLabel ?? t("schedules.copyIdBtn")}
          copiedLabel={copiedLabel ?? t("devices.form.copiedId")}
          onCopied={onCopied}
        />
      </div>
      {hint && <div className="pl-text-xs">{hint}</div>}
    </div>
  );
}

export function FormErrorBanner({
  message,
  tone = "danger",
  icon,
  action,
  scrollIntoView = true,
  className = "",
  children,
}: {
  message?: ReactNode;
  tone?: "danger" | "warn";
  icon?: ReactNode;
  action?: ReactNode;
  scrollIntoView?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const content = children ?? message;
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (content && scrollIntoView) {
      ref.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [content, scrollIntoView]);

  if (!content) return null;
  const resolvedIcon =
    icon !== undefined ? (
      icon
    ) : tone === "warn" ? (
      <AlertTriangle size={15} className="pl-diag-alert-icon" aria-hidden="true" />
    ) : (
      <AlertCircle size={15} className="pl-diag-alert-icon" aria-hidden="true" />
    );

  return (
    <div ref={ref} role="alert" className={`pl-diag-alert ${className}`.trim()} data-tone={tone}>
      {resolvedIcon}
      <div className="pl-diag-alert-body">{content}</div>
      {action && <div className="pl-diag-alert-actions">{action}</div>}
    </div>
  );
}

export function FieldError({
  message,
  tone = "danger",
  scrollIntoView = true,
  className = "",
}: {
  message: string | null | undefined;
  tone?: "danger" | "warn";
  scrollIntoView?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (message && scrollIntoView) {
      ref.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [message, scrollIntoView]);

  if (!message) return null;
  return (
    <div
      ref={ref}
      role="alert"
      className={`pl-field-error ${className}`.trim()}
      data-tone={tone === "warn" ? "warn" : undefined}
    >
      {message}
    </div>
  );
}
