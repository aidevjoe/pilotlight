import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { negotiateCompression, sendJson, serveStaticSpa } from "../src/http-utils.js";

const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (!srv) continue;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const srv = http.createServer(handler);
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind ephemeral port");
  return `http://127.0.0.1:${addr.port}`;
}

function rawGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      );
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

describe("HTTP response compression", () => {
  it("negotiates br over gzip and respects q=0 rejections", () => {
    expect(
      negotiateCompression({
        headers: { "accept-encoding": "gzip, deflate, br" },
      } as http.IncomingMessage),
    ).toBe("br");
    expect(
      negotiateCompression({
        headers: { "accept-encoding": "gzip, br;q=0" },
      } as http.IncomingMessage),
    ).toBe("gzip");
    expect(
      negotiateCompression({
        headers: { "accept-encoding": "gzip;q=0, br;q=0" },
      } as http.IncomingMessage),
    ).toBeNull();
  });

  it("compresses large JSON responses with br or gzip and skips tiny payloads", async () => {
    const largePayload = {
      items: Array.from({ length: 120 }, (_, i) => ({ id: i, text: "demo" })),
    };
    const smallPayload = { ok: true };

    const baseUrl = await startServer((req, res) => {
      if (req.url === "/large") {
        sendJson(res, 200, largePayload);
        return;
      }
      sendJson(res, 200, smallPayload);
    });

    const brRes = await rawGet(`${baseUrl}/large`, { "accept-encoding": "gzip, br" });
    expect(brRes.status).toBe(200);
    expect(brRes.headers["content-encoding"]).toBe("br");
    expect(String(brRes.headers.vary)).toContain("Accept-Encoding");
    expect(JSON.parse(brotliDecompressSync(brRes.body).toString("utf8"))).toEqual(largePayload);

    const gzRes = await rawGet(`${baseUrl}/large`, { "accept-encoding": "gzip" });
    expect(gzRes.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(gunzipSync(gzRes.body).toString("utf8"))).toEqual(largePayload);

    const smallRes = await rawGet(`${baseUrl}/small`, { "accept-encoding": "gzip, br" });
    expect(smallRes.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(smallRes.body.toString("utf8"))).toEqual(smallPayload);
  });

  it("compresses compressible static SPA assets >= 1 KiB and skips binary images", async () => {
    const webDir = mkdtempSync(path.join(os.tmpdir(), "pilot-http-compress-"));
    tempDirs.push(webDir);
    mkdirSync(path.join(webDir, "assets"), { recursive: true });
    const jsBody = `export const data = ${JSON.stringify("x".repeat(4096))};\n`;
    const pngBody = Buffer.alloc(2048, 0x89);
    writeFileSync(path.join(webDir, "index.html"), "<html><body>ok</body></html>", "utf8");
    writeFileSync(path.join(webDir, "assets", "bundle-abc.js"), jsBody, "utf8");
    writeFileSync(path.join(webDir, "assets", "icon-abc.png"), pngBody);

    const baseUrl = await startServer((req, res) => {
      if (!serveStaticSpa(req, res, webDir)) {
        res.statusCode = 404;
        res.end();
      }
    });

    const jsRes = await rawGet(`${baseUrl}/assets/bundle-abc.js`, {
      "accept-encoding": "gzip, br",
    });
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers["content-encoding"]).toBe("br");
    expect(jsRes.headers["cache-control"]).toContain("immutable");
    expect(brotliDecompressSync(jsRes.body).toString("utf8")).toBe(jsBody);

    const pngRes = await rawGet(`${baseUrl}/assets/icon-abc.png`, {
      "accept-encoding": "gzip, br",
    });
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers["content-encoding"]).toBeUndefined();
    expect(pngRes.body.equals(pngBody)).toBe(true);

    // Non-hashed root shell uses Cache-Control: no-cache + weak ETag with 304 validation
    const indexRes = await rawGet(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers["cache-control"]).toBe("no-cache");
    const etag = String(indexRes.headers.etag ?? "");
    expect(etag.startsWith('W/"')).toBe(true);

    const notModifiedRes = await rawGet(`${baseUrl}/`, { "if-none-match": etag });
    expect(notModifiedRes.status).toBe(304);
    expect(notModifiedRes.body.byteLength).toBe(0);
    expect(notModifiedRes.headers.etag).toBe(etag);
  });
});
