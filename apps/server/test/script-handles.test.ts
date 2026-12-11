import type { AutomationSession } from "@pilot/device-gateway";
import type { KvRepository } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { KvStoreHandle, SessionNotifyHandle } from "../src/scripts/session-device-handle.js";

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
  it("dry-run 期间写入只进内存层，绝不落盘", async () => {
    const repo = new FakeKvRepo();
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    await store.set("lit:2026-12-05", { done: true });

    expect(repo.setCalls).toBe(0);
    expect(repo.data.size).toBe(0);
  });

  it("dry-run 期间读回自己刚写的值，保证分支保真", async () => {
    const repo = new FakeKvRepo();
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    const prev = ((await store.get<number>("runCount")) ?? 0) + 1;
    await store.set("runCount", prev);

    expect(await store.get<number>("runCount")).toBe(1);
    expect(repo.setCalls).toBe(0);
  });

  it("dry-run 期间未写过的 key 仍读真实存储", async () => {
    const repo = new FakeKvRepo();
    repo.data.set("script:pdd.billion-coupon:lit:2026-12-05", { done: true });
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    expect(await store.get("lit:2026-12-05")).toEqual({ done: true });
  });

  it("dry-run 期间 delete 只做 tombstone，不影响真实数据", async () => {
    const repo = new FakeKvRepo();
    repo.data.set("script:pdd.billion-coupon:cursor", 42);
    const store = new KvStoreHandle(asRepo(repo), "pdd.billion-coupon", "dryRun");

    expect(await store.delete("cursor")).toBe(true);
    expect(await store.get("cursor")).toBeUndefined();
    expect(await store.delete("cursor")).toBe(false);
    expect(repo.deleteCalls).toBe(0);
    expect(repo.data.get("script:pdd.billion-coupon:cursor")).toBe(42);
  });

  it("live 模式写入真实落盘", async () => {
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
        note: (message: string) => {
          notes.push(message);
        },
      },
      notify: async (event: unknown) => {
        sent.push(event);
      },
    } as unknown as AutomationSession;
    return { session, notes, sent };
  }

  it("dry-run 期间只收集，不触发真实推送通道", async () => {
    const { session, notes, sent } = fakeSession();
    const notify = new SessionNotifyHandle(session, "dryRun");

    await notify.send({ title: "巡检命中", body: "第 1 次命中", level: "warn" });

    expect(sent).toHaveLength(0);
    expect(notify.intercepted).toHaveLength(1);
    expect(notes[0]).toContain("[dry-run]");
  });

  it("live 模式真实推送", async () => {
    const { session, sent } = fakeSession();
    const notify = new SessionNotifyHandle(session);

    await notify.send({ title: "巡检命中", body: "第 1 次命中" });

    expect(sent).toHaveLength(1);
    expect(notify.intercepted).toHaveLength(0);
  });
});
