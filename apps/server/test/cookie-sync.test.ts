import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportConfigBackup, importConfigBackup } from "../src/config-backup.js";
import {
  type CookieCloudDecryptedPayload,
  decryptCookieCloudPayload,
  extractPayloadStructure,
  extractRuleValue,
} from "../src/cookie-sync/cookiecloud.js";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

const instances: ControlPlaneInstance[] = [];
const mockServers: Server[] = [];

afterEach(async () => {
  while (instances.length > 0) {
    const inst = instances.pop();
    if (inst) {
      await inst.close();
    }
  }
  while (mockServers.length > 0) {
    const srv = mockServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

/** Build legacy ciphertext compatible with CryptoJS.AES.encrypt(json, md5(uuid + '-' + password).slice(0,16)) */
function encryptLegacy(uuid: string, password: string, payload: unknown): string {
  const passphrase = Buffer.from(
    createHash("md5").update(`${uuid}-${password}`, "utf8").digest("hex").slice(0, 16),
    "utf8",
  );
  const salt = randomBytes(8);
  const d1 = createHash("md5").update(passphrase).update(salt).digest();
  const d2 = createHash("md5").update(d1).update(passphrase).update(salt).digest();
  const d3 = createHash("md5").update(d2).update(passphrase).update(salt).digest();
  const key = Buffer.concat([d1, d2]);
  const iv = d3;
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from("Salted__", "ascii"), salt, encrypted]).toString("base64");
}

/** Build CookieCloud v0.3+ aes-128-cbc-fixed ciphertext */
function encryptAes128Fixed(uuid: string, password: string, payload: unknown): string {
  const key = Buffer.from(
    createHash("md5").update(`${uuid}-${password}`, "utf8").digest("hex").slice(0, 16),
    "utf8",
  );
  const iv = Buffer.alloc(16, 0);
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return encrypted.toString("base64");
}

describe("CookieCloud crypto & extraction helpers", () => {
  it("decrypts both legacy (CryptoJS Salted__) and aes-128-cbc-fixed payloads", () => {
    const uuid = "test-uuid-001";
    const password = "strong-test-password";
    const sample: CookieCloudDecryptedPayload = {
      cookie_data: {
        "example.com": [{ name: "sid", value: "abc123", domain: ".example.com" }],
      },
      local_storage_data: {
        "app.example.com": { auth_token: "jwt-xyz" },
      },
      update_time: "2026-12-14T10:00:00.000Z",
    };

    const legacyEnc = encryptLegacy(uuid, password, sample);
    expect(decryptCookieCloudPayload(uuid, password, legacyEnc, "legacy")).toEqual(sample);
    // Auto-detect legacy format
    expect(decryptCookieCloudPayload(uuid, password, legacyEnc)).toEqual(sample);

    const fixedEnc = encryptAes128Fixed(uuid, password, sample);
    expect(decryptCookieCloudPayload(uuid, password, fixedEnc, "aes-128-cbc-fixed")).toEqual(
      sample,
    );
    // Auto-detect aes-128-cbc-fixed format
    expect(decryptCookieCloudPayload(uuid, password, fixedEnc)).toEqual(sample);

    expect(() => decryptCookieCloudPayload(uuid, "wrong-password", fixedEnc)).toThrow();
  });

  it("extracts cookies and localStorage accurately with expiry filtering and domain priority", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const payload: CookieCloudDecryptedPayload = {
      cookie_data: {
        "example.com": [
          { name: "sid", value: "parent-sid", domain: ".example.com", hostOnly: false },
          {
            name: "old_tok",
            value: "expired",
            domain: ".example.com",
            expirationDate: nowSec - 60,
          },
        ],
        "app.example.com": [
          {
            name: "sid",
            value: "exact-sid",
            domain: "app.example.com",
            hostOnly: true,
            expirationDate: nowSec + 3600,
          },
          { name: "csrf", value: "tok999", domain: "app.example.com" },
        ],
      },
      local_storage_data: {
        "app.example.com": {
          accessToken: "bearer-123",
          refreshToken: "ref-456",
        },
      },
    };

    // Exact domain beats parent wildcard, expired cookie filtered out
    expect(
      extractRuleValue(payload, {
        id: "r1",
        enabled: true,
        domains: ["app.example.com"],
        sourceType: "cookie",
        keys: ["sid", "csrf", "old_tok"],
        requireAllKeys: false,
        valueMode: "pair",
        envName: "APP_COOKIE",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBe("sid=exact-sid; csrf=tok999");

    // requireAllKeys: true (default) skips overwrite when any whitelisted key is missing/expired
    expect(
      extractRuleValue(payload, {
        id: "r1_strict",
        enabled: true,
        domains: ["app.example.com"],
        sourceType: "cookie",
        keys: ["sid", "csrf", "old_tok"],
        requireAllKeys: true,
        valueMode: "pair",
        envName: "APP_COOKIE",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBeUndefined();

    // Multi-domain rule merges / falls back across mirror & partner domains with priority order
    const multiPayload: CookieCloudDecryptedPayload = {
      cookie_data: {
        "mirror.example.org": [
          { name: "sid", value: "mirror-sid", domain: "mirror.example.org" },
          { name: "mirror_only", value: "m1", domain: "mirror.example.org" },
        ],
        "primary.example.com": [
          { name: "sid", value: "primary-sid", domain: "primary.example.com" },
        ],
      },
    };
    expect(
      extractRuleValue(multiPayload, {
        id: "r_multi",
        enabled: true,
        domains: ["primary.example.com", "mirror.example.org"],
        sourceType: "cookie",
        keys: ["sid", "mirror_only"],
        requireAllKeys: true,
        valueMode: "pair",
        envName: "MULTI_COOKIE",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBe("sid=primary-sid; mirror_only=m1");

    // Structure capture extracts ONLY domain + key names, never values
    const structure = extractPayloadStructure(payload);
    expect(JSON.stringify(structure)).not.toContain("exact-sid");
    expect(JSON.stringify(structure)).not.toContain("bearer-123");
    expect(structure.domains.find((d) => d.domain === "app.example.com")).toEqual({
      domain: "app.example.com",
      cookieKeys: ["csrf", "sid"],
      localStorageKeys: ["accessToken", "refreshToken"],
    });

    // Raw single cookie value
    expect(
      extractRuleValue(payload, {
        id: "r2",
        enabled: true,
        domains: ["app.example.com"],
        sourceType: "cookie",
        keys: ["csrf"],
        requireAllKeys: true,
        valueMode: "raw",
        envName: "APP_CSRF",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBe("tok999");

    // LocalStorage single raw value
    expect(
      extractRuleValue(payload, {
        id: "r3",
        enabled: true,
        domains: ["app.example.com"],
        sourceType: "localStorage",
        keys: ["accessToken"],
        requireAllKeys: true,
        valueMode: "raw",
        envName: "APP_TOKEN",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBe("bearer-123");

    // LocalStorage multi-key JSON
    expect(
      extractRuleValue(payload, {
        id: "r4",
        enabled: true,
        domains: ["app.example.com"],
        sourceType: "localStorage",
        keys: ["accessToken", "refreshToken"],
        requireAllKeys: true,
        valueMode: "raw",
        envName: "APP_TOKENS_JSON",
        envRemark: "",
        envTags: [],
        triggerMode: "none",
      }),
    ).toBe(JSON.stringify({ accessToken: "bearer-123", refreshToken: "ref-456" }));
  });
});

describe("@pilot/server CookieCloud sync routes", () => {
  it("supports management CRUD, LAN CORS/PNA preflight, gzip ingest, env recovery, and disables /get", async () => {
    const inst = await startControlPlane({
      host: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      mode: "headless",
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    const startRunSpy = vi
      .spyOn(inst.context.runManager, "startScriptRun")
      .mockResolvedValue({ runId: "run_test_recovery" } as never);

    // Pre-seed an expired env var to verify recovery + on_recovery trigger
    const seeded = inst.context.envRepo.create({
      name: "SITE_COOKIE",
      value: "sid=old",
      remark: "acct-a",
      status: "expired",
      statusMessage: "HTTP 401",
    });

    // 1. Create sync source via management API
    const createRes = await fetch(`${baseUrl}/api/cookie-sync/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Work Chrome",
        rules: [
          {
            id: "r_cookie",
            enabled: true,
            domains: ["https://example.com/dashboard"],
            sourceType: "cookie",
            keys: ["sid", "uid"],
            valueMode: "pair",
            envName: "SITE_COOKIE",
            envRemark: "acct-a",
            triggerMode: "on_recovery",
            triggerScriptId: "daily-sync",
          },
          {
            id: "r_ls",
            enabled: true,
            domains: ["example.com"],
            sourceType: "localStorage",
            keys: ["jwt"],
            valueMode: "raw",
            envName: "SITE_JWT",
            envRemark: "acct-a",
            triggerMode: "none",
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const { item: source } = (await createRes.json()) as {
      item: {
        sourceId: string;
        ingestKey: string;
        uuid: string;
        password: string;
        rules: Array<{ domains: string[] }>;
      };
    };
    expect(source.ingestKey.startsWith("plcc_")).toBe(true);
    expect(source.rules[0]?.domains).toEqual(["example.com"]);

    // 2. OPTIONS preflight returns CORS + Private Network Access header for LAN Chrome
    const optRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "OPTIONS",
      headers: {
        Origin: "chrome-extension://abcdefghijklmnop",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe(
      "chrome-extension://abcdefghijklmnop",
    );
    expect(optRes.headers.get("access-control-allow-private-network")).toBe("true");

    // 3. GET /get/:uuid is explicitly disabled (one-way receiver)
    const getRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/get/${source.uuid}`);
    expect(getRes.status).toBe(404);

    // 4. Reject mismatched UUID
    const badUuidRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uuid: "wrong-uuid", encrypted: "abc" }),
    });
    expect(badUuidRes.status).toBe(403);

    // 5. Push gzip-compressed encrypted CookieCloud payload (legacy format)
    const payload: CookieCloudDecryptedPayload = {
      cookie_data: {
        "example.com": [
          { name: "sid", value: "fresh-sid-1", domain: ".example.com" },
          { name: "uid", value: "42", domain: ".example.com" },
        ],
        "unmatched-private.bank.example": [
          { name: "secret", value: "do-not-store", domain: "unmatched-private.bank.example" },
        ],
      },
      local_storage_data: {
        "example.com": { jwt: "eyJ.token.val" },
      },
    };
    const bodyJson = JSON.stringify({
      uuid: source.uuid,
      encrypted: encryptLegacy(source.uuid, source.password, payload),
    });
    const gzipped = gzipSync(Buffer.from(bodyJson, "utf8"));

    const pushRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: gzipped,
    });
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as {
      action: string;
      updated: number;
      unchanged: number;
      skipped: number;
      triggered: number;
      domainCount: number;
    };
    expect(pushBody).toEqual({
      action: "done",
      updated: 2,
      unchanged: 0,
      skipped: 0,
      triggered: 1,
      domainCount: 2,
    });

    // Verify env vars updated & expired status recovered to active
    const recovered = inst.context.envRepo.getById(seeded.id);
    expect(recovered?.value).toBe("sid=fresh-sid-1; uid=42");
    expect(recovered?.status).toBe("active");
    expect(recovered?.statusMessage).toBe("");

    const jwtVars = inst.context.envRepo.list({ name: "SITE_JWT" });
    expect(jwtVars).toHaveLength(1);
    expect(jwtVars[0]?.value).toBe("eyJ.token.val");

    // Verify on_recovery trigger ran once
    expect(startRunSpy).toHaveBeenCalledTimes(1);
    expect(startRunSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        targetKind: "headless",
        scriptId: "daily-sync",
      }),
    );

    // 6. Re-pushing identical data (with aes-128-cbc-fixed) is idempotent and does not re-trigger
    const secondRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: source.uuid,
        crypto_type: "aes-128-cbc-fixed",
        encrypted: encryptAes128Fixed(source.uuid, source.password, payload),
      }),
    });
    expect(secondRes.status).toBe(200);
    const secondBody = (await secondRes.json()) as {
      updated: number;
      unchanged: number;
      triggered: number;
    };
    expect(secondBody.updated).toBe(0);
    expect(secondBody.unchanged).toBe(2);
    expect(secondBody.triggered).toBe(0);
    expect(startRunSpy).toHaveBeenCalledTimes(1);

    // 6b. Ephemeral structure capture records ONLY domain + key names (zero values)
    const capStart = await fetch(
      `${baseUrl}/api/cookie-sync/sources/${source.sourceId}/capture/start`,
      { method: "POST" },
    );
    expect(capStart.status).toBe(200);
    const capPush = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uuid: source.uuid,
        crypto_type: "aes-128-cbc-fixed",
        encrypted: encryptAes128Fixed(source.uuid, source.password, payload),
      }),
    });
    expect(capPush.status).toBe(200);
    const capGet = await fetch(`${baseUrl}/api/cookie-sync/sources/${source.sourceId}/capture`);
    expect(capGet.status).toBe(200);
    const capRaw = await capGet.text();
    expect(capRaw).not.toContain("fresh-sid-1");
    expect(capRaw).not.toContain("do-not-store");
    const capJson = JSON.parse(capRaw) as {
      capture: { status: string; domains: Array<{ domain: string; cookieKeys: string[] }> };
    };
    expect(capJson.capture.status).toBe("captured");
    expect(capJson.capture.domains.find((d) => d.domain === "example.com")?.cookieKeys).toEqual([
      "sid",
      "uid",
    ]);

    // 6c. Config backup export & restore preserves cookieSyncSources
    const backup = await exportConfigBackup(inst.context);
    expect(backup.data.cookieSyncSources).toHaveLength(1);
    expect(backup.data.cookieSyncSources?.[0]?.sourceId).toBe(source.sourceId);

    // 7. Rotate credentials invalidates old ingestKey
    const rotateRes = await fetch(`${baseUrl}/api/cookie-sync/sources/${source.sourceId}/rotate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rotatePassword: true }),
    });
    expect(rotateRes.status).toBe(200);
    const { item: rotated } = (await rotateRes.json()) as {
      item: { ingestKey: string; password: string };
    };
    expect(rotated.ingestKey).not.toBe(source.ingestKey);
    expect(rotated.password).not.toBe(source.password);

    const oldKeyRes = await fetch(`${baseUrl}/api/cookiecloud/${source.ingestKey}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyJson,
    });
    expect(oldKeyRes.status).toBe(403);

    // 8. Delete source
    const delRes = await fetch(`${baseUrl}/api/cookie-sync/sources/${source.sourceId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const listRes = await fetch(`${baseUrl}/api/cookie-sync/sources`);
    const { items } = (await listRes.json()) as { items: unknown[] };
    expect(items).toHaveLength(0);

    // 9. Restore from config backup recreates the CookieCloud sync source
    const restoreReport = await importConfigBackup(inst.context, backup, {
      dryRun: false,
      strategy: "merge",
    });
    expect(restoreReport.counts.cookieSyncSources.created).toBe(1);
    const restored = inst.context.cookieSyncRepo.getById(source.sourceId);
    expect(restored?.ingestKey).toBe(source.ingestKey);
    expect(restored?.rules).toHaveLength(2);
  });

  it("supports Pull mode (subscribe to existing CookieCloud server), instant key capture, expiry-triggered pull, and SSRF guard", async () => {
    const remoteUuid = "existing-cc-uuid-99";
    const remotePwd = "existing-cc-password";
    let remoteCookieVal = "pull-sid-v1";

    // Spin up a mock existing CookieCloud server supporting GET /get/:uuid
    const mockRemote = createServer((req, res) => {
      if (req.method === "GET" && req.url === `/get/${remoteUuid}`) {
        const payload: CookieCloudDecryptedPayload = {
          cookie_data: {
            "portal.example.org": [
              { name: "sid", value: remoteCookieVal, domain: ".portal.example.org" },
              { name: "uid", value: "77", domain: ".portal.example.org" },
            ],
          },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            encrypted: encryptAes128Fixed(remoteUuid, remotePwd, payload),
            crypto_type: "aes-128-cbc-fixed",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });
    mockServers.push(mockRemote);
    await new Promise<void>((resolve) => mockRemote.listen(0, "127.0.0.1", () => resolve()));
    const remoteAddr = mockRemote.address();
    const remotePort = typeof remoteAddr === "object" && remoteAddr ? remoteAddr.port : 0;
    const remoteBaseUrl = `http://127.0.0.1:${remotePort}`;

    const inst = await startControlPlane({
      host: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      mode: "headless",
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // 1. SSRF guard rejects cloud metadata remoteUrl
    const ssrfRes = await fetch(`${baseUrl}/api/cookie-sync/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Bad Metadata",
        mode: "pull",
        remoteUrl: "http://169.254.169.254/latest",
        uuid: remoteUuid,
        password: remotePwd,
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // 2. Create pull-mode sync source
    const createRes = await fetch(`${baseUrl}/api/cookie-sync/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Existing NAS CookieCloud",
        mode: "pull",
        remoteUrl: `${remoteBaseUrl}/`,
        pollIntervalMin: 30,
        uuid: remoteUuid,
        password: remotePwd,
        rules: [
          {
            id: "r_pull",
            enabled: true,
            domains: ["portal.example.org"],
            sourceType: "cookie",
            keys: ["sid", "uid"],
            valueMode: "pair",
            envName: "PORTAL_COOKIE",
            envRemark: "main",
            triggerMode: "none",
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const { item: pullSource } = (await createRes.json()) as {
      item: { sourceId: string; mode: string; remoteUrl: string; ingestKey: string };
    };
    expect(pullSource.mode).toBe("pull");
    expect(pullSource.remoteUrl).toBe(remoteBaseUrl);

    // Push endpoint is disabled for pull-mode sources
    const pushRejected = await fetch(`${baseUrl}/api/cookiecloud/${pullSource.ingestKey}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uuid: remoteUuid, encrypted: "x" }),
    });
    expect(pushRejected.status).toBe(403);

    // 3. Instant key-name capture in pull mode returns captured structure immediately (zero values)
    const capRes = await fetch(
      `${baseUrl}/api/cookie-sync/sources/${pullSource.sourceId}/capture/start`,
      { method: "POST" },
    );
    expect(capRes.status).toBe(200);
    const capText = await capRes.text();
    expect(capText).not.toContain("pull-sid-v1");
    const capData = JSON.parse(capText) as {
      capture: { status: string; domains: Array<{ domain: string; cookieKeys: string[] }> };
    };
    expect(capData.capture.status).toBe("captured");
    expect(capData.capture.domains[0]).toEqual({
      domain: "portal.example.org",
      cookieKeys: ["sid", "uid"],
      localStorageKeys: [],
    });

    // 4. Manual Pull sync fetches, decrypts, and writes env var
    const pullRes = await fetch(`${baseUrl}/api/cookie-sync/sources/${pullSource.sourceId}/pull`, {
      method: "POST",
    });
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as {
      ok: boolean;
      stats: { updated: number; domainCount: number };
    };
    expect(pullBody.ok).toBe(true);
    expect(pullBody.stats.updated).toBe(1);

    const envItems = inst.context.envRepo.list({ name: "PORTAL_COOKIE" });
    expect(envItems).toHaveLength(1);
    expect(envItems[0]?.value).toBe("sid=pull-sid-v1; uid=77");

    // 5. Env expiry triggers on-demand pull and recovers fresh cookie automatically
    remoteCookieVal = "pull-sid-v2-refreshed";
    const envId = envItems[0]?.id ?? "";
    expect(envId).not.toBe("");
    inst.context.envRepo.markStatus(envId, "expired", "401 Unauthorized");
    inst.context.cookieSyncPullScheduler.triggerForExpiredEnv(envId);

    // Wait briefly for the async expiry-triggered pull to complete
    await vi.waitFor(() => {
      const refreshed = inst.context.envRepo.getById(envId);
      expect(refreshed?.status).toBe("active");
      expect(refreshed?.value).toBe("sid=pull-sid-v2-refreshed; uid=77");
    });

    // 6. Backup export & restore preserves pull mode, remoteUrl, and pollIntervalMin
    const backup = await exportConfigBackup(inst.context);
    expect(backup.data.cookieSyncSources?.[0]?.mode).toBe("pull");
    expect(backup.data.cookieSyncSources?.[0]?.remoteUrl).toBe(remoteBaseUrl);
    inst.context.cookieSyncRepo.delete(pullSource.sourceId);
    const restore = await importConfigBackup(inst.context, backup, {
      dryRun: false,
      strategy: "merge",
    });
    expect(restore.counts.cookieSyncSources.created).toBe(1);
    const restoredPull = inst.context.cookieSyncRepo.getById(pullSource.sourceId);
    expect(restoredPull?.mode).toBe("pull");
    expect(restoredPull?.remoteUrl).toBe(remoteBaseUrl);
    expect(restoredPull?.pollIntervalMin).toBe(30);
  });
});
