import { describe, expect, it } from "vitest";
import { CapabilityGateway, InMemoryEnvHandle, InMemoryInteractHandle } from "../src/gateway.js";

describe("CapabilityGateway interact approvals", () => {
  it("preserves action.callback and redacts secrets in payload, fields, and runScript.params", async () => {
    const interact = new InMemoryInteractHandle();
    const env = new InMemoryEnvHandle([
      { id: "env-1", name: "API_TOKEN", value: "super-secret-token-999" },
    ]);
    const gateway = new CapabilityGateway({
      manifest: {
        id: "demo.approval",
        permissions: ["notify.send", "env.read"],
        allowedEnv: ["API_TOKEN"],
      },
      env,
      interact,
    });

    // Read secret via env.get so gateway registers it in the redactor
    const envRes = await gateway.handleRequest({
      id: "1",
      method: "env.get",
      params: { name: "API_TOKEN" },
    });
    expect(envRes.ok).toBe(true);

    const reqRes = await gateway.handleRequest({
      id: "2",
      method: "interact.requestApproval",
      params: {
        request: {
          title: "Deploy with super-secret-token-999",
          body: "Confirm release for super-secret-token-999",
          payload: {
            batchId: "batch-42",
            leaked: "Bearer super-secret-token-999",
          },
          actions: [
            { id: "approve", label: "Approve", style: "primary", callback: true },
            {
              id: "other",
              label: "Trigger Other",
              runScript: {
                scriptId: "other.script",
                params: { note: "token=super-secret-token-999" },
              },
            },
            { id: "dismiss", label: "Dismiss", skipValidation: true },
          ],
          ttlMs: 3600_000,
        },
      },
    });

    expect(reqRes.ok).toBe(true);
    expect(interact.approvalAsyncs).toHaveLength(1);
    const forwarded = interact.approvalAsyncs[0];
    expect(forwarded?.title).toBe("Deploy with ***");
    expect(forwarded?.body).toBe("Confirm release for ***");
    expect(forwarded?.payload).toEqual({
      batchId: "batch-42",
      leaked: "Bearer ***",
    });
    expect(forwarded?.actions[0]).toMatchObject({
      id: "approve",
      label: "Approve",
      style: "primary",
      callback: true,
    });
    expect(forwarded?.actions[1]?.runScript).toEqual({
      scriptId: "other.script",
      params: { note: "token=***" },
    });
    expect(forwarded?.actions[2]?.callback).toBeUndefined();
  });

  it("registers password field values returned by waitForApproval into log redactor", async () => {
    const gateway = new CapabilityGateway({
      manifest: {
        id: "demo.wait",
        permissions: ["notify.send"],
      },
      interact: {
        async waitForApproval() {
          return {
            approvalId: "apr-1",
            status: "resolved",
            action: "approve",
            values: { otp: "987654", note: "ok" },
            resolvedBy: "admin",
            waitedMs: 10,
          };
        },
        async requestApproval() {
          return { approvalId: "apr-2", expiresAt: Date.now() + 60_000 };
        },
      },
    });

    const waitRes = await gateway.handleRequest({
      id: "1",
      method: "interact.waitForApproval",
      params: {
        request: {
          title: "Enter OTP",
          body: "Please enter OTP",
          fields: [
            { id: "otp", label: "OTP", type: "password", required: true },
            { id: "note", label: "Note", type: "text" },
          ],
          actions: [{ id: "approve", label: "Confirm" }],
        },
      },
    });
    expect(waitRes.ok).toBe(true);
    expect(gateway.redactText("OTP is 987654")).toBe("OTP is ***");
  });
});
