import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../lib/i18n/index.js";
import { makeDefaultDraft, type ScriptTargetOption } from "../pages/schedules/helpers.js";
import { ScheduleFormModal } from "../pages/schedules/ScheduleFormModal.js";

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
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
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
    const initialDraft = makeDefaultDraft([], options, "Daily Auto Task", {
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

    await clickButtonByText("Interval");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("Every 15m");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("Cron");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    await clickButtonByText("By Time");
    expect(document.querySelectorAll(".pl-schedule-trigger-box")).toHaveLength(1);

    const duplicateKeyErrors = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(duplicateKeyErrors).toHaveLength(0);

    // 验证 Headless 模式默认超时为 300 秒，且高级调度策略采用 3 列布局与专属并发文案
    expect(initialDraft.taskTimeoutSeconds).toBe(300);
    const advBtn = Array.from(document.querySelectorAll("button")).find((el) =>
      el.textContent?.includes("Advanced Scheduling"),
    );
    expect(advBtn).toBeTruthy();
    await act(async () => {
      advBtn?.click();
    });
    expect(document.querySelector(".pl-grid.pl-grid-3")).toBeTruthy();
    expect(document.body.textContent).toContain("When Concurrency Is Full");
    expect(document.body.textContent).toContain("Queue for next slot");
    expect(document.body.textContent).toContain("Allow missed-run catch-up");
    const timeoutInput = Array.from(document.querySelectorAll('input[type="number"]')).find(
      (el) => (el as HTMLInputElement).value === "300",
    );
    expect(timeoutInput).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (el) => el.textContent?.trim() === "Save as New",
      ),
    ).toBe(false);
  });

  it("renders Save as New button in footer when editing an existing schedule", async () => {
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
    const initialDraft = makeDefaultDraft([], options, "Daily Auto Task", {
      targetKind: "headless",
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScheduleFormModal
            open
            editing
            initialDraft={initialDraft}
            sessionKey={2}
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

    expect(
      Array.from(document.querySelectorAll("button")).some(
        (el) => el.textContent?.trim() === "Save as New",
      ),
    ).toBe(true);
  });
});
