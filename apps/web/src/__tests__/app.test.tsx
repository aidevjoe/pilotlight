// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";

class MockEventSource {
  static instances: MockEventSource[] = [];
  private listeners = new Map<string, Array<(ev: MessageEvent) => void>>();
  onerror: ((ev: Event) => void) | null = null;
  constructor(public readonly url: string) {
    MockEventSource.instances.push(this);
  }
  addEventListener(type: string, cb: (ev: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }
  emit(type: string, data = "{}") {
    const ev = new MessageEvent(type, { data });
    for (const cb of this.listeners.get(type) ?? []) {
      cb(ev);
    }
  }
  triggerError() {
    this.onerror?.(new Event("error"));
  }
  close() {}
}

function openAuthStateResponse(): Response {
  return new Response(
    JSON.stringify({
      authRequired: false,
      authDisabled: false,
      hasAdmin: false,
      hasTokens: false,
      needsSetup: false,
      authenticated: true,
      username: null,
    }),
    { status: 200 },
  );
}

describe("@pilot/web console app", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(async () => {
    await Promise.all([
      import("../pages/DevicesPage.js"),
      import("../pages/ScriptsPage.js"),
      import("../pages/MarketPage.js"),
      import("../pages/SchedulesPage.js"),
      import("../pages/HistoryPage.js"),
      import("../pages/SettingsPage.js"),
      import("../pages/NotificationsPage.js"),
    ]);
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "zh-CN");
    window.location.hash = "";
    MockEventSource.instances = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.1.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            devices: { persistedCount: 2, activeLeases: 0 },
            scripts: { count: 1 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/devices")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                deviceId: "android:m20",
                platform: "android",
                name: "Meizu 20",
                transportAddr: "192.168.1.100:5555",
                aliases: [],
                enabled: true,
                metadata: {},
                createdAt: 1,
                updatedAt: 1,
                lease: null,
                scrcpyRunning: false,
                scrcpyViewers: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/scripts/templates")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "hello-device",
                manifest: {
                  id: "hello-device",
                  name: "Hello Device",
                  version: "1.0.0",
                  permissions: ["device.read"],
                },
                entrySource: "",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/scripts")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/config")) {
        return new Response(
          JSON.stringify({
            version: 4,
            ocr: {
              mode: "device",
              provider: "native",
              platform: { android: "inherit", ios: "inherit" },
              jpegQuality: 80,
              api: {
                url: "",
                headers: {},
                timeoutMs: 8000,
                coordSpace: "auto",
                maxResponseBytes: 16777216,
                hasApiKey: false,
                hasAppCode: false,
                hasSecretKey: false,
              },
            },
            scrcpy: {
              mode: "on_demand",
              preconnectLeadSeconds: 180,
              releaseIdleSeconds: 600,
              policyIntervalSeconds: 2,
              idleReleaseDelaySeconds: 60,
              manualHoldTtlSeconds: 600,
              deviceLeaseCountsAsHold: true,
              maxSize: 960,
              maxFps: 24,
              videoBitRate: 2_000_000,
              iFrameInterval: 4,
              clipboardSync: true,
              turnScreenOffOnConnect: true,
              powerOffOnClose: true,
              autoUnlock: true,
              screenGuard: true,
              screenGuardInterval: 5,
              screenGuardHold: 30,
            },
            iosCast: { mode: "poll", autoUnlock: true, autoLockAfterRun: true },
            console: {
              host: "127.0.0.1",
              port: 8765,
            },
            patrol: {
              enabled: true,
            },
            scriptGateway: {
              maxCallsPerSecond: 120,
              maxCallsTotal: 5000,
              maxLogEntries: 5000,
              httpMaxTimeoutMs: 60_000,
              allowProxyFakeIp: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/assets")) {
        return new Response(JSON.stringify({ assetsDir: "/assets", allValid: true, items: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/auth/state")) {
        return new Response(
          JSON.stringify({
            authRequired: true,
            authDisabled: false,
            hasAdmin: true,
            hasTokens: false,
            needsSetup: false,
            authenticated: true,
            username: "admin",
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/auth/tokens")) {
        return new Response(JSON.stringify({ authRequired: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });

    globalThis.fetch = mockFetch as unknown as typeof fetch;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders dashboard KPIs, navigates across 6 workspaces & sub-tabs, toggles theme, and returns to login on 401", async () => {
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("Pilotlight");
    expect(container.textContent).toContain("已安装脚本");
    expect(container.textContent).toContain("Meizu 20");
    // Dashboard device cards provide 投屏 + 去运行 shortcuts instead of 巡检 button
    expect(
      Array.from(container.querySelectorAll("button")).some((b) => b.textContent?.includes("投屏")),
    ).toBe(true);
    expect(
      Array.from(container.querySelectorAll("button")).some((b) =>
        b.textContent?.includes("去运行"),
      ),
    ).toBe(true);
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (b) => b.textContent?.trim() === "巡检",
      ),
    ).toBe(false);
    // Topbar no longer shows redundant global device switcher
    expect(container.querySelector('select[aria-label="当前焦点设备"]')).toBeNull();
    // Sidebar shows 5+1 streamlined workspaces
    expect(container.textContent).toContain("概览");
    expect(container.textContent).toContain("设备控台");
    expect(container.textContent).toContain("脚本中心");
    expect(container.textContent).toContain("定时计划");
    expect(container.textContent).toContain("运行记录");
    expect(container.textContent).toContain("设置");

    // Navigate to Devices split-screen workbench
    const devicesBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("设备控台"));
    expect(devicesBtn).toBeDefined();
    await act(async () => {
      devicesBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("192.168.1.100:5555");
    expect(container.textContent).toContain("快捷运行 (Meizu 20)");
    expect(container.textContent).toContain("运行日志");
    expect(container.textContent).toContain("Logcat");

    // Navigate to Schedules workspace
    const schedulesBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("定时计划"));
    await act(async () => {
      schedulesBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("定时计划");

    // Navigate to Automation workspace -> open Market & Dev sub-tabs
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("脚本中心"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("脚本库");

    const marketTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("脚本市场"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      marketTabBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("已订阅市场源");

    const devTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("开发工具"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      devTabBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("设备与屏幕体检示例");

    // Navigate to Settings workspace -> verify left-nav sections (general, casting, recognition, security, notifications)
    const settingsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("设置"));
    await act(async () => {
      settingsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("界面偏好");
    expect(container.textContent).toContain("后台调度");

    const castingSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("设备投屏"),
    ) as HTMLButtonElement | undefined;
    expect(castingSubTab).toBeDefined();
    await act(async () => {
      castingSubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("自动解锁");
    expect(container.textContent).toContain("结束后自动锁屏");
    expect(container.textContent).toContain("Swipt App");

    const recognitionSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("视觉识别"),
    ) as HTMLButtonElement | undefined;
    expect(recognitionSubTab).toBeDefined();
    await act(async () => {
      recognitionSubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    // OCR 后端切换：端口等由项目内部固定，不暴露给用户
    expect(container.textContent).toContain("文字识别 (OCR)");
    expect(container.textContent).toContain("默认后端");
    expect(container.textContent).not.toContain("端侧 OCR Service 参数");
    // 端侧模式下不展示 OCR API 接入区
    expect(container.textContent).not.toContain("OCR API 接入");

    const securitySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("安全组件"),
    ) as HTMLButtonElement | undefined;
    expect(securitySubTab).toBeDefined();
    await act(async () => {
      securitySubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("端侧核心组件校验");

    const notifySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("消息通知"),
    ) as HTMLButtonElement | undefined;
    expect(notifySubTab).toBeDefined();
    await act(async () => {
      notifySubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("消息推送");

    // Toggle theme dark <-> light
    const themeBtn = container.querySelector(
      'button[aria-label="切换明暗主题"]',
    ) as HTMLButtonElement | null;
    expect(themeBtn).toBeTruthy();
    const prevTheme = document.documentElement.dataset.theme;
    await act(async () => {
      themeBtn?.click();
    });
    expect(document.documentElement.dataset.theme).not.toBe(prevTheme);

    // 401 event returns to admin login screen
    await act(async () => {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    });
    expect(container.textContent).toContain("登录 Pilotlight 控制台");
  });

  it("toggles visible theme on the very first click when theme preference is system and OS prefers dark", async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(prefers-color-scheme: dark)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    try {
      await act(async () => {
        root.render(<App />);
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      expect(localStorage.getItem("pilot.theme")).toBe("system");
      expect(document.documentElement.dataset.theme).toBe("dark");

      const themeBtn = container.querySelector(
        'button[aria-label="切换明暗主题"]',
      ) as HTMLButtonElement | null;
      expect(themeBtn).toBeTruthy();
      expect(themeBtn?.title).toBe("切换到日间主题");

      // First click immediately switches dark -> light
      await act(async () => {
        themeBtn?.click();
      });
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(localStorage.getItem("pilot.theme")).toBe("light");
      expect(themeBtn?.title).toBe("切换到暗黑主题");

      // Second click switches light -> dark
      await act(async () => {
        themeBtn?.click();
      });
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(localStorage.getItem("pilot.theme")).toBe("dark");
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("runs parameterized scripts directly with defaults, opens ScriptParamsForm on 参数 button, and retains Monitor Dock logs after finish", async () => {
    let runPostCalls = 0;
    let activeNow = true;
    const customFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.1.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: activeNow
              ? [
                  {
                    runId: "run-keep-1",
                    targetKind: "device",
                    targetId: "android:m20",
                    runKind: "script",
                    label: "脚本：参数示例脚本",
                    dryRun: false,
                    startedAt: 1000,
                    currentStepIndex: 0,
                    steps: [],
                  },
                ]
              : [],
            devices: { persistedCount: 1, activeLeases: activeNow ? 1 : 0 },
            scripts: { count: 0 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/devices")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                deviceId: "android:m20",
                platform: "android",
                name: "Meizu 20",
                transportAddr: "192.168.1.100:5555",
                aliases: [],
                enabled: true,
                metadata: {},
                createdAt: 1,
                updatedAt: 1,
                lease: null,
                scrcpyRunning: false,
                scrcpyViewers: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts") {
        return new Response(
          JSON.stringify({
            items: [
              {
                scriptId: "demo.param",
                name: "参数示例脚本",
                version: "1.0.0",
                runtime: "L2-subprocess",
                sourceCode: "",
                manifest: {
                  scriptId: "demo.param",
                  name: "参数示例脚本",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["device.read"],
                },
                params: {
                  type: "object",
                  properties: {
                    maxSteps: {
                      type: "integer",
                      title: "最大步数",
                      placeholder: "5",
                      default: 5,
                    },
                    keyword: {
                      type: "string",
                      title: "关键词",
                      placeholder: "例如：签到",
                    },
                    dryRun: {
                      type: "boolean",
                      title: "仅演练",
                      default: true,
                    },
                  },
                },
                enabled: true,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts/demo.param/run" && init?.method === "POST") {
        runPostCalls += 1;
        return new Response(
          JSON.stringify({
            item: {
              runId: "run-keep-1",
              deviceId: "android:m20",
              runKind: "script",
              label: "脚本：参数示例脚本",
              dryRun: false,
              startedAt: 1000,
              steps: [],
            },
          }),
          { status: 202 },
        );
      }
      if (url.startsWith("/api/runs?")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                runId: "run-keep-1",
                deviceId: "android:m20",
                runKind: "script",
                label: "脚本：参数示例脚本",
                status: "success",
                startedAt: 1000,
                finishedAt: 4000,
                summary: { ok: true, steps: [] },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/runs/run-keep-1/frames/3")) {
        return new Response(
          JSON.stringify({
            item: {
              frameSeq: 3,
              capturedAt: 1733240999000,
              packageName: "com.example.shopapp",
              source: "mixed",
              screenSize: "1206x2622",
              nodeCount: 1,
              nodes: [
                {
                  text: "示例目标节点",
                  source: "ocr",
                  bounds: [100, 200, 300, 260],
                  score: 0.99,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/logs?")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                seq: 12,
                ts: 1733241000000,
                level: "info",
                kind: "decision",
                message: "日志已保留",
                reason: "已完成检查",
                meta: { matchRule: "check-ok" },
                frameSeq: 3,
                targetKind: "device",
                targetId: "android:m20",
                runId: "run-keep-1",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/market/sources")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "local-src",
                name: "本地脚本源",
                kind: "local",
                location: "/tmp/my-scripts",
                enabled: true,
                updatedAt: 1,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/market/search")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                sourceId: "local-src",
                sourceName: "本地脚本源",
                sourceKind: "local",
                entry: {
                  id: "demo.param",
                  name: "参数示例脚本",
                  version: "1.1.0",
                  description: "覆盖安装提示测试",
                  author: "me",
                  sha256: "abc",
                  permissions: ["device.read"],
                  updatedAt: "2026-12-03",
                },
                audit: {
                  riskLevel: "low",
                  normalPermissions: ["device.read"],
                  sensitivePermissions: [],
                  requiresConfirmation: false,
                  reasons: [],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("快速开始");
    expect(container.textContent).toContain("进度 2/3");
    const fullSteps = Array.from(container.querySelectorAll<HTMLElement>(".pl-onboard-step"));
    expect(fullSteps).toHaveLength(3);
    expect(fullSteps[0]?.dataset.state).toBe("done");
    expect(fullSteps[0]?.textContent).toContain("连接首台设备");
    expect(fullSteps[1]?.dataset.state).toBe("active");
    expect(fullSteps[1]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("2");
    expect(fullSteps[1]?.textContent).toContain("安装或导入脚本");

    // 1. Open 实时监视 while run is active -> transition run to finished -> Monitor Dock keeps finished run & logs
    const monitorBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("实时监视"),
    );
    expect(monitorBtn).toBeDefined();
    await act(async () => {
      monitorBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("实时监视");

    activeNow = false;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2100));
    });
    expect(container.textContent).toContain("本次任务日志");
    expect(container.textContent).toContain("决策");
    expect(container.textContent).toContain("详情");
    expect(container.textContent).toContain("日志已保留");
    expect(container.textContent).not.toContain("当前没有正在运行的任务");

    // Expand 详情 and assert structured OCR/UI snapshot lazy-loads & renders
    const evidenceToggle = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("详情"),
    );
    expect(evidenceToggle).toBeDefined();
    await act(async () => {
      evidenceToggle?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("OCR + 控件树");
    expect(container.textContent).toContain("示例目标节点");

    const closeMonitorBtn = container.querySelector(
      'button[aria-label="关闭实时监视"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      closeMonitorBtn?.click();
    });

    // 2. Open 脚本中心: clicking 立即运行 starts directly without popup; clicking 参数 opens modal
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("脚本中心"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("执行目标 (1/1)");
    expect(container.querySelector('button[aria-label="卸载 参数示例脚本"]')).toBeTruthy();

    const directRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("立即运行"),
    );
    expect(directRunBtn).toBeDefined();
    await act(async () => {
      directRunBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(runPostCalls).toBe(1);
    expect(container.textContent).not.toContain("配置参数并运行");

    const adjustParamsBtn = container.querySelector(
      'button[aria-label="调整 参数示例脚本 参数"]',
    ) as HTMLButtonElement | null;
    expect(adjustParamsBtn).toBeTruthy();
    await act(async () => {
      adjustParamsBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("运行参数");
    expect(container.textContent).toContain("最大步数");
    expect(container.textContent).toContain("仅演练");
    expect(container.querySelector('input[type="number"]')?.getAttribute("placeholder")).toBe("5");
    expect(container.querySelector('input[placeholder="例如：签到"]')).toBeTruthy();
    expect(container.textContent).toContain("执行目标:");
    expect(container.textContent).toContain("保存");

    // 3. Close modal, select script for batch queue (without dryRun checkbox), and save directly as schedule draft
    const closeParamBtn = container.querySelector<HTMLButtonElement>(
      'dialog button[aria-label="关闭"]',
    );
    await act(async () => {
      closeParamBtn?.click();
    });

    const checkbox = container.querySelector(
      'input[aria-label="选择 参数示例脚本"]',
    ) as HTMLInputElement | null;
    expect(checkbox).toBeTruthy();
    await act(async () => {
      checkbox?.click();
    });
    expect(container.textContent).toContain("已选 1 项任务");
    expect(container.textContent).not.toContain("仅演练不点击");

    const saveSchedBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("存为定时计划"),
    );
    expect(saveSchedBtn).toBeDefined();
    await act(async () => {
      saveSchedBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("新建定时计划");
    expect(container.textContent).toContain("选择执行的脚本任务 (1)");

    // 4. Market overwrite confirmation dialog when installing same script ID from local source
    const schedCancelBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "取消",
    );
    await act(async () => {
      schedCancelBtn?.click();
    });
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const marketTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("脚本市场"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      marketTabBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    const upgradeBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("一键升级"),
    );
    expect(upgradeBtn).toBeDefined();
    await act(async () => {
      upgradeBtn?.click();
    });
    expect(container.textContent).toContain("确认覆盖已安装脚本？");
  });

  it("renders 3-column device workbench, truncates running bar, and shares interactive DeviceScreenConsole with single lock/power toggle", async () => {
    let iosLocked = false;
    let iosManualLocked = false;
    let swiptLockCalls = 0;
    let swiptUnlockCalls = 0;

    const customFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.includes("/swipt/state")) {
        return new Response(
          JSON.stringify({
            supported: true,
            deviceId: "ios:joes",
            screenOn: !iosLocked,
            locked: iosLocked,
            isAwake: !iosLocked,
            manualLocked: iosManualLocked,
            updatedAt: Date.now(),
          }),
          { status: 200 },
        );
      }
      if (url.includes("/swipt/lock")) {
        swiptLockCalls += 1;
        iosLocked = true;
        iosManualLocked = true;
        return new Response(
          JSON.stringify({
            ok: true,
            deviceId: "ios:joes",
            locked: true,
            manualLocked: true,
            isAwake: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/swipt/unlock")) {
        swiptUnlockCalls += 1;
        iosLocked = false;
        iosManualLocked = false;
        return new Response(
          JSON.stringify({
            ok: true,
            deviceId: "ios:joes",
            wasLocked: true,
            unlocked: true,
            manualLocked: false,
            isAwake: true,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/scrcpy/screen-state")) {
        return new Response(
          JSON.stringify({
            supported: true,
            deviceId: "android:m20",
            screenOn: true,
            awake: true,
            locked: false,
            known: true,
            guardEnabled: true,
            manualOnUntil: 0,
            note: "",
            recoveries: 0,
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.1.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [
              {
                runId: "run-ios-1",
                targetKind: "device",
                targetId: "ios:joes",
                runKind: "script",
                label: "脚本：iOS 示例脚本",
                dryRun: false,
                startedAt: 1000,
                currentStepIndex: 0,
                steps: [],
              },
            ],
            devices: { persistedCount: 2, activeLeases: 1 },
            scripts: { count: 1 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/devices")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                deviceId: "android:m20",
                platform: "android",
                name: "Meizu 20",
                transportAddr: "192.168.1.100:5555",
                aliases: [],
                enabled: true,
                metadata: {},
                createdAt: 1,
                updatedAt: 1,
                lease: {
                  deviceId: "android:m20",
                  ownerLabel: "运行中 · 脚本：示例·自动化套件·示例子任务A",
                  token: "t1",
                  acquiredAt: 1,
                  expiresAt: 999999999,
                },
                scrcpyRunning: false,
                scrcpyViewers: 0,
              },
              {
                deviceId: "ios:joes",
                platform: "ios",
                name: "Test-iPhone",
                transportAddr: "http://127.0.0.1:8080",
                aliases: [],
                enabled: true,
                metadata: {},
                createdAt: 1,
                updatedAt: 1,
                lease: null,
                scrcpyRunning: false,
                scrcpyViewers: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts") {
        return new Response(
          JSON.stringify({
            items: [
              {
                scriptId: "demo.quick",
                name: "示例 · 自动化套件",
                version: "1.0.0",
                runtime: "L2-subprocess",
                sourceCode: "",
                manifest: {
                  scriptId: "demo.quick",
                  name: "示例 · 自动化套件",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["device.read"],
                },
                enabled: true,
                installedAt: 1,
                updatedAt: 1,
                platforms: ["android", "ios"],
                targetApp: { packageName: "com.example.shopapp", name: "示例应用" },
                entries: [
                  {
                    id: "demo-subtask",
                    name: "示例子任务B",
                    enabled: true,
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/config") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            version: 4,
            ocr: {
              mode: "device",
              provider: "native",
              platform: { android: "inherit", ios: "inherit" },
              jpegQuality: 80,
              api: {
                url: "",
                headers: {},
                timeoutMs: 8000,
                coordSpace: "auto",
                maxResponseBytes: 16777216,
                hasApiKey: false,
                hasAppCode: false,
                hasSecretKey: false,
              },
            },
            scrcpy: {
              mode: "on_demand",
              preconnectLeadSeconds: 180,
              releaseIdleSeconds: 600,
              policyIntervalSeconds: 2,
              idleReleaseDelaySeconds: 60,
              manualHoldTtlSeconds: 600,
              deviceLeaseCountsAsHold: true,
              maxSize: 960,
              maxFps: 24,
              videoBitRate: 2_000_000,
              iFrameInterval: 4,
              clipboardSync: true,
              turnScreenOffOnConnect: true,
              powerOffOnClose: true,
              autoUnlock: true,
              screenGuard: true,
              screenGuardInterval: 5,
              screenGuardHold: 30,
            },
            iosCast: { mode: "poll", autoUnlock: true, autoLockAfterRun: true },
            console: {
              host: "127.0.0.1",
              port: 8765,
            },
            patrol: { enabled: true },
            scriptGateway: {
              maxCallsPerSecond: 120,
              maxCallsTotal: 5000,
              maxLogEntries: 5000,
              httpMaxTimeoutMs: 60_000,
              allowProxyFakeIp: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/runs")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                runId: "run-android-last",
                deviceId: "android:m20",
                runKind: "script",
                label: "脚本：示例 · 自动化套件 · 示例子任务B",
                status: "success",
                startedAt: 1000,
                finishedAt: 5000,
                summary: { ok: true, steps: [] },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/logs")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                seq: 101,
                ts: 1733241000000,
                level: "info",
                kind: "action",
                message: "点击 确认按钮",
                reason: "匹配到目标控件",
                meta: { scriptId: "demo.quick", entryId: "demo-subtask" },
                targetKind: "device",
                targetId: "android:m20",
                runId: "run-android-last",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/assets")) {
        return new Response(JSON.stringify({ assetsDir: "/assets", allValid: true, items: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/auth/tokens")) {
        return new Response(JSON.stringify({ authRequired: false, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 进入设备控台，验证三栏结构与防溢出条
    const devicesNav = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("设备控台"));
    await act(async () => {
      devicesNav?.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(container.querySelector(".pl-split-workbench")).toBeTruthy();
    expect(container.querySelector(".pl-workbench-rail")).toBeTruthy();
    expect(container.querySelector(".pl-device-stage-col")).toBeTruthy();
    expect(container.querySelector(".pl-device-logs-col")).toBeTruthy();
    expect(container.querySelector(".pl-device-list-card")?.textContent).toContain("设备 (2)");
    expect(container.querySelector(".pl-device-list-card")?.textContent).toContain("添加");
    expect(container.querySelector(".pl-stage-header")).toBeTruthy();
    expect(container.querySelector(".pl-console-bar")).toBeTruthy();
    expect(container.querySelector(".pl-device-running-bar")?.textContent).toContain(
      "示例·自动化套件·示例子任务A",
    );
    expect(container.textContent).toContain("快捷运行 (Meizu 20)");
    expect(container.querySelector(".pl-quickrun-group-title")?.textContent).toBe(
      "示例 · 自动化套件",
    );
    expect(container.querySelector(".pl-quickrun-group-head")?.textContent).toContain("示例应用");
    expect(container.querySelector(".pl-quickrun-row-name")?.textContent).toBe("示例子任务B");
    expect(container.textContent).not.toContain("发送文本到手机剪贴板");
    expect(container.textContent).not.toContain("发送并粘贴");

    // 右栏单一脚本流默认隐藏每行重复的 scriptId 胶囊，切换日志级别为「全部」后保留紧凑视图并持久化筛选
    const logsCol = container.querySelector(".pl-device-logs-col");
    expect(logsCol?.textContent).toContain("点击 确认按钮");
    expect(logsCol?.textContent).not.toContain("demo.quick:demo-subtask");
    const levelTrigger = logsCol?.querySelector('button[aria-label="日志级别筛选"]') as
      | HTMLButtonElement
      | null
      | undefined;
    expect(levelTrigger).toBeTruthy();
    await act(async () => {
      levelTrigger?.click();
    });
    const debugOption = Array.from(
      logsCol?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    ).find((b) => b.textContent?.includes("全部"));
    expect(debugOption).toBeDefined();
    await act(async () => {
      debugOption?.click();
    });
    expect(levelTrigger?.textContent).toContain("全部");
    expect(logsCol?.textContent).not.toContain("demo.quick:demo-subtask");
    expect(window.localStorage.getItem("pl.logs.levelFilter")).toBe("debug");

    // 投屏顶栏不显示编辑和删除按钮，诊断收口在调试工具菜单内；编辑与删除入口收口在左侧设备列表卡片与编辑弹窗
    const stageActions = container.querySelector(".pl-stage-actions");
    const toolboxBtn = stageActions?.querySelector<HTMLButtonElement>(
      'button[aria-label="调试工具"]',
    );
    expect(toolboxBtn).toBeTruthy();
    expect(stageActions?.textContent).not.toContain("编辑");
    expect(stageActions?.textContent).not.toContain("删除");
    await act(async () => {
      toolboxBtn?.click();
    });
    expect(stageActions?.querySelector(".pl-toolbox-menu")?.textContent).toContain("诊断");
    await act(async () => {
      toolboxBtn?.click();
    });

    // Android 仅显示单个熄屏/亮屏切换按钮（亮屏态只显示“熄屏”）
    const androidConsoleBtns = Array.from(
      container.querySelectorAll(".pl-screen-console button"),
    ).map((b) => b.textContent?.trim() ?? "");
    expect(androidConsoleBtns).toContain("熄屏");
    expect(androidConsoleBtns).not.toContain("亮屏");

    // 验证左侧设备列表卡片直接提供编辑与删除按钮，点击编辑可见测试连接与删除设备
    const editBtn = container.querySelector(
      'button[aria-label="编辑 Meizu 20"]',
    ) as HTMLButtonElement | null;
    expect(editBtn).toBeTruthy();
    expect(container.querySelector('button[aria-label="删除 Meizu 20"]')).toBeTruthy();
    await act(async () => {
      editBtn?.click();
    });
    expect(container.textContent).toContain("测试连接");
    expect(container.textContent).toContain("删除设备");
    const cancelEditBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "取消",
    );
    await act(async () => {
      cancelEditBtn?.click();
    });

    // 切换到 iOS 设备，验证单一锁屏/解锁按钮根据状态切换 + 独立任务状态条
    const iosItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-device-list-item button"),
    ).find((b) => b.textContent?.includes("Test-iPhone"));
    expect(iosItem).toBeDefined();
    await act(async () => {
      iosItem?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.querySelector(".pl-log-run-banner")?.textContent).toContain(
      "脚本：iOS 示例脚本",
    );

    const getIosConsoleButtons = () =>
      Array.from(container.querySelectorAll(".pl-screen-console button")).map(
        (b) => b.textContent?.trim() ?? "",
      );
    expect(getIosConsoleButtons()).toContain("锁屏");
    expect(getIosConsoleButtons()).not.toContain("解锁");

    const lockBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-screen-console button"),
    ).find((b) => b.textContent?.includes("锁屏"));
    await act(async () => {
      lockBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(swiptLockCalls).toBe(1);
    expect(getIosConsoleButtons()).toContain("解锁");
    expect(getIosConsoleButtons()).not.toContain("锁屏");
    expect(container.textContent).toContain("已手动锁屏");

    const unlockBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-screen-console button"),
    ).find((b) => b.textContent?.includes("解锁"));
    await act(async () => {
      unlockBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(swiptUnlockCalls).toBe(1);
    expect(getIosConsoleButtons()).toContain("锁屏");

    // 验证监视舱共用共享交互式控件与“操控中 / 防误触”切换
    const openMonitorBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("运行中"),
    );
    await act(async () => {
      openMonitorBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("实时监视");
    const dockDialog = container.querySelector("dialog.pl-monitor-modal");
    expect(dockDialog?.querySelector(".pl-monitor-runbar")).toBeTruthy();
    expect(dockDialog?.querySelector(".pl-monitor-stage-card")).toBeTruthy();
    expect(dockDialog?.textContent).toContain("脚本");
    expect(dockDialog?.textContent).toContain("打开设备控台");
    expect(dockDialog?.querySelector(".pl-screen-console")).toBeTruthy();
    const touchToggle = Array.from(
      dockDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((b) => b.textContent?.includes("操控中"));
    expect(touchToggle).toBeDefined();
    await act(async () => {
      touchToggle?.click();
    });
    expect(dockDialog?.textContent).toContain("防误触");
  });

  it("shows confirmation dialog before installing or reinstalling a dev template", async () => {
    let installed = false;
    const installCalls: string[] = [];

    const customFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.1.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            devices: { persistedCount: 0, activeLeases: 0 },
            scripts: { count: installed ? 1 : 0 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts/templates/install" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { templateId?: string };
        if (body.templateId) installCalls.push(body.templateId);
        installed = true;
        return new Response(
          JSON.stringify({
            item: {
              scriptId: "hello-device",
              name: "Hello Device",
              version: "1.0.0",
              runtime: "L2-subprocess",
              sourceCode: "",
              manifest: {
                scriptId: "hello-device",
                name: "Hello Device",
                version: "1.0.0",
                entry: "index.ts",
                permissions: ["device.read"],
              },
              enabled: true,
              createdAt: 1,
              updatedAt: 1,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/scripts/templates")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "hello-device",
                manifest: {
                  id: "hello-device",
                  name: "Hello Device",
                  version: "1.0.0",
                  permissions: ["device.read"],
                },
                entrySource: "",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts") {
        return new Response(
          JSON.stringify({
            items: installed
              ? [
                  {
                    scriptId: "hello-device",
                    name: "Hello Device",
                    version: "1.0.0",
                    runtime: "L2-subprocess",
                    sourceCode: "",
                    manifest: {
                      scriptId: "hello-device",
                      name: "Hello Device",
                      version: "1.0.0",
                      entry: "index.ts",
                      permissions: ["device.read"],
                    },
                    enabled: true,
                    createdAt: 1,
                    updatedAt: 1,
                  },
                ]
              : [],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/config")) {
        return new Response(
          JSON.stringify({
            version: 4,
            ocr: {
              mode: "device",
              provider: "native",
              platform: { android: "inherit", ios: "inherit" },
              jpegQuality: 80,
              api: {
                url: "",
                headers: {},
                timeoutMs: 8000,
                coordSpace: "auto",
                maxResponseBytes: 16777216,
                hasApiKey: false,
                hasAppCode: false,
                hasSecretKey: false,
              },
            },
            scrcpy: {
              mode: "on_demand",
              preconnectLeadSeconds: 180,
              releaseIdleSeconds: 600,
              policyIntervalSeconds: 2,
              idleReleaseDelaySeconds: 60,
              manualHoldTtlSeconds: 600,
              deviceLeaseCountsAsHold: true,
              maxSize: 960,
              maxFps: 24,
              videoBitRate: 2_000_000,
              iFrameInterval: 4,
              clipboardSync: true,
              turnScreenOffOnConnect: true,
              powerOffOnClose: true,
              autoUnlock: true,
              screenGuard: true,
              screenGuardInterval: 5,
              screenGuardHold: 30,
            },
            iosCast: { mode: "poll", autoUnlock: true, autoLockAfterRun: true },
            console: { host: "127.0.0.1", port: 8765 },
            patrol: { enabled: true },
            scriptGateway: {
              maxCallsPerSecond: 120,
              maxCallsTotal: 5000,
              maxLogEntries: 5000,
              httpMaxTimeoutMs: 60_000,
              allowProxyFakeIp: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/assets")) {
        return new Response(JSON.stringify({ assetsDir: "/assets", allValid: true, items: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/auth/tokens")) {
        return new Response(JSON.stringify({ authRequired: false, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 进入脚本中心 -> 开发工具
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("脚本中心"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const devTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("开发工具"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      devTabBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 首次点击「安装模板」应弹出二次确认弹窗，未确认前不发起安装请求
    const installBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("安装模板"),
    );
    expect(installBtn).toBeDefined();
    await act(async () => {
      installBtn?.click();
    });
    expect(installCalls).toHaveLength(0);
    expect(container.textContent).toContain("确认安装示例模板？");
    expect(container.textContent).toContain("device.read");

    // 点击「确认安装」后才真正调用接口
    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "确认安装",
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(installCalls).toEqual(["hello-device"]);

    // 切回开发工具后，已安装的模板显示「已安装」与「重新安装」，点击弹出覆盖确认弹窗
    const devTabBtn2 = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("开发工具"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      devTabBtn2?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("已安装");
    const reinstallBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("重新安装"),
    );
    expect(reinstallBtn).toBeDefined();
    await act(async () => {
      reinstallBtn?.click();
    });
    expect(installCalls).toHaveLength(1);
    expect(container.textContent).toContain("确认覆盖安装示例模板？");
  });

  it("0 设备环境下编写新脚本默认启用 Headless 模式并支持切换设备/无设备模板", async () => {
    const customFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.3.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            queuedRuns: [],
            devices: { persistedCount: 0, activeLeases: 0 },
            scripts: { count: 0 },
            headless: { activeCount: 0, queuedCount: 0, maxConcurrency: 4 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/devices")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/scripts")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/runs")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/schedules")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 进入脚本中心
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("脚本中心"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 0 设备时目标设备提示应明确说明 Headless 脚本可直接运行
    expect(container.textContent).toContain("暂无已登记设备（Headless 脚本可直接运行）");

    // 打开「新脚本」弹窗
    const newScriptBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("新脚本"),
    );
    expect(newScriptBtn).toBeDefined();
    await act(async () => {
      newScriptBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 默认应为 Headless 模式：无「分屏联调」按钮，「保存并试运行」可用
    expect(container.textContent).toContain("Headless");
    expect(
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("分屏联调"),
      ),
    ).toBeUndefined();
    const dryRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("保存并演练"),
    ) as HTMLButtonElement | undefined;
    expect(dryRunBtn).toBeDefined();
    expect(dryRunBtn?.disabled).toBe(false);

    // 切换到「基础信息与权限」标签页：隐藏 Android 包名 / iOS Bundle ID，显示无设备推荐权限与仅设备标记
    const metaTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("基础信息与权限"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      metaTab?.click();
    });
    expect(container.textContent).not.toContain("Android 包名");
    expect(container.textContent).not.toContain("iOS Bundle ID");
    expect(container.textContent).toContain("所属服务 / 分组（可选）");
    expect(container.textContent).toContain("套用推荐权限");
    expect(container.textContent).toContain("仅设备可用权限 (4)");

    // 切换为「设备脚本」模式：恢复「分屏联调」按钮与 Android 包名字段，0 设备下「保存并试运行」变为禁用
    const deviceModeBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "设备",
    );
    expect(deviceModeBtn).toBeDefined();
    await act(async () => {
      deviceModeBtn?.click();
    });
    expect(container.textContent).toContain("Android 包名");
    expect(
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("分屏联调"),
      ),
    ).toBeDefined();
    const dryRunBtnAfter = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("保存并演练"),
    ) as HTMLButtonElement | undefined;
    expect(dryRunBtnAfter?.disabled).toBe(true);
  });

  it("0 设备环境下 Headless 脚本默认不自动巡检，支持显式勾选开启、立即巡检、批量执行与查看日志提示", async () => {
    const patrolBodies: unknown[] = [];
    const runBodies: unknown[] = [];
    let boundTargets: string[] = [];
    const customFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.3.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            queuedRuns: [],
            devices: { persistedCount: 0, activeLeases: 0 },
            scripts: { count: 1 },
            headless: { activeCount: 0, queuedCount: 0, maxConcurrency: 4 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/devices")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url === "/api/scripts" && method === "GET") {
        return new Response(
          JSON.stringify({
            items: [
              {
                scriptId: "headless.monitor",
                name: "接口监控告警",
                version: "1.0.0",
                sourceCode: "",
                manifest: {
                  id: "headless.monitor",
                  name: "接口监控告警",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["http.outbound", "kv.rw"],
                },
                platforms: ["headless"],
                triggerMode: "cooldown",
                targetDevices: boundTargets,
                enabled: true,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/scripts/headless.monitor/devices" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { deviceIds?: string[] };
        boundTargets = Array.isArray(body.deviceIds) ? body.deviceIds : [];
        return new Response(
          JSON.stringify({ scriptId: "headless.monitor", targetDevices: boundTargets }),
          { status: 200 },
        );
      }
      if (url === "/api/runs/patrol" && method === "POST") {
        patrolBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            item: {
              runId: "run_patrol_headless_1",
              status: "running",
              targetKind: "headless",
              targetId: "headless:default",
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/runs/start" && method === "POST") {
        runBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            item: {
              runId: "run_batch_headless_1",
              status: "running",
              targetKind: "headless",
              targetId: "headless:default",
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/runs")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/schedules")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 进入脚本中心
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("脚本中心"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 新装未绑定的纯 Headless 冷却脚本默认展示「未启用自动巡检」，点击详情抽屉勾选 Headless 后才变为「自动巡检：Headless」
    expect(container.textContent).toContain("未启用自动巡检");
    expect(container.textContent).not.toContain("自动巡检：Headless");

    const openDetailBadge = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-badge-btn"),
    ).find((b) => b.textContent?.includes("未启用自动巡检"));
    expect(openDetailBadge).toBeDefined();
    await act(async () => {
      openDetailBadge?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const headlessChip = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "Headless",
    );
    expect(headlessChip).toBeDefined();
    await act(async () => {
      headlessChip?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(boundTargets).toEqual(["headless:default"]);
    expect(container.textContent).toContain("自动巡检：Headless");

    // 点击顶部「立即巡检」应发起 targetKind: "headless" 请求，且 Toast 按钮为「查看日志」而非「查看画面」
    const patrolBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("立即巡检"),
    );
    expect(patrolBtn).toBeDefined();
    await act(async () => {
      patrolBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(patrolBodies).toEqual([{ targetKind: "headless", targetId: "headless:default" }]);
    expect(container.textContent).toContain("查看日志");
    expect(container.textContent).not.toContain("查看画面");

    // 勾选脚本并通过批量栏「立即执行」应发起 targetKind: "headless" 批量队列
    const selectCheckbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label*="接口监控告警"]',
    );
    expect(selectCheckbox).not.toBeNull();
    await act(async () => {
      selectCheckbox?.click();
    });
    const batchRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("立即批量执行"),
    ) as HTMLButtonElement | undefined;
    expect(batchRunBtn).toBeDefined();
    expect(batchRunBtn?.disabled).toBe(false);
    await act(async () => {
      batchRunBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(runBodies).toHaveLength(1);
    expect(runBodies[0]).toMatchObject({
      targetKind: "headless",
      targetId: "headless:default",
      steps: [{ activityId: "script:headless.monitor" }],
    });
  });

  it("fails closed when /api/auth/state is unreachable and recovers on retry", async () => {
    let authAvailable = false;
    let protectedCalls = 0;
    const customFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        if (!authAvailable) {
          return new Response(JSON.stringify({ error: "service unavailable" }), { status: 503 });
        }
        return openAuthStateResponse();
      }
      protectedCalls += 1;
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.3.0",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            devices: { persistedCount: 0, activeLeases: 0 },
            scripts: { count: 0 },
            assets: { dir: "/assets", allValid: true },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("无法验证控制台鉴权状态");
    expect(container.textContent).not.toContain("已安装脚本");
    expect(protectedCalls).toBe(0);

    authAvailable = true;
    const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("重新检查"),
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("已安装脚本");
    expect(protectedCalls).toBeGreaterThan(0);
  });

  it("hides device/casting/recognition/device-assets UI in PILOT_MODE=headless and makes zero /api/devices or /api/assets requests", async () => {
    let assetsRequests = 0;
    let devicesRequests = 0;
    const customFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/devices")) {
        devicesRequests += 1;
        return new Response(JSON.stringify({ error: "DEVICE_MODULE_DISABLED" }), { status: 501 });
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.3.0",
            mode: "headless",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            queuedRuns: [],
            devices: { enabled: false, persistedCount: 0, activeLeases: 0 },
            scripts: { count: 0 },
            headless: { activeCount: 0, queuedCount: 0, maxConcurrency: 4 },
            assets: { dir: "/app/assets", allValid: false, required: false },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/assets")) {
        assetsRequests += 1;
        return new Response(
          JSON.stringify({
            assetsDir: "/app/assets",
            mode: "headless",
            required: false,
            allValid: false,
            items: [
              {
                id: "u2",
                filename: "u2.jar",
                version: "1.0.0",
                expectedSha256: "abc",
                expectedSize: 100,
                ok: false,
                reason: "missing",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/config")) {
        return new Response(
          JSON.stringify({
            version: 4,
            ocr: {
              mode: "device",
              provider: "native",
              platform: { android: "inherit", ios: "inherit" },
              jpegQuality: 80,
              api: {
                url: "",
                headers: {},
                timeoutMs: 8000,
                coordSpace: "auto",
                maxResponseBytes: 16777216,
                hasApiKey: false,
                hasAppCode: false,
                hasSecretKey: false,
              },
            },
            scrcpy: {
              mode: "on_demand",
              preconnectLeadSeconds: 180,
              releaseIdleSeconds: 600,
              policyIntervalSeconds: 2,
              idleReleaseDelaySeconds: 60,
              manualHoldTtlSeconds: 600,
              deviceLeaseCountsAsHold: true,
              maxSize: 960,
              maxFps: 24,
              videoBitRate: 2_000_000,
              iFrameInterval: 4,
              clipboardSync: true,
              turnScreenOffOnConnect: true,
              powerOffOnClose: true,
              autoUnlock: true,
              screenGuard: true,
              screenGuardInterval: 5,
              screenGuardHold: 30,
            },
            iosCast: { mode: "poll", autoUnlock: true, autoLockAfterRun: true },
            console: { host: "127.0.0.1", port: 8765 },
            patrol: { enabled: true },
            headless: { maxConcurrency: 4 },
            scriptGateway: {
              maxCallsPerSecond: 120,
              maxCallsTotal: 5000,
              maxLogEntries: 5000,
              httpMaxTimeoutMs: 60_000,
              allowProxyFakeIp: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/auth/tokens")) {
        return new Response(JSON.stringify({ authRequired: false, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Sidebar hides 设备控台, shows 自动化控制台 + Headless badge, and never renders permanent 已连接
    const sidebarText = container.querySelector(".pl-sidebar")?.textContent ?? "";
    expect(sidebarText).not.toContain("设备控台");
    expect(sidebarText).not.toContain("已连接");
    expect(sidebarText).toContain("自动化控制台");
    expect(sidebarText).toContain("Headless");
    // Dashboard omits device onboarding step and renumbers steps from 1
    expect(container.textContent).not.toContain("连接首台设备");
    expect(container.textContent).toContain("进度 0/2");
    const headlessSteps = Array.from(container.querySelectorAll<HTMLElement>(".pl-onboard-step"));
    expect(headlessSteps).toHaveLength(2);
    expect(headlessSteps[0]?.dataset.state).toBe("active");
    expect(headlessSteps[0]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("1");
    expect(headlessSteps[0]?.textContent).toContain("安装或导入脚本");
    expect(headlessSteps[1]?.dataset.state).toBe("pending");
    expect(headlessSteps[1]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("2");
    expect(headlessSteps[1]?.textContent).toContain("立即执行或设定时");

    // Settings hides 设备投屏 & 视觉识别
    const settingsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("设置"));
    await act(async () => {
      settingsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.querySelector(".pl-settings-nav")?.textContent).not.toContain("设备投屏");
    expect(container.querySelector(".pl-settings-nav")?.textContent).not.toContain("视觉识别");
    expect(container.textContent).not.toContain("脚本手势轨迹");

    // Security section hides device asset integrity card and skips /api/assets in headless mode
    const securitySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("安全组件"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      securitySubTab?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).not.toContain("端侧核心组件校验");
    expect(container.textContent).not.toContain("u2.jar");
    expect(assetsRequests).toBe(0);

    // Notifications section (uses store devices) also makes zero /api/devices requests
    const notifySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("消息通知"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      notifySubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("消息推送");

    // About card displays Headless mode badge
    const aboutSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("关于"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      aboutSubTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain("Headless 模式");
    expect(devicesRequests).toBe(0);
    expect(assetsRequests).toBe(0);
  });

  it("avoids /api/devices and /api/assets requests on direct #/devices and #/settings/security deep links in PILOT_MODE=headless", async () => {
    let devicesRequests = 0;
    let assetsRequests = 0;
    const customFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/auth/state")) {
        return openAuthStateResponse();
      }
      if (url.startsWith("/api/devices")) {
        devicesRequests += 1;
        return new Response(JSON.stringify({ error: "DEVICE_MODULE_DISABLED" }), { status: 501 });
      }
      if (url.startsWith("/api/assets")) {
        assetsRequests += 1;
        return new Response(
          JSON.stringify({
            assetsDir: "/app/assets",
            mode: "headless",
            required: false,
            allValid: true,
            items: [],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            version: "0.3.0",
            mode: "headless",
            node: "v24.21.0",
            dbPath: ":memory:",
            sseSubscribers: 1,
            activeRuns: [],
            queuedRuns: [],
            devices: { enabled: false, persistedCount: 0, activeLeases: 0 },
            scripts: { count: 0 },
            headless: { activeCount: 0, queuedCount: 0, maxConcurrency: 4 },
            assets: { dir: "/app/assets", allValid: true, required: false },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/config")) {
        return new Response(
          JSON.stringify({
            version: 4,
            ocr: {
              mode: "device",
              provider: "native",
              platform: { android: "inherit", ios: "inherit" },
              jpegQuality: 80,
              api: {
                url: "",
                headers: {},
                timeoutMs: 8000,
                coordSpace: "auto",
                maxResponseBytes: 16777216,
                hasApiKey: false,
                hasAppCode: false,
                hasSecretKey: false,
              },
            },
            scrcpy: {
              mode: "on_demand",
              preconnectLeadSeconds: 180,
              releaseIdleSeconds: 600,
              policyIntervalSeconds: 2,
              idleReleaseDelaySeconds: 60,
              manualHoldTtlSeconds: 600,
              deviceLeaseCountsAsHold: true,
              maxSize: 960,
              maxFps: 24,
              videoBitRate: 2_000_000,
              iFrameInterval: 4,
              clipboardSync: true,
              turnScreenOffOnConnect: true,
              powerOffOnClose: true,
              autoUnlock: true,
              screenGuard: true,
              screenGuardInterval: 5,
              screenGuardHold: 30,
            },
            iosCast: { mode: "poll", autoUnlock: true, autoLockAfterRun: true },
            console: { host: "127.0.0.1", port: 8765 },
            patrol: { enabled: true },
            headless: { maxConcurrency: 4 },
            scriptGateway: {
              maxCallsPerSecond: 120,
              maxCallsTotal: 5000,
              maxLogEntries: 5000,
              httpMaxTimeoutMs: 60_000,
              allowProxyFakeIp: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/auth/tokens")) {
        return new Response(JSON.stringify({ authRequired: false, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    globalThis.fetch = customFetch as unknown as typeof fetch;

    // Direct deep link to #/devices falls back to Dashboard without hitting /api/devices
    window.location.hash = "#/devices";
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("已安装脚本");
    expect(devicesRequests).toBe(0);

    // Direct deep link to #/settings/security skips /api/devices and /api/assets
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    window.location.hash = "#/settings/security";
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).not.toContain("端侧核心组件校验");
    expect(devicesRequests).toBe(0);
    expect(assetsRequests).toBe(0);
  });

  it("shows SSE reconnecting badge only in topbar after disconnect debounce and hides on reconnect", async () => {
    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const sidebar = container.querySelector(".pl-sidebar");
    const topbarActions = container.querySelector(".pl-topbar-actions");
    expect(sidebar?.textContent).toContain("自动化控制台");
    expect(sidebar?.textContent).not.toContain("已连接");
    expect(topbarActions?.textContent).not.toContain("重连中");

    const es = MockEventSource.instances[MockEventSource.instances.length - 1];
    expect(es).toBeDefined();

    // Establish connection -> still no status indicator in sidebar or topbar
    await act(async () => {
      es?.emit("connected");
    });
    expect(sidebar?.textContent).not.toContain("已连接");
    expect(topbarActions?.textContent).not.toContain("重连中");

    // Disconnect -> still hidden immediately (debounce), then appears in topbar after 600ms
    await act(async () => {
      es?.triggerError();
    });
    expect(topbarActions?.textContent).not.toContain("重连中");

    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(topbarActions?.textContent).toContain("重连中");
    expect(sidebar?.textContent).not.toContain("重连中");

    // Reconnect -> disappears immediately
    await act(async () => {
      es?.emit("connected");
    });
    expect(topbarActions?.textContent).not.toContain("重连中");
  });
});
