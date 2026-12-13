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
          required: ["repo"],
          properties: {
            repo: { type: "string", title: "仓库名", placeholder: "pilotlight" },
            count: { type: "number", title: "次数", default: 2 },
          },
        },
      },
    ],
  },
  {
    scriptId: "mobile.multi",
    name: "多端混合脚本",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "",
    manifest: {
      scriptId: "mobile.multi",
      name: "多端混合脚本",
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
        name: "iOS 专属",
        enabled: true,
        platforms: ["ios"],
        params: {
          type: "object",
          properties: {
            code: { type: "string", title: "验证码", placeholder: "123456" },
          },
        },
      },
      {
        id: "androidOnly",
        name: "Android 专属",
        enabled: true,
        platforms: ["android"],
        params: {
          type: "object",
          properties: {
            city: { type: "string", title: "城市", default: "Shanghai" },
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
  name: "后台触发",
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
    expect(syncRowText).toContain("GitHub Push 同步");
    expect(syncRowText).toContain("同步回传脚本 / 每日签到");
    expect(syncRowText).toContain("等待结果 · 30s");
    expect(syncRowText).toContain("仅返回结果");
    expect(syncRowText).toContain("2 条提取规则");

    const asyncRowText = rows[1]?.textContent ?? "";
    expect(asyncRowText).toContain("后台触发");
    expect(asyncRowText).toContain("后台运行");
    expect(asyncRowText).not.toContain("仅返回结果");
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

    const newBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("新建 Webhook"),
    );
    expect(newBtn).toBeTruthy();
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    // Wait options & response format selector should be hidden in default background mode
    expect(dialog?.textContent).toContain("后台执行（立即返回）");
    expect(dialog?.textContent).not.toContain("最多等待多久");

    // Fill name & select sub-task entry that declares params schema
    const nameInput = dialog?.querySelector<HTMLInputElement>(
      'input[placeholder="例如：快捷指令触发签到"]',
    );
    expect(nameInput).toBeTruthy();
    await act(async () => {
      if (nameInput) setInputValue(nameInput, "快捷指令回传");
    });

    const entrySelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "checkin"),
    );
    expect(entrySelect).toBeTruthy();
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "checkin");
    });

    // Script declared params should be displayed immediately, and live curl preview should include them
    expect(dialog?.textContent).toContain("当前脚本支持的参数");
    expect(dialog?.textContent).toContain("仓库名");
    const callPre = dialog?.querySelector<HTMLPreElement>(".pl-webhook-call-pre");
    expect(callPre?.textContent).toContain('"repo":"pilotlight"');
    expect(callPre?.textContent).toContain('"count":2');

    // Switch to Wait-for-result card -> reveals wait time presets & response format
    const syncChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("等待完成并返回结果"));
    expect(syncChoiceBtn).toBeTruthy();
    await act(async () => {
      syncChoiceBtn?.click();
    });
    expect(dialog?.textContent).toContain("最多等待多久");

    // Switch response format to template and click human-labeled variable chip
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
    ).find((b) => b.textContent?.includes("是否成功"));
    expect(okChip).toBeTruthy();
    await act(async () => {
      okChip?.click();
    });
    await act(async () => {
      if (templateArea) setInputValue(templateArea, `${templateArea.value}}`);
    });
    expect(templateArea?.value).toBe('{"ok":{{ok}}}');

    // Switch to "Extract from third-party request" mode
    const rulesChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("从第三方请求提取"));
    expect(rulesChoiceBtn).toBeTruthy();
    await act(async () => {
      rulesChoiceBtn?.click();
    });

    // Click "count" in the sample JSON tree to automatically add an extraction rule
    const countTreeNode = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
    ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "count");
    expect(countTreeNode).toBeTruthy();
    await act(async () => {
      countTreeNode?.click();
    });

    // Live resolved preview should immediately display count: 3 from default sample payload
    const resolvedPre = dialog?.querySelector<HTMLPreElement>(
      ".pl-webhook-resolved-box .pl-webhook-preview-pre",
    );
    expect(resolvedPre?.textContent).toContain('"count": 3');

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
        entryId: "checkin",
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
        'button[aria-label="编辑 Webhook GitHub Push 同步"]',
      );
      expect(editBtn).toBeTruthy();
      await act(async () => {
        editBtn?.click();
      });

      const dialog = document.querySelector("dialog");
      expect(dialog).toBeTruthy();
      expect(dialog?.querySelectorAll(".pl-webhook-rule-row")).toHaveLength(2);

      // Start live test request capture
      const captureBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
        b.textContent?.includes("等待一条测试请求"),
      );
      expect(captureBtn).toBeTruthy();
      await act(async () => {
        captureBtn?.click();
      });
      expect(startCaptureSpy).toHaveBeenCalledWith("wh-1");
      expect(dialog?.textContent).toContain("正在等待外部发送测试请求");

      // Advance poll timer to receive captured payload
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1300);
      });
      expect(getCaptureSpy).toHaveBeenCalledWith("wh-1");
      expect(dialog?.textContent).toContain("已捕获 POST");

      // Captured field "sender.login" should appear in the clickable tree
      const loginNode = Array.from(
        dialog?.querySelectorAll<HTMLButtonElement>(".pl-webhook-tree-node") ?? [],
      ).find((b) => b.querySelector(".pl-webhook-tree-key")?.textContent === "sender.login");
      expect(loginNode).toBeTruthy();
      await act(async () => {
        loginNode?.click();
      });

      // Clicking adds a 3rd rule mapped to body.sender.login
      expect(dialog?.querySelectorAll(".pl-webhook-rule-row")).toHaveLength(3);

      // Change wait preset to 60s and save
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

    const newBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("新建 Webhook"),
    );
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    const entrySelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "checkin"),
    );
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "checkin");
    });

    // Structured parameter table with monospace JSON Schema code types (no Chinese "文本"/"数字")
    const schemaTable = dialog?.querySelector(".pl-webhook-schema-table");
    expect(schemaTable).toBeTruthy();
    const typeChips = Array.from(schemaTable?.querySelectorAll(".pl-webhook-type-chip") ?? []).map(
      (el) => el.textContent?.trim(),
    );
    expect(typeChips).toEqual(["string", "number"]);
    expect(schemaTable?.textContent).not.toContain("文本");
    expect(schemaTable?.textContent).not.toContain("数字");

    // Expand advanced overrides in passthrough mode -> auto-fill button must NOT appear
    const advBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("高级：额外字段重命名或类型转换"),
    );
    expect(advBtn).toBeTruthy();
    await act(async () => {
      advBtn?.click();
    });
    expect(dialog?.textContent).not.toContain("按脚本参数一键生成");

    // Switch to rules mode -> auto-fill button appears and leaves sourcePath empty
    const rulesChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("从第三方请求提取"));
    await act(async () => {
      rulesChoiceBtn?.click();
    });

    const autoFillBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("按脚本参数一键生成"),
    );
    expect(autoFillBtn).toBeTruthy();
    await act(async () => {
      autoFillBtn?.click();
    });

    const ruleRows = Array.from(dialog?.querySelectorAll(".pl-webhook-rule-row") ?? []);
    expect(ruleRows).toHaveLength(2);

    // Column order: source combo -> arrow -> target input; sourcePath starts empty
    const firstRowChildren = Array.from(ruleRows[0]?.children ?? []);
    expect(firstRowChildren[0]?.classList.contains("pl-webhook-source-combo")).toBe(true);
    expect(firstRowChildren[1]?.classList.contains("pl-webhook-rule-arrow")).toBe(true);
    expect(firstRowChildren[2]?.tagName).toBe("INPUT");

    const sourcePathInputs = ruleRows.map((row) =>
      row.querySelector<HTMLInputElement>(".pl-webhook-source-path"),
    );
    const targetInputs = ruleRows.map((row) =>
      row.querySelector<HTMLInputElement>('input[aria-label="写入脚本参数"]'),
    );
    expect(targetInputs.map((i) => i?.value)).toEqual(["repo", "count"]);
    expect(sourcePathInputs.map((i) => i?.value)).toEqual(["", ""]);

    // Coercion type select displays code types (auto / string / number / boolean / json)
    const typeSelect = ruleRows[0]?.querySelector<HTMLSelectElement>('select[aria-label="类型"]');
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
          label: "安卓每日巡检",
          enabled: true,
          targetKind: "device",
          targetIds: [],
          time: "09:00",
          jitter: {
            enabled: false,
            mode: "off",
            windowStart: "09:00",
            windowEnd: "09:00",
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

    const newBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("新建 Webhook"),
    );
    await act(async () => {
      newBtn?.click();
    });

    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();

    // Select multi-platform script "mobile.multi"
    const scriptSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "mobile.multi"),
    );
    expect(scriptSelect).toBeTruthy();
    await act(async () => {
      if (scriptSelect) setInputValue(scriptSelect, "mobile.multi");
    });

    // Select iOS-only entry -> locks to Device and filters device list to iPhone 15 [异常]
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
    expect(iosDeviceOpts[0]?.textContent).toContain("异常");

    // Switch to Android-only entry -> shows Pixel 8 [在线] and Old Phone [已停用], hides iPhone 15
    await act(async () => {
      if (entrySelect) setInputValue(entrySelect, "androidOnly");
    });
    const deviceSelectAfterAndroid = Array.from(dialog?.querySelectorAll("select") ?? []).find(
      (s) => Array.from(s.options).some((o) => o.value === "dev-1"),
    );
    expect(deviceSelectAfterAndroid).toBeTruthy();
    const androidDeviceOpts = Array.from(deviceSelectAfterAndroid?.options ?? []);
    expect(androidDeviceOpts.map((o) => o.value)).toEqual(["dev-1", "dev-3"]);
    expect(androidDeviceOpts[0]?.textContent).toContain("在线");
    expect(androidDeviceOpts[1]?.textContent).toContain("已停用");

    // Enabling sync return on a physical device target displays the serial-queue warning
    const syncChoiceBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button.pl-webhook-choice-card") ?? [],
    ).find((b) => b.textContent?.includes("等待完成并返回结果"));
    await act(async () => {
      syncChoiceBtn?.click();
    });
    expect(dialog?.querySelector(".pl-webhook-device-sync-warn")).toBeTruthy();

    // Switch trigger type to Schedule -> introspects step params & filters devices by step platforms
    const actionKindSelect = Array.from(dialog?.querySelectorAll("select") ?? []).find((s) =>
      Array.from(s.options).some((o) => o.value === "schedule"),
    );
    expect(actionKindSelect).toBeTruthy();
    await act(async () => {
      if (actionKindSelect) setInputValue(actionKindSelect, "schedule");
    });

    expect(dialog?.textContent).toContain("当前计划支持的参数");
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
