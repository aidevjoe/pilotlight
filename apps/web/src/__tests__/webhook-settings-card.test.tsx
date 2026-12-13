import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type ScriptListItem } from "../lib/api/client.js";
import type { WebhookItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { buildSampleCurl, WebhookSettingsCard } from "../pages/settings/WebhookSettingsCard.js";

const mockPushToast = vi.fn();

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    devices: [
      {
        deviceId: "dev-1",
        name: "Pixel 8",
        platform: "android",
        transportAddr: "192.168.1.10:5555",
        aliases: [],
        enabled: true,
        lease: null,
        scrcpyRunning: false,
        scrcpyViewers: 0,
      },
    ],
    isHeadlessMode: false,
    pushToast: mockPushToast,
  }),
}));

const sampleScripts: ScriptListItem[] = [
  {
    scriptId: "hl.sync-hook",
    name: "同步回传脚本",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "",
    manifest: {
      scriptId: "hl.sync-hook",
      name: "同步回传脚本",
      version: "1.0.0",
      entry: "index.ts",
      permissions: [],
    },
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    platforms: ["headless"],
    entries: [
      {
        id: "checkin",
        name: "每日签到",
        enabled: true,
        params: {
          type: "object",
          properties: {
            repo: { type: "string", title: "仓库名" },
            count: { type: "number", title: "次数" },
          },
        },
      },
    ],
  },
];

const firstWebhook: WebhookItem = {
  webhookId: "wh-1",
  name: "GitHub Push 同步",
  secret: "sec-123",
  actionKind: "script",
  targetKind: "headless",
  targetId: "headless:default",
  scriptId: "hl.sync-hook",
  entryId: "checkin",
  defaultParams: { env: "prod" },
  paramMapping: {
    mode: "rules",
    rules: [
      { target: "repo", source: "body.repository.name", type: "string", required: true },
      { target: "count", source: "body.count", type: "number" },
    ],
  },
  defaultWaitSec: 30,
  responseMode: "output",
  enabled: true,
  triggerCount: 5,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const sampleWebhooks: WebhookItem[] = [firstWebhook];

function setInputValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  val: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, val);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("WebhookSettingsCard sync return & param mapping UI", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockPushToast.mockReset();

    vi.spyOn(api, "listWebhooks").mockResolvedValue({ items: sampleWebhooks });
    vi.spyOn(api, "listScripts").mockResolvedValue({ items: sampleScripts });
    vi.spyOn(api, "listSchedules").mockResolvedValue({ items: [] });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders sync wait, response mode, entry name, and mapping rule badges on list items", async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const text = container.textContent ?? "";
    expect(text).toContain("GitHub Push 同步");
    expect(text).toContain("同步回传脚本 / 每日签到");
    expect(text).toContain("同步 30s");
    expect(text).toContain("仅产出");
    expect(text).toContain("2 条映射");
  });

  it("supports creating a webhook with mapping rules, live dry-run preview, and template response", async () => {
    const createSpy = vi.spyOn(api, "createWebhook").mockResolvedValue({ item: firstWebhook });

    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const newBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("新建 Webhook"),
    );
    expect(newBtn).toBeTruthy();
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    // Fill name
    const nameInput = dialog?.querySelector<HTMLInputElement>(
      'input[placeholder="例如：快捷指令触发签到"]',
    );
    expect(nameInput).toBeTruthy();
    await act(async () => {
      if (nameInput) setInputValue(nameInput, "快捷指令回传");
    });

    // Click 30s preset chip
    const preset30 = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "30s",
    );
    expect(preset30).toBeTruthy();
    await act(async () => {
      preset30?.click();
    });

    // Switch responseMode to template and insert placeholder chip
    const selects = Array.from(dialog?.querySelectorAll("select") ?? []);
    const responseModeSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === "template"),
    );
    expect(responseModeSelect).toBeTruthy();
    await act(async () => {
      if (responseModeSelect) setInputValue(responseModeSelect, "template");
    });

    const templateArea = dialog?.querySelector<HTMLTextAreaElement>(
      'textarea[placeholder*="output.summary"]',
    );
    expect(templateArea).toBeTruthy();
    await act(async () => {
      if (templateArea) setInputValue(templateArea, '{"ok":');
    });
    const okChip = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "{{ok}}",
    );
    await act(async () => {
      okChip?.click();
    });
    await act(async () => {
      if (templateArea) setInputValue(templateArea, `${templateArea.value}}`);
    });
    expect(templateArea?.value).toBe('{"ok":{{ok}}}');

    // Switch mapping mode to rules and add 1 rule
    const mappingModeSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === "passthrough"),
    );
    expect(mappingModeSelect).toBeTruthy();
    await act(async () => {
      if (mappingModeSelect) setInputValue(mappingModeSelect, "rules");
    });

    const addRuleBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("添加规则"),
    );
    expect(addRuleBtn).toBeTruthy();
    await act(async () => {
      addRuleBtn?.click();
    });

    const targetInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="目标参数名"]');
    const sourceInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="来源路径"]');
    const typeSelect = dialog?.querySelector<HTMLSelectElement>('select[aria-label="类型"]');
    const reqCheck = dialog?.querySelector<HTMLInputElement>('input[aria-label="必填"]');
    expect(targetInput && sourceInput && typeSelect && reqCheck).toBeTruthy();

    await act(async () => {
      if (targetInput) setInputValue(targetInput, "count");
      if (sourceInput) setInputValue(sourceInput, "body.count");
      if (typeSelect) setInputValue(typeSelect, "number");
      reqCheck?.click();
    });

    // Open dry-run tester and verify live coercion of default sample body ("count": "3" -> 3)
    const dryRunToggle = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("参数映射即时演练"),
    );
    expect(dryRunToggle).toBeTruthy();
    await act(async () => {
      dryRunToggle?.click();
    });
    const pre = dialog?.querySelector<HTMLPreElement>(".pl-webhook-dryrun-pre");
    expect(pre?.textContent).toContain('"count": 3');

    // Submit form
    const confirmBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("确认创建"),
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn?.click();
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "快捷指令回传",
        actionKind: "script",
        scriptId: "hl.sync-hook",
        defaultWaitSec: 30,
        responseMode: "template",
        responseTemplate: '{"ok":{{ok}}}',
        paramMapping: {
          mode: "rules",
          rules: [{ target: "count", source: "body.count", type: "number", required: true }],
        },
      }),
    );
  });

  it("loads existing sync and mapping config into edit modal and submits updates", async () => {
    const updateSpy = vi.spyOn(api, "updateWebhook").mockResolvedValue({ item: firstWebhook });

    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const editBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="编辑 Webhook GitHub Push 同步"]',
    );
    expect(editBtn).toBeTruthy();
    await act(async () => {
      editBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();
    expect(dialog?.querySelectorAll(".pl-webhook-rule-row")).toHaveLength(2);

    const preset60 = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "60s",
    );
    await act(async () => {
      preset60?.click();
    });

    const saveBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "保存",
    );
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn?.click();
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      "wh-1",
      expect.objectContaining({
        name: "GitHub Push 同步",
        entryId: "checkin",
        defaultWaitSec: 60,
        responseMode: "output",
        defaultParams: { env: "prod" },
        paramMapping: {
          mode: "rules",
          rules: [
            { target: "repo", source: "body.repository.name", type: "string", required: true },
            { target: "count", source: "body.count", type: "number" },
          ],
        },
      }),
    );
  });

  it("builds nested JSON, query/header flags, blocked-header filtering, and safe single-quote escaping", () => {
    const wh: WebhookItem = {
      ...firstWebhook,
      paramMapping: {
        mode: "rules",
        rules: [
          { target: "repo", source: "body.repository.name", type: "string" },
          { target: "firstItem", source: "body.items.0.id", type: "number", defaultValue: 1 },
          { target: "dry", source: "query.dry", type: "boolean", defaultValue: true },
          { target: "event", source: "header.X-Event", type: "string", defaultValue: "push" },
          { target: "blocked", source: "header.Cookie", type: "string", defaultValue: "skip" },
          { target: "quoted", source: "body.quote", defaultValue: "user's note" },
        ],
      },
    };

    const cmd = buildSampleCurl(wh, "http://localhost:8765/api/webhooks/trigger/demo");
    expect(cmd).toContain("http://localhost:8765/api/webhooks/trigger/demo?dry=true");
    expect(cmd).toContain('-H "X-Event: push"');
    expect(cmd).not.toContain("Cookie");
    expect(cmd).toContain('"repository":{"name":"<repo>"}');
    expect(cmd).toContain('"items":[{"id":1}]');
    expect(cmd).toContain(["user'", "\\", "''s note"].join(""));
  });
});
