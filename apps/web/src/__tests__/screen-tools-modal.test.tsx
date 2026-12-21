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
    triggerMode: "standard",
    installedAt: 1,
    updatedAt: 1,
    ...overrides,
  } as ScriptListItem;
}

describe("ScreenToolsModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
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

    // 仅支持 headless 的脚本被过滤，显示空态提示
    expect(document.body.textContent).toContain("No device scripts");
    expect(document.body.textContent).toContain("Install a device script to save assets");
    expect(document.body.textContent).not.toContain("Headless Task");

    // 不再使用 .pl-chip，点击 .pl-screen-tools-pkg 复制 startApp 代码
    expect(document.body.querySelector(".pl-chip")).toBeNull();
    const pkgBtn = document.body.querySelector<HTMLButtonElement>(".pl-screen-tools-pkg");
    expect(pkgBtn).not.toBeNull();
    expect(pkgBtn?.textContent).toContain("com.example.shopapp");
    await act(async () => {
      pkgBtn?.click();
    });
    expect(onInsertCode).toHaveBeenCalledWith(
      'await ctx.device.app.start("com.example.shopapp");',
      "com.example.shopapp",
    );

    // 模板模式徽标仅显示分辨率（不显示节点数与耗时）
    expect(document.body.textContent).toContain("1080×2348");
    expect(document.body.textContent).not.toContain("65 nodes");

    // 切换到元素拾取模式后显示节点数与耗时
    const elementsTab = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>("button.pl-tab"),
    ).find((b) => b.textContent?.includes("Inspector"));
    await act(async () => {
      elementsTab?.click();
    });
    expect(document.body.textContent).toContain("65 nodes");
    expect(document.body.textContent).toContain("339ms");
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
    const scriptSelect = Array.from(
      document.body.querySelectorAll<HTMLSelectElement>("select"),
    ).find((s) => s.textContent?.includes("Demo Shop Task"));
    expect(scriptSelect).toBeDefined();
    expect(scriptSelect?.value).toBe("android-script");
    expect(scriptSelect?.textContent).not.toContain("Headless Job");

    // 缩放步进 1 -> 150% -> 200%，点击重置恢复适应画布
    const zoomInBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    );
    const zoomResetBtn = document.body.querySelector<HTMLButtonElement>(
      '.pl-screen-tools-zoom button[title="Fit canvas"]',
    );
    expect(zoomResetBtn?.textContent).toContain("Fit canvas");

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
    expect(zoomResetBtn?.textContent).toContain("Fit canvas");

    // 透明 Mask 开关展开阈值面板并将匹配模式切换为 mask
    const maskSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Extract Transparent Mask"]',
    );
    expect(maskSwitch).not.toBeNull();
    expect(maskSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).not.toContain("Foreground Threshold");

    await act(async () => {
      maskSwitch?.click();
    });
    expect(maskSwitch?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Foreground Threshold");

    const modeSelect = document.body.querySelector<HTMLSelectElement>('select[title="Match mode"]');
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

      // 选中 UI 节点并点击「以此区域去切模板」生成裁剪框
      const nodeRow = document.body.querySelector<HTMLButtonElement>(".pl-inspect-node-row");
      expect(nodeRow).not.toBeNull();
      await act(async () => {
        nodeRow?.click();
      });
      const cutBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("Crop as Template"),
      );
      expect(cutBtn).not.toBeNull();
      await act(async () => {
        cutBtn?.click();
        await Promise.resolve();
      });

      // 默认匹配目标为 snapshot
      const snapshotBtn = document.body.querySelector<HTMLButtonElement>(
        '.pl-screen-tools-match-target button[aria-pressed="true"]',
      );
      expect(snapshotBtn?.textContent).toContain("Current Snapshot");

      const testCropBtn = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent?.includes("Test Snapshot"));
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

      const stageCanvas = document.body.querySelector<HTMLCanvasElement>(
        "canvas.pl-screen-tools-media",
      );
      // 快照模式保持原底图，不切到实时帧
      expect(stageCanvas?.getAttribute("data-live-match-frame")).toBeNull();
      expect(document.body.querySelector(".pl-studio-match-overlay")).not.toBeNull();
      expect(document.body.textContent).toContain("Snapshot · 1 hit(s) · 41ms");
      expect(document.body.textContent).toContain("Clear Overlay");
      expect(onNotify).toHaveBeenCalledWith(
        expect.stringContaining("Matched 1 hit(s)"),
        expect.objectContaining({
          tone: "success",
          detail: expect.stringContaining("Exact self-match on the same snapshot"),
        }),
      );

      // 切换至真机实时模式并测试资产
      const liveBtn = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>(
          ".pl-screen-tools-match-target button[aria-pressed]",
        ),
      ).find((b) => b.textContent?.includes("Live Device"));
      expect(liveBtn).not.toBeNull();
      await act(async () => {
        liveBtn?.click();
      });
      expect(document.body.textContent).toContain("Test Live");

      const testAssetBtn = document.body.querySelector<HTMLButtonElement>(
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
      expect(document.body.querySelector(".pl-studio-match-overlay")).not.toBeNull();
      expect(document.body.textContent).toContain("Live · 1 hit(s) · 92ms");

      // 点击「返回裁剪底图」清除实时帧与匹配标注
      const backBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.includes("Back to Crop Frame"),
      );
      expect(backBtn).not.toBeNull();
      await act(async () => {
        backBtn?.click();
        await Promise.resolve();
      });

      expect(stageCanvas?.getAttribute("data-live-match-frame")).toBeNull();
      expect(document.body.querySelector(".pl-studio-match-overlay")).toBeNull();
    } finally {
      vi.stubGlobal("Image", OrigImage);
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });
});
