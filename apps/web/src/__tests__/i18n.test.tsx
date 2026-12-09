// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider, resolveLocale, useI18n } from "../lib/i18n/index.js";
import { enUS } from "../lib/i18n/locales/en-US.js";
import { zhCN } from "../lib/i18n/locales/zh-CN.js";

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{(\w+)\}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1, -1)))).sort();
}

function Probe() {
  const { locale, preference, setPreference, t } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="pref">{preference}</span>
      <span data-testid="title">{t("nav.dashboard")}</span>
      <span data-testid="param">{t("scripts.batch.selectedCount", { count: 3 })}</span>
      <button type="button" onClick={() => setPreference("en-US")}>
        to-en
      </button>
      <button type="button" onClick={() => setPreference("zh-CN")}>
        to-zh
      </button>
    </div>
  );
}

describe("i18n", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "zh-CN");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("maintains exact key parity and placeholder parity between zh-CN and en-US", () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();
    expect(enKeys).toEqual(zhKeys);

    const mismatches: string[] = [];
    for (const key of zhKeys as Array<keyof typeof zhCN>) {
      const zhVal = zhCN[key];
      const enVal = enUS[key];
      if (!enVal || enVal.trim().length === 0) {
        mismatches.push(`${key}: empty en-US value`);
        continue;
      }
      const zhParams = extractPlaceholders(zhVal);
      const enParams = extractPlaceholders(enVal);
      if (zhParams.join(",") !== enParams.join(",")) {
        mismatches.push(`${key}: zh={${zhParams.join(",")}} vs en={${enParams.join(",")}}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("resolves explicit preferences and switches between zh-CN and en-US with persistence", async () => {
    expect(resolveLocale("zh-CN")).toBe("zh-CN");
    expect(resolveLocale("en-US")).toBe("en-US");

    await act(async () => {
      root.render(
        <I18nProvider>
          <Probe />
        </I18nProvider>,
      );
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("zh-CN");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("概览");
    expect(container.querySelector('[data-testid="param"]')?.textContent).toBe("已选 3 项任务");

    const toEnBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "to-en",
    );
    await act(async () => {
      toEnBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("en-US");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("Overview");
    expect(container.querySelector('[data-testid="param"]')?.textContent).toBe("3 selected");
    expect(localStorage.getItem("pilotlight:locale")).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");

    const toZhBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "to-zh",
    );
    await act(async () => {
      toZhBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("zh-CN");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("概览");
    expect(localStorage.getItem("pilotlight:locale")).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
  });
});
