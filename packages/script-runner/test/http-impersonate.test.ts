import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  BlockedAddressError,
  CapabilityGateway,
  clearImpitClientCacheForTest,
  createZipBuffer,
  formatProxyUrlForImpit,
  getImpitClientCacheSizeForTest,
  InvalidImpersonateProfileError,
  impitTransport,
  L2SubprocessDriver,
  parseProxyUrl,
  performGuardedFetch,
  ResponseTooLargeError,
  ScriptInstaller,
  sanitizeImpitError,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LOOPBACK = "127.0.0.1";

function buildUrl(scheme: string, authority: string, pathname = ""): string {
  return `${scheme}//${authority}${pathname}`;
}

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function startServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("failed to bind local test server");
  }
  return { server, baseUrl: buildUrl("http:", `${LOOPBACK}:${addr.port}`), port: addr.port };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("@pilot/script-runner TLS/HTTP2 impersonation (impit)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-http-impersonate-");
    clearImpitClientCacheForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearImpitClientCacheForTest();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("normalizes socks5 proxy URLs to socks5h and encodes credentials/IPv6 safely", () => {
    expect(formatProxyUrlForImpit(parseProxyUrl(buildUrl("socks5:", `${LOOPBACK}:1080`)))).toBe(
      buildUrl("socks5h:", `${LOOPBACK}:1080`),
    );
    expect(
      formatProxyUrlForImpit(parseProxyUrl(buildUrl("socks5h:", `user:p%40ss@${LOOPBACK}:1080`))),
    ).toBe(buildUrl("socks5h:", `user:p%40ss@${LOOPBACK}:1080`));
    expect(formatProxyUrlForImpit(parseProxyUrl(buildUrl("http:", "[::1]:7890")))).toBe(
      buildUrl("http:", "[::1]:7890"),
    );
  });

  it("sends browser-impersonated requests (chrome/firefox), binary bytes, and preserves multiple Set-Cookie headers", async () => {
    const binaryPayload = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);
    const { server, baseUrl } = await startServer((req, res) => {
      const url = req.url ?? "/";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (url === "/echo") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              "sid=abc123; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/",
              "theme=dark; Path=/",
            ],
          });
          res.end(
            JSON.stringify({
              method: req.method,
              headers: req.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
          return;
        }
        if (url === "/bytes") {
          res.writeHead(200, { "Content-Type": "application/octet-stream" });
          res.end(Buffer.from(binaryPayload));
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
    });

    try {
      const chromeRes = await performGuardedFetch(
        `${baseUrl}/echo`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Custom": "ok" },
          body: JSON.stringify({ ping: 1 }),
          impersonate: "chrome",
        },
        { allowPrivateNetworks: true },
      );
      expect(chromeRes.status).toBe(200);
      expect(chromeRes.ok).toBe(true);
      const chromeBody = JSON.parse(chromeRes.text) as {
        method: string;
        headers: Record<string, string>;
        body: string;
      };
      expect(chromeBody.method).toBe("POST");
      expect(chromeBody.headers["user-agent"]).toContain("Chrome/");
      expect(chromeBody.headers["x-custom"]).toBe("ok");
      expect(chromeBody.body).toBe('{"ping":1}');
      expect(chromeRes.setCookies).toEqual([
        "sid=abc123; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/",
        "theme=dark; Path=/",
      ]);

      const firefoxRes = await performGuardedFetch(
        `${baseUrl}/echo`,
        { impersonate: "firefox" },
        { allowPrivateNetworks: true },
      );
      const firefoxBody = JSON.parse(firefoxRes.text) as { headers: Record<string, string> };
      expect(firefoxBody.headers["user-agent"]).toContain("Firefox/");

      const bytesRes = await performGuardedFetch(
        `${baseUrl}/bytes`,
        { impersonate: "chrome", responseType: "bytes" },
        { allowPrivateNetworks: true },
      );
      expect(bytesRes.text).toBe("");
      expect(Array.from(bytesRes.bytes ?? [])).toEqual(Array.from(binaryPayload));
      expect(getImpitClientCacheSizeForTest()).toBe(2);
    } finally {
      await closeServer(server);
    }
  });

  it("handles cross-origin redirects per hop, strips sensitive headers, and collects setCookiesByHop", async () => {
    const target = await startServer((req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": ["hop2=two; Path=/"],
      });
      res.end(
        JSON.stringify({
          authorization: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
          ua: req.headers["user-agent"] ?? "",
        }),
      );
    });

    const origin = await startServer((_req, res) => {
      res.writeHead(302, {
        Location: `${target.baseUrl}/final`,
        "Set-Cookie": ["hop1=one; Path=/"],
      });
      res.end();
    });

    try {
      const manual = await performGuardedFetch(
        `${origin.baseUrl}/start`,
        { impersonate: "chrome", followRedirects: false },
        { allowPrivateNetworks: true },
      );
      expect(manual.status).toBe(302);
      expect(manual.headers.location).toBe(`${target.baseUrl}/final`);

      const followed = await performGuardedFetch(
        `${origin.baseUrl}/start`,
        {
          impersonate: "chrome",
          headers: {
            Authorization: "Bearer secret-token",
            Cookie: "session=orig",
          },
        },
        { allowPrivateNetworks: true },
      );
      expect(followed.status).toBe(200);
      expect(followed.finalUrl).toBe(`${target.baseUrl}/final`);
      const body = JSON.parse(followed.text) as {
        authorization: string | null;
        cookie: string | null;
        ua: string;
      };
      expect(body.authorization).toBeNull();
      expect(body.cookie).toBeNull();
      expect(body.ua).toContain("Chrome/");
      expect(followed.setCookies).toEqual(["hop1=one; Path=/", "hop2=two; Path=/"]);
      expect(followed.setCookiesByHop).toEqual([
        { url: `${origin.baseUrl}/start`, cookies: ["hop1=one; Path=/"] },
        { url: `${target.baseUrl}/final`, cookies: ["hop2=two; Path=/"] },
      ]);
    } finally {
      await closeServer(origin.server);
      await closeServer(target.server);
    }
  });

  it("enforces maxResponseBytes streaming cap and throws ResponseTooLargeError", async () => {
    const { server, baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("x".repeat(4096));
    });

    try {
      await expect(
        performGuardedFetch(
          `${baseUrl}/big`,
          { impersonate: "chrome" },
          { allowPrivateNetworks: true, maxResponseBytes: 512 },
        ),
      ).rejects.toThrow(ResponseTooLargeError);
    } finally {
      await closeServer(server);
    }
  });

  it("blocks private/loopback addresses before impit is ever invoked", async () => {
    const spy = vi.spyOn(impitTransport, "requestOnce");

    await expect(
      performGuardedFetch(
        buildUrl("http:", `${LOOPBACK}:80`, "/internal"),
        { impersonate: "chrome" },
        { allowPrivateNetworks: false },
      ),
    ).rejects.toThrow(BlockedAddressError);

    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects invalid impersonate profiles immediately without retrying", async () => {
    const spy = vi.spyOn(impitTransport, "requestOnce");

    await expect(
      performGuardedFetch(
        buildUrl("http:", `${LOOPBACK}:80`, "/test"),
        {
          // @ts-expect-error testing runtime validation of invalid profile
          impersonate: "netscape99",
          retries: 2,
          retryDelayMs: 50,
        },
        { allowPrivateNetworks: true },
      ),
    ).rejects.toThrow(InvalidImpersonateProfileError);

    expect(spy).not.toHaveBeenCalled();
  });

  it("supports retries on 503 and aborts when signal fires", async () => {
    let attempts = 0;
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/flaky") {
        attempts += 1;
        if (attempts < 2) {
          res.writeHead(503);
          res.end("busy");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ attempts }));
        return;
      }
      if (req.url === "/slow") {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end("late");
          }
        }, 500);
        req.on("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const recovered = await performGuardedFetch(
        `${baseUrl}/flaky`,
        { impersonate: "chrome", retries: 2, retryDelayMs: 50 },
        { allowPrivateNetworks: true },
      );
      expect(recovered.status).toBe(200);
      expect(JSON.parse(recovered.text)).toEqual({ attempts: 2 });

      await expect(
        performGuardedFetch(
          `${baseUrl}/slow`,
          { impersonate: "chrome", timeoutMs: 120 },
          { allowPrivateNetworks: true },
        ),
      ).rejects.toThrow();
    } finally {
      await closeServer(server);
    }
  });

  it("routes impersonated requests through an HTTP proxy", async () => {
    const seenProxyRequests: string[] = [];
    const proxy = await startServer((req, res) => {
      seenProxyRequests.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          proxiedUrl: req.url,
          ua: req.headers["user-agent"] ?? "",
        }),
      );
    });

    try {
      const targetUrl = buildUrl("http:", "proxy-target.test", "/via-proxy");
      const res = await performGuardedFetch(
        targetUrl,
        { impersonate: "chrome", proxy: proxy.baseUrl },
        { allowPrivateNetworks: true },
      );
      expect(res.status).toBe(200);
      const body = JSON.parse(res.text) as { proxiedUrl: string; ua: string };
      expect(body.proxiedUrl).toBe(targetUrl);
      expect(body.ua).toContain("Chrome/");
      expect(seenProxyRequests).toEqual([targetUrl]);
    } finally {
      await closeServer(proxy.server);
    }
  });

  it("propagates session impersonate in L2 worker, maintains CookieJar, and honors per-request impersonate: false", async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/init") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            "token=xyz; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/",
            "lang=zh; Path=/",
          ],
        });
        res.end(JSON.stringify({ ua: req.headers["user-agent"] ?? "" }));
        return;
      }
      if (req.url === "/check") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ua: req.headers["user-agent"] ?? "",
            cookie: req.headers.cookie ?? "",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const manifest: ScriptManifest = {
        id: "acme.impersonate-session-test",
        name: "Impersonate Session Test",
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
            content: `import { defineHeadlessScript } from "@pilot/script-sdk";
            export default defineHeadlessScript<{ base: string }>({
              async run(ctx) {
                const session = ctx.http.createSession({
                  baseUrl: ctx.params.base,
                  impersonate: "chrome",
                });
                const init = await session.getJson<{ ua: string }>("/init");
                const inherited = await session.getJson<{ ua: string; cookie: string }>("/check");
                const nativeFallback = await session.getJson<{ ua: string; cookie: string }>(
                  "/check",
                  { impersonate: false },
                );
                const firefoxOverride = await session.getJson<{ ua: string; cookie: string }>(
                  "/check",
                  { impersonate: "firefox" },
                );
                return {
                  init,
                  inherited,
                  nativeFallback,
                  firefoxOverride,
                  cookies: session.getCookies(),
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
        params: { base: baseUrl },
        runInfo: {
          runId: "run-impersonate-1",
          startedAt: Date.now(),
          dryRun: false,
          targetKind: "headless",
          targetId: "headless:default",
        },
        gateway,
      });

      expect(result.ok).toBe(true);
      const out = result.output as {
        init: { ua: string };
        inherited: { ua: string; cookie: string };
        nativeFallback: { ua: string; cookie: string };
        firefoxOverride: { ua: string; cookie: string };
        cookies: Record<string, string>;
      };
      expect(out.init.ua).toContain("Chrome/");
      expect(out.inherited.ua).toContain("Chrome/");
      expect(out.inherited.cookie).toContain("token=xyz");
      expect(out.inherited.cookie).toContain("lang=zh");
      // 单次请求 impersonate: false 必须覆盖 session 级 chrome，退回原生 Node 栈（无 Chrome UA）
      expect(out.nativeFallback.ua).not.toContain("Chrome/");
      expect(out.nativeFallback.cookie).toContain("token=xyz");
      // 单次请求可切换为其他 profile
      expect(out.firefoxOverride.ua).toContain("Firefox/");
      expect(out.cookies).toEqual({ token: "xyz", lang: "zh" });
    } finally {
      await closeServer(server);
    }
  });

  it("redacts proxy credentials from impit transport errors", async () => {
    const rawProxy = buildUrl("http:", `alice:s3cr3t%21@${LOOPBACK}:18080`);
    const parsedProxy = parseProxyUrl(rawProxy);
    const formatted = formatProxyUrlForImpit(parsedProxy);

    const fakeErr = Object.assign(
      new Error(`ProxyError: failed connecting via ${formatted} (auth failed for s3cr3t!)`),
      { name: "ProxyError", code: "PROXY_FAILED" },
    );
    const sanitized = sanitizeImpitError(fakeErr, parsedProxy, formatted);
    expect(sanitized.name).toBe("ProxyError");
    expect((sanitized as Error & { code?: string }).code).toBe("PROXY_FAILED");
    expect(sanitized.message).toContain(buildUrl("http:", `***@${LOOPBACK}:18080`));
    expect(sanitized.message).not.toContain("s3cr3t");
    expect(sanitized.message).not.toContain("alice");

    // 真实触发一个不可达的带账密代理请求，确保底层报错不会泄露密码
    const deadServer = http.createServer();
    await new Promise<void>((resolve) => deadServer.listen(0, LOOPBACK, resolve));
    const addr = deadServer.address();
    const deadPort = addr && typeof addr !== "string" ? addr.port : 1;
    await closeServer(deadServer);

    const deadProxy = buildUrl("http:", `alice:MySecretPass99@${LOOPBACK}:${deadPort}`);
    let caught: unknown;
    try {
      await performGuardedFetch(
        buildUrl("http:", "proxy-fail.test", "/ping"),
        { impersonate: "chrome", proxy: deadProxy, timeoutMs: 1500 },
        { allowPrivateNetworks: true },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const msg = caught instanceof Error ? caught.message : String(caught);
    expect(msg).not.toContain("MySecretPass99");
    expect(msg).not.toContain("alice:MySecretPass99");
  });

  it("fast-rejects oversized uncompressed responses via content-length without reading full body", async () => {
    const { server, baseUrl } = await startServer((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/plain",
        "Content-Length": "1048576",
      });
      res.flushHeaders();
      // 不发送任何 body 数据：若走快速拒绝，应在超时前立刻抛 ResponseTooLargeError
      req.on("close", () => {
        if (!res.writableEnded) res.end();
      });
    });

    try {
      await expect(
        performGuardedFetch(
          `${baseUrl}/huge-header`,
          { impersonate: "chrome", timeoutMs: 3000 },
          { allowPrivateNetworks: true, maxResponseBytes: 512 },
        ),
      ).rejects.toThrow(ResponseTooLargeError);
    } finally {
      await closeServer(server);
    }
  });

  it("does not retry deterministic impit proxy/URL errors such as ProxyAuthRequired", async () => {
    const authErr = Object.assign(new Error("Proxy authentication required"), {
      name: "ProxyAuthRequired",
    });
    const spy = vi.spyOn(impitTransport, "requestOnce").mockRejectedValue(authErr);

    await expect(
      performGuardedFetch(
        buildUrl("http:", `${LOOPBACK}:80`, "/auth-fail"),
        { impersonate: "chrome", retries: 3, retryDelayMs: 50 },
        { allowPrivateNetworks: true },
      ),
    ).rejects.toThrow("Proxy authentication required");

    expect(spy).toHaveBeenCalledTimes(1);
  });
});
