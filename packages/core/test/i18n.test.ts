import { DEFAULT_LOCALE, normalizeAppLocale } from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import { createMessageCatalog, interpolateMessage } from "../src/i18n.js";

describe("@pilot/core i18n helpers", () => {
  it("uses en-US as DEFAULT_LOCALE and normalizes locales with fallback", () => {
    expect(DEFAULT_LOCALE).toBe("en-US");
    expect(normalizeAppLocale("en-US")).toBe("en-US");
    expect(normalizeAppLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeAppLocale("  en-GB  ")).toBe("en-US");
    expect(normalizeAppLocale("en")).toBe("en-US");
    expect(normalizeAppLocale("zh-TW")).toBe("zh-CN");
    expect(normalizeAppLocale("ZH")).toBe("zh-CN");
    expect(normalizeAppLocale("fr-FR")).toBe("en-US");
    expect(normalizeAppLocale("")).toBe("en-US");
    expect(normalizeAppLocale(null)).toBe("en-US");
    expect(normalizeAppLocale(undefined)).toBe("en-US");
  });

  it("interpolates typed message catalogs safely, supports plurals, and normalizes locales", () => {
    const t = createMessageCatalog({
      "en-US": {
        "demo.plain": "Ready",
        "demo.summary": "{count, plural, one {# item} other {# items}}: {label}",
        "demo.protoSafe": "Keep {toString} and {count}",
      },
      "zh-CN": {
        "demo.plain": "就绪",
        "demo.summary": "共 {count} 项：{label}",
        "demo.protoSafe": "保留 {toString} 和 {count}",
      },
    });

    expect(t("en-GB", "demo.plain")).toBe("Ready");
    expect(t("zh-CN", "demo.plain")).toBe("就绪");
    expect(t(undefined, "demo.summary", { count: 1, label: "Demo" })).toBe("1 item: Demo");
    expect(t("en", "demo.summary", { count: 3, label: "Demo" })).toBe("3 items: Demo");
    expect(t("zh-CN", "demo.summary", { count: 0, label: "Demo" })).toBe("共 0 项：Demo");

    // Prototype keys (e.g. toString) are not leaked via Object.hasOwn check
    const rawT = t as (
      locale: string | undefined,
      key: string,
      params?: Record<string, string | number>,
    ) => string;
    expect(rawT("en-US", "demo.protoSafe", { count: 1 })).toBe("Keep {toString} and 1");
    expect(rawT("en-US", "missingKey")).toBe("missingKey");
  });

  it("handles standalone interpolateMessage with plural forms and missing params", () => {
    expect(interpolateMessage("{count, plural, one {# task} other {# tasks}}", { count: 1 })).toBe(
      "1 task",
    );
    expect(interpolateMessage("{count, plural, one {# task} other {# tasks}}", { count: 5 })).toBe(
      "5 tasks",
    );
    expect(interpolateMessage("Hello {name}", {})).toBe("Hello {name}");
  });
});
