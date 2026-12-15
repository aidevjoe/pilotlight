import {
  type AppLocale,
  DEFAULT_LOCALE,
  normalizeAppLocale,
  SUPPORTED_LOCALES,
} from "@pilot/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type MessageKey, type Messages, zhCN } from "./locales/zh-CN.js";

export type Locale = AppLocale;
export type LocalePreference = "auto" | Locale;
export type MessageParams = Record<string, string | number>;
export type { MessageKey, Messages };

/**
 * 从中文基准文案模板中提取所有 `{param}` 占位符名称。
 * 示例：`"共 {count} 条（{label}）"` -> `"count" | "label"`；无占位符则为 `never`。
 */
type ExtractParamNames<S extends string> = S extends `${string}{${infer Param}}${infer Rest}`
  ? Param | ExtractParamNames<Rest>
  : never;

/** 不含任何 `{param}` 占位符的静态消息 key，适合配置表里的 `labelKey` / `titleKey`。 */
export type StaticMessageKey = {
  [K in MessageKey]: [ExtractParamNames<(typeof zhCN)[K]>] extends [never] ? K : never;
}[MessageKey];

/**
 * 编译期参数元组约束：
 * - 无占位符的 key：禁止传第二参数（`[]`）
 * - 有占位符的 key：强制要求传入精确匹配占位符名称的参数对象
 */
export type MessageParamsFor<K extends MessageKey> = [ExtractParamNames<(typeof zhCN)[K]>] extends [
  never,
]
  ? []
  : [params: Record<ExtractParamNames<(typeof zhCN)[K]>, string | number>];

export type TranslateFn = <K extends MessageKey>(key: K, ...args: MessageParamsFor<K>) => string;

const LOCALE_STORAGE_KEY = "pilotlight:locale";

let cachedEnUS: Messages | null = null;
let enUSPromise: Promise<Messages> | null = null;
let activeLocaleGlobal: Locale = "zh-CN";
let activeMessagesGlobal: Messages = zhCN;

function loadEnUS(): Promise<Messages> {
  if (cachedEnUS) return Promise.resolve(cachedEnUS);
  if (!enUSPromise) {
    enUSPromise = import("./locales/en-US.js").then((mod) => {
      cachedEnUS = mod.enUS;
      return mod.enUS;
    });
  }
  return enUSPromise;
}

export function detectBrowserLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  for (const raw of candidates) {
    if (!raw) continue;
    const lower = raw.toLowerCase();
    if (lower.startsWith("zh") || lower.startsWith("en")) {
      return normalizeAppLocale(raw);
    }
  }
  return DEFAULT_LOCALE;
}

export function readStoredLocalePreference(): LocalePreference {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "auto" || (SUPPORTED_LOCALES as readonly string[]).includes(raw ?? "")) {
      return raw as LocalePreference;
    }
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function resolveLocale(preference: LocalePreference): Locale {
  return preference === "auto" ? detectBrowserLocale() : preference;
}

function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match,
  );
}

/**
 * 供非 React 工具函数（如 labels.ts）使用的同步翻译函数，跟随当前激活语言。
 */
export function getActiveLocale(): Locale {
  return activeLocaleGlobal;
}

export function translate<K extends MessageKey>(key: K, ...args: MessageParamsFor<K>): string {
  const template = activeMessagesGlobal[key] ?? zhCN[key] ?? key;
  return interpolate(template, args[0] as MessageParams | undefined);
}

export function formatLocaleDateTime(value?: string | number | Date | null): string {
  if (value === undefined || value === null || value === "") return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(activeLocaleGlobal, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatLocaleTime(value?: string | number | Date | null): string {
  if (value === undefined || value === null || value === "") return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(activeLocaleGlobal, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export interface I18nContextValue {
  locale: Locale;
  preference: LocalePreference;
  setPreference: (next: LocalePreference) => void;
  t: TranslateFn;
  formatDateTime: (value?: string | number | Date | null) => string;
  formatTime: (value?: string | number | Date | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LocalePreference>(() =>
    readStoredLocalePreference(),
  );
  const locale = useMemo(() => resolveLocale(preference), [preference]);
  const [messages, setMessages] = useState<Messages>(() =>
    locale === "en-US" && cachedEnUS ? cachedEnUS : zhCN,
  );

  // 保持模块级同步状态与 React 状态一致，供 labels.ts 等纯函数使用
  activeLocaleGlobal = locale;
  activeMessagesGlobal = locale === "en-US" ? (cachedEnUS ?? messages) : zhCN;

  useEffect(() => {
    let cancelled = false;
    activeLocaleGlobal = locale;
    if (locale === "zh-CN") {
      activeMessagesGlobal = zhCN;
      setMessages(zhCN);
      return;
    }
    if (cachedEnUS) {
      activeMessagesGlobal = cachedEnUS;
      setMessages(cachedEnUS);
      return;
    }
    void loadEnUS().then((loaded) => {
      if (cancelled) return;
      activeMessagesGlobal = loaded;
      setMessages(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = locale;
    document.title = interpolate(messages["app.title"] ?? zhCN["app.title"]);
  }, [locale, messages]);

  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const t: TranslateFn = useCallback(
    <K extends MessageKey>(key: K, ...args: MessageParamsFor<K>) => {
      const template = messages[key] ?? zhCN[key] ?? key;
      return interpolate(template, args[0] as MessageParams | undefined);
    },
    [messages],
  );

  const formatDateTime = useCallback(
    (value?: string | number | Date | null) => {
      if (value === undefined || value === null || value === "") return "—";
      const date = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(date.getTime())) return "—";
      return new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(date);
    },
    [locale],
  );

  const formatTime = useCallback(
    (value?: string | number | Date | null) => {
      if (value === undefined || value === null || value === "") return "—";
      const date = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(date.getTime())) return "—";
      return new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(date);
    },
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      preference,
      setPreference,
      t,
      formatDateTime,
      formatTime,
    }),
    [locale, preference, setPreference, t, formatDateTime, formatTime],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      locale: activeLocaleGlobal,
      preference: "auto",
      setPreference: () => {},
      t: translate,
      formatDateTime: formatLocaleDateTime,
      formatTime: formatLocaleTime,
    };
  }
  return ctx;
}
