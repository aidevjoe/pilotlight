import { DEFAULT_SERVER_URL } from "@pilot/contracts";
import { describe, expect, it, vi } from "vitest";
import { MCP_PROTOCOL_VERSION, PilotMcpServer } from "../src/mcp-server.js";

describe("PilotMcpServer stdio-to-HTTP bridge", () => {
  it("forwards JSON-RPC requests with Bearer auth to POST /api/mcp and handles 202 notifications", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(`${DEFAULT_SERVER_URL}/api/mcp`);
      expect(init?.method).toBe("POST");
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      });
      const req = JSON.parse(String(init?.body)) as { id?: number; method: string };
      if (req.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: { protocolVersion: MCP_PROTOCOL_VERSION },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const bridge = new PilotMcpServer({
      serverUrl: `${DEFAULT_SERVER_URL}/`,
      token: "test-token",
      fetchImpl: fetchMock,
    });

    const init = await bridge.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(init?.result).toEqual({ protocolVersion: MCP_PROTOCOL_VERSION });

    const notif = await bridge.handleMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toBeNull();
  });

  it("wraps HTTP error responses as JSON-RPC errors", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: "UNAUTHORIZED", message: "Invalid token" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const bridge = new PilotMcpServer({
      serverUrl: DEFAULT_SERVER_URL,
      fetchImpl: fetchMock,
    });

    const res = await bridge.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(res?.error?.code).toBe(-32000);
    expect(res?.error?.message).toContain("401");
    expect(res?.error?.message).toContain("Invalid token");
  });

  it("aborts and returns JSON-RPC error when request times out", async () => {
    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new Error("Aborted"));
        });
      });
    });

    const bridge = new PilotMcpServer({
      serverUrl: DEFAULT_SERVER_URL,
      fetchImpl: fetchMock,
      timeoutMs: 25,
    });

    const res = await bridge.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(res?.error?.code).toBe(-32000);
    expect(res?.error?.message).toContain("timed out");
  });
});
