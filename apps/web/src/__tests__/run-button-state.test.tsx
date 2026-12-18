// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";

class MockEventSource {
  addEventListener() {}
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

describe("script run button reflects active runs", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(async () => {
    await import("../pages/ScriptsPage.js");
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    window.location.hash = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function setupMockFetch(stopCalls: string[] = []) {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
            sseSubscribers: 0,
            activeRuns: [
              {
                runId: "run-live",
                deviceId: "android:m20",
                runKind: "script",
                label: "Script: Parameterized Demo Script",
                dryRun: false,
                startedAt: 1000,
                currentStepIndex: 0,
                steps: [],
                scriptId: "demo.param",
              },
              {
                runId: "run-live-2",
                deviceId: "ios:test",
                runKind: "script",
                label: "Script: Parameterized Demo Script",
                dryRun: false,
                startedAt: 1001,
                currentStepIndex: 0,
                steps: [],
                scriptId: "demo.param",
              },
            ],
            devices: { persistedCount: 1, activeLeases: 1 },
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
      const stopMatch = /\/api\/runs\/([^/]+)\/stop$/.exec(url);
      if (stopMatch && init?.method === "POST") {
        stopCalls.push(stopMatch[1] ?? "");
        return new Response(JSON.stringify({ stopped: true }), { status: 200 });
      }
      if (url.startsWith("/api/runs")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/config")) {
        return new Response(JSON.stringify({ console: {} }), { status: 200 });
      }
      if (url.startsWith("/api/scripts/templates")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/scripts") && !url.includes("/run")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                scriptId: "demo.param",
                name: "Parameterized Demo Script",
                version: "1.0.0",
                enabled: true,
                triggerMode: "standard",
                platforms: ["android"],
                params: {
                  type: "object",
                  properties: { maxSteps: { type: "number" } },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", mockFetch);
  }

  it("turns the running script button into Stop (N) and stops every run of the entry", async () => {
    const stopCalls: string[] = [];
    setupMockFetch(stopCalls);
    await act(async () => {
      root.render(<App />);
      await new Promise((r) => setTimeout(r, 60));
    });

    const navBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      navBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    const stopBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.getAttribute("aria-label")?.includes("Stop (2)"),
    );
    expect(stopBtn).toBeDefined();
    expect(stopBtn?.disabled).toBe(false);
    expect(container.querySelector('button[aria-label="Run now"]')).toBeNull();

    await act(async () => {
      stopBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(stopCalls.sort()).toEqual(["run-live", "run-live-2"]);
  });

  it("shows Queue #1 badge and Cancel button when the script is queued and cancels on click", async () => {
    const stopCalls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
            sseSubscribers: 0,
            activeRuns: [],
            queuedRuns: [
              {
                runId: "run-queued-1",
                deviceId: "android:m20",
                runKind: "script",
                label: "Script: Parameterized Demo Script",
                dryRun: false,
                queuedAt: 2000,
                queuePosition: 1,
                scriptId: "demo.param",
              },
            ],
            devices: { persistedCount: 1, activeLeases: 1 },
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
      const stopMatch = /\/api\/runs\/([^/]+)\/stop$/.exec(url);
      if (stopMatch && init?.method === "POST") {
        stopCalls.push(stopMatch[1] ?? "");
        return new Response(JSON.stringify({ stopped: true }), { status: 200 });
      }
      if (url.startsWith("/api/runs")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/config")) {
        return new Response(JSON.stringify({ console: {} }), { status: 200 });
      }
      if (url.startsWith("/api/scripts/templates")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.startsWith("/api/scripts") && !url.includes("/run")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                scriptId: "demo.param",
                name: "Parameterized Demo Script",
                version: "1.0.0",
                enabled: true,
                triggerMode: "standard",
                platforms: ["android"],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", mockFetch);

    await act(async () => {
      root.render(<App />);
      await new Promise((r) => setTimeout(r, 60));
    });

    const navBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-nav-item"),
    ).find((b) => b.textContent?.includes("Scripts"));
    await act(async () => {
      navBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(container.textContent).toContain("Queue #1");
    const cancelQueueBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.getAttribute("aria-label")?.trim() === "Cancel",
    );
    expect(cancelQueueBtn).toBeDefined();
    expect(container.querySelector('button[aria-label="Run now"]')).toBeNull();

    await act(async () => {
      cancelQueueBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(stopCalls).toEqual(["run-queued-1"]);
  });
});
