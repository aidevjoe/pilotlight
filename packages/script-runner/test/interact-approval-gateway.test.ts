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

  it("decodes base64 attachment payloads, redacts secrets in caption/qrText, and enforces max 4 attachments", async () => {
    const interact = new InMemoryInteractHandle();
    const env = new InMemoryEnvHandle([
      { id: "env-1", name: "LOGIN_SECRET", value: "top-secret-ticket-888" },
    ]);
    const gateway = new CapabilityGateway({
      manifest: {
        id: "demo.attachments",
        permissions: ["notify.send", "env.read"],
        allowedEnv: ["LOGIN_SECRET"],
      },
      env,
      interact,
    });

    await gateway.handleRequest({
      id: "env-1",
      method: "env.get",
      params: { name: "LOGIN_SECRET" },
    });

    const sampleBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const res = await gateway.handleRequest({
      id: "att-1",
      method: "interact.requestApproval",
      params: {
        request: {
          title: "Scan to login",
          body: "Confirm login",
          actions: [{ id: "done", label: "Done" }],
          attachments: [
            {
              artifactId: "art-1",
              caption: "Receipt for top-secret-ticket-888",
              redactOnResolve: true,
            },
            {
              data: { __bytesBase64: Buffer.from(sampleBytes).toString("base64") },
              mimeType: "image/png",
              name: "captcha.png",
              caption: "Captcha image",
            },
            {
              qrText: "ticket=top-secret-ticket-888",
              caption: "QR for top-secret-ticket-888",
            },
          ],
        },
      },
    });

    expect(res.ok).toBe(true);
    expect(interact.approvalAsyncs).toHaveLength(1);
    const forwarded = interact.approvalAsyncs[0]?.attachments;
    expect(forwarded).toHaveLength(3);
    expect(forwarded?.[0]).toEqual({
      artifactId: "art-1",
      caption: "Receipt for ***",
      redactOnResolve: true,
    });
    expect(forwarded?.[1]).toMatchObject({
      mimeType: "image/png",
      name: "captcha.png",
      caption: "Captcha image",
    });
    const inlineAtt = forwarded?.[1] as { data?: Uint8Array } | undefined;
    expect(inlineAtt?.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(inlineAtt?.data ?? [])).toEqual(Array.from(sampleBytes));
    expect(forwarded?.[2]).toEqual({
      qrText: "ticket=***",
      caption: "QR for ***",
    });

    const tooMany = await gateway.handleRequest({
      id: "att-2",
      method: "interact.requestApproval",
      params: {
        request: {
          title: "Too many",
          body: "Body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [
            { qrText: "1" },
            { qrText: "2" },
            { qrText: "3" },
            { qrText: "4" },
            { qrText: "5" },
          ],
        },
      },
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error?.message).toContain("at most 4 attachments");

    const oversizedStr = await gateway.handleRequest({
      id: "att-3",
      method: "interact.requestApproval",
      params: {
        request: {
          title: "Oversized base64 string",
          body: "Body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ data: "A".repeat(4 * 1024 * 1024), mimeType: "image/png" }],
        },
      },
    });
    expect(oversizedStr.ok).toBe(false);
    expect(oversizedStr.error?.message).toContain("exceeds maximum size");
  });
});
