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
import type { MessageKey, Messages, zhCN as ZhCNMessages } from "./locales/zh-CN.js";

export type Locale = AppLocale;
export type LocalePreference = "auto" | Locale;
export type MessageParams = Record<string, string | number>;
export type { MessageKey, Messages };

type IsWord<S extends string> = S extends ""
  ? false
  : S extends `${string}${" " | "," | ":" | "." | "{" | "}" | "'" | '"' | "-" | "/"}${string}`
    ? false
    : true;

/**
 * 从中文基准文案模板中提取所有 `{param}` 占位符名称。
 * 示例：`"共 {count} 条（{label}）"` -> `"count" | "label"`；无占位符则为 `never`。
 */
type ExtractParamNames<S extends string> = S extends `${string}{${infer Param}}${infer Rest}`
  ? (IsWord<Param> extends true ? Param : never) | ExtractParamNames<Rest>
  : never;

/** 不含任何 `{param}` 占位符的静态消息 key，适合配置表里的 `labelKey` / `titleKey`。 */
export type StaticMessageKey = {
  [K in MessageKey]: [ExtractParamNames<(typeof ZhCNMessages)[K]>] extends [never] ? K : never;
}[MessageKey];

/**
 * 编译期参数元组约束：
 * - 无占位符的 key：禁止传第二参数（`[]`）
 * - 有占位符的 key：强制要求传入精确匹配占位符名称的参数对象
 */
export type MessageParamsFor<K extends MessageKey> = [
  ExtractParamNames<(typeof ZhCNMessages)[K]>,
] extends [never]
  ? []
  : [params: Record<ExtractParamNames<(typeof ZhCNMessages)[K]>, string | number>];

export type TranslateFn = <K extends MessageKey>(key: K, ...args: MessageParamsFor<K>) => string;

const LOCALE_STORAGE_KEY = "pilotlight:locale";

const localeCache: Partial<Record<Locale, Messages>> = {};
const localePromises: Partial<Record<Locale, Promise<Messages>>> = {};
let activeLocaleGlobal: Locale = DEFAULT_LOCALE;
let activeMessagesGlobal: Partial<Messages> = {};

/**
 * 同步注入指定语言包到缓存（主要用于测试初始化，避免生产包静态捆绑全量语言）。
 */
export function registerLocaleMessages(locale: Locale, messages: Messages): void {
  localeCache[locale] = messages;
  if (locale === activeLocaleGlobal || Object.keys(activeMessagesGlobal).length === 0) {
    activeMessagesGlobal = messages;
  }
}

/**
 * 按需加载指定语言包（未传参时按当前存储偏好与浏览器语言自动解析）。
 * `main.tsx` 在首次挂载前调用，确保首屏只下载当前激活语言且无原始 key 闪烁。
 */
export function preloadLocale(targetLocale?: Locale): Promise<Messages> {
  const locale = targetLocale ?? resolveLocale(readStoredLocalePreference());
  activeLocaleGlobal = locale;
  const cached = localeCache[locale];
  if (cached) {
    activeMessagesGlobal = cached;
    return Promise.resolve(cached);
  }
  const pending = localePromises[locale];
  if (pending) return pending;

  const loader =
    locale === "en-US"
      ? import("./locales/en-US.js").then((mod) => mod.enUS)
      : import("./locales/zh-CN.js").then((mod) => mod.zhCN);

  const promise = loader.then((loaded) => {
    localeCache[locale] = loaded;
    if (activeLocaleGlobal === locale) {
      activeMessagesGlobal = loaded;
    }
    return loaded;
  });
  localePromises[locale] = promise;
  return promise;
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
  const template = activeMessagesGlobal[key] ?? localeCache["zh-CN"]?.[key] ?? key;
  return interpolate(template, args[0] as MessageParams | undefined);
}

/**
 * 为指定已加载语言创建同步翻译函数（主要用于测试或纯函数注入）。
 */
export function createTranslator(locale: Locale): TranslateFn {
  return <K extends MessageKey>(key: K, ...args: MessageParamsFor<K>) => {
    const dict = localeCache[locale] ?? activeMessagesGlobal;
    const template = dict[key] ?? localeCache["zh-CN"]?.[key] ?? key;
    return interpolate(template, args[0] as MessageParams | undefined);
  };
}

/**
 * 按动态 key 查询静态文案，词典中不存在时返回 undefined（避免在业务组件中维护手工映射表）。
 */
export function tryTranslateMessage(key: string): string | undefined {
  const dict = activeMessagesGlobal as Record<string, string | undefined>;
  const fallback = localeCache["zh-CN"] as Record<string, string | undefined> | undefined;
  return dict[key] ?? fallback?.[key];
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
  pendingSyncLocale: Locale | null;
  markLocaleSynced: (synced: Locale) => void;
  t: TranslateFn;
  tryTranslate: (key: string) => string | undefined;
  formatDateTime: (value?: string | number | Date | null) => string;
  formatTime: (value?: string | number | Date | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LocalePreference>(() =>
    readStoredLocalePreference(),
  );
  const [pendingSyncLocale, setPendingSyncLocale] = useState<Locale | null>(null);
  const locale = useMemo(() => resolveLocale(preference), [preference]);
  const [messages, setMessages] = useState<Partial<Messages>>(
    () => localeCache[locale] ?? activeMessagesGlobal,
  );

  // 保持模块级同步状态与 React 状态一致，供 labels.ts 等纯函数使用
  activeLocaleGlobal = locale;
  const cachedForLocale = localeCache[locale];
  if (cachedForLocale) {
    activeMessagesGlobal = cachedForLocale;
  }

  useEffect(() => {
    let cancelled = false;
    activeLocaleGlobal = locale;
    const cached = localeCache[locale];
    if (cached) {
      activeMessagesGlobal = cached;
      setMessages(cached);
      return;
    }
    void preloadLocale(locale).then((loaded) => {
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
    const titleTemplate = messages["app.title"];
    if (titleTemplate) {
      document.title = interpolate(titleTemplate);
    }
  }, [locale, messages]);

  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    setPendingSyncLocale(resolveLocale(next));
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const markLocaleSynced = useCallback((synced: Locale) => {
    setPendingSyncLocale((prev) => (prev === synced ? null : prev));
  }, []);

  const t: TranslateFn = useCallback(
    <K extends MessageKey>(key: K, ...args: MessageParamsFor<K>) => {
      const template = messages[key] ?? localeCache["zh-CN"]?.[key] ?? key;
      return interpolate(template, args[0] as MessageParams | undefined);
    },
    [messages],
  );

  const tryTranslate = useCallback(
    (key: string): string | undefined => {
      const dict = messages as Record<string, string | undefined>;
      const fallback = localeCache["zh-CN"] as Record<string, string | undefined> | undefined;
      return dict[key] ?? fallback?.[key];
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
      pendingSyncLocale,
      markLocaleSynced,
      t,
      tryTranslate,
      formatDateTime,
      formatTime,
    }),
    [
      locale,
      preference,
      setPreference,
      pendingSyncLocale,
      markLocaleSynced,
      t,
      tryTranslate,
      formatDateTime,
      formatTime,
    ],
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
      pendingSyncLocale: null,
      markLocaleSynced: () => {},
      t: translate,
      tryTranslate: tryTranslateMessage,
      formatDateTime: formatLocaleDateTime,
      formatTime: formatLocaleTime,
    };
  }
  return ctx;
}
