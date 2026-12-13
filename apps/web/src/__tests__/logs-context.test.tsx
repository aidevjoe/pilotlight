// @vitest-environment jsdom
import type { LogEvent } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  LogsProvider,
  MAX_LOGS_PER_RUN,
  MAX_RUN_BUCKETS,
  useLiveLogs,
  useLogsActions,
} from "../lib/logs-context.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeLog(runId: string, seq: number, message = `msg-${seq}`): LogEvent {
  return {
    seq,
    ts: 1_733_241_000_000 + seq,
    targetKind: "device",
    targetId: "dev-1",
    runId,
    level: "info",
    kind: "log",
    message,
  };
}

interface HarnessRef {
  actions?: ReturnType<typeof useLogsActions>;
  state?: ReturnType<typeof useLiveLogs>;
}

function LogsHarness({ refBox }: { refBox: HarnessRef }) {
  refBox.actions = useLogsActions();
  refBox.state = useLiveLogs();
  return null;
}

describe("LogsProvider per-run LRU buckets", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  function mountHarness() {
    const refBox: HarnessRef = {};

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <LogsProvider>
          <LogsHarness refBox={refBox} />
        </LogsProvider>,
      );
    });

    return {
      getActions: () => {
        if (!refBox.actions) throw new Error("LogsHarness actions not mounted");
        return refBox.actions;
      },
      getState: () => {
        if (!refBox.state) throw new Error("LogsHarness state not mounted");
        return refBox.state;
      },
    };
  }

  it("isolates logs per runId and caps each bucket at MAX_LOGS_PER_RUN without evicting other runs", () => {
    const { getActions, getState } = mountHarness();

    act(() => {
      getActions().appendLiveLog(makeLog("run-quiet", 1, "quiet-1"));
      getActions().appendLiveLog(makeLog("run-quiet", 2, "quiet-2"));
      for (let i = 1; i <= MAX_LOGS_PER_RUN + 25; i += 1) {
        getActions().appendLiveLog(makeLog("run-noisy", 10 + i, `noisy-${i}`));
      }
    });

    const quietLogs = getState().getLogsForRun("run-quiet");
    const noisyLogs = getState().getLogsForRun("run-noisy");

    expect(quietLogs).toHaveLength(2);
    expect(quietLogs[0]?.message).toBe("quiet-1");
    expect(noisyLogs).toHaveLength(MAX_LOGS_PER_RUN);
    expect(noisyLogs[0]?.message).toBe("noisy-26");
    expect(noisyLogs[noisyLogs.length - 1]?.message).toBe(`noisy-${MAX_LOGS_PER_RUN + 25}`);
    expect(getActions().getLastSeq()).toBe(10 + MAX_LOGS_PER_RUN + 25);
  });

  it("deduplicates repeated seq events and evicts least-recently-updated buckets past MAX_RUN_BUCKETS", () => {
    const { getActions, getState } = mountHarness();

    act(() => {
      getActions().appendLiveLog(makeLog("run-0", 1, "first"));
      getActions().appendLiveLog(makeLog("run-0", 1, "duplicate-seq"));
      for (let i = 1; i < MAX_RUN_BUCKETS; i += 1) {
        getActions().appendLiveLog(makeLog(`run-${i}`, i + 1));
      }
      // Refresh run-0 so run-1 becomes the oldest bucket.
      getActions().appendLiveLog(makeLog("run-0", 1000, "refreshed"));
      // Adding one more bucket should evict run-1, keeping run-0.
      getActions().appendLiveLog(makeLog("run-new", 1001, "newest"));
    });

    const run0Logs = getState().getLogsForRun("run-0");
    expect(run0Logs.map((l) => l.message)).toEqual(["first", "refreshed"]);
    expect(getState().getLogsForRun("run-1")).toHaveLength(0);
    expect(getState().getLogsForRun("run-new")).toHaveLength(1);
  });

  it("supports clearing a single run bucket or all buckets", () => {
    const { getActions, getState } = mountHarness();

    act(() => {
      getActions().appendLiveLog(makeLog("run-a", 1, "a-1"));
      getActions().appendLiveLog(makeLog("run-b", 2, "b-1"));
    });

    act(() => {
      getState().clearLiveLogs("run-a");
    });
    expect(getState().getLogsForRun("run-a")).toHaveLength(0);
    expect(getState().getLogsForRun("run-b")).toHaveLength(1);

    act(() => {
      getState().clearLiveLogs();
    });
    expect(getState().getLogsForRun("run-b")).toHaveLength(0);
    expect(getState().liveLogs).toHaveLength(0);
  });
});
