// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ActiveRunItem } from "../lib/api/types.js";
import {
  countScopeRuns,
  findAllScriptRuns,
  findScopeRuns,
  runButtonLabel,
  stopButtonLabel,
} from "../lib/store.js";

function makeRun(
  runId: string,
  scriptId: string | undefined,
  targetId: string,
  entryId?: string,
): ActiveRunItem {
  return {
    runId,
    targetKind: "device",
    targetId,
    runKind: "script",
    label: runId,
    dryRun: false,
    startedAt: 1,
    scriptId,
    entryId,
  };
}

describe("script run button state", () => {
  const runs = [
    makeRun("r1", "demo.param", "android:m20"),
    makeRun("r2", "demo.param", "ios:jp"),
    makeRun("r3", "demo.param", "android:m20", "sign-in"),
    makeRun("r4", "other.script", "android:m20"),
    makeRun("r5", undefined, "android:m20"),
  ];

  it("matches by script, entry and target scope", () => {
    expect(countScopeRuns(runs, { scriptId: "demo.param", targetIds: ["android:m20"] })).toBe(1);
    expect(
      countScopeRuns(runs, { scriptId: "demo.param", targetIds: ["android:m20", "ios:jp"] }),
    ).toBe(2);
    expect(
      countScopeRuns(runs, {
        scriptId: "demo.param",
        entryId: "sign-in",
        targetIds: ["android:m20"],
      }),
    ).toBe(1);
    expect(
      countScopeRuns(runs, {
        scriptId: "demo.param",
        entryId: "other-entry",
        targetIds: ["android:m20"],
      }),
    ).toBe(0);
    expect(countScopeRuns(runs, { scriptId: "missing", targetIds: ["android:m20"] })).toBe(0);
  });

  it("returns run ids for stopping the exact scope", () => {
    expect(
      findScopeRuns(runs, { scriptId: "demo.param", targetIds: ["android:m20"] }).map(
        (r) => r.runId,
      ),
    ).toEqual(["r1"]);
    expect(
      findScopeRuns(runs, {
        scriptId: "demo.param",
        entryId: "sign-in",
        targetIds: ["android:m20"],
      }).map((r) => r.runId),
    ).toEqual(["r3"]);
    expect(
      findScopeRuns(runs, {
        scriptId: "demo.param",
        targetIds: ["android:m20", "ios:jp"],
      }).map((r) => r.runId),
    ).toEqual(["r1", "r2"]);
  });

  it("aggregates all targets for a script entry regardless of current selection", () => {
    const all = findAllScriptRuns(runs, "demo.param");
    expect(all.map((r) => r.runId)).toEqual(["r1", "r2"]);
    const byEntry = findAllScriptRuns(runs, "demo.param", "sign-in");
    expect(byEntry.map((r) => r.runId)).toEqual(["r3"]);
    // 当前 UI 只选中一台设备时，findScopeRuns 仍只返回一台；自动化停止不能用它
    expect(findScopeRuns(runs, { scriptId: "demo.param", targetIds: ["android:m20"] }).length).toBe(
      1,
    );
    expect(findAllScriptRuns(runs, "demo.param").length).toBe(2);
  });

  it("labels the stop button with device count only for multiple runs", () => {
    expect(stopButtonLabel(1)).toBe("停止");
    expect(stopButtonLabel(3)).toBe("停止 (3 台)");
  });

  it("never shows device count for single-device scope", () => {
    expect(
      runButtonLabel({ runningCount: 1, pending: false, deviceCount: 1, baseLabel: "运行" }),
    ).toBe("执行中");
    expect(
      runButtonLabel({
        runningCount: 3,
        pending: false,
        deviceCount: 1,
        baseLabel: "立即运行",
      }),
    ).toBe("执行中");
  });

  it("shows device count only when multi-device scope has multiple runs", () => {
    expect(
      runButtonLabel({ runningCount: 1, pending: false, deviceCount: 3, baseLabel: "立即运行" }),
    ).toBe("执行中");
    expect(
      runButtonLabel({ runningCount: 2, pending: false, deviceCount: 3, baseLabel: "立即运行" }),
    ).toBe("执行中 (2 台)");
  });

  it("shows pending label before the server reports a run", () => {
    expect(
      runButtonLabel({ runningCount: 0, pending: true, deviceCount: 1, baseLabel: "运行" }),
    ).toBe("启动中...");
    expect(
      runButtonLabel({ runningCount: 1, pending: true, deviceCount: 1, baseLabel: "运行" }),
    ).toBe("执行中");
    expect(
      runButtonLabel({ runningCount: 0, pending: false, deviceCount: 1, baseLabel: "运行" }),
    ).toBe("运行");
  });
});
