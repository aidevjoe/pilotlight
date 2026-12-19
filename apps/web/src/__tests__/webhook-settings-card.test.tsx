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
        connectionStatus: "online",
        lease: null,
        scrcpyRunning: false,
        scrcpyViewers: 0,
      },
      {
        deviceId: "dev-2",
        name: "iPhone 15",
        platform: "ios",
        transportAddr: "192.168.1.11:8100",
        aliases: [],
        enabled: true,
        connectionStatus: "error",
        lease: null,
        scrcpyRunning: false,
        scrcpyViewers: 0,
      },
      {
        deviceId: "dev-3",
        name: "Old Phone",
        platform: "android",
        transportAddr: "192.168.1.12:5555",
        aliases: [],
        enabled: false,
        connectionStatus: "unknown",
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
    name: "Sync Script",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "",
    manifest: {
      scriptId: "hl.sync-hook",
      name: "Sync Script",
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
        id: "primary",
        name: "Primary Job",
        enabled: true,
        params: {
          type: "object",
          required: ["repo"],
          properties: {
            repo: { type: "string", title: "Repository", placeholder: "pilotlight" },
            count: { type: "number", title: "Count", default: 2 },
          },
        },
      },
    ],
  },
  {
    scriptId: "mobile.multi",
    name: "Multi-platform Script",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "",
    manifest: {
      scriptId: "mobile.multi",
      name: "Multi-platform Script",
      version: "1.0.0",
      entry: "index.ts",
      permissions: [],
    },
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    platforms: ["android", "ios", "headless"],
    entries: [
      {
        id: "iosOnly",
        name: "iOS Only",
        enabled: true,
        platforms: ["ios"],
        params: {
          type: "object",
          properties: {
            code: { type: "string", title: "Verification Code", placeholder: "123456" },
          },
        },
      },
      {
        id: "androidOnly",
        name: "Android Only",
        enabled: true,
        platforms: ["android"],
        params: {
          type: "object",
          properties: {
            city: { type: "string", title: "City", default: "Shanghai" },
          },
        },
      },
    ],
  },
];

const firstWebhook: WebhookItem = {
  webhookId: "wh-1",
  name: "GitHub Push Sync",
  secret: "sec-123",
  actionKind: "script",
  targetKind: "headless",
  targetId: "headless:default",
  scriptId: "hl.sync-hook",
  entryId: "primary",
  defaultParams: { repo: "pilotlight" },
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

const asyncWebhook: WebhookItem = {
  ...firstWebhook,
  webhookId: "wh-2",
  name: "Background Trigger",
  secret: "sec-456",
  defaultWaitSec: 0,
  responseMode: "output",
  paramMapping: { mode: "passthrough", rules: [] },
};

const sampleWebhooks: WebhookItem[] = [firstWebhook, asyncWebhook];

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

describe("WebhookSettingsCard refactored UX", () => {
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
    vi.spyOn(api, "getWebhookCapture").mockResolvedValue({ status: "idle" });
    vi.spyOn(api, "stopWebhookCapture").mockResolvedValue({ status: "idle" });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders plain-language badges and hides response mode badge when running in background", async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const rows = Array.from(container.querySelectorAll(".pl-webhook-row"));
    expect(rows).toHaveLength(2);

    const syncRowText = rows[0]?.textContent ?? "";
    expect(syncRowText).toContain("GitHub Push Sync");
    expect(syncRowText).toContain("Sync Script / Primary Job");
    expect(syncRowText).toContain("Wait · 30s");
    expect(syncRowText).toContain("Result only");
    expect(syncRowText).toContain("2 rule(s)");

    const asyncRowText = rows[1]?.textContent ?? "";
    expect(asyncRowText).toContain("Background Trigger");
    expect(asyncRowText).toContain("Background");
    expect(asyncRowText).not.toContain("Result only");
  });

  it("defaults to direct passthrough with script schema overview, hides sync options when async, and supports interactive field picking", async () => {
    const createSpy = vi.spyOn(api, "createWebhook").mockResolvedValue({ item: firstWebhook });

    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const newBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add Webhook"]');
    expect(newBtn).toBeTruthy();
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    // 默认后台模式下隐藏等待时间与响应格式选项
    expect(dialog?.textContent).toContain("Run in background (reply immediately)");
    expect(dialog?.textContent).not.toContain("Wait up to");

    // 填写名称并选择声明了参数 schema 的子入口
    const nameInput = dialog?.querySelector<HTMLInputElement>(
      'input[placeholder="e.g., Shortcuts Daily Check-in"]',
    );
    expect(nameInput).toBeTruthy();
    await act(async () => {
      if (nameInput) setInputValue(nameInput, "Shortcuts Callback");
    });

    const entrySelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "primary"),
    );
    expect(entrySelect).toBeTruthy();
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "primary");
    });

    // 立即展示脚本参数，并在实时 curl 预览中包含默认值
    expect(dialog?.textContent).toContain("Parameters supported by this script");
    expect(dialog?.textContent).toContain("Repository");
    const callPre = dialog?.querySelector<HTMLPreElement>(".pl-webhook-call-pre");
    expect(callPre?.textContent).toContain('"repo":"pilotlight"');
    expect(callPre?.textContent).toContain('"count":2');

    // 切换到等待结果卡片 -> 展开等待时长与响应格式
    const syncChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("Wait for result and reply"));
    expect(syncChoiceBtn).toBeTruthy();
    await act(async () => {
      syncChoiceBtn?.click();
    });
    expect(dialog?.textContent).toContain("Wait up to");

    // 切换响应格式为模板并点击变量标签
    const responseModeSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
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
    const okChip = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-var-chip") ?? [],
    ).find((b) => b.textContent?.includes("Succeeded"));
    expect(okChip).toBeTruthy();
    await act(async () => {
      okChip?.click();
    });
    await act(async () => {
      if (templateArea) setInputValue(templateArea, `${templateArea.value}}`);
    });
    expect(templateArea?.value).toBe('{"ok":{{ok}}}');

    // 切换至「从第三方请求提取」模式
    const rulesChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("Extract from third-party request"));
    expect(rulesChoiceBtn).toBeTruthy();
    await act(async () => {
      rulesChoiceBtn?.click();
    });

    // 点击示例 JSON 树中的 count 自动生成提取规则
    const countTreeNode = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
    ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "count");
    expect(countTreeNode).toBeTruthy();
    await act(async () => {
      countTreeNode?.click();
    });

    // 实时解析预览应立即展示示例载荷中的 count: 3
    const resolvedPre = dialog?.querySelector<HTMLPreElement>(
      ".pl-webhook-resolved-box .pl-webhook-preview-pre",
    );
    expect(resolvedPre?.textContent).toContain('"count": 3');

    // 提交表单
    const confirmBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Save"),
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn?.click();
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Shortcuts Callback",
        actionKind: "script",
        scriptId: "hl.sync-hook",
        entryId: "primary",
        defaultWaitSec: 30,
        responseMode: "template",
        responseTemplate: '{"ok":{{ok}}}',
        paramMapping: {
          mode: "rules",
          rules: [{ target: "count", source: "body.count", type: "number" }],
        },
      }),
    );
  });

  it("supports live test-request capture in edit modal and populates clickable field tree", async () => {
    vi.useFakeTimers();
    const updateSpy = vi.spyOn(api, "updateWebhook").mockResolvedValue({ item: firstWebhook });
    const startCaptureSpy = vi.spyOn(api, "startWebhookCapture").mockResolvedValue({
      status: "listening",
      expiresAt: Date.now() + 60_000,
    });
    const getCaptureSpy = vi
      .spyOn(api, "getWebhookCapture")
      .mockResolvedValueOnce({ status: "idle" })
      .mockResolvedValue({
        status: "captured",
        captured: {
          capturedAt: Date.now(),
          method: "POST",
          contentType: "application/json",
          body: { sender: { login: "octocat" }, action: "opened" },
          rawBody: '{"sender":{"login":"octocat"},"action":"opened"}',
          query: { env: "staging" },
          headers: { "x-event": "pull_request" },
        },
      });

    try {
      await act(async () => {
        root.render(
          <I18nProvider>
            <WebhookSettingsCard />
          </I18nProvider>,
        );
      });

      const editBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Edit webhook GitHub Push Sync"]',
      );
      expect(editBtn).toBeTruthy();
      await act(async () => {
        editBtn?.click();
      });

      const dialog = document.querySelector("dialog");
      expect(dialog).toBeTruthy();
      expect(dialog?.querySelectorAll(".pl-webhook-rule-row")).toHaveLength(2);

      // 开启实时测试请求捕获
      const captureBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
        b.textContent?.includes("Wait for a test request"),
      );
      expect(captureBtn).toBeTruthy();
      await act(async () => {
        captureBtn?.click();
      });
      expect(startCaptureSpy).toHaveBeenCalledWith("wh-1");
      expect(dialog?.textContent).toContain("Waiting for a test request");

      // 推进轮询定时器以接收捕获载荷
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1300);
      });
      expect(getCaptureSpy).toHaveBeenCalledWith("wh-1");
      expect(dialog?.textContent).toContain("Captured POST");

      // 捕获到的 sender.login 字段出现在可点击字段树中
      const loginNode = Array.from(
        dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
      ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "sender.login");
      expect(loginNode).toBeTruthy();
      await act(async () => {
        loginNode?.click();
      });

      // 点击后新增第 3 条映射到 body.sender.login 的规则
      expect(dialog?.querySelectorAll(".pl-webhook-rule-row")).toHaveLength(3);

      // 将等待预设改为 60s 并保存
      const preset60 = Array.from(dialog?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "60s",
      );
      await act(async () => {
        preset60?.click();
      });

      const saveBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent?.trim() === "Save",
      );
      expect(saveBtn).toBeTruthy();
      await act(async () => {
        saveBtn?.click();
      });

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledWith(
        "wh-1",
        expect.objectContaining({
          name: "GitHub Push Sync",
          entryId: "primary",
          defaultWaitSec: 60,
          responseMode: "output",
          defaultParams: { repo: "pilotlight" },
          paramMapping: {
            mode: "rules",
            rules: [
              { target: "repo", source: "body.repository.name", type: "string", required: true },
              { target: "count", source: "body.count", type: "number" },
              { target: "login", source: "body.sender.login", type: "string" },
            ],
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds sample curl for passthrough mode using script schema and defaultParams", () => {
    const cmd = buildSampleCurl(
      asyncWebhook,
      "http://localhost:8765/api/webhooks/trigger/demo",
      sampleScripts[0]?.entries?.[0]?.params,
    );
    expect(cmd).toContain('"repo":"pilotlight"');
    expect(cmd).toContain('"count":2');
    expect(cmd).not.toContain('"params":{');
  });

  it("builds nested JSON, query/header flags, blocked-header filtering, and safe single-quote escaping in rules mode", () => {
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

  it("renders structured parameter table with code types, hides auto-fill in passthrough, and advances empty sourcePath in rules mode", async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const newBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add Webhook"]');
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    const entrySelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "primary"),
    );
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "primary");
    });

    // 结构化参数表使用等宽 JSON Schema 代码类型（不翻译成自然语言）
    const schemaTable = dialog?.querySelector(".pl-webhook-schema-table");
    expect(schemaTable).toBeTruthy();
    const typeChips = Array.from(schemaTable?.querySelectorAll(".pl-webhook-type-chip") ?? []).map(
      (el) => el.textContent?.trim(),
    );
    expect(typeChips).toEqual(["string", "number"]);

    // 在透传模式下展开高级覆盖 -> 不应显示一键按脚本参数填充按钮
    const advBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Advanced: Rename or Convert Specific Fields"),
    );
    expect(advBtn).toBeTruthy();
    await act(async () => {
      advBtn?.click();
    });
    expect(dialog?.textContent).not.toContain("Fill from script params");

    // 切换至规则模式 -> 显示一键填充按钮且 sourcePath 初始留空
    const rulesChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("Extract from third-party request"));
    await act(async () => {
      rulesChoiceBtn?.click();
    });

    const autoFillBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Fill from script params"),
    );
    expect(autoFillBtn).toBeTruthy();
    await act(async () => {
      autoFillBtn?.click();
    });

    const ruleRows = Array.from(dialog?.querySelectorAll(".pl-webhook-rule-row") ?? []);
    expect(ruleRows).toHaveLength(2);

    // 列顺序：来源组合 -> 箭头 -> 目标参数输入框；sourcePath 初始为空
    const firstRowChildren = Array.from(ruleRows[0]?.children ?? []);
    expect(firstRowChildren[0]?.classList.contains("pl-webhook-source-combo")).toBe(true);
    expect(firstRowChildren[1]?.classList.contains("pl-webhook-rule-arrow")).toBe(true);
    expect(
      firstRowChildren[2]?.tagName === "INPUT" ||
        Boolean(firstRowChildren[2]?.querySelector('input[aria-label="Script Param"]')),
    ).toBe(true);

    const sourcePathInputs = ruleRows.map((row) =>
      row.querySelector<HTMLInputElement>(".pl-webhook-source-path"),
    );
    const targetInputs = ruleRows.map((row) =>
      row.querySelector<HTMLInputElement>('input[aria-label="Script Param"]'),
    );
    expect(targetInputs.map((i) => i?.value)).toEqual(["repo", "count"]);
    expect(sourcePathInputs.map((i) => i?.value)).toEqual(["", ""]);

    // 类型转换下拉展示代码类型（auto / string / number / boolean / json）
    const typeSelect = ruleRows[0]?.querySelector<HTMLSelectElement>('select[aria-label="Type"]');
    expect(Array.from(typeSelect?.options ?? []).map((o) => o.textContent)).toEqual([
      "auto",
      "string",
      "number",
      "boolean",
      "json",
    ]);

    // Clicking two fields in the sample JSON tree fills rule 1 then auto-advances to rule 2
    const repoNode = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
    ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "repository.name");
    const countNode = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
    ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "count");
    expect(repoNode).toBeTruthy();
    expect(countNode).toBeTruthy();

    await act(async () => {
      repoNode?.click();
    });
    await act(async () => {
      countNode?.click();
    });

    const updatedSourceInputs = Array.from(
      dialog?.querySelectorAll(".pl-webhook-rule-row") ?? [],
    ).map((row) => row.querySelector<HTMLInputElement>(".pl-webhook-source-path")?.value);
    expect(updatedSourceInputs).toEqual(["repository.name", "count"]);
  });

  it("enforces entry-level platform filtering, shows device status and sync warning, and introspects schedule steps", async () => {
    vi.spyOn(api, "listSchedules").mockResolvedValue({
      items: [
        {
          id: "sched-android",
          label: "Daily Android Patrol",
          enabled: true,
          targetKind: "device",
          targetIds: [],
          times: ["09:00"],
          jitter: {
            enabled: false,
            mode: "off",
            offsetMin: 0,
            offsetMax: 0,
            granularity: "minute",
            deviceStagger: false,
            staggerSeconds: 0,
          },
          overlap: "skip",
          catchup: false,
          catchupWindowSeconds: 0,
          taskTimeoutSeconds: 600,
          retryLimit: 0,
          retryDelaySeconds: 0,
          steps: ["script:mobile.multi:androidOnly"],
          taskKinds: [],
        },
      ],
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <WebhookSettingsCard />
        </I18nProvider>,
      );
    });

    const newBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add Webhook"]');
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    // 选择多端脚本 mobile.multi
    const scriptSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "mobile.multi"),
    );
    expect(scriptSelect).toBeTruthy();
    await act(async () => {
      if (scriptSelect) setInputValue(scriptSelect, "mobile.multi");
    });

    // 选择 iOS 专属入口 -> 锁定为物理设备并过滤出 iPhone 15 [error]
    const entrySelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "iosOnly"),
    );
    expect(entrySelect).toBeTruthy();
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "iosOnly");
    });

    const deviceSelectAfterIos = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "dev-2"),
    );
    expect(deviceSelectAfterIos).toBeTruthy();
    const iosDeviceOpts = Array.from(deviceSelectAfterIos?.options ?? []);
    expect(iosDeviceOpts.map((o) => o.value)).toEqual(["dev-2"]);
    expect(iosDeviceOpts[0]?.textContent).toContain("iPhone 15");
    expect(iosDeviceOpts[0]?.textContent).toContain("error");

    // 切换到 Android 专属入口 -> 显示 Pixel 8 [online] 与 Old Phone [disabled]，隐藏 iPhone 15
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "androidOnly");
    });
    const deviceSelectAfterAndroid = Array.from(dialog?.querySelectorAll("select") ?? []).find(
      (s) => Array.from(s.options).some((o) => o.value === "dev-1"),
    );
    expect(deviceSelectAfterAndroid).toBeTruthy();
    const androidDeviceOpts = Array.from(deviceSelectAfterAndroid?.options ?? []);
    expect(androidDeviceOpts.map((o) => o.value)).toEqual(["dev-1", "dev-3"]);
    expect(androidDeviceOpts[0]?.textContent).toContain("online");
    expect(androidDeviceOpts[1]?.textContent).toContain("disabled");

    // 在物理设备目标上启用同步返回时显示串行队列提示
    const syncChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("Wait for result and reply"));
    await act(async () => {
      syncChoiceBtn?.click();
    });
    expect(dialog?.querySelector(".pl-webhook-device-sync-warn")).toBeTruthy();

    // 切换触发类型为计划 -> 自动提取步骤参数并按步骤平台过滤设备
    const actionKindSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "schedule"),
    );
    expect(actionKindSelect).toBeTruthy();
    await act(async () => {
      if (actionKindSelect) setInputValue(actionKindSelect, "schedule");
    });

    expect(dialog?.textContent).toContain("Parameters supported by this schedule");
    expect(dialog?.textContent).toContain("city");
    const callPre = dialog?.querySelector<HTMLPreElement>(".pl-webhook-call-pre");
    expect(callPre?.textContent).toContain('"city":"Shanghai"');

    const schedDeviceSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "dev-1"),
    );
    expect(Array.from(schedDeviceSelect?.options ?? []).map((o) => o.value)).toEqual([
      "dev-1",
      "dev-3",
    ]);
  });
});
