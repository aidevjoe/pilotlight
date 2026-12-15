import { type AppLocale, type DEFAULT_LOCALE, normalizeAppLocale } from "@pilot/contracts";

export type MessageParams = Record<string, string | number>;

/**
 * 从消息模板字面量中提取所有 `{param}` 占位符名称。
 * 示例：`"共 {count} 条（{label}）"` -> `"count" | "label"`；无占位符则为 `never`。
 */
export type ExtractParamNames<S extends string> = S extends `${string}{${infer Param}}${infer Rest}`
  ? Param | ExtractParamNames<Rest>
  : never;

type CatalogKeys<C extends Record<AppLocale, Record<string, string>>> =
  keyof C[typeof DEFAULT_LOCALE] & string;

type CatalogParamNames<
  C extends Record<AppLocale, Record<string, string>>,
  K extends CatalogKeys<C>,
> = ExtractParamNames<C[AppLocale][K]>;

type CatalogParamsArgs<
  C extends Record<AppLocale, Record<string, string>>,
  K extends CatalogKeys<C>,
> = [CatalogParamNames<C, K>] extends [never]
  ? []
  : [params: Record<CatalogParamNames<C, K>, string | number>];

function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  );
}

type ExactLocaleCatalog<C extends Record<AppLocale, Record<string, string>>> = {
  [L in AppLocale]: Record<keyof C[typeof DEFAULT_LOCALE], string> &
    Record<Exclude<keyof C[L], keyof C[typeof DEFAULT_LOCALE]>, never>;
};

/**
 * 强类型后端消息词典工厂：
 * - 编译期保证所有 `AppLocale` 与基准语言（`DEFAULT_LOCALE`）的 key 集合双向完全一致（缺键或多余键均报错）；
 * - 编译期通过模板字面量类型校验 `{param}` 占位符参数（漏传、错传、多余传参均直接报 TS 错误）；
 * - 运行时自动归一化 locale 并安全插值。
 */
export function createMessageCatalog<const C extends Record<AppLocale, Record<string, string>>>(
  catalog: C & ExactLocaleCatalog<C>,
): <K extends CatalogKeys<C>>(
  locale: AppLocale | string | undefined,
  key: K,
  ...args: CatalogParamsArgs<C, K>
) => string {
  return (locale, key, ...args) => {
    const resolved = normalizeAppLocale(locale);
    const template = catalog[resolved][key] ?? key;
    return interpolate(template, args[0] as MessageParams | undefined);
  };
}
