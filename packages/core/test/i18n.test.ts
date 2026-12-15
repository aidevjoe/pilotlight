import { DEFAULT_LOCALE, normalizeAppLocale } from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import { createMessageCatalog } from "../src/i18n.js";

describe("@pilot/core i18n helpers", () => {
  it("normalizes exact locales, language prefixes, whitespace, and unknown fallbacks", () => {
    expect(normalizeAppLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeAppLocale("en-US")).toBe("en-US");
    expect(normalizeAppLocale("  en-GB  ")).toBe("en-US");
    expect(normalizeAppLocale("en")).toBe("en-US");
    expect(normalizeAppLocale("zh-TW")).toBe("zh-CN");
    expect(normalizeAppLocale("ZH")).toBe("zh-CN");
    expect(normalizeAppLocale("fr-FR")).toBe(DEFAULT_LOCALE);
    expect(normalizeAppLocale("")).toBe(DEFAULT_LOCALE);
    expect(normalizeAppLocale(null)).toBe(DEFAULT_LOCALE);
    expect(normalizeAppLocale(undefined)).toBe(DEFAULT_LOCALE);
  });

  it("interpolates typed message catalogs safely and normalizes locales", () => {
    const t = createMessageCatalog({
      "zh-CN": {
        plain: "就绪",
        summary: "共 {count} 项：{label}",
        protoSafe: "保留 {toString} 和 {count}",
      },
      "en-US": {
        plain: "Ready",
        summary: "{count} item(s): {label}",
        protoSafe: "Keep {toString} and {count}",
      },
    });

    expect(t("zh-CN", "plain")).toBe("就绪");
    expect(t("en-GB", "plain")).toBe("Ready");
    expect(t(undefined, "summary", { count: 0, label: "Demo" })).toBe("共 0 项：Demo");
    expect(t("en", "summary", { count: 3, label: "Demo" })).toBe("3 item(s): Demo");

    // Prototype keys (e.g. toString) are not leaked via Object.hasOwn check
    const rawT = t as (
      locale: string | undefined,
      key: string,
      params?: Record<string, string | number>,
    ) => string;
    expect(rawT("en-US", "protoSafe", { count: 1 })).toBe("Keep {toString} and 1");
    expect(rawT("en-US", "missingKey")).toBe("missingKey");
  });
});
