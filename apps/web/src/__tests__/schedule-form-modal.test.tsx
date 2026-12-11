import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../lib/i18n/index.js";
import { ScheduleFormModal } from "../pages/schedules/ScheduleFormModal.js";
import { type ScriptTargetOption, makeDefaultDraft } from "../pages/schedules/helpers.js";

const mockPushToast = vi.fn();

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    status: { mode: "headless", devices: { enabled: false, persistedCount: 0, activeLeases: 0 } },
    statusLoaded: true,
    isHeadlessMode: true,
    pushToast: mockPushToast,
  }),
}));

describe("ScheduleFormModal headless mode rendering", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("does not duplicate trigger cards when switching schedule types or clicking options repeatedly", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const options: ScriptTargetOption[] = [
      {
        id: "script:hl.demo",
        label: "Demo Job",
        shortLabel: "Demo Job",
        groupKey: "app:__other__",
        groupTitle: "Other",
        appKey: "__other__",
        appLabel: "Other",
        platforms: ["headless"],
      },
    ];
    const initialDraft = makeDefaultDraft([], options, "每日自动任务", {
      targetKind: "headless",
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScheduleFormModal
            open
            editing={false}
            initialDraft={initialDraft}
            sessionKey={1}
            devices={[]}
            deviceMap={new Map()}
            availableTargetOptions={options}
            targetOptionMap={new Map(options.map((o) => [o.id, o]))}
            onClose={() => {}}
            onSaved={async () => {}}
          />
        </I18nProvider>,
      );
    });

    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    const clickButtonByText = async (label: string) => {
      const btn = Array.from(document.querySelectorAll("button")).find(
        (el) => el.textContent?.trim() === label,
      );
      expect(btn).toBeTruthy();
      await act(async () => {
        btn?.click();
      });
    };

    await clickButtonByText("固定间隔");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("每 15 分钟");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("Cron 表达式");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("时间点 / 窗口");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    const duplicateKeyErrors = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(duplicateKeyErrors).toHaveLength(0);
  });
});
