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
      import("../pages/settings/CastingSection.js"),
      import("../pages/settings/RecognitionSection.js"),
      import("../pages/settings/SecuritySection.js"),
      import("../pages/settings/AboutSection.js"),
      import("../pages/NotificationsPage.js"),
    ]);
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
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
    expect(container.textContent).toContain("Installed Scripts");
    expect(container.textContent).toContain("Meizu 20");
    // Dashboard device cards provide 投屏 + 去运行 shortcuts instead of 巡检 button
    expect(
      Array.from(container.querySelectorAll("button")).some((b) => b.textContent?.includes("Cast")),
    ).toBe(true);
    expect(
      Array.from(container.querySelectorAll("button")).some((b) => b.textContent?.includes("Run")),
    ).toBe(true);
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (b) => b.textContent?.trim() === "Patrol",
      ),
    ).toBe(false);
    // Topbar no longer shows redundant global device switcher
    expect(container.querySelector('select[aria-label="Active device"]')).toBeNull();
    // Sidebar shows 5+1 streamlined workspaces
    expect(container.textContent).toContain("Overview");
    expect(container.textContent).toContain("Devices");
    expect(container.textContent).toContain("Scripts");
    expect(container.textContent).toContain("Schedules");
    expect(container.textContent).toContain("History");
    expect(container.textContent).toContain("Settings");

    // Navigate to Devices split-screen workbench
    const devicesBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Devices"));
    expect(devicesBtn).toBeDefined();
    await act(async () => {
      devicesBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const deviceSelectBtn = container.querySelector<HTMLButtonElement>(".pl-device-list-select");
    expect(deviceSelectBtn?.textContent).toContain("Meizu 20");
    expect(deviceSelectBtn?.textContent).toContain("Android");
    expect(deviceSelectBtn?.textContent).not.toContain("192.168.1.100:5555");
    expect(deviceSelectBtn?.title).toContain("192.168.1.100:5555");
    expect(container.textContent).toContain("Quick Run (Meizu 20)");
    expect(container.textContent).toContain("Run Logs");
    expect(container.textContent).toContain("Logcat");

    // Navigate to Schedules workspace
    const schedulesBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Schedules"));
    await act(async () => {
      schedulesBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("Schedules");

    // Navigate to Automation workspace -> verify 2 sub-tabs (My Scripts + Script Market) and Starter Templates modal
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("Script Library");
    expect(
      Array.from(container.querySelectorAll('[role="tab"]')).some((b) =>
        b.textContent?.includes("Dev Tools"),
      ),
    ).toBe(false);

    const browseTplBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Browse Templates"),
    ) as HTMLButtonElement | undefined;
    expect(browseTplBtn).toBeDefined();
    await act(async () => {
      browseTplBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.body.textContent).toContain("Device & Screen Health Check");
    const closeTplBtn = document.body.querySelector<HTMLButtonElement>(
      'dialog button[aria-label="Close modal"]',
    );
    await act(async () => {
      closeTplBtn?.click();
    });

    const marketTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Script Market"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      marketTabBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("Subscribed Sources");

    // Navigate to Settings workspace -> verify left-nav sections (general, casting, recognition, security, notifications)
    const settingsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Settings"));
    await act(async () => {
      settingsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain("Preferences");
    expect(container.textContent).toContain("Interface & Execution");
    expect(container.textContent).toContain("Data & Backup");

    const castingSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Screen Casting"),
    ) as HTMLButtonElement | undefined;
    expect(castingSubTab).toBeDefined();
    await act(async () => {
      castingSubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("Auto-unlock");
    expect(container.textContent).toContain("Auto-lock After Run");
    expect(container.textContent).toContain("Swipt App");

    const recognitionSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Vision & OCR"),
    ) as HTMLButtonElement | undefined;
    expect(recognitionSubTab).toBeDefined();
    await act(async () => {
      recognitionSubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    // OCR 后端切换：端口等由项目内部固定，不暴露给用户
    expect(container.textContent).toContain("Optical Character Recognition (OCR)");
    expect(container.textContent).toContain("Default Backend");
    expect(container.textContent).not.toContain("On-device OCR Service Params");
    // 端侧模式下不展示 OCR API 接入区
    expect(container.textContent).not.toContain("OCR API Integration");

    const securitySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Security"),
    ) as HTMLButtonElement | undefined;
    expect(securitySubTab).toBeDefined();
    await act(async () => {
      securitySubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("Core Asset Integrity");

    const notifySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Notifications"),
    ) as HTMLButtonElement | undefined;
    expect(notifySubTab).toBeDefined();
    await act(async () => {
      notifySubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("Notifications");

    // Toggle theme dark <-> light
    const themeBtn = container.querySelector(
      'button[aria-label="Toggle color theme"]',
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
    expect(container.textContent).toContain("Sign in to Pilotlight Console");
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
        'button[aria-label="Toggle color theme"]',
      ) as HTMLButtonElement | null;
      expect(themeBtn).toBeTruthy();
      expect(themeBtn?.title).toBe("Switch to light theme");

      // First click immediately switches dark -> light
      await act(async () => {
        themeBtn?.click();
      });
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(localStorage.getItem("pilot.theme")).toBe("light");
      expect(themeBtn?.title).toBe("Switch to dark theme");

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

  it("runs parameterized scripts directly with defaults, opens ScriptParamsForm on Params button, and retains Monitor Dock logs after finish", async () => {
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
                    label: "Script: Parameterized Demo",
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
                name: "Parameterized Demo",
                version: "1.0.0",
                runtime: "L2-subprocess",
                sourceCode: "",
                manifest: {
                  scriptId: "demo.param",
                  name: "Parameterized Demo",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["device.read"],
                },
                params: {
                  type: "object",
                  properties: {
                    maxSteps: {
                      type: "integer",
                      title: "Max Steps",
                      placeholder: "5",
                      default: 5,
                    },
                    keyword: {
                      type: "string",
                      title: "Keyword",
                      placeholder: "e.g. demo-job",
                    },
                    dryRun: {
                      type: "boolean",
                      title: "Dry Run Only",
                      default: true,
                    },
                  },
                },
                enabled: true,
                createdAt: 1,
                updatedAt: 1,
              },
              {
                scriptId: "demo.secondary",
                name: "Secondary Demo",
                version: "1.0.0",
                runtime: "L2-subprocess",
                sourceCode: "",
                manifest: {
                  scriptId: "demo.secondary",
                  name: "Secondary Demo",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["device.read"],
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
              label: "Script: Parameterized Demo",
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
                label: "Script: Parameterized Demo",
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
                  text: "Sample Target Node",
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
                message: "Logs retained",
                reason: "Check completed",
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
                name: "Local Script Source",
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
                sourceName: "Local Script Source",
                sourceKind: "local",
                entry: {
                  id: "demo.param",
                  name: "Parameterized Demo",
                  version: "1.1.0",
                  description: "Overwrite prompt test",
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

    expect(container.textContent).toContain("Quick Start");
    expect(container.textContent).toContain("2/3 done");
    const fullSteps = Array.from(container.querySelectorAll<HTMLElement>(".pl-onboard-step"));
    expect(fullSteps).toHaveLength(3);
    expect(fullSteps[0]?.dataset.state).toBe("done");
    expect(fullSteps[0]?.textContent).toContain("Connect your first device");
    expect(fullSteps[1]?.dataset.state).toBe("active");
    expect(fullSteps[1]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("2");
    expect(fullSteps[1]?.textContent).toContain("Install or import scripts");

    // 1. Open 实时监视 while run is active -> transition run to finished -> Monitor Dock keeps finished run & logs
    const monitorBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Live Monitor"),
    );
    expect(monitorBtn).toBeDefined();
    await act(async () => {
      monitorBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.body.textContent).toContain("Live Monitor");

    activeNow = false;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2100));
    });
    expect(document.body.textContent).toContain("Run Logs");
    expect(document.body.textContent).toContain("Decide");
    expect(document.body.textContent).toContain("Logs retained");
    expect(document.body.textContent).not.toContain("No active runs");

    // Expand full-row log trigger and assert structured OCR/UI snapshot lazy-loads & renders
    const evidenceToggle = document.body.querySelector<HTMLButtonElement>(
      '.pl-log-row-trigger[title="Details"]',
    );
    expect(evidenceToggle).not.toBeNull();
    await act(async () => {
      evidenceToggle?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(document.body.textContent).toContain("OCR + UI Tree");
    expect(document.body.textContent).toContain("Sample Target Node");

    const closeMonitorBtn = document.body.querySelector(
      'button[aria-label="Close live monitor"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      closeMonitorBtn?.click();
    });

    // 2. Open 脚本中心: clicking 立即运行 starts directly without popup; clicking 参数 opens modal
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("Targets (1/1)");
    expect(container.querySelector('button[aria-label="Uninstall Parameterized Demo"]')).toBeNull();

    const directRunBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Run now",
    );
    expect(directRunBtn).toBeDefined();
    await act(async () => {
      directRunBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(runPostCalls).toBe(1);
    expect(container.textContent).not.toContain("Configure & Run");

    const adjustParamsBtn = container.querySelector(
      'button[aria-label="Configure parameters for Parameterized Demo"]',
    ) as HTMLButtonElement | null;
    expect(adjustParamsBtn).toBeTruthy();
    await act(async () => {
      adjustParamsBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(document.body.textContent).toContain("Run Parameters");
    expect(document.body.textContent).toContain("Max Steps");
    expect(document.body.textContent).toContain("Dry Run Only");
    expect(document.body.querySelector('input[type="number"]')?.getAttribute("placeholder")).toBe(
      "5",
    );
    expect(document.body.querySelector('input[placeholder="e.g. demo-job"]')).toBeTruthy();
    expect(document.body.textContent).toContain("Targets:");
    expect(document.body.textContent).toContain("Save");

    // 3. Close modal, select script for batch queue (without dryRun checkbox), and save directly as schedule draft
    const closeParamBtn = document.body.querySelector<HTMLButtonElement>(
      'dialog button[aria-label="Close"]',
    );
    await act(async () => {
      closeParamBtn?.click();
    });

    const checkbox = container.querySelector(
      'input[aria-label="Select Parameterized Demo"]',
    ) as HTMLInputElement | null;
    expect(checkbox).toBeTruthy();
    await act(async () => {
      checkbox?.click();
    });
    expect(container.textContent).toContain("1 selected");
    expect(container.textContent).not.toContain("Dry run only");

    const saveSchedBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Save as Schedule"),
    );
    expect(saveSchedBtn).toBeDefined();
    await act(async () => {
      saveSchedBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(document.body.textContent).toContain("Add Schedule");
    expect(document.body.textContent).toContain("Script Tasks (1)");

    // 4. Market overwrite confirmation dialog when installing same script ID from local source
    const schedCancelBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    await act(async () => {
      schedCancelBtn?.click();
    });
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const marketTabBtn = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Script Market"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      marketTabBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    const upgradeBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Upgrade"),
    );
    expect(upgradeBtn).toBeDefined();
    await act(async () => {
      upgradeBtn?.click();
    });
    expect(document.body.textContent).toContain("Overwrite installed script?");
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
                label: "Script: iOS Demo Script",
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
                  ownerLabel: "Running · Script: Demo · Automation Suite · Subtask A",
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
                name: "Demo · Automation Suite",
                version: "1.0.0",
                runtime: "L2-subprocess",
                sourceCode: "",
                manifest: {
                  scriptId: "demo.quick",
                  name: "Demo · Automation Suite",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["device.read"],
                },
                enabled: true,
                installedAt: 1,
                updatedAt: 1,
                platforms: ["android", "ios"],
                targetApp: { packageName: "com.example.shopapp", name: "Demo App" },
                entries: [
                  {
                    id: "demo-subtask",
                    name: "Subtask B",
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
                label: "Script: Demo · Automation Suite · Subtask B",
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
                message: "Tap Confirm button",
                reason: "Matched target element",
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
    ).find((b) => b.textContent?.includes("Devices"));
    await act(async () => {
      devicesNav?.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(container.querySelector(".pl-split-workbench")).toBeTruthy();
    expect(container.querySelector(".pl-workbench-rail")).toBeTruthy();
    expect(container.querySelector(".pl-device-stage-col")).toBeTruthy();
    expect(container.querySelector(".pl-device-logs-col")).toBeTruthy();
    expect(container.querySelector(".pl-device-list-card")?.textContent).toContain("Devices (2)");
    expect(
      container.querySelector('.pl-device-list-card button[aria-label="Add device"]'),
    ).toBeTruthy();
    expect(container.querySelector(".pl-stage-header")).toBeTruthy();
    expect(container.querySelector(".pl-console-bar")).toBeTruthy();
    expect(container.querySelector(".pl-device-running-bar")?.textContent).toContain(
      "Demo · Automation Suite · Subtask A",
    );
    expect(container.textContent).toContain("Quick Run (Meizu 20)");
    expect(container.querySelector(".pl-quickrun-group-title")?.textContent).toBe(
      "Demo · Automation Suite",
    );
    expect(container.querySelector(".pl-quickrun-group-head")?.textContent).toContain("Demo App");
    expect(container.querySelector(".pl-quickrun-row-name")?.textContent).toBe("Subtask B");
    expect(container.textContent).not.toContain("Send text to phone clipboard");
    expect(container.textContent).not.toContain("Send & Paste");

    // 右栏单一脚本流默认隐藏每行重复的 scriptId 胶囊，切换日志级别为「全部」后保留紧凑视图并持久化筛选
    const logsCol = container.querySelector(".pl-device-logs-col");
    expect(logsCol?.textContent).toContain("Tap Confirm button");
    expect(logsCol?.textContent).not.toContain("demo.quick:demo-subtask");
    const levelTrigger = logsCol?.querySelector('button[aria-label="Filter log level"]') as
      | HTMLButtonElement
      | null
      | undefined;
    expect(levelTrigger).toBeTruthy();
    await act(async () => {
      levelTrigger?.click();
    });
    const debugOption = Array.from(
      logsCol?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    ).find((b) => b.textContent?.includes("All"));
    expect(debugOption).toBeDefined();
    await act(async () => {
      debugOption?.click();
    });
    expect(levelTrigger?.textContent).toContain("All");
    expect(logsCol?.textContent).not.toContain("demo.quick:demo-subtask");
    expect(window.localStorage.getItem("pl.logs.levelFilter")).toBe("debug");

    // 投屏顶栏不显示编辑和删除按钮，诊断收口在调试工具菜单内；编辑与删除入口收口在左侧设备列表卡片与编辑弹窗
    const stageActions = container.querySelector(".pl-stage-actions");
    const toolboxBtn = stageActions?.querySelector<HTMLButtonElement>(
      'button[aria-label="Debug tools"]',
    );
    expect(toolboxBtn).toBeTruthy();
    expect(stageActions?.textContent).not.toContain("Edit");
    expect(stageActions?.textContent).not.toContain("Delete");
    await act(async () => {
      toolboxBtn?.click();
    });
    expect(stageActions?.querySelector('[role="menu"]')?.textContent).toContain("Diagnostics");
    await act(async () => {
      toolboxBtn?.click();
    });

    // Android 仅显示单个熄屏/亮屏切换按钮（亮屏态只显示“熄屏”）
    const androidConsoleBtns = Array.from(
      container.querySelectorAll(".pl-screen-console button"),
    ).map((b) => b.textContent?.trim() ?? "");
    expect(androidConsoleBtns).toContain("Off");
    expect(androidConsoleBtns).not.toContain("On");

    // 验证左侧设备列表卡片提供编辑入口（不直接放行内删除按钮），点击编辑可见测试连接与删除设备
    const editBtn = container.querySelector(
      'button[aria-label="Edit Meizu 20"]',
    ) as HTMLButtonElement | null;
    expect(editBtn).toBeTruthy();
    expect(container.querySelector('button[aria-label="Delete Meizu 20"]')).toBeNull();
    await act(async () => {
      editBtn?.click();
    });
    await vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(document.body.textContent).toContain("Delete Device");
      },
      { timeout: 2000 },
    );
    expect(document.body.textContent).toContain("Test");
    const cancelEditBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.trim() === "Cancel");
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
      "Script: iOS Demo Script",
    );

    const getIosConsoleButtons = () =>
      Array.from(container.querySelectorAll(".pl-screen-console button")).map(
        (b) => b.textContent?.trim() ?? "",
      );
    expect(getIosConsoleButtons()).toContain("Lock");
    expect(getIosConsoleButtons()).not.toContain("Unlock");

    const lockBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-screen-console button"),
    ).find((b) => b.textContent?.includes("Lock"));
    await act(async () => {
      lockBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(swiptLockCalls).toBe(1);
    expect(getIosConsoleButtons()).toContain("Unlock");
    expect(getIosConsoleButtons()).not.toContain("Lock");
    expect(container.textContent).toContain("Manually Locked");

    const unlockBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-screen-console button"),
    ).find((b) => b.textContent?.includes("Unlock"));
    await act(async () => {
      unlockBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(swiptUnlockCalls).toBe(1);
    expect(getIosConsoleButtons()).toContain("Lock");

    // 验证监视舱共用共享交互式控件与“操控中 / 防误触”切换
    const openMonitorBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Running"),
    );
    await act(async () => {
      openMonitorBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(document.body.textContent).toContain("Live Monitor");
    const dockDialog = document.body.querySelector("dialog.pl-monitor-modal");
    expect(dockDialog?.querySelector(".pl-monitor-runbar")).toBeTruthy();
    expect(dockDialog?.querySelector(".pl-monitor-stage-card")).toBeTruthy();
    expect(dockDialog?.textContent).toContain("Script");
    expect(dockDialog?.textContent).toContain("Device Console");
    expect(dockDialog?.querySelector(".pl-screen-console")).toBeTruthy();
    const touchToggle = Array.from(
      dockDialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((b) => b.textContent?.includes("Control"));
    expect(touchToggle).toBeDefined();
    await act(async () => {
      touchToggle?.click();
    });
    expect(dockDialog?.textContent).toContain("Locked");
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

    // 进入脚本中心 -> 通过导入下拉菜单打开官方示例模板弹窗
    const scriptsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const openTemplatesModal = async () => {
      const importBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Import"),
      );
      expect(importBtn).toBeDefined();
      await act(async () => {
        importBtn?.click();
      });
      const tplMenuItem = Array.from(container.querySelectorAll('[role="menuitem"]')).find((b) =>
        b.textContent?.includes("Starter Templates"),
      ) as HTMLButtonElement | undefined;
      expect(tplMenuItem).toBeDefined();
      await act(async () => {
        tplMenuItem?.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    };
    await openTemplatesModal();

    // 首次点击「安装模板」应弹出二次确认弹窗，未确认前不发起安装请求
    const installBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Install Template"),
    );
    expect(installBtn).toBeDefined();
    await act(async () => {
      installBtn?.click();
    });
    expect(installCalls).toHaveLength(0);
    expect(document.body.textContent).toContain("Install starter template?");
    expect(document.body.textContent).toContain("device.read");

    // 点击「确认安装」后才真正调用接口并关闭模板弹窗
    const confirmBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Install",
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(installCalls).toEqual(["hello-device"]);

    // 重新打开模板弹窗后，已安装的模板显示「已安装」与「重新安装」，点击弹出覆盖确认弹窗
    await openTemplatesModal();
    expect(document.body.textContent).toContain("Installed");
    const reinstallBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Reinstall"),
    );
    expect(reinstallBtn).toBeDefined();
    await act(async () => {
      reinstallBtn?.click();
    });
    expect(installCalls).toHaveLength(1);
    expect(document.body.textContent).toContain("Overwrite installed template?");
  });

  it("defaults new script to Headless mode when 0 devices exist and supports switching between Device and Headless templates", async () => {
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
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 0 设备时目标设备提示应明确说明 Headless 脚本可直接运行
    expect(container.textContent).toContain(
      "No registered devices (Headless scripts can run directly)",
    );

    // 打开「新脚本」弹窗
    const newScriptBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("New Script"),
    );
    expect(newScriptBtn).toBeDefined();
    await act(async () => {
      newScriptBtn?.click();
    });
    await vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(document.body.querySelector(".pl-editor-save-caret")).toBeTruthy();
      },
      { timeout: 2000 },
    );

    // 默认应为 Headless 模式：无「分屏联调」按钮，「保存并试运行」在保存下拉菜单中可用
    expect(document.body.textContent).toContain("Headless");
    expect(
      Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Split Debug"),
      ),
    ).toBeUndefined();
    const saveCaret = document.body.querySelector<HTMLButtonElement>(".pl-editor-save-caret");
    expect(saveCaret).toBeTruthy();
    await act(async () => {
      saveCaret?.click();
    });
    const dryRunBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Save & Dry Run"),
    ) as HTMLButtonElement | undefined;
    expect(dryRunBtn).toBeDefined();
    expect(dryRunBtn?.disabled).toBe(false);
    await act(async () => {
      saveCaret?.click();
    });

    // 切换到「基础信息」标签页：展开分组与发布信息后，隐藏 Android 包名 / iOS Bundle ID，显示所属服务 / 分组
    const metaTab = Array.from(document.body.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Basic Info"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      metaTab?.click();
    });
    const publishingToggle = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Grouping & Publishing"),
    );
    expect(publishingToggle).toBeDefined();
    await act(async () => {
      publishingToggle?.click();
    });
    expect(document.body.textContent).not.toContain("Android Package");
    expect(document.body.textContent).not.toContain("iOS Bundle ID");
    expect(document.body.textContent).toContain("Service / Group (optional)");

    // 切换到「权限」标签页：显示无设备推荐权限与仅设备标记
    const permissionsTab = Array.from(document.body.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Permissions"),
    ) as HTMLButtonElement | undefined;
    expect(permissionsTab).toBeDefined();
    await act(async () => {
      permissionsTab?.click();
    });
    expect(document.body.textContent).toContain("Apply Recommended");
    expect(document.body.textContent).toContain("Device-only permissions (4)");

    // 切回「基础信息」并切换为「设备脚本」模式：恢复「分屏联调」按钮与 Android 包名字段，0 设备下「保存并试运行」变为禁用
    await act(async () => {
      metaTab?.click();
    });
    const publishingToggle2 = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Grouping & Publishing"),
    );
    await act(async () => {
      publishingToggle2?.click();
    });
    const deviceModeBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Device",
    );
    expect(deviceModeBtn).toBeDefined();
    await act(async () => {
      deviceModeBtn?.click();
    });
    expect(document.body.textContent).toContain("Android Package");
    expect(
      Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Split Debug"),
      ),
    ).toBeDefined();
    await act(async () => {
      saveCaret?.click();
    });
    const dryRunBtnAfter = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Save & Dry Run"),
    ) as HTMLButtonElement | undefined;
    expect(dryRunBtnAfter?.disabled).toBe(true);
  });

  it("keeps Headless script auto-patrol off by default when 0 devices exist and supports opt-in, batch run, and view logs toast", async () => {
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
                name: "API Monitor Alert",
                version: "1.0.0",
                sourceCode: "",
                manifest: {
                  id: "headless.monitor",
                  name: "API Monitor Alert",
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
              {
                scriptId: "headless.secondary",
                name: "Secondary Headless Task",
                version: "1.0.0",
                sourceCode: "",
                manifest: {
                  id: "headless.secondary",
                  name: "Secondary Headless Task",
                  version: "1.0.0",
                  entry: "index.ts",
                  permissions: ["http.outbound"],
                },
                platforms: ["headless"],
                triggerMode: "standard",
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
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      scriptsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // 新装未绑定的纯 Headless 冷却脚本默认展示合并后的「Cooldown · Off」，不重复渲染独立「Cooldown Patrol」徽标；勾选 Headless 后变为「Cooldown · On」
    expect(container.textContent).toContain("Cooldown · Off");
    expect(container.textContent).not.toContain("Cooldown · On");
    expect(container.textContent).not.toContain("Auto Patrol: Headless");
    expect(container.querySelectorAll(".pl-script-card .pl-badge").length).toBe(3);

    const openDetailBadge = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-badge-btn"),
    ).find((b) => b.textContent?.includes("Cooldown · Off"));
    expect(openDetailBadge).toBeDefined();
    await act(async () => {
      openDetailBadge?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const headlessChip = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent?.trim() === "Headless");
    expect(headlessChip).toBeDefined();
    await act(async () => {
      headlessChip?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(boundTargets).toEqual(["headless:default"]);
    expect(container.textContent).toContain("Cooldown · On");
    expect(container.textContent).not.toContain("Cooldown · Off");

    // 脚本库顶部不再显示「立即巡检」按钮
    const patrolBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Patrol Now"),
    );
    expect(patrolBtn).toBeUndefined();

    // 勾选脚本并通过批量栏「立即执行」应发起 targetKind: "headless" 批量队列，且 Toast 按钮为「查看日志」而非「查看画面」
    const selectCheckbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label*="API Monitor Alert"]',
    );
    expect(selectCheckbox).not.toBeNull();
    await act(async () => {
      selectCheckbox?.click();
    });
    const batchRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Run Batch"),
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
    expect(container.textContent).toContain("View logs");
    expect(container.textContent).not.toContain("View screen");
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

    expect(container.textContent).toContain("Unable to verify console authentication");
    expect(container.textContent).not.toContain("Installed Scripts");
    expect(protectedCalls).toBe(0);

    authAvailable = true;
    const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Retry"),
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain("Installed Scripts");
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

    // Sidebar hides 设备控台, shows 自动化控制台 + Headless badge in footer, and never renders permanent 已连接
    const sidebarText = container.querySelector(".pl-sidebar")?.textContent ?? "";
    expect(sidebarText).not.toContain("Devices");
    expect(sidebarText).not.toContain("Connected");
    expect(sidebarText).toContain("Automation Console");
    expect(sidebarText).toContain("Headless");
    // Dashboard omits device onboarding step and renumbers steps from 1
    expect(container.textContent).not.toContain("Connect your first device");
    expect(container.textContent).toContain("0/2 done");
    const headlessSteps = Array.from(container.querySelectorAll<HTMLElement>(".pl-onboard-step"));
    expect(headlessSteps).toHaveLength(2);
    expect(headlessSteps[0]?.dataset.state).toBe("active");
    expect(headlessSteps[0]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("1");
    expect(headlessSteps[0]?.textContent).toContain("Install or import scripts");
    expect(headlessSteps[1]?.dataset.state).toBe("pending");
    expect(headlessSteps[1]?.querySelector(".pl-onboard-step-num")?.textContent).toBe("2");
    expect(headlessSteps[1]?.textContent).toContain("Run now or schedule");

    // Settings hides 设备投屏 & 视觉识别
    const settingsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Settings"));
    await act(async () => {
      settingsBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.querySelector(".pl-settings-nav")?.textContent).not.toContain(
      "Screen Casting",
    );
    expect(container.querySelector(".pl-settings-nav")?.textContent).not.toContain("Vision & OCR");
    expect(container.textContent).not.toContain("Script Gesture Overlay");

    // Security section hides device asset integrity card and skips /api/assets in headless mode
    const securitySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Security"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      securitySubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).not.toContain("Core Asset Integrity (SHA-256)");
    expect(container.textContent).not.toContain("u2.jar");
    expect(assetsRequests).toBe(0);

    // Notifications section (uses store devices) also makes zero /api/devices requests
    const notifySubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("Notifications"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      notifySubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("Notifications");

    // About card displays Headless mode badge
    const aboutSubTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes("About"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      aboutSubTab?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(container.textContent).toContain("Headless");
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
    expect(container.textContent).toContain("Installed Scripts");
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
    expect(container.textContent).not.toContain("Core Asset Integrity (SHA-256)");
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
    expect(sidebar?.textContent).toContain("Automation Console");
    expect(sidebar?.textContent).not.toContain("Connected");
    expect(topbarActions?.textContent).not.toContain("Reconnecting");

    const es = MockEventSource.instances[MockEventSource.instances.length - 1];
    expect(es).toBeDefined();

    // Establish connection -> still no status indicator in sidebar or topbar
    await act(async () => {
      es?.emit("connected");
    });
    expect(sidebar?.textContent).not.toContain("Connected");
    expect(topbarActions?.textContent).not.toContain("Reconnecting");

    // Disconnect -> still hidden immediately (debounce), then appears in topbar after 600ms
    await act(async () => {
      es?.triggerError();
    });
    expect(topbarActions?.textContent).not.toContain("Reconnecting");

    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(topbarActions?.textContent).toContain("Reconnecting");
    expect(sidebar?.textContent).not.toContain("Reconnecting");

    // Reconnect -> disappears immediately
    await act(async () => {
      es?.emit("connected");
    });
    expect(topbarActions?.textContent).not.toContain("Reconnecting");
  });
});
