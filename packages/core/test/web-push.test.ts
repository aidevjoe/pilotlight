import { createPublicKey, verify } from "node:crypto";
import type {
  NotificationChannelConfig,
  NotificationEvent,
  WebPushSubscriptionRecord,
  WebPushVapidKeyPair,
} from "@pilot/contracts";
import type { WebPushRepository } from "@pilot/storage";
import { describe, expect, it, vi } from "vitest";
import { WebPushNotificationAdapter } from "../src/notification/adapters.js";
import {
  normalizeHashDeepLink,
  resolveNotificationActionUrl,
  resolveVapidSubject,
} from "../src/notification/deep-link.js";
import {
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  fromBase64Url,
  generateVapidKeyPair,
  toBase64Url,
} from "../src/notification/web-push.js";

const TEST_ORIGIN = "https://pilot.example.com";
const TEST_LOCAL_HTTP = "http://127.0.0.1:8765";

describe("web-push (Node 24 native RFC 8291 & RFC 8292)", () => {
  it("generates valid uncompressed P-256 VAPID keypair and verifiable ES256 JWT", () => {
    const pair = generateVapidKeyPair();
    const pubRaw = fromBase64Url(pair.publicKey);
    const privRaw = fromBase64Url(pair.privateKey);
    expect(pubRaw.length).toBe(65);
    expect(pubRaw[0]).toBe(0x04);
    expect(privRaw.length).toBe(32);

    const header = buildVapidAuthorizationHeader({
      endpoint: `${TEST_ORIGIN}/push/sub-1234`,
      subject: TEST_ORIGIN,
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
      nowSec: 1_700_000_000,
      ttlSec: 3600,
    });

    expect(header.startsWith("vapid t=")).toBe(true);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const jwt = match?.[1] ?? "";
    expect(match?.[2]).toBe(pair.publicKey);

    const [hB64 = "", pB64 = "", sB64 = ""] = jwt.split(".");
    expect(JSON.parse(fromBase64Url(hB64).toString("utf8"))).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    expect(JSON.parse(fromBase64Url(pB64).toString("utf8"))).toEqual({
      aud: TEST_ORIGIN,
      exp: 1_700_003_600,
      sub: TEST_ORIGIN,
    });

    const pubKeyObj = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: toBase64Url(pubRaw.subarray(1, 33)),
        y: toBase64Url(pubRaw.subarray(33, 65)),
      },
      format: "jwk",
    });
    const ok = verify(
      "sha256",
      Buffer.from(`${hB64}.${pB64}`, "utf8"),
      { key: pubKeyObj, dsaEncoding: "ieee-p1363" },
      fromBase64Url(sB64),
    );
    expect(ok).toBe(true);
  });

  it("matches RFC 8291 Appendix A official aes128gcm encryption test vector", () => {
    const uaPublic =
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const authSecret = "BTBZMqHH6r4Tts7J_aSIgg";
    const asPrivate = fromBase64Url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
    const salt = fromBase64Url("DGv6ra1nlYgDCS1FRnbzlw");
    const plaintext = "When I grow up, I want to be a watermelon";

    const encrypted = encryptWebPushPayload({
      payload: plaintext,
      userPublicKey: uaPublic,
      userAuth: authSecret,
      serverPrivateKey: asPrivate,
      salt,
      recordSize: 4096,
    });

    const expected =
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
    expect(toBase64Url(encrypted)).toBe(expected);
  });
});

describe("deep-link helpers", () => {
  it("normalizes hash deep links and resolves run/device URLs", () => {
    expect(normalizeHashDeepLink("#/history/run-1")).toBe("/#/history/run-1");
    expect(normalizeHashDeepLink("/#/devices/dev-1")).toBe("/#/devices/dev-1");
    expect(normalizeHashDeepLink("/history/run-1")).toBeUndefined();

    const runEvent: NotificationEvent = {
      title: "Failed",
      body: "Boom",
      severity: "error",
      runId: "run-42",
      ts: Date.now(),
    };
    expect(resolveNotificationActionUrl(runEvent, `${TEST_ORIGIN}/`)).toEqual({
      hashPath: "/#/history/run-42",
      fullUrl: `${TEST_ORIGIN}/#/history/run-42`,
    });
    expect(resolveNotificationActionUrl(runEvent, "")).toEqual({
      hashPath: "/#/history/run-42",
    });

    const deviceEvent: NotificationEvent = {
      title: "Offline",
      body: "Disconnected",
      severity: "warn",
      targetKind: "device",
      targetId: "pixel-9",
      ts: Date.now(),
    };
    expect(resolveNotificationActionUrl(deviceEvent, TEST_ORIGIN)).toEqual({
      hashPath: "/#/devices/pixel-9",
      fullUrl: `${TEST_ORIGIN}/#/devices/pixel-9`,
    });

    const externalEvent: NotificationEvent = {
      title: "External link",
      body: "Open doc",
      severity: "info",
      actionUrl: "https://external.example.invalid/report",
      runId: "run-55",
      ts: Date.now(),
    };
    expect(resolveNotificationActionUrl(externalEvent, TEST_ORIGIN)).toEqual({
      hashPath: "/#/history/run-55",
      fullUrl: "https://external.example.invalid/report",
      isExternal: true,
    });

    expect(resolveVapidSubject(`${TEST_ORIGIN}/subpath`)).toBe(TEST_ORIGIN);
    expect(resolveVapidSubject(TEST_LOCAL_HTTP)).toBe("mailto:noreply@pilotlight.local");
    expect(resolveVapidSubject("")).toBe("mailto:noreply@pilotlight.local");
  });
});

describe("WebPushNotificationAdapter", () => {
  const channel: NotificationChannelConfig = {
    channelId: "ch-web-push",
    type: "web_push",
    name: "PWA Push",
    enabled: true,
    config: {},
    updatedAt: Date.now(),
  };

  function makeSub(subscriptionId: string, endpoint: string): WebPushSubscriptionRecord {
    const pair = generateVapidKeyPair();
    return {
      subscriptionId,
      endpoint,
      p256dh: pair.publicKey,
      auth: toBase64Url(Buffer.alloc(16, 7)),
      label: `Device ${subscriptionId}`,
      userAgent: "TestAgent/1.0",
      createdAt: Date.now(),
    };
  }

  it("touches lastUsedAt on 201, deletes 410 stale subs, and retains 500 subs", async () => {
    const vapid: WebPushVapidKeyPair = {
      ...generateVapidKeyPair(),
      subject: TEST_ORIGIN,
      createdAt: Date.now(),
    };
    const subs = [
      makeSub("ok-1", `${TEST_ORIGIN}/ok`),
      makeSub("gone-2", `${TEST_ORIGIN}/gone`),
      makeSub("err-3", `${TEST_ORIGIN}/err500`),
    ];
    const touched: string[] = [];
    const deleted: string[] = [];

    const mockRepo = {
      getOrCreateVapidKeys: () => vapid,
      listSubscriptions: () => subs,
      touchLastUsed: (id: string) => touched.push(id),
      deleteSubscription: (id: string) => {
        deleted.push(id);
        return true;
      },
    } as unknown as WebPushRepository;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/ok")) return new Response("", { status: 201 });
      if (url.endsWith("/gone")) return new Response("Gone", { status: 410 });
      return new Response("Internal Error", { status: 500 });
    });

    const adapter = new WebPushNotificationAdapter({
      webPushRepo: mockRepo,
      getPublicBaseUrl: () => TEST_ORIGIN,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      adapter.send(channel, {
        title: "Run failed",
        body: "x".repeat(400),
        severity: "error",
        runId: "run-99",
        ts: Date.now(),
      }),
    ).resolves.toBeUndefined();

    expect(touched).toEqual(["ok-1"]);
    expect(deleted).toEqual(["gone-2"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("throws when no devices are subscribed", async () => {
    const vapid: WebPushVapidKeyPair = {
      ...generateVapidKeyPair(),
      subject: TEST_ORIGIN,
      createdAt: Date.now(),
    };
    const mockRepo = {
      getOrCreateVapidKeys: () => vapid,
      listSubscriptions: () => [],
      touchLastUsed: () => {},
      deleteSubscription: () => false,
    } as unknown as WebPushRepository;

    const adapter = new WebPushNotificationAdapter({ webPushRepo: mockRepo });
    await expect(
      adapter.send(channel, {
        title: "Test",
        body: "Hello",
        severity: "info",
        ts: Date.now(),
      }),
    ).rejects.toThrow("No subscribed browser/PWA devices");
  });
});
