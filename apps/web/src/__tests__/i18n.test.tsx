// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../lib/api/client.js";
import { formatApiError } from "../lib/api/errors.js";
import { createTranslator, I18nProvider, resolveLocale, useI18n } from "../lib/i18n/index.js";
import { enUS } from "../lib/i18n/locales/en-US.js";
import { zhCN } from "../lib/i18n/locales/zh-CN.js";

function extractPlaceholders(template: string): string[] {
  const names = new Set<string>();
  for (const m of template.matchAll(/\{(\w+)(?:,\s*plural\b[^}]*\{[^}]*\}[^}]*\{[^}]*\})?\}/g)) {
    if (m[1]) names.add(m[1]);
  }
  return Array.from(names).sort();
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
    localStorage.setItem("pilotlight:locale", "en-US");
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

  it("maintains exact key parity and placeholder parity with en-US as source of truth", () => {
    const enKeys = Object.keys(enUS).sort();
    const zhKeys = Object.keys(zhCN).sort();
    expect(zhKeys).toEqual(enKeys);

    const mismatches: string[] = [];
    for (const key of enKeys as Array<keyof typeof enUS>) {
      const enVal = enUS[key];
      const zhVal = zhCN[key];
      if (!enVal || enVal.trim().length === 0) {
        mismatches.push(`${key}: empty en-US value`);
        continue;
      }
      if (!zhVal || zhVal.trim().length === 0) {
        mismatches.push(`${key}: empty zh-CN value`);
        continue;
      }
      const enParams = extractPlaceholders(enVal);
      const zhParams = extractPlaceholders(zhVal);
      if (enParams.join(",") !== zhParams.join(",")) {
        mismatches.push(`${key}: en={${enParams.join(",")}} vs zh={${zhParams.join(",")}}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("resolves explicit preferences and switches between en-US and zh-CN with persistence", async () => {
    expect(resolveLocale("en-US")).toBe("en-US");
    expect(resolveLocale("zh-CN")).toBe("zh-CN");

    await act(async () => {
      root.render(
        <I18nProvider>
          <Probe />
        </I18nProvider>,
      );
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("en-US");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("Overview");
    expect(container.querySelector('[data-testid="param"]')?.textContent).toBe("3 selected");

    const toZhBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "to-zh",
    );
    await act(async () => {
      toZhBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("zh-CN");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("概览");
    expect(container.querySelector('[data-testid="param"]')?.textContent).toBe("已选 3 项任务");
    expect(localStorage.getItem("pilotlight:locale")).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");

    const toEnBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "to-en",
    );
    await act(async () => {
      toEnBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe("en-US");
    expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("Overview");
    expect(localStorage.getItem("pilotlight:locale")).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("localizes structured backend API errors using error code and params", () => {
    const tEn = createTranslator("en-US");
    const tZh = createTranslator("zh-CN");

    const offlineErr = new ApiError(
      503,
      "Device android-1 is offline",
      { params: { deviceId: "android-1" } },
      "DEVICE_OFFLINE",
    );
    expect(formatApiError(offlineErr, tEn)).toBe("Device android-1 is offline or unreachable");
    expect(formatApiError(offlineErr, tZh)).toBe("设备 android-1 离线或不可达");

    const busyErr = new ApiError(
      409,
      "Device busy",
      { params: { deviceId: "ios-1", ownerLabel: "Daily Checkin" } },
      "LEASE_BUSY",
    );
    expect(formatApiError(busyErr, tEn)).toBe("Device ios-1 is currently in use by Daily Checkin");
    expect(formatApiError(busyErr, tZh)).toBe("设备 ios-1 正被 Daily Checkin 占用");
  });
});
