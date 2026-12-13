import { afterEach, describe, expect, it, vi } from "vitest";

const { performGuardedBinaryFetchMock } = vi.hoisted(() => ({
  performGuardedBinaryFetchMock: vi.fn(),
}));

vi.mock("@pilot/script-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pilot/script-runner")>();
  return {
    ...actual,
    performGuardedBinaryFetch: performGuardedBinaryFetchMock,
  };
});

import { MarketClient } from "../src/client.js";

afterEach(() => {
  performGuardedBinaryFetchMock.mockReset();
});

describe("@pilot/script-market allowProxyFakeIp dynamic getter", () => {
  it("reads allowProxyFakeIp dynamically on each remote fetch without recreating MarketClient", async () => {
    let allowFakeIp = false;
    const emptyIndexBytes = new TextEncoder().encode(JSON.stringify({ version: 1, packages: [] }));
    performGuardedBinaryFetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: {},
      body: emptyIndexBytes,
    });

    const client = new MarketClient({
      allowProxyFakeIp: () => allowFakeIp,
      indexCacheTtlMs: 0,
      sources: [
        {
          id: "remote",
          name: "Remote Market",
          kind: "http",
          indexUrl: "https://market.example.com/index.json",
          enabled: true,
        },
      ],
    });

    await client.fetchIndex("remote", { forceRefresh: true });
    expect(performGuardedBinaryFetchMock).toHaveBeenNthCalledWith(
      1,
      "https://market.example.com/index.json",
      expect.any(Object),
      expect.objectContaining({ allowProxyFakeIp: false }),
    );

    allowFakeIp = true;
    await client.fetchIndex("remote", { forceRefresh: true });
    expect(performGuardedBinaryFetchMock).toHaveBeenNthCalledWith(
      2,
      "https://market.example.com/index.json",
      expect.any(Object),
      expect.objectContaining({ allowProxyFakeIp: true }),
    );

    allowFakeIp = false;
    await client.fetchIndex("remote", { forceRefresh: true });
    expect(performGuardedBinaryFetchMock).toHaveBeenNthCalledWith(
      3,
      "https://market.example.com/index.json",
      expect.any(Object),
      expect.objectContaining({ allowProxyFakeIp: false }),
    );
  });
});
