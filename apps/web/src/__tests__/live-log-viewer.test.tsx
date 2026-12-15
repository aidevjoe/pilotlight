// @vitest-environment jsdom
import "../test-setup.js";
import type { LogEvent } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { LiveLogViewer } from "../components/logs/LiveLogViewer.js";
import { I18nProvider } from "../lib/i18n/index.js";

function makeLog(overrides: Partial<LogEvent> & { message: string }): LogEvent {
  return {
    ts: 1700000000000,
    level: "info",
    kind: "log",
    runId: "run-1",
    targetKind: "device",
    targetId: "dev-1",
    ...overrides,
  };
}

describe("LiveLogViewer", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
  });

  function mount(node: React.ReactNode): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(node);
    });
    return host;
  }

  it("hides per-line scriptId:entryId for single-entry runs and shows header banner only in details mode", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "开始浏览商品",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
      makeLog({
        seq: 2,
        message: "继续浏览下一页",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];

    const standardEl = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="暂无日志" />
      </I18nProvider>,
    );

    expect(standardEl.textContent).not.toContain("example.suite:browse");
    expect(standardEl.querySelectorAll(".pl-log-group-divider")).toHaveLength(0);
    // scriptId / entryId 仅作为来源元数据，不应让普通 info 行误显示详情展开按钮
    expect(standardEl.querySelectorAll(".pl-log-ctx-btn")).toHaveLength(0);

    act(() => {
      root?.render(
        <I18nProvider>
          <LiveLogViewer logs={logs} showDetails emptyText="暂无日志" />
        </I18nProvider>,
      );
    });

    expect(standardEl.textContent).toContain("example.suite:browse");
    expect(standardEl.querySelectorAll(".pl-log-group-divider")).toHaveLength(0);
  });

  it("renders concise transition dividers for multi-entry suites and preserves raw tags in tooltip/details", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "打开签到页",
        meta: { scriptId: "example.suite", entryId: "checkin" },
      }),
      makeLog({
        seq: 2,
        message: "点击立即签到",
        meta: { scriptId: "example.suite", entryId: "checkin" },
      }),
      makeLog({
        seq: 3,
        kind: "lifecycle",
        message: "系统保活检查",
      }),
      makeLog({
        seq: 4,
        message: "签到完成",
        meta: { scriptId: "example.suite", entryId: "checkin" },
      }),
      makeLog({
        seq: 5,
        message: "开始逛商品",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
      makeLog({
        seq: 6,
        message: "浏览结束",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];
    const steps = [
      { activityId: "script:example.suite:checkin", label: "示例套装 · 每日签到" },
      { activityId: "script:example.suite:browse", label: "示例套装 · 逛商品" },
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} steps={steps} emptyText="暂无日志" />
      </I18nProvider>,
    );

    const dividers = Array.from(el.querySelectorAll<HTMLElement>(".pl-log-group-divider"));
    expect(dividers).toHaveLength(2);
    expect(
      dividers.map((d) => d.querySelector(".pl-log-group-divider-label")?.textContent),
    ).toEqual(["每日签到", "逛商品"]);
    expect(dividers.map((d) => d.getAttribute("title"))).toEqual([
      "example.suite:checkin",
      "example.suite:browse",
    ]);
    expect(el.textContent).not.toContain("example.suite:checkin");
    expect(el.textContent).not.toContain("example.suite:browse");
    expect(el.querySelectorAll(".pl-log-group-divider-raw")).toHaveLength(0);

    act(() => {
      root?.render(
        <I18nProvider>
          <LiveLogViewer logs={logs} steps={steps} showDetails emptyText="暂无日志" />
        </I18nProvider>,
      );
    });

    const rawTags = Array.from(el.querySelectorAll(".pl-log-group-divider-raw")).map(
      (n) => n.textContent,
    );
    expect(rawTags).toEqual(["example.suite:checkin", "example.suite:browse"]);
  });

  it("falls back to short entryId for multi-entry suites when steps are omitted", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "步骤一",
        meta: { scriptId: "example.suite", entryId: "checkin" },
      }),
      makeLog({
        seq: 2,
        message: "步骤二",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="暂无日志" />
      </I18nProvider>,
    );

    const dividerLabels = Array.from(el.querySelectorAll(".pl-log-group-divider-label")).map(
      (n) => n.textContent,
    );
    expect(dividerLabels).toEqual(["checkin", "browse"]);
    expect(el.textContent).not.toContain("example.suite:");
  });

  it("keeps full step labels for multi-script queues across distinct scriptIds", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "队列第一步",
        meta: { scriptId: "example.suite", entryId: "checkin" },
      }),
      makeLog({
        seq: 2,
        message: "队列第二步",
        meta: { scriptId: "example.other" },
      }),
    ];
    const steps = [
      { activityId: "script:example.suite:checkin", label: "示例套装 · 每日签到" },
      { activityId: "script:example.other", label: "独立任务 B" },
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} steps={steps} emptyText="暂无日志" />
      </I18nProvider>,
    );

    const dividerLabels = Array.from(el.querySelectorAll(".pl-log-group-divider-label")).map(
      (n) => n.textContent,
    );
    expect(dividerLabels).toEqual(["示例套装 · 每日签到", "独立任务 B"]);
    expect(el.textContent).not.toContain("example.suite:checkin");
    expect(el.textContent).not.toContain("example.other");
  });

  it("formats long millisecond durations, compacts snapshot buttons, and clamps long reasons until clicked", () => {
    const longReason =
      "全部OCR节点：09:30 示例页面@26 | 每日签到@162 | 领取奖励@160 | 任务大厅@160 | 立即前往@160 | 浏览商品得金币@210 | 限时福利中心@260 | 连续签到领好礼@310";
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        kind: "lifecycle",
        message: "Script 示例应用 · 每日任务 completed (308806ms)",
      }),
      makeLog({
        seq: 2,
        kind: "decision",
        message: "没有可做的任务了",
        reason: longReason,
        frameSeq: 174,
      }),
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="暂无日志" />
      </I18nProvider>,
    );

    expect(el.textContent).toContain("(5m 9s)");
    expect(el.textContent).not.toContain("(308806ms)");

    const snapBtn = el.querySelector<HTMLButtonElement>(".pl-log-ctx-btn");
    expect(snapBtn?.textContent?.trim()).toBe("#174");
    expect(snapBtn?.getAttribute("title")).toContain("174");

    const reasonBtn = el.querySelector<HTMLButtonElement>(".pl-log-reason--collapsible");
    expect(reasonBtn).not.toBeNull();
    expect(reasonBtn?.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      reasonBtn?.click();
    });
    expect(reasonBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(reasonBtn?.dataset.expanded).toBe("true");
  });
});
