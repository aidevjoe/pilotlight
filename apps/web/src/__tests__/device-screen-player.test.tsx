// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceScreenConsole } from "../components/device/DeviceScreenConsole.js";
import { DeviceScreenPlayer } from "../components/device/DeviceScreenPlayer.js";
import { api } from "../lib/api/client.js";
import { I18nProvider } from "../lib/i18n/index.js";

interface CapturedSwiptOptions {
  mode?: "swipt" | "screenshot";
  streamMode?: "poll" | "realtime";
  onFrame?: (width: number, height: number) => void;
  onError?: (err: string) => void;
}

const capturedSwipt: {
  options?: CapturedSwiptOptions;
  stopCalls: number;
  startCalls: number;
} = {
  options: undefined,
  stopCalls: 0,
  startCalls: 0,
};

vi.mock("../lib/swipt-player.js", () => ({
  startSwiptViewer: (
    _deviceId: string,
    _img: HTMLImageElement,
    options: CapturedSwiptOptions = {},
  ) => {
    capturedSwipt.startCalls += 1;
    capturedSwipt.options = options;
    return {
      stop: () => {
        capturedSwipt.stopCalls += 1;
      },
      tap: vi.fn().mockResolvedValue(undefined),
      swipe: vi.fn().mockResolvedValue(undefined),
      back: vi.fn().mockResolvedValue(undefined),
      home: vi.fn().mockResolvedValue(undefined),
      inputText: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    activeInterventions: [],
    refreshStatus: vi.fn(),
    devices: [],
    activeRuns: [],
  }),
  useShowScriptOverlay: () => false,
}));

describe("DeviceScreenPlayer first-frame placeholder and DeviceScreenConsole error deduplication", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    capturedSwipt.options = undefined;
    capturedSwipt.stopCalls = 0;
    capturedSwipt.startCalls = 0;
    vi.restoreAllMocks();
    vi.spyOn(api, "getScreenState").mockRejectedValue(new Error("skip"));
    vi.spyOn(api, "getSwiptState").mockRejectedValue(new Error("skip"));
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("hides unloaded <img> and renders connecting, standby, error, and ready states cleanly", async () => {
    const onRetry = vi.fn();
    const onFrameReadyChange = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. Connecting state before first frame arrives
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenPlayer
            deviceId="ios:demo"
            platform="ios"
            active
            streamStatusLabel="Polling screen"
            onRetry={onRetry}
            onFrameReadyChange={onFrameReadyChange}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const img = container.querySelector<HTMLImageElement>("img.pl-screen-img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("data-ready")).toBe("false");
    expect(img?.getAttribute("aria-hidden")).toBe("true");

    const loadingPlaceholder = container.querySelector<HTMLDivElement>(".pl-screen-placeholder");
    expect(loadingPlaceholder).not.toBeNull();
    expect(loadingPlaceholder?.getAttribute("data-tone")).toBe("loading");
    expect(loadingPlaceholder?.textContent).toContain("Connecting to Device Screen");
    expect(loadingPlaceholder?.textContent).toContain("Polling screen");

    // 2. Error state before first frame arrives
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenPlayer
            deviceId="ios:demo"
            platform="ios"
            active
            streamError="HTTP 502"
            onRetry={onRetry}
            onFrameReadyChange={onFrameReadyChange}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const errorPlaceholder = container.querySelector<HTMLDivElement>(".pl-screen-placeholder");
    expect(errorPlaceholder?.getAttribute("data-tone")).toBe("danger");
    expect(errorPlaceholder?.getAttribute("role")).toBe("alert");
    expect(errorPlaceholder?.textContent).toContain("Screen Connection Error");
    expect(errorPlaceholder?.textContent).toContain("HTTP 502");

    const retryBtn = errorPlaceholder?.querySelector<HTMLButtonElement>("button");
    expect(retryBtn?.textContent).toContain("Retry");
    await act(async () => {
      retryBtn?.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);

    // 3. Standby state when inactive
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenPlayer
            deviceId="ios:demo"
            platform="ios"
            active={false}
            streamError="HTTP 502"
            onRetry={onRetry}
            onFrameReadyChange={onFrameReadyChange}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const standbyPlaceholder = container.querySelector<HTMLDivElement>(".pl-screen-placeholder");
    expect(standbyPlaceholder?.getAttribute("data-tone")).toBe("muted");
    expect(standbyPlaceholder?.textContent).toContain("Screen Standby");

    // 4. First frame arrives -> media becomes ready and placeholder disappears
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenPlayer
            deviceId="ios:demo"
            platform="ios"
            active
            onRetry={onRetry}
            onFrameReadyChange={onFrameReadyChange}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      capturedSwipt.options?.onFrame?.(390, 844);
    });

    expect(img?.getAttribute("data-ready")).toBe("true");
    expect(img?.getAttribute("aria-hidden")).toBeNull();
    expect(container.querySelector(".pl-screen-placeholder")).toBeNull();
    expect(onFrameReadyChange).toHaveBeenLastCalledWith(true);
  });

  it("shows pre-frame error only in stage placeholder, recovers on frame, and shows bottom alert only on post-frame errors", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenConsole
            deviceId="android:lan"
            platform="android"
            active
            variant="workbench"
            iosCastMode="poll"
            iosAutoUnlock
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    // Pre-frame error: only one alert (inside placeholder), not duplicated below stage
    await act(async () => {
      capturedSwipt.options?.onError?.("HTTP 503");
    });

    const preFrameAlerts = container.querySelectorAll('[role="alert"]');
    expect(preFrameAlerts).toHaveLength(1);
    expect(preFrameAlerts[0]?.classList.contains("pl-screen-placeholder")).toBe(true);
    expect(preFrameAlerts[0]?.textContent).toContain("HTTP 503");

    // Clicking Retry inside placeholder restarts the stream
    const retryBtn = preFrameAlerts[0]?.querySelector<HTMLButtonElement>("button");
    expect(retryBtn).not.toBeNull();
    const startsBeforeRetry = capturedSwipt.startCalls;
    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });
    expect(capturedSwipt.startCalls).toBe(startsBeforeRetry + 1);

    // Frame arrives -> clears placeholder & error
    await act(async () => {
      capturedSwipt.options?.onFrame?.(1080, 2400);
    });
    expect(container.querySelector(".pl-screen-placeholder")).toBeNull();
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);

    // Post-frame transient error -> keeps last valid frame visible and shows bottom alert bar
    await act(async () => {
      capturedSwipt.options?.onError?.("HTTP 504");
    });
    const postFrameAlerts = container.querySelectorAll('[role="alert"]');
    expect(postFrameAlerts).toHaveLength(1);
    expect(postFrameAlerts[0]?.classList.contains("pl-screen-placeholder")).toBe(false);
    expect(postFrameAlerts[0]?.textContent).toContain("HTTP 504");
    expect(container.querySelector("img.pl-screen-img")?.getAttribute("data-ready")).toBe("true");

    // Subsequent frame clears the post-frame error alert automatically
    await act(async () => {
      capturedSwipt.options?.onFrame?.(1080, 2400);
    });
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
  });
});
