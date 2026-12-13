import { afterEach, describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({
  lookupMock:
    vi.fn<
      (
        hostname: string,
        options: { all: true; verbatim: true },
      ) => Promise<Array<{ address: string; family: number }>>
    >(),
}));

vi.mock("node:dns/promises", () => ({
  lookup: lookupMock,
}));

import { BlockedAddressError, resolveAndAssertAllowedHost } from "../src/net-guard.js";

afterEach(() => {
  lookupMock.mockReset();
  Reflect.deleteProperty(process.env, "PILOT_BLOCK_PROXY_FAKE_IP");
});

describe("@pilot/script-runner net-guard proxy Fake-IP policy", () => {
  it("blocks public domain resolving to 198.18.0.0/15 by default and ignores removed env var", async () => {
    lookupMock.mockResolvedValue([{ address: "198.18.0.1", family: 4 }]);
    process.env.PILOT_BLOCK_PROXY_FAKE_IP = "false";

    await expect(resolveAndAssertAllowedHost("api.example.com", false)).rejects.toThrowError(
      BlockedAddressError,
    );
    await expect(resolveAndAssertAllowedHost("api.example.com", false, false)).rejects.toThrow(
      /设置 → 运行与数据 → 脚本网关/,
    );
    await expect(resolveAndAssertAllowedHost("api.example.com", false, false)).rejects.toThrow(
      /Settings → Runtime & Data → Script Gateway/,
    );

    lookupMock.mockResolvedValue([{ address: "::ffff:198.18.1.2", family: 6 }]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false)).rejects.toThrowError(
      BlockedAddressError,
    );
  });

  it("allows public domain resolving to 198.18.0.0/15 when allowProxyFakeIp is enabled", async () => {
    lookupMock.mockResolvedValue([{ address: "198.18.0.1", family: 4 }]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false, true)).resolves.toEqual({
      address: "198.18.0.1",
      family: 4,
    });

    lookupMock.mockResolvedValue([{ address: "198.19.255.254", family: 4 }]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false, true)).resolves.toEqual({
      address: "198.19.255.254",
      family: 4,
    });

    lookupMock.mockResolvedValue([{ address: "::ffff:198.18.2.3", family: 6 }]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false, true)).resolves.toEqual({
      address: "::ffff:198.18.2.3",
      family: 6,
    });
  });

  it("still blocks literal Fake-IP addresses even when allowProxyFakeIp is enabled", async () => {
    await expect(resolveAndAssertAllowedHost("198.18.0.1", false, true)).rejects.toThrowError(
      BlockedAddressError,
    );
    await expect(resolveAndAssertAllowedHost("198.19.255.254", false, true)).rejects.toThrowError(
      BlockedAddressError,
    );
    await expect(
      resolveAndAssertAllowedHost("::ffff:198.18.0.1", false, true),
    ).rejects.toThrowError(BlockedAddressError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("still blocks non-public hostnames resolving to Fake-IP when allowProxyFakeIp is enabled", async () => {
    lookupMock.mockResolvedValue([{ address: "198.18.0.1", family: 4 }]);

    for (const host of ["localhost", "router.local", "svc.internal", "intranet"]) {
      await expect(resolveAndAssertAllowedHost(host, false, true)).rejects.toThrowError(
        BlockedAddressError,
      );
    }
  });

  it("still blocks private, loopback, and metadata addresses when allowProxyFakeIp is enabled", async () => {
    for (const literal of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "::1"]) {
      await expect(resolveAndAssertAllowedHost(literal, false, true)).rejects.toThrowError(
        BlockedAddressError,
      );
    }

    for (const resolvedIp of [
      "127.0.0.1",
      "10.0.0.8",
      "172.16.0.5",
      "192.168.1.10",
      "169.254.169.254",
    ]) {
      lookupMock.mockResolvedValue([{ address: resolvedIp, family: 4 }]);
      await expect(
        resolveAndAssertAllowedHost("api.example.com", false, true),
      ).rejects.toThrowError(BlockedAddressError);
    }

    // 混合多记录：只要包含私网地址就整体拒绝
    lookupMock.mockResolvedValue([
      { address: "198.18.0.1", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false, true)).rejects.toThrowError(
      BlockedAddressError,
    );
  });

  it("allows public domain resolving to normal public IP by default", async () => {
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    await expect(resolveAndAssertAllowedHost("api.example.com", false)).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
  });
});
