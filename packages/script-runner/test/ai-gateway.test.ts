import { type AiHandle, CapabilityGateway, InMemoryEnvHandle } from "@pilot/script-runner";
import { describe, expect, it, vi } from "vitest";

const TINY_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createMockAiHandle() {
  const ask = vi.fn(async (input: { prompt: string; system?: string; reasoning?: string }) => ({
    text: `echo:${input.prompt}`,
    model: "gpt-4o-mini",
    providerName: "MockAI",
    durationMs: 12,
    ...(input.reasoning ? { reasoning: `thought:${input.reasoning}` } : {}),
  }));
  const vision = vi.fn(
    async (input: { prompt: string; image: Uint8Array; reasoning?: string }) => ({
      text: `seen:${input.image.byteLength}:${input.prompt}`,
      model: "gpt-4o",
      providerName: "MockVision",
      durationMs: 25,
      failoverFrom: ["PrimaryVision"],
    }),
  );
  const locate = vi.fn(
    async (input: {
      target: string;
      hint?: string;
      screenSize?: { width: number; height: number };
      reasoning?: string;
    }) => ({
      found: true,
      x: Math.round((input.screenSize?.width ?? 1000) / 2),
      y: Math.round((input.screenSize?.height ?? 2000) / 2),
      normalizedX: 0.5,
      normalizedY: 0.5,
      confidence: 0.95,
      reason: `located ${input.target}`,
      model: "gpt-4o",
      providerName: "MockVision",
      durationMs: 30,
    }),
  );
  const handle: AiHandle = {
    capabilities: async () => ({ text: true, vision: true, tiers: ["fast", "balanced"] }),
    ask,
    vision,
    locate,
  };
  return { handle, ask, vision, locate };
}

describe("@pilot/script-runner CapabilityGateway ctx.ai", () => {
  it("returns graceful capabilities with quota and tiers from ai.capabilities without ai.invoke or handle", async () => {
    const { handle } = createMockAiHandle();
    const noPermGateway = new CapabilityGateway({
      manifest: { id: "acme.no-ai", permissions: [] },
      ai: handle,
      maxAiCallsPerRun: 15,
    });
    const capNoPerm = await noPermGateway.handleRequest({
      id: "1",
      method: "ai.capabilities",
      params: {},
    });
    expect(capNoPerm.ok).toBe(true);
    expect(capNoPerm.result).toEqual({
      text: false,
      vision: false,
      remainingCalls: 0,
      maxCallsPerRun: 0,
      tiers: [],
    });

    const noHandleGateway = new CapabilityGateway({
      manifest: { id: "acme.no-handle", permissions: ["ai.invoke"] },
    });
    const capNoHandle = await noHandleGateway.handleRequest({
      id: "2",
      method: "ai.capabilities",
      params: {},
    });
    expect(capNoHandle.ok).toBe(true);
    expect(capNoHandle.result).toEqual({
      text: false,
      vision: false,
      remainingCalls: 0,
      maxCallsPerRun: 0,
      tiers: [],
    });

    const okGateway = new CapabilityGateway({
      manifest: { id: "acme.with-ai", permissions: ["ai.invoke"] },
      ai: handle,
      maxAiCallsPerRun: 12,
    });
    const capOk = await okGateway.handleRequest({
      id: "3",
      method: "ai.capabilities",
      params: {},
    });
    expect(capOk.ok).toBe(true);
    expect(capOk.result).toEqual({
      text: true,
      vision: true,
      remainingCalls: 12,
      maxCallsPerRun: 12,
      tiers: ["fast", "balanced"],
    });
  });

  it("blocks ai.ask, ai.vision, and ai.locate without ai.invoke permission", async () => {
    const { handle } = createMockAiHandle();
    const gateway = new CapabilityGateway({
      manifest: { id: "acme.deny-ai", permissions: ["device.read"] },
      ai: handle,
    });

    for (const method of ["ai.ask", "ai.vision", "ai.locate"] as const) {
      const res = await gateway.handleRequest({
        id: method,
        method,
        params:
          method === "ai.locate"
            ? { target: "Close", image: TINY_PNG }
            : { prompt: "Hi", image: TINY_PNG },
      });
      expect(res.ok).toBe(false);
      expect(res.error?.code).toBe("PERMISSION_DENIED");
    }
  });

  it("enforces per-run AI call quota with RATE_LIMITED", async () => {
    const { handle } = createMockAiHandle();
    const gateway = new CapabilityGateway({
      manifest: { id: "acme.quota-ai", permissions: ["ai.invoke"] },
      ai: handle,
      maxAiCallsPerRun: 2,
    });

    const r1 = await gateway.handleRequest({
      id: "1",
      method: "ai.ask",
      params: { prompt: "first" },
    });
    const r2 = await gateway.handleRequest({
      id: "2",
      method: "ai.ask",
      params: { prompt: "second" },
    });
    const r3 = await gateway.handleRequest({
      id: "3",
      method: "ai.ask",
      params: { prompt: "third" },
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
    expect(r3.error?.code).toBe("RATE_LIMITED");
  });

  it("redacts ctx.env secrets from outbound ai.ask and ai.locate prompts", async () => {
    const { handle, ask, locate } = createMockAiHandle();
    const envHandle = new InMemoryEnvHandle([
      { id: "e1", name: "SECRET_COOKIE", value: "top_secret_cookie_xyz987" },
    ]);
    const gateway = new CapabilityGateway({
      manifest: {
        id: "acme.redact-ai",
        permissions: ["env.read", "ai.invoke"],
        envAllowlist: ["SECRET_COOKIE"],
      },
      env: envHandle,
      ai: handle,
    });

    // Reading env registers the secret in gateway's redaction list
    const envRes = await gateway.handleRequest({
      id: "e",
      method: "env.get",
      params: { name: "SECRET_COOKIE" },
    });
    expect(envRes.ok).toBe(true);

    await gateway.handleRequest({
      id: "a",
      method: "ai.ask",
      params: {
        prompt: "Analyze token top_secret_cookie_xyz987 please",
        options: { system: "System with top_secret_cookie_xyz987" },
      },
    });
    expect(ask).toHaveBeenCalledTimes(1);
    const askArg = ask.mock.calls[0]?.[0];
    expect(askArg?.prompt).not.toContain("top_secret_cookie_xyz987");
    expect(askArg?.prompt).toContain("***");
    expect(askArg?.system).not.toContain("top_secret_cookie_xyz987");

    await gateway.handleRequest({
      id: "l",
      method: "ai.locate",
      params: {
        target: "Button top_secret_cookie_xyz987",
        options: { hint: "Near top_secret_cookie_xyz987", image: TINY_PNG },
      },
    });
    expect(locate).toHaveBeenCalledTimes(1);
    const locArg = locate.mock.calls[0]?.[0];
    expect(locArg?.target).not.toContain("top_secret_cookie_xyz987");
    expect(locArg?.hint).not.toContain("top_secret_cookie_xyz987");
  });

  it("supports explicit image bytes without device.read and auto-screenshots when image is omitted", async () => {
    const { handle, vision, locate } = createMockAiHandle();

    // Headless / no device.read: explicit image succeeds, omitted image fails with PERMISSION_DENIED
    const headlessGateway = new CapabilityGateway({
      manifest: { id: "acme.headless-vision", permissions: ["ai.invoke"] },
      ai: handle,
    });
    const explicitOk = await headlessGateway.handleRequest({
      id: "1",
      method: "ai.vision",
      params: { prompt: "check", options: { image: TINY_PNG, mimeType: "image/png" } },
    });
    expect(explicitOk.ok).toBe(true);
    expect(vision).toHaveBeenCalledTimes(1);

    const omittedNoPerm = await headlessGateway.handleRequest({
      id: "2",
      method: "ai.vision",
      params: { prompt: "check" },
    });
    expect(omittedNoPerm.ok).toBe(false);
    expect(omittedNoPerm.error?.code).toBe("PERMISSION_DENIED");

    // Device gateway with device.read auto-captures screenshot and passes screenSize to locate
    const mockDevice = {
      screenshot: vi.fn(async () => TINY_PNG),
      size: vi.fn(async () => ({ width: 1080, height: 2400 })),
    } as unknown as NonNullable<ConstructorParameters<typeof CapabilityGateway>[0]["device"]>;

    const deviceGateway = new CapabilityGateway({
      manifest: { id: "acme.device-vision", permissions: ["ai.invoke", "device.read"] },
      device: mockDevice,
      ai: handle,
    });

    const locRes = await deviceGateway.handleRequest({
      id: "3",
      method: "ai.locate",
      params: { target: "Close ad" },
    });
    expect(locRes.ok).toBe(true);
    expect(locRes.result).toMatchObject({ found: true, x: 540, y: 1200 });
    expect(locate).toHaveBeenCalledTimes(1);
    expect(locate.mock.calls[0]?.[0]?.screenSize).toEqual({ width: 1080, height: 2400 });
  });

  it("forwards reasoning option and emits warn log when failoverFrom is non-empty", async () => {
    const { handle, ask } = createMockAiHandle();
    const gateway = new CapabilityGateway({
      manifest: { id: "acme.failover-log", permissions: ["ai.invoke"] },
      ai: handle,
    });

    const askRes = await gateway.handleRequest({
      id: "1",
      method: "ai.ask",
      params: { prompt: "solve", options: { reasoning: "medium" } },
    });
    expect(askRes.ok).toBe(true);
    expect(ask.mock.calls[0]?.[0]?.reasoning).toBe("medium");
    expect((askRes.result as { reasoning?: string }).reasoning).toBe("thought:medium");

    const visRes = await gateway.handleRequest({
      id: "2",
      method: "ai.vision",
      params: { prompt: "check", options: { image: TINY_PNG } },
    });
    expect(visRes.ok).toBe(true);
    expect(
      gateway.logs.some((l) => l.level === "warn" && l.message.includes("PrimaryVision")),
    ).toBe(true);
  });
});
