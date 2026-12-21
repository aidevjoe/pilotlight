// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceShellDrawer } from "../components/device/DeviceShellDrawer.js";
import { api } from "../lib/api/client.js";
import { I18nProvider } from "../lib/i18n/index.js";

describe("DeviceShellDrawer", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.restoreAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("executes preset and custom commands, renders stdout/stderr/exitCode, supports Up/Down history, Clear, and ignores stale device responses", async () => {
    let resolveSlow!: (value: {
      ok: boolean;
      deviceId: string;
      command: string;
      exitCode: number;
      stdout: string;
      stderr: string;
      truncated: boolean;
      durationMs: number;
    }) => void;
    const slowPromise = new Promise<{
      ok: boolean;
      deviceId: string;
      command: string;
      exitCode: number;
      stdout: string;
      stderr: string;
      truncated: boolean;
      durationMs: number;
    }>((resolve) => {
      resolveSlow = resolve;
    });

    const shellSpy = vi
      .spyOn(api, "runDeviceShell")
      .mockResolvedValueOnce({
        ok: true,
        deviceId: "android:test-1",
        command: "dumpsys battery",
        exitCode: 0,
        stdout: "  level: 85\n  AC powered: true\n",
        stderr: "",
        truncated: false,
        durationMs: 42,
      })
      .mockResolvedValueOnce({
        ok: false,
        deviceId: "android:test-1",
        command: "badcmd",
        exitCode: 127,
        stdout: "",
        stderr: "/system/bin/sh: badcmd: inaccessible or not found\n",
        truncated: false,
        durationMs: 18,
      })
      .mockImplementationOnce(() => slowPromise);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceShellDrawer
            open
            deviceId="android:test-1"
            deviceName="Test-Android"
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    // Click preset chip "电池信息"
    const batteryBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(".pl-shell-preset-chip"),
    ).find((b) => b.textContent?.includes("Battery"));
    expect(batteryBtn).toBeDefined();

    await act(async () => {
      batteryBtn?.click();
      await Promise.resolve();
    });

    expect(shellSpy).toHaveBeenCalledWith("android:test-1", "dumpsys battery");
    expect(document.body.textContent).toContain("level: 85");
    expect(document.body.textContent).toContain("exit 0");

    // 通过输入框和表单提交自定义失败命令
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="ADB Shell command input"]',
    );
    const form = document.body.querySelector<HTMLFormElement>("form.pl-shell-input-row");
    expect(input).not.toBeNull();
    expect(form).not.toBeNull();

    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "badcmd");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });

    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(shellSpy).toHaveBeenCalledWith("android:test-1", "badcmd");
    expect(document.body.textContent).toContain("exit 127");
    expect(document.body.textContent).toContain("inaccessible or not found");

    // ArrowUp recalls history, ArrowDown walks forward and clears input at the end
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(input?.value).toBe("badcmd");

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(input?.value).toBe("dumpsys battery");

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(input?.value).toBe("badcmd");

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(input?.value).toBe("");

    // Clear button empties output log
    const clearBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Clear"),
    );
    expect(clearBtn).toBeDefined();
    await act(async () => {
      clearBtn?.click();
    });
    expect(document.body.textContent).not.toContain("level: 85");

    // Start slow command on device 1, switch to device 2 before it resolves -> stale output ignored
    await act(async () => {
      batteryBtn?.click();
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceShellDrawer
            open
            deviceId="android:test-2"
            deviceName="Test-Android-2"
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await act(async () => {
      resolveSlow({
        ok: true,
        deviceId: "android:test-1",
        command: "dumpsys battery",
        exitCode: 0,
        stdout: "STALE_FROM_DEVICE_1",
        stderr: "",
        truncated: false,
        durationMs: 100,
      });
      await Promise.resolve();
    });
    expect(document.body.textContent).not.toContain("STALE_FROM_DEVICE_1");
  });
});
