import type { RunControl, TraceLoggerContract } from "@pilot/contracts";
import type { AutomationSession } from "@pilot/device-gateway";
import {
  type L2SubprocessDriver,
  ScriptInstallError,
  type ScriptInstaller,
} from "@pilot/script-runner";
import type {
  ConfigRepository,
  KvRepository,
  PatrolRepository,
  ScriptRepository,
  ScriptVersionRepository,
} from "@pilot/storage";
import { describe, expect, it } from "vitest";
import type { TargetRuntimeRegistry } from "../src/execution/runtime/registry.js";
import type { RunExecutionLease } from "../src/execution/runtime/types.js";
import { ScriptExecutor } from "../src/execution/script-executor.js";
import { KvStoreHandle, SessionNotifyHandle } from "../src/scripts/session-device-handle.js";
import { readCurrentAppVersion } from "../src/update-checker.js";

/** 极简 KV 替身：只记录真实存储的读写，用于断言 dry-run 是否落盘。 */
class FakeKvRepo {
  readonly data = new Map<string, unknown>();
  setCalls = 0;
  deleteCalls = 0;

  get(namespace: string, key: string): unknown {
    return this.data.get(`${namespace}:${key}`);
  }

  set(namespace: string, key: string, value: unknown): void {
    this.setCalls += 1;
    this.data.set(`${namespace}:${key}`, value);
  }

  delete(namespace: string, key: string): boolean {
    this.deleteCalls += 1;
    return this.data.delete(`${namespace}:${key}`);
  }
}

function asRepo(fake: FakeKvRepo): KvRepository {
  return fake as unknown as KvRepository;
}

describe("KvStoreHandle", () => {
  it("keeps writes in memory during dry-run without persisting to storage", async () => {
    const repo = new FakeKvRepo();
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    await store.set("lit:2026-12-05", { done: true });

    expect(repo.setCalls).toBe(0);
    expect(repo.data.size).toBe(0);
  });

  it("reads back overlay writes during dry-run to preserve branch fidelity", async () => {
    const repo = new FakeKvRepo();
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    const prev = (((await store.get("runCount")) as number | undefined) ?? 0) + 1;
    await store.set("runCount", prev);

    expect(await store.get("runCount")).toBe(1);
    expect(repo.setCalls).toBe(0);
  });

  it("reads untouched keys from backing storage during dry-run", async () => {
    const repo = new FakeKvRepo();
    repo.data.set("script:pdd.billion-coupon:lit:2026-12-05", { done: true });
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    expect(await store.get("lit:2026-12-05")).toEqual({ done: true });
  });

  it("tombstones deletes during dry-run without mutating backing storage", async () => {
    const repo = new FakeKvRepo();
    repo.data.set("script:pdd.billion-coupon:cursor", 42);
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    expect(await store.delete("cursor")).toBe(true);
    expect(await store.get("cursor")).toBeUndefined();
    expect(await store.delete("cursor")).toBe(false);
    expect(repo.deleteCalls).toBe(0);
    expect(repo.data.get("script:pdd.billion-coupon:cursor")).toBe(42);
  });

  it("persists writes to backing storage in live mode", async () => {
    const repo = new FakeKvRepo();
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon");

    await store.set("lit:2026-12-05", { done: true });

    expect(repo.setCalls).toBe(1);
    expect(repo.data.get("script:pdd.billion-coupon:lit:2026-12-05")).toEqual({ done: true });
  });
});

describe("SessionNotifyHandle", () => {
  function fakeSession() {
    const notes: string[] = [];
    const sent: unknown[] = [];
    const session = {
      trace: {
        info: (message: string) => {
          notes.push(message);
        },
      },
      notify: async (event: unknown) => {
        sent.push(event);
      },
    } as unknown as AutomationSession;
    return { session, notes, sent };
  }

  it("collects notifications during dry-run without dispatching live channels", async () => {
    const { session, notes, sent } = fakeSession();
    const notify = new SessionNotifyHandle(session, "dryRun");

    await notify.send({ title: "Patrol match", body: "First match", level: "warn" });

    expect(sent).toHaveLength(0);
    expect(notify.intercepted).toHaveLength(1);
    expect(notes[0]).toContain("[dry-run]");
  });

  it("dispatches notifications in live mode", async () => {
    const { session, sent } = fakeSession();
    const notify = new SessionNotifyHandle(session);

    await notify.send({ title: "Patrol match", body: "First match" });

    expect(sent).toHaveLength(1);
    expect(notify.intercepted).toHaveLength(0);
  });
});

describe("ScriptExecutor minPilotVersion runtime guard", () => {
  it("rejects executeInline with INCOMPATIBLE_PILOT_VERSION before invoking subprocess driver", async () => {
    let driverCalls = 0;
    const manifest = {
      id: "acme.future-exec",
      name: "Future Exec",
      version: "2.0.0",
      minPilotVersion: "99.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: [],
    };
    const executor = new ScriptExecutor({
      configRepo: {} as ConfigRepository,
      patrolRepo: {} as PatrolRepository,
      scriptRepo: {
        getById: () => ({
          scriptId: "acme.future-exec",
          name: "Future Exec",
          version: "2.0.0",
          enabled: true,
          manifest,
          sourceCode: "export default { async run() {} };",
        }),
      } as unknown as ScriptRepository,
      scriptVersionRepo: {
        getActive: () => ({
          scriptId: "acme.future-exec",
          version: "2.0.0",
          manifest,
          installDir: "/tmp/unused",
          bundlePath: "/tmp/unused/bundle.mjs",
        }),
      } as unknown as ScriptVersionRepository,
      scriptInstaller: {
        getVersion: async () => null,
      } as unknown as ScriptInstaller,
      scriptDriver: {
        run: async () => {
          driverCalls += 1;
          return { ok: true, durationMs: 1 };
        },
      } as unknown as L2SubprocessDriver,
      runtimeRegistry: {} as TargetRuntimeRegistry,
    });

    const controller = new AbortController();
    await expect(
      executor.executeInline({
        runId: "run-guard-1",
        target: { kind: "headless", id: "headless:default" },
        lease: {
          createCapabilities: async () => {
            throw new Error("should not create capabilities for incompatible script");
          },
        } as unknown as RunExecutionLease,
        scriptId: "acme.future-exec",
        dryRun: false,
        control: { signal: controller.signal, stoppedByUser: false } as RunControl,
        trace: { lifecycle: () => {} } as unknown as TraceLoggerContract,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ScriptInstallError &&
        err.code === "INCOMPATIBLE_PILOT_VERSION" &&
        err.details?.requiredPilotVersion === "99.0.0" &&
        err.details?.currentPilotVersion === readCurrentAppVersion()
      );
    });
    expect(driverCalls).toBe(0);
  });

  it("prioritizes INCOMPATIBLE_PILOT_VERSION over unknown future permissions/platforms on downgrade", async () => {
    const manifest = {
      id: "acme.future-downgrade",
      name: "Future Downgrade",
      version: "3.0.0",
      minPilotVersion: "99.0.0",
      entry: "index.ts",
      platforms: ["future-os"],
      permissions: ["future.capability"],
    };
    const executor = new ScriptExecutor({
      configRepo: {} as ConfigRepository,
      patrolRepo: {} as PatrolRepository,
      scriptRepo: {
        getById: () => ({
          scriptId: "acme.future-downgrade",
          name: "Future Downgrade",
          version: "3.0.0",
          enabled: true,
          manifest,
          sourceCode: "export default { async run() {} };",
        }),
      } as unknown as ScriptRepository,
      scriptVersionRepo: {
        getActive: () => ({
          scriptId: "acme.future-downgrade",
          version: "3.0.0",
          manifest,
          installDir: "/tmp/unused",
          bundlePath: "/tmp/unused/bundle.mjs",
        }),
      } as unknown as ScriptVersionRepository,
      scriptInstaller: {
        getVersion: async () => null,
      } as unknown as ScriptInstaller,
      scriptDriver: {
        run: async () => ({ ok: true, durationMs: 1 }),
      } as unknown as L2SubprocessDriver,
      runtimeRegistry: {} as TargetRuntimeRegistry,
    });

    expect(() => executor.resolveAndValidateScriptTarget("acme.future-downgrade")).toThrow(
      ScriptInstallError,
    );

    const controller = new AbortController();
    await expect(
      executor.executeInline({
        runId: "run-guard-2",
        target: { kind: "headless", id: "headless:default" },
        lease: {
          createCapabilities: async () => {
            throw new Error("should not create capabilities for incompatible script");
          },
        } as unknown as RunExecutionLease,
        scriptId: "acme.future-downgrade",
        dryRun: false,
        control: { signal: controller.signal, stoppedByUser: false } as RunControl,
        trace: { lifecycle: () => {} } as unknown as TraceLoggerContract,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ScriptInstallError &&
        err.code === "INCOMPATIBLE_PILOT_VERSION" &&
        err.details?.requiredPilotVersion === "99.0.0" &&
        err.details?.currentPilotVersion === readCurrentAppVersion()
      );
    });
  });
});
