// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScreenToolsModal, type ScreenToolsMode } from "../components/device/ScreenToolsModal.js";
import { api, type ScriptListItem } from "../lib/api/client.js";
import type { DeviceInspectPayload } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockInspectPayload: DeviceInspectPayload = {
  ok: true,
  deviceId: "dev-android",
  platform: "android",
  requestedSource: "full",
  backend: "adb",
  source: "mixed",
  width: 1080,
  height: 2348,
  capturedAt: 1700000000000,
  latencyMs: 339,
  nodeCount: 65,
  packageName: "com.example.shopapp",
  screenshotMime: "image/png",
  screenshotBase64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8l8AAAAASUVORK5CYII=",
  nodes: [
    {
      source: "ui",
      text: "Start",
      bounds: [100, 200, 300, 260],
      center: { x: 200, y: 230 },
    },
  ],
};

function makeScript(overrides: Partial<ScriptListItem>): ScriptListItem {
  return {
    scriptId: "script-1",
    name: "Demo Script",
    version: "1.0.0",
    enabled: true,
    permissions: [],
    triggerMode: "manual",
    installedAt: 1,
    updatedAt: 1,
    ...overrides,
  } as ScriptListItem;
}

describe("ScreenToolsModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "zh-CN");
    vi.restoreAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  async function mountModal(
    opts: {
      initialMode?: ScreenToolsMode;
      scripts?: ScriptListItem[];
      onInsertCode?: (snippet: string, label?: string) => void;
      onNotify?: (
        title: string,
        opts?: { tone?: "success" | "info" | "danger"; detail?: string },
      ) => void;
    } = {},
  ) {
    vi.spyOn(api, "inspectDevice").mockResolvedValue(mockInspectPayload);
    vi.spyOn(api, "listScripts").mockResolvedValue({
      items: opts.scripts ?? [],
    } as never);
    vi.spyOn(api, "listScriptAssets").mockResolvedValue({ assets: [] } as never);

    const onClose = vi.fn();
    const onNotify = opts.onNotify ?? vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScreenToolsModal
            deviceId="dev-android"
            open
            initialMode={opts.initialMode ?? "template"}
            onClose={onClose}
            onInsertCode={opts.onInsertCode}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    return { onClose, onNotify };
  }

  it("filters headless-only scripts, renders styled package pill, and adapts stats badge by mode", async () => {
    const onInsertCode = vi.fn();
    await mountModal({
      initialMode: "template",
      scripts: [
        makeScript({ scriptId: "headless-only", name: "Headless Task", platforms: ["headless"] }),
      ],
      onInsertCode,
    });

    // Headless-only script is excluded; empty hint is displayed
    expect(container.textContent).toContain("暂无可用设备脚本");
    expect(container.textContent).toContain("安装设备脚本后可保存到资产");
    expect(container.textContent).not.toContain("Headless Task");

    // Missing .pl-chip class is gone and .pl-screen-tools-pkg copies startApp code
    expect(container.querySelector(".pl-chip")).toBeNull();
    const pkgBtn = container.querySelector<HTMLButtonElement>(".pl-screen-tools-pkg");
    expect(pkgBtn).not.toBeNull();
    expect(pkgBtn?.textContent).toContain("com.example.shopapp");
    await act(async () => {
      pkgBtn?.click();
    });
    expect(onInsertCode).toHaveBeenCalledWith(
      'await ctx.device.app.start("com.example.shopapp");',
      "com.example.shopapp",
    );

    // Template mode badge shows clean resolution only (no node count / latency clutter)
    expect(container.textContent).toContain("1080×2348");
    expect(container.textContent).not.toContain("65 节点");

    // Switching to elements mode shows node count and latency
    const elementsTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-tab"),
    ).find((b) => b.textContent?.includes("元素拾取"));
    await act(async () => {
      elementsTab?.click();
    });
    expect(container.textContent).toContain("65 节点");
    expect(container.textContent).toContain("339ms");
  });

  it("supports zoom stepping, reset, mask ToggleSwitch, and device script selection", async () => {
    await mountModal({
      initialMode: "template",
      scripts: [
        makeScript({ scriptId: "headless-only", name: "Headless Job", platforms: ["headless"] }),
        makeScript({
          scriptId: "android-script",
          name: "Demo Shop Task",
          platforms: ["android"],
        }),
      ],
    });

    // Only device-compatible script is listed and selected
    const scriptSelect = Array.from(container.querySelectorAll<HTMLSelectElement>("select")).find(
      (s) => s.textContent?.includes("Demo Shop Task"),
    );
    expect(scriptSelect).toBeDefined();
    expect(scriptSelect?.value).toBe("android-script");
    expect(scriptSelect?.textContent).not.toContain("Headless Job");

    // Zoom in steps 1 -> 150% -> 200%, and reset button returns to 适应画布
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="放大画面"]');
    const zoomResetBtn = container.querySelector<HTMLButtonElement>(
      '.pl-screen-tools-zoom button[title="适应画布"]',
    );
    expect(zoomResetBtn?.textContent).toContain("适应画布");

    await act(async () => {
      zoomInBtn?.click();
    });
    expect(zoomResetBtn?.textContent).toContain("150%");

    await act(async () => {
      zoomInBtn?.click();
    });
    expect(zoomResetBtn?.textContent).toContain("200%");

    await act(async () => {
      zoomResetBtn?.click();
    });
    expect(zoomResetBtn?.textContent).toContain("适应画布");

    // Mask ToggleSwitch expands polarity/threshold panel and switches mode to mask
    const maskSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="提取前景透明 Mask"]',
    );
    expect(maskSwitch).not.toBeNull();
    expect(maskSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).not.toContain("前景提取阈值");

    await act(async () => {
      maskSwitch?.click();
    });
    expect(maskSwitch?.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("前景提取阈值");

    const modeSelect = container.querySelector<HTMLSelectElement>('select[title="匹配模式"]');
    expect(modeSelect?.value).toBe("mask");
  });

  it("defaults to snapshot match mode with self-match hint and supports switching to live device mode", async () => {
    const OrigImage = globalThis.Image;
    class MockImage {
      naturalWidth = 1080;
      naturalHeight = 2348;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", MockImage);
    const drawImageSpy = vi.fn();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          clearRect: vi.fn(),
          drawImage: drawImageSpy,
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          measureText: () => ({ width: 80 }),
          fillText: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,CROPBASE64==",
    );

    try {
      vi.spyOn(api, "inspectDevice").mockResolvedValue(mockInspectPayload);
      vi.spyOn(api, "listScripts").mockResolvedValue({
        items: [
          makeScript({
            scriptId: "android-script",
            name: "Demo Shop Task",
            platforms: ["android"],
          }),
        ],
      } as never);
      vi.spyOn(api, "listScriptAssets").mockResolvedValue({
        assets: [{ path: "assets/close_ad.png", sizeBytes: 512 }],
      } as never);
      const matchSpy = vi
        .spyOn(api, "matchDeviceTemplate")
        .mockResolvedValueOnce({
          ok: true,
          deviceId: "dev-android",
          source: "snapshot",
          width: 1080,
          height: 2348,
          elapsedMs: 41,
          hits: [
            {
              bounds: [100, 200, 300, 260],
              center: { x: 200, y: 230 },
              score: 0.999,
              scale: 1,
              mode: "pixel",
            },
          ],
        })
        .mockResolvedValueOnce({
          ok: true,
          deviceId: "dev-android",
          source: "live",
          width: 1080,
          height: 2348,
          elapsedMs: 92,
          hits: [
            {
              bounds: [876, 691, 964, 789],
              center: { x: 920, y: 740 },
              score: 0.9476,
              scale: 1,
              mode: "mask",
            },
          ],
          screenshotMime: "image/jpeg",
          screenshotBase64: "LIVEFRAMEBASE64==",
        });

      const onNotify = vi.fn();
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);

      await act(async () => {
        root.render(
          <I18nProvider>
            <ScreenToolsModal
              deviceId="dev-android"
              open
              initialMode="elements"
              onClose={vi.fn()}
              onNotify={onNotify}
            />
          </I18nProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Pick the UI node and click "以此区域去切模板" to seed a crop selection
      const nodeRow = container.querySelector<HTMLButtonElement>(".pl-inspect-node-row");
      expect(nodeRow).not.toBeNull();
      await act(async () => {
        nodeRow?.click();
      });
      const cutBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("以此区域去切模板"),
      );
      expect(cutBtn).not.toBeNull();
      await act(async () => {
        cutBtn?.click();
        await Promise.resolve();
      });

      // Default matchTarget is "snapshot"
      const snapshotBtn = container.querySelector<HTMLButtonElement>(
        '.pl-screen-tools-match-target button[aria-pressed="true"]',
      );
      expect(snapshotBtn?.textContent).toContain("当前截图");

      const testCropBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("测当前截图"),
      );
      expect(testCropBtn).not.toBeNull();
      await act(async () => {
        testCropBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(matchSpy).toHaveBeenNthCalledWith(
        1,
        "dev-android",
        expect.objectContaining({
          imageBase64: "data:image/png;base64,CROPBASE64==",
          screenshotBase64: mockInspectPayload.screenshotBase64,
          logicalSize: { width: 1080, height: 2348 },
        }),
      );

      const stageCanvas = container.querySelector<HTMLCanvasElement>(
        "canvas.pl-screen-tools-media",
      );
      // Snapshot mode keeps original frame without jumping to live frame
      expect(stageCanvas?.getAttribute("data-live-match-frame")).toBeNull();
      expect(container.querySelector(".pl-studio-match-overlay")).not.toBeNull();
      expect(container.textContent).toContain("当前截图 · 命中 1 · 41ms");
      expect(container.textContent).toContain("清除标注");
      expect(onNotify).toHaveBeenCalledWith(
        expect.stringContaining("找图命中 1 处"),
        expect.objectContaining({
          tone: "success",
          detail: expect.stringContaining("同图精确自检"),
        }),
      );

      // Switch to "真机实时" (live) mode and test asset
      const liveBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          ".pl-screen-tools-match-target button[aria-pressed]",
        ),
      ).find((b) => b.textContent?.includes("真机实时"));
      expect(liveBtn).not.toBeNull();
      await act(async () => {
        liveBtn?.click();
      });
      expect(container.textContent).toContain("测真机画面");

      const testAssetBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label*="assets/close_ad.png"]',
      );
      expect(testAssetBtn).not.toBeNull();
      await act(async () => {
        testAssetBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const liveCallPayload = matchSpy.mock.calls[1]?.[1];
      expect(liveCallPayload?.screenshotBase64).toBeUndefined();
      expect(stageCanvas?.getAttribute("data-live-match-frame")).toBe("true");
      expect(container.querySelector(".pl-studio-match-overlay")).not.toBeNull();
      expect(container.textContent).toContain("实时画面 · 命中 1 · 92ms");

      // Clicking "返回裁剪底图" clears live frame sync and match overlay
      const backBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("返回裁剪底图"),
      );
      expect(backBtn).not.toBeNull();
      await act(async () => {
        backBtn?.click();
        await Promise.resolve();
      });

      expect(stageCanvas?.getAttribute("data-live-match-frame")).toBeNull();
      expect(container.querySelector(".pl-studio-match-overlay")).toBeNull();
    } finally {
      vi.stubGlobal("Image", OrigImage);
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });
});
