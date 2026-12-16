import fs, { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";
import { clearHttpImportSessionsForTest } from "../src/scripts/http-import-service.js";

const cleanups: Array<() => Promise<void> | void> = [];
const HTTPS = "https";
const fixtureUrl = (host: string, pathname: string) => `${HTTPS}://${host}${pathname}`;

afterEach(async () => {
  clearHttpImportSessionsForTest();
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startTestServer(): Promise<{ inst: ControlPlaneInstance; baseUrl: string }> {
  const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-http-import-")));
  cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
  const inst = await startControlPlane({
    dbPath: ":memory:",
    runtimeDir: tmpDir,
    assetsDir: resolveDefaultAssetsDir(),
    host: "127.0.0.1",
    port: 0,
    enableBackgroundSchedulers: false,
  });
  cleanups.push(() => inst.close());
  return { inst, baseUrl: `http://${inst.address.host}:${inst.address.port}` };
}

describe("HTTP import routes (/api/scripts/import-http/*)", () => {
  it("parses redacted preview, deduplicates scriptId, enforces one-time importId, and optionally saves env var with audit", async () => {
    const { inst, baseUrl } = await startTestServer();

    // Seed an existing script with the same default derived ID ("custom.example_status")
    const existingZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.example_status",
          name: "Existing Status",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content:
          'import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { status: "done" }; } });',
      },
    ]);
    const seedRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: existingZip.toString("base64") }),
    });
    expect(seedRes.status).toBe(200);

    const secretCookie = "session_id=PLACEHOLDER_SERVER_TEST_SECRET_999";
    const curlRaw = `curl '${fixtureUrl("api.example.com", "/v1/status")}' -H 'Cookie: ${secretCookie}' -H 'User-Agent: Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36'`;

    // 1. Parse step: returns importId + masked preview, never plaintext secret
    const parseRes = await fetch(`${baseUrl}/api/scripts/import-http/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: curlRaw }),
    });
    expect(parseRes.status).toBe(200);
    expect(parseRes.headers.get("cache-control")).toBe("no-store");
    const parseText = await parseRes.text();
    expect(parseText).not.toContain("PLACEHOLDER_SERVER_TEST_SECRET_999");

    const parsed = JSON.parse(parseText) as {
      importId: string;
      format: string;
      suggestedScriptId: string;
      suggestedEnvName: string;
      suggestedImpersonate: string;
      primaryCredential?: { maskedValue: string; headerName: string };
    };
    expect(parsed.importId).toMatch(/^imp_/);
    expect(parsed.format).toBe("curl");
    expect(parsed.suggestedScriptId).toBe("custom.example_status_2");
    expect(parsed.suggestedEnvName).toBe("EXAMPLE_COOKIE");
    expect(parsed.suggestedImpersonate).toBe("chrome");
    expect(parsed.primaryCredential?.headerName).toBe("Cookie");

    // 2. Auth-scope isolation: a request with a different Authorization header cannot consume the session
    const wrongScopeRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer different-caller",
      },
      body: JSON.stringify({ importId: parsed.importId }),
    });
    expect(wrongScopeRes.status).toBe(400);

    // 3. Generate with saveExtractedEnv: true persists env var, writes audit log, and returns masked item
    const genRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        importId: parsed.importId,
        useAccountEnv: true,
        saveExtractedEnv: true,
      }),
    });
    expect(genRes.status).toBe(200);
    expect(genRes.headers.get("cache-control")).toBe("no-store");
    const genText = await genRes.text();
    expect(genText).not.toContain("PLACEHOLDER_SERVER_TEST_SECRET_999");

    const generated = JSON.parse(genText) as {
      manifest: { id: string; accountEnv?: string; permissions: string[] };
      sourceCode: string;
      createdEnvVar?: { id: string; name: string; masked: true };
    };
    expect(generated.manifest.id).toBe("custom.example_status_2");
    expect(generated.manifest.accountEnv).toBe("EXAMPLE_COOKIE");
    expect(generated.manifest.permissions).toEqual(["http.outbound", "env.read", "env.status"]);
    expect(generated.createdEnvVar?.name).toBe("EXAMPLE_COOKIE");
    expect(generated.createdEnvVar?.masked).toBe(true);

    // Plaintext is stored securely in envRepo and audited under env.create
    const createdEnvId = generated.createdEnvVar?.id;
    expect(createdEnvId).toBeTruthy();
    const storedEnv = createdEnvId ? inst.context.envRepo.getById(createdEnvId) : undefined;
    expect(storedEnv?.value).toBe(secretCookie);
    const auditItems = inst.context.auditRepo.query({ action: "env.create" }).items;
    expect(auditItems.some((a) => a.resourceId === generated.createdEnvVar?.id)).toBe(true);

    // 4. One-time consumption: reusing the same importId must fail
    const replayRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ importId: parsed.importId }),
    });
    expect(replayRes.status).toBe(400);
  });

  it("accepts HAR payloads larger than the default 1 MB JSON body limit and strips response bodies", async () => {
    const { baseUrl } = await startTestServer();
    // Build a > 1.5 MB HAR document containing a large response body
    const largeResponseText = `TOP_SECRET_LARGE_BODY_${"x".repeat(1_600_000)}`;
    const har = {
      log: {
        version: "1.2",
        entries: [
          {
            request: {
              method: "GET",
              url: fixtureUrl("large.example.com", "/api/items"),
              headers: [{ name: "Accept", value: "application/json" }],
            },
            response: {
              status: 200,
              content: { mimeType: "application/json", text: largeResponseText },
            },
          },
        ],
      },
    };

    const res = await fetch(`${baseUrl}/api/scripts/import-http/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: JSON.stringify(har), format: "har" }),
    });
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).not.toContain("TOP_SECRET_LARGE_BODY_");
    const json = JSON.parse(bodyText) as { format: string; totalCount: number };
    expect(json.format).toBe("har");
    expect(json.totalCount).toBe(1);
  });

  it("rejects explicit existing scriptId on generate, recognizes X-CSRF-Token, and aligns saveExtractedEnv with selected requests", async () => {
    const { inst, baseUrl } = await startTestServer();

    // Seed an existing script
    const existingZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.occupied_id",
          name: "Occupied",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content:
          'import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { status: "done" }; } });',
      },
    ]);
    await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: existingZip.toString("base64") }),
    });

    // HAR with a noise request carrying Cookie and a non-noise request carrying X-CSRF-Token
    const har = {
      log: {
        version: "1.2",
        entries: [
          {
            _resourceType: "image",
            request: {
              method: "GET",
              url: fixtureUrl("cdn.example.com", "/pixel.png"),
              headers: [{ name: "Cookie", value: "noise_cookie=PLACEHOLDER_NOISE_COOKIE" }],
            },
            response: { status: 200, content: { mimeType: "image/png" } },
          },
          {
            _resourceType: "xhr",
            request: {
              method: "POST",
              url: fixtureUrl("api.example.com", "/v1/action"),
              headers: [{ name: "X-CSRF-Token", value: "PLACEHOLDER_CSRF_VAL" }],
            },
            response: { status: 200, content: { mimeType: "application/json" } },
          },
        ],
      },
    };

    const parseRes = await fetch(`${baseUrl}/api/scripts/import-http/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: JSON.stringify(har), format: "har" }),
    });
    expect(parseRes.status).toBe(200);
    const parsed = (await parseRes.json()) as {
      importId: string;
      requests: Array<{ index: number; hasCredential: boolean }>;
    };
    // Both Cookie and X-CSRF-Token must be flagged with hasCredential: true
    expect(parsed.requests[0]?.hasCredential).toBe(true);
    expect(parsed.requests[1]?.hasCredential).toBe(true);

    // Explicit collision with existing scriptId must fail with 400 (and not consume session)
    const conflictRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        importId: parsed.importId,
        scriptId: "custom.occupied_id",
      }),
    });
    expect(conflictRes.status).toBe(400);

    // Selecting the noise request (index 0) saves the Cookie that actually matches the generated script's primary credential
    const genRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        importId: parsed.importId,
        selectedIndices: [0, 1],
        saveExtractedEnv: true,
      }),
    });
    expect(genRes.status).toBe(200);
    const gen = (await genRes.json()) as {
      manifest: { accountEnv?: string };
      createdEnvVar?: { id: string; name: string };
    };
    expect(gen.createdEnvVar?.name).toBe(gen.manifest.accountEnv);
    const saved = gen.createdEnvVar?.id
      ? inst.context.envRepo.getById(gen.createdEnvVar.id)
      : undefined;
    expect(saved?.value).toBe("noise_cookie=PLACEHOLDER_NOISE_COOKIE");
  });

  it("supports JavaScript output (language: 'js') and business assertion keywords on generate", async () => {
    const { baseUrl } = await startTestServer();
    const curlRaw = `curl '${fixtureUrl("api.example.com", "/v1/checkin")}' -X POST -H 'Authorization: Bearer PLACEHOLDER_JS_TOKEN_123'`;

    const parseRes = await fetch(`${baseUrl}/api/scripts/import-http/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: curlRaw }),
    });
    expect(parseRes.status).toBe(200);
    const parsed = (await parseRes.json()) as { importId: string };

    // Rejects invalid language without consuming session
    const badLangRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ importId: parsed.importId, language: "py" }),
    });
    expect(badLangRes.status).toBe(400);

    const genRes = await fetch(`${baseUrl}/api/scripts/import-http/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        importId: parsed.importId,
        language: "js",
        authExpiredKeywords: ["未登录", "token expired"],
        successKeywords: '"code":0, 签到成功',
      }),
    });
    expect(genRes.status).toBe(200);
    const gen = (await genRes.json()) as {
      manifest: { entry: string };
      sourceCode: string;
    };
    expect(gen.manifest.entry).toBe("index.js");
    expect(gen.sourceCode).not.toContain("type HttpResponse");
    expect(gen.sourceCode).not.toContain("as const");
    expect(gen.sourceCode).toContain('const AUTH_EXPIRED_KEYWORDS = ["未登录","token expired"];');
    expect(gen.sourceCode).toContain('const SUCCESS_KEYWORDS = ["\\"code\\":0","签到成功"];');
  });

  it("validates /api/scripts/import-http/test, blocks private targets, redacts secrets, and writes audit logs", async () => {
    const { inst, baseUrl } = await startTestServer();
    const secretToken = "SUPER_SECRET_TEST_TOKEN_XYZ987";
    const privateTarget = ["http", "://", "127.0.0.1:9", `/private?token=${secretToken}`].join("");
    const curlRaw = `curl '${privateTarget}' -H 'Authorization: Bearer ${secretToken}'`;

    const parseRes = await fetch(`${baseUrl}/api/scripts/import-http/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: curlRaw }),
    });
    expect(parseRes.status).toBe(200);
    const parsed = (await parseRes.json()) as { importId: string };

    // Auth-scope isolation
    const wrongScopeRes = await fetch(`${baseUrl}/api/scripts/import-http/test`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer another-caller",
      },
      body: JSON.stringify({ importId: parsed.importId, requestIndex: 0 }),
    });
    expect(wrongScopeRes.status).toBe(400);

    // Out-of-range requestIndex rejected
    const badIdxRes = await fetch(`${baseUrl}/api/scripts/import-http/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ importId: parsed.importId, requestIndex: 99 }),
    });
    expect(badIdxRes.status).toBe(400);

    // SSRF-blocked target returns ok: false, never leaks raw secret, and writes audit log
    const testRes = await fetch(`${baseUrl}/api/scripts/import-http/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ importId: parsed.importId, requestIndex: 0 }),
    });
    expect(testRes.status).toBe(200);
    expect(testRes.headers.get("cache-control")).toBe("no-store");
    const testText = await testRes.text();
    expect(testText).not.toContain(secretToken);
    const testJson = JSON.parse(testText) as { ok: boolean; status: number; error?: string };
    expect(testJson.ok).toBe(false);
    expect(testJson.status).toBe(0);
    expect(testJson.error).toBeTruthy();

    const auditItems = inst.context.auditRepo.query({ action: "script.http_import_test" }).items;
    expect(auditItems.length).toBe(1);
    expect(auditItems[0]?.resourceId).toBe(parsed.importId);
    expect(JSON.stringify(auditItems[0])).not.toContain(secretToken);
  });
});
