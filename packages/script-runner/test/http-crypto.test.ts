import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_MAX_HTTP_TIMEOUT_MS,
  HARD_MAX_HTTP_TIMEOUT_MS,
  L2SubprocessDriver,
  MIN_HTTP_TIMEOUT_MS,
  ScriptInstaller,
  createZipBuffer,
  resolveHttpTimeoutMs,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe("@pilot/script-runner Phase 4 ctx.crypto & enhanced ctx.http", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-http-crypto-");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("supports zero-permission ctx.crypto hashing, HMAC, AES (CBC/GCM), RSA, and random helpers", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const manifest: ScriptManifest = {
      id: "acme.crypto-test",
      name: "Crypto Test",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: [],
    };
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const installed = await installer.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript<{ pubKey: string }>({
            async run(ctx) {
              const md5 = ctx.crypto.md5("hello");
              const sha1 = ctx.crypto.sha1("hello");
              const sha256 = ctx.crypto.sha256("hello");
              const sha512 = ctx.crypto.sha512("hello", "base64");
              const hmac = ctx.crypto.hmac("sha256", "secret-key", "payload");

              const key32 = ctx.crypto.sha256("pass").slice(0, 32);
              const cbc = ctx.crypto.aesEncrypt("secret-cbc", key32, { algorithm: "aes-256-cbc" });
              const cbcPlain = ctx.crypto.aesDecrypt(cbc.ciphertext, key32, {
                algorithm: "aes-256-cbc",
                iv: cbc.iv,
              });

              const gcm = ctx.crypto.aesEncrypt("secret-gcm", key32, { algorithm: "aes-256-gcm" });
              const gcmPlain = ctx.crypto.aesDecrypt(gcm.ciphertext, key32, {
                algorithm: "aes-256-gcm",
                iv: gcm.iv,
                authTag: gcm.authTag,
              });

              const rsaCipher = ctx.crypto.rsaEncrypt("hello-rsa", ctx.params.pubKey, {
                padding: "oaep",
                oaepHash: "sha256",
              });

              const uuid = ctx.crypto.randomUUID();
              const randHex = ctx.crypto.randomBytes(16, "hex");
              return {
                md5,
                sha1,
                sha256,
                sha512,
                hmac,
                cbcPlain,
                gcmPlain,
                rsaCipher,
                uuid,
                randHex,
              };
            },
          });`,
        },
      ]),
    );

    const gateway = new CapabilityGateway({ manifest: installed.manifest });
    const driver = new L2SubprocessDriver();
    const result = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      params: { pubKey: publicKey },
      runInfo: {
        runId: "run-crypto-1",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
      },
      gateway,
    });

    expect(result.ok).toBe(true);
    const out = result.output as Record<string, string>;
    expect(out.md5).toBe(crypto.createHash("md5").update("hello").digest("hex"));
    expect(out.sha1).toBe(crypto.createHash("sha1").update("hello").digest("hex"));
    expect(out.sha256).toBe(crypto.createHash("sha256").update("hello").digest("hex"));
    expect(out.sha512).toBe(crypto.createHash("sha512").update("hello").digest("base64"));
    expect(out.hmac).toBe(
      crypto.createHmac("sha256", "secret-key").update("payload").digest("hex"),
    );
    expect(out.cbcPlain).toBe("secret-cbc");
    expect(out.gcmPlain).toBe("secret-gcm");
    expect(out.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(out.randHex).toMatch(/^[0-9a-f]{32}$/);

    const decryptedRsa = crypto
      .privateDecrypt(
        {
          key: privateKey,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(out.rsaCipher, "base64"),
      )
      .toString("utf8");
    expect(decryptedRsa).toBe("hello-rsa");
  });

  it("supports createSession CookieJar, postForm, postMultipart, binary bytes, followRedirects=false, and retries", async () => {
    let flakyHits = 0;
    const binaryPayload = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42]);

    const server = http.createServer((req, res) => {
      const url = req.url ?? "/";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (url === "/login") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": ["sid=abc123; Path=/", "theme=dark; Path=/"],
          });
          res.end(
            JSON.stringify({
              contentType: req.headers["content-type"],
              body: body.toString("utf8"),
            }),
          );
          return;
        }
        if (url === "/me") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              cookie: req.headers.cookie ?? "",
              ua: req.headers["x-client"] ?? "",
            }),
          );
          return;
        }
        if (url === "/upload") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              contentType: req.headers["content-type"] ?? "",
              bodyText: body.toString("utf8"),
            }),
          );
          return;
        }
        if (url === "/bytes") {
          res.writeHead(200, { "Content-Type": "application/octet-stream" });
          res.end(Buffer.from(binaryPayload));
          return;
        }
        if (url === "/redirect") {
          res.writeHead(302, { Location: "/me" });
          res.end();
          return;
        }
        if (url === "/flaky") {
          flakyHits += 1;
          if (flakyHits < 3) {
            res.writeHead(503, { "Content-Type": "text/plain" });
            res.end("try again");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ recoveredAtHit: flakyHits }));
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      throw new Error("failed to bind local http server");
    }
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const manifest: ScriptManifest = {
        id: "acme.http-enhanced-test",
        name: "HTTP Enhanced Test",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["http.outbound"],
      };
      const installer = new ScriptInstaller({ runtimeDir: tempDir });
      const installed = await installer.installZip(
        createZipBuffer([
          { name: "manifest.json", content: JSON.stringify(manifest) },
          {
            name: "index.ts",
            content: `import { defineScript } from "@pilot/script-sdk";
            export default defineScript<{ base: string }>({
              async run(ctx) {
                const session = ctx.http.createSession({
                  baseUrl: ctx.params.base,
                  headers: { "x-client": "pilot-test" },
                });
                const loginRes = await session.postForm("/login", { user: "alice", age: 20 });
                const me = await session.getJson<{ cookie: string; ua: string }>("/me");
                const cookies = session.getCookies();

                const uploadRes = await session.postMultipart("/upload", [
                  { name: "note", value: "hello" },
                  {
                    name: "file",
                    filename: "demo.txt",
                    contentType: "text/plain",
                    value: new TextEncoder().encode("file-bytes"),
                  },
                ]);

                const binRes = await session.fetch("/bytes", { responseType: "bytes" });
                const redirRes = await session.fetch("/redirect", { followRedirects: false });
                const flakyRes = await session.getJson<{ recoveredAtHit: number }>("/flaky", {
                  retries: 3,
                  retryDelayMs: 50,
                });

                return {
                  loginBody: JSON.parse(loginRes.text),
                  me,
                  cookies,
                  upload: JSON.parse(uploadRes.text),
                  bytes: Array.from(binRes.bytes ?? []),
                  redirStatus: redirRes.status,
                  redirLocation: redirRes.headers.location,
                  flakyRes,
                };
              },
            });`,
          },
        ]),
      );

      const gateway = new CapabilityGateway({
        manifest: installed.manifest,
        httpPolicy: { allowPrivateNetworks: true },
      });
      const driver = new L2SubprocessDriver();
      const result = await driver.run({
        manifest: installed.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
        params: { base },
        runInfo: {
          runId: "run-http-1",
          startedAt: Date.now(),
          dryRun: false,
          targetKind: "headless",
          targetId: "headless:default",
        },
        gateway,
      });

      expect(result.ok).toBe(true);
      const out = result.output as {
        loginBody: { contentType: string; body: string };
        me: { cookie: string; ua: string };
        cookies: Record<string, string>;
        upload: { contentType: string; bodyText: string };
        bytes: number[];
        redirStatus: number;
        redirLocation: string;
        flakyRes: { recoveredAtHit: number };
      };
      expect(out.loginBody.contentType).toContain("application/x-www-form-urlencoded");
      expect(out.loginBody.body).toBe("user=alice&age=20");
      expect(out.me.ua).toBe("pilot-test");
      expect(out.me.cookie).toContain("sid=abc123");
      expect(out.me.cookie).toContain("theme=dark");
      expect(out.cookies).toEqual({ sid: "abc123", theme: "dark" });
      expect(out.upload.contentType).toContain("multipart/form-data; boundary=");
      expect(out.upload.bodyText).toContain('name="note"');
      expect(out.upload.bodyText).toContain('filename="demo.txt"');
      expect(out.upload.bodyText).toContain("file-bytes");
      expect(out.bytes).toEqual(Array.from(binaryPayload));
      expect(out.redirStatus).toBe(302);
      expect(out.redirLocation).toBe("/me");
      expect(out.flakyRes.recoveredAtHit).toBe(3);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("resolves configurable maxTimeoutMs with hard safety ceiling and clamp metadata", () => {
    expect(resolveHttpTimeoutMs(undefined)).toEqual({
      timeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      clamped: false,
    });
    expect(resolveHttpTimeoutMs(15_000)).toEqual({
      timeoutMs: 15_000,
      maxTimeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      requestedMs: 15_000,
      clamped: false,
    });
    expect(DEFAULT_HTTP_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_MAX_HTTP_TIMEOUT_MS).toBe(60_000);
    expect(resolveHttpTimeoutMs(90_000)).toEqual({
      timeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      requestedMs: 90_000,
      clamped: true,
    });
    expect(resolveHttpTimeoutMs(20)).toEqual({
      timeoutMs: MIN_HTTP_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      requestedMs: 20,
      clamped: true,
    });
    expect(resolveHttpTimeoutMs(75_000, { maxTimeoutMs: 90_000 })).toEqual({
      timeoutMs: 75_000,
      maxTimeoutMs: 90_000,
      requestedMs: 75_000,
      clamped: false,
    });
    expect(resolveHttpTimeoutMs(400_000, { maxTimeoutMs: 500_000 })).toEqual({
      timeoutMs: HARD_MAX_HTTP_TIMEOUT_MS,
      maxTimeoutMs: HARD_MAX_HTTP_TIMEOUT_MS,
      requestedMs: 400_000,
      clamped: true,
    });
    expect(resolveHttpTimeoutMs(undefined, { maxTimeoutMs: 5_000 })).toEqual({
      timeoutMs: 5_000,
      maxTimeoutMs: 5_000,
      clamped: false,
    });
    expect(resolveHttpTimeoutMs(25_000, { maxTimeoutMs: Number.NaN })).toEqual({
      timeoutMs: 25_000,
      maxTimeoutMs: DEFAULT_MAX_HTTP_TIMEOUT_MS,
      requestedMs: 25_000,
      clamped: false,
    });
  });

  it("enforces configurable httpPolicy.maxTimeoutMs and logs a warn entry when clamped", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/slow") {
        const timer = setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }, 350);
        req.on("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      throw new Error("failed to bind local http server");
    }
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const manifest: ScriptManifest = {
        id: "acme.http-timeout-policy-test",
        name: "HTTP Timeout Policy Test",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["http.outbound"],
      };
      const installer = new ScriptInstaller({ runtimeDir: tempDir });
      const installed = await installer.installZip(
        createZipBuffer([
          { name: "manifest.json", content: JSON.stringify(manifest) },
          {
            name: "index.ts",
            content: `import { defineScript } from "@pilot/script-sdk";
            export default defineScript<{ base: string }>({
              async run(ctx) {
                const res = await ctx.http.fetch(\`\${ctx.params.base}/slow?secret=hide-me\`, {
                  timeoutMs: 1500,
                });
                return { status: res.status, body: JSON.parse(res.text) };
              },
            });`,
          },
        ]),
      );

      const driver = new L2SubprocessDriver();

      // 1. 平台上限收紧到 180ms：脚本请求的 1500ms 被夹紧 -> 请求超时失败并记录脱敏 warn 日志
      const clampedGateway = new CapabilityGateway({
        manifest: installed.manifest,
        httpPolicy: { allowPrivateNetworks: true, maxTimeoutMs: 180 },
      });
      const clampedRes = await driver.run({
        manifest: installed.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
        params: { base },
        runInfo: {
          runId: "run-http-timeout-clamped",
          startedAt: Date.now(),
          dryRun: false,
          targetKind: "headless",
          targetId: "headless:default",
        },
        gateway: clampedGateway,
      });
      expect(clampedRes.ok).toBe(false);
      const warnLog = clampedGateway.logs.find(
        (entry) => entry.level === "warn" && entry.message.includes("clamped"),
      );
      expect(warnLog).toBeDefined();
      expect(warnLog?.meta).toEqual({
        url: `${base}/slow`,
        requestedTimeoutMs: 1500,
        effectiveTimeoutMs: 180,
        maxTimeoutMs: 180,
      });
      expect(JSON.stringify(warnLog)).not.toContain("hide-me");

      // 2. 平台上限放宽到 2000ms：脚本请求的 1500ms 未被夹紧 -> 请求成功且无夹紧告警
      const relaxedGateway = new CapabilityGateway({
        manifest: installed.manifest,
        httpPolicy: { allowPrivateNetworks: true, maxTimeoutMs: 2000 },
      });
      const relaxedRes = await driver.run({
        manifest: installed.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
        params: { base },
        runInfo: {
          runId: "run-http-timeout-relaxed",
          startedAt: Date.now(),
          dryRun: false,
          targetKind: "headless",
          targetId: "headless:default",
        },
        gateway: relaxedGateway,
      });
      expect(relaxedRes.ok).toBe(true);
      expect(relaxedRes.output).toEqual({ status: 200, body: { ok: true } });
      expect(
        relaxedGateway.logs.some(
          (entry) => entry.level === "warn" && entry.message.includes("clamped"),
        ),
      ).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
