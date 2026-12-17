// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScannedDeviceItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { DeviceScanModal } from "../pages/devices/DeviceScanModal.js";

const scannedFixtures: ScannedDeviceItem[] = [
  {
    transportAddr: "emulator-5576",
    state: "offline",
    platform: "android",
    info: "transport_id:799",
    suggestedName: "emulator-5576",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "http://test-iphone.local:45605",
    state: "unauthorized",
    platform: "ios",
    info: "name:Test-iPhone http://test-iphone.local:45605",
    suggestedName: "Test-iPhone",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "192.168.1.100:5555",
    state: "unauthorized",
    platform: "android",
    info: "model:Test_Phone",
    suggestedName: "Test Phone",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "http://offline-iphone.local:45605",
    state: "offline",
    platform: "ios",
    info: "name:Offline-iPhone http://offline-iphone.local:45605",
    suggestedName: "Offline-iPhone",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "192.168.1.102:41234",
    state: "discovered",
    platform: "android",
    info: "mdns:tls name:Test-Android",
    suggestedName: "Test-Android",
    hardwareSerial: "android:DEMO1234",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "192.168.1.102:5555",
    state: "discovered",
    platform: "android",
    info: "mdns:tcp name:Test-Android",
    suggestedName: "Test-Android",
    hardwareSerial: "android:DEMO1234",
    resolvedDeviceId: null,
  },
  {
    transportAddr: "192.168.1.103:42555",
    state: "discovered",
    platform: "android",
    info: "mdns:tls pair:192.168.1.103:37123 name:Pairing-Android",
    suggestedName: "Pairing-Android",
    pairAddr: "192.168.1.103:37123",
    resolvedDeviceId: null,
  },
];

describe("DeviceScanModal platform-aware status and title", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(async () => {
    // 预加载按需拆分的 zh-CN 语言包，避免挂载阶段异步闪烁
    await import("../lib/i18n/locales/zh-CN.js");
  });

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  async function mount(locale: "zh-CN" | "en-US"): Promise<string> {
    localStorage.setItem("pilotlight:locale", locale);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScanModal
            open
            scanned={scannedFixtures}
            scanning={false}
            onRescan={vi.fn()}
            onSelectScanned={vi.fn()}
            onAddManual={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    return document.body.textContent ?? "";
  }

  it("shows neutral title and platform-specific unauthorized hints in zh-CN", async () => {
    const text = await mount("zh-CN");
    expect(text).toContain("添加设备 · 发现 7 台");
    expect(text).not.toContain("在线设备扫描结果");
    expect(text).toContain("需要 Token");
    expect(text).toContain("http://<token>@host:port");
    expect(text).toContain("待手机授权");
    expect(text).toContain("允许」USB / 无线调试");
    expect(text).toContain("离线");
    expect(text).toContain("无线调试 · 需配对");
    expect(text).toContain("免配对直连");
    expect(text).toContain("等待配对");
    expect(text).toContain("SN DEMO1234");
    expect(text).toContain("配对端口 192.168.1.103:37123");
    expect(text).toContain("配对 / 添加");
    expect(text).toContain("ADB_LOCAL_TRANSPORT_MAX_PORT=5554");
    expect(text).toContain("手动添加");
    // Offline phantom emulator must be sorted below active/discovered devices
    expect(text.indexOf("192.168.1.102:5555")).toBeLessThan(text.indexOf("emulator-5576"));
  });

  it("shows neutral title and platform-specific unauthorized hints in en-US", async () => {
    const text = await mount("en-US");
    expect(text).toContain("Add Device · 7 Found");
    expect(text).not.toContain("Scanned Online Devices");
    expect(text).toContain("Token Required");
    expect(text).toContain("http://<token>@host:port");
    expect(text).toContain("Unauthorized");
    expect(text).toContain("USB/Wireless debugging");
    expect(text).toContain("Offline");
    expect(text).toContain("Wireless · Pair");
    expect(text).toContain("Direct TCP");
    expect(text).toContain("Ready to Pair");
    expect(text).toContain("SN DEMO1234");
    expect(text).toContain("Pair 192.168.1.103:37123");
    expect(text).toContain("Pair / Add");
    expect(text).toContain("ADB_LOCAL_TRANSPORT_MAX_PORT=5554");
    expect(text).toContain("Add Manually");
    expect(text.indexOf("192.168.1.102:5555")).toBeLessThan(text.indexOf("emulator-5576"));
  });

  it("shows scanning progress instead of empty state while scanning with zero devices", async () => {
    localStorage.setItem("pilotlight:locale", "en-US");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScanModal
            open
            scanned={[]}
            scanning
            onRescan={vi.fn()}
            onSelectScanned={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain("Scanning LAN & USB devices");
    expect(text).not.toContain("No devices found");
  });

  it("shows Docker bridge hint in empty state only when deployed in Docker", async () => {
    localStorage.setItem("pilotlight:locale", "en-US");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScanModal
            open
            scanned={[]}
            scanning={false}
            isDockerDeploy={false}
            onRescan={vi.fn()}
            onSelectScanned={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(document.body.textContent ?? "").not.toContain("Docker bridge network");

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScanModal
            open
            scanned={[]}
            scanning={false}
            isDockerDeploy
            onRescan={vi.fn()}
            onSelectScanned={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(document.body.textContent ?? "").toContain("Docker bridge network");
  });
});
