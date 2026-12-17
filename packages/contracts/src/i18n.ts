import { type AppLocale, DEFAULT_LOCALE, normalizeAppLocale } from "./config.js";

export type MessageParams = Record<string, string | number>;

type TrimSpaces<S extends string> = S extends ` ${infer R}`
  ? TrimSpaces<R>
  : S extends `${infer R} `
    ? TrimSpaces<R>
    : S;

type IsWord<S extends string> = S extends ""
  ? false
  : S extends `${string}${" " | "," | ":" | "." | "{" | "}" | "'" | '"' | "-" | "/"}${string}`
    ? false
    : true;

/**
 * 从消息模板字面量中提取所有 `{param}` 及 `{count, plural, one {...} other {...}}` 占位符名称。
 * 示例：`"{count} item(s): {label}"` -> `"count" | "label"`；无占位符则为 `never`。
 */
export type ExtractParamNames<S extends string> =
  S extends `${string}{${infer Param}, plural, one {${string}} other {${string}}}${infer Rest}`
    ? (IsWord<TrimSpaces<Param>> extends true ? TrimSpaces<Param> : never) | ExtractParamNames<Rest>
    : S extends `${string}{${infer Param}}${infer Rest}`
      ? (IsWord<Param> extends true ? Param : never) | ExtractParamNames<Rest>
      : never;

export type SamePlaceholders<A extends string, B extends string> = [
  Exclude<ExtractParamNames<A>, ExtractParamNames<B>>,
  Exclude<ExtractParamNames<B>, ExtractParamNames<A>>,
] extends [never, never]
  ? true
  : false;

export type MessageParamsForTemplate<T extends string> = [ExtractParamNames<T>] extends [never]
  ? []
  : [params: Record<ExtractParamNames<T>, string | number>];

export type StaticKeysOf<M extends Record<string, string>> = {
  [K in keyof M & string]: [ExtractParamNames<M[K]>] extends [never] ? K : never;
}[keyof M & string];

type CatalogKeys<C extends Record<AppLocale, Record<string, string>>> =
  keyof C[typeof DEFAULT_LOCALE] & string;

type CatalogParamNames<
  C extends Record<AppLocale, Record<string, string>>,
  K extends CatalogKeys<C>,
> = ExtractParamNames<C[typeof DEFAULT_LOCALE][K]>;

type CatalogParamsArgs<
  C extends Record<AppLocale, Record<string, string>>,
  K extends CatalogKeys<C>,
> = [CatalogParamNames<C, K>] extends [never]
  ? []
  : [params: Record<CatalogParamNames<C, K>, string | number>];

const PLURAL_RE = /\{(\w+),\s*plural,\s*one\s*\{([^{}]*)\}\s*other\s*\{([^{}]*)\}\}/g;

/**
 * 安全插值函数：支持 `{param}` 与轻量级英文复数 `{count, plural, one {...} other {...}}`。
 */
export function interpolateMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  const withPlurals = template.replace(
    PLURAL_RE,
    (match, key: string, oneBranch: string, otherBranch: string) => {
      if (!Object.hasOwn(params, key)) return match;
      const value = params[key];
      const branch = Number(value) === 1 ? oneBranch : otherBranch;
      return branch.replace(/#/g, String(value));
    },
  );
  return withPlurals.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  );
}

/**
 * 编译期翻译表约束：强制译文与 `en-US` 基准词典的 key 集合及每个 key 的占位符完全一致。
 */
export type ExactTranslationFor<
  Base extends Record<string, string>,
  T extends Record<keyof Base, string>,
> = {
  [K in keyof Base]: SamePlaceholders<T[K], Base[K]> extends true
    ? string
    : `Placeholder mismatch with ${typeof DEFAULT_LOCALE} for key "${K & string}"`;
} & {
  [K in Exclude<keyof T, keyof Base>]: never;
};

type ExactLocaleCatalog<C extends Record<AppLocale, Record<string, string>>> = {
  [L in AppLocale]: {
    [K in keyof C[typeof DEFAULT_LOCALE]]: K extends keyof C[L]
      ? SamePlaceholders<C[L][K], C[typeof DEFAULT_LOCALE][K]> extends true
        ? string
        : `Placeholder mismatch with ${typeof DEFAULT_LOCALE} for key "${K & string}"`
      : string;
  } & Record<Exclude<keyof C[L], keyof C[typeof DEFAULT_LOCALE]>, never>;
};

/**
 * 全仓统一的强类型消息词典工厂（以英文 `en-US` 为基准真源）：
 * - 编译期保证所有 `AppLocale` 与基准语言（`DEFAULT_LOCALE`）的 key 集合双向完全一致；
 * - 编译期校验各语言译文的 `{param}` 占位符集合与基准语言严格一致；
 * - 编译期校验调用侧传参（漏传、错传、多余传参均直接报 TS 错误）；
 * - 运行时自动归一化 locale、安全插值，并在缺失时回退至 `DEFAULT_LOCALE`。
 */
export function createMessageCatalog<const C extends Record<AppLocale, Record<string, string>>>(
  catalog: C & ExactLocaleCatalog<NoInfer<C>>,
): <K extends CatalogKeys<C>>(
  locale: AppLocale | string | undefined,
  key: K,
  ...args: CatalogParamsArgs<C, K>
) => string {
  return (locale, key, ...args) => {
    const resolved = normalizeAppLocale(locale);
    const template = catalog[resolved][key] ?? catalog[DEFAULT_LOCALE][key] ?? key;
    return interpolateMessage(template, args[0] as MessageParams | undefined);
  };
}
