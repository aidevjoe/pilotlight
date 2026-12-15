import http from "node:http";
import net from "node:net";
import { DEFAULT_APP_CONFIG } from "@pilot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  createOcrBackend,
  HttpOcrClient,
  OcrError,
  queryReportedAdbPort,
  TcpOcrClient,
} from "../src/index.js";

const closables: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closables.length > 0) {
    const fn = closables.pop();
    if (fn) {
      await fn();
    }
  }
});

describe("@pilot/device-gateway OCR", () => {
  it("handles TCP 4B length framing, connection reuse, idle reconnect, and per-device restart", async () => {
    let connectionCount = 0;
    let dropFirstAfterReply = true;

    const tcpServer = net.createServer((socket) => {
      connectionCount += 1;
      const myConn = connectionCount;
      let buf = Buffer.alloc(0);

      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.byteLength >= 4) {
          const len = buf.readUInt32BE(0);
          if (buf.byteLength < 4 + len) {
            break;
          }
          buf = buf.subarray(4 + len);
          const payload = Buffer.from(
            JSON.stringify({
              nodes: [{ text: `Detected text #${myConn}`, bounds: [10, 20, 100, 60], score: 0.95 }],
            }),
            "utf8",
          );
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(payload.byteLength, 0);
          socket.write(Buffer.concat([header, payload]));

          if (dropFirstAfterReply && myConn === 1) {
            dropFirstAfterReply = false;
            setImmediate(() => socket.destroy());
          }
        }
      });
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const port = (tcpServer.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => tcpServer.close(() => resolve())));

    const client = new TcpOcrClient({
      host: "127.0.0.1",
      port,
      connectTimeoutMs: 2_000,
      coldTimeoutMs: 2_000,
      hotTimeoutMs: 2_000,
    });
    closables.push(async () => client.close());

    const r1 = await client.recognize(Uint8Array.from([1, 2, 3]));
    expect(r1.nodes[0]?.text).toBe("Detected text #1");

    // Wait a tick for server socket destroy, then client should silently reconnect on next call
    await new Promise((resolve) => setTimeout(resolve, 30));
    const r2 = await client.recognize(Uint8Array.from([4, 5, 6]));
    expect(r2.nodes[0]?.text).toBe("Detected text #2");
    expect(connectionCount).toBe(2);

    // Subsequent call reuses connection #2
    const r3 = await client.recognize(Uint8Array.from([7, 8, 9]));
    expect(r3.nodes[0]?.text).toBe("Detected text #2");
    expect(connectionCount).toBe(2);
  });

  it("triggers per-device onRestart hook on ECONNREFUSED", async () => {
    // Allocate a closed port first
    const probeSrv = net.createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, "127.0.0.1", resolve));
    const port = (probeSrv.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    let restarted = false;
    let recoveredServer: net.Server | undefined;

    const client = new TcpOcrClient({
      host: "127.0.0.1",
      port,
      connectTimeoutMs: 1_500,
      coldTimeoutMs: 1_500,
      hotTimeoutMs: 1_500,
      onRestart: async () => {
        restarted = true;
        recoveredServer = net.createServer((sock) => {
          let buf = Buffer.alloc(0);
          sock.on("data", (c) => {
            buf = Buffer.concat([buf, c]);
            if (buf.byteLength >= 4) {
              const len = buf.readUInt32BE(0);
              if (buf.byteLength >= 4 + len) {
                const body = Buffer.from(
                  JSON.stringify({
                    nodes: [{ text: "Recovered", bounds: [0, 0, 10, 10], score: 1 }],
                  }),
                );
                const hdr = Buffer.allocUnsafe(4);
                hdr.writeUInt32BE(body.byteLength, 0);
                sock.write(Buffer.concat([hdr, body]));
              }
            }
          });
        });
        await new Promise<void>((resolve) => recoveredServer?.listen(port, "127.0.0.1", resolve));
        closables.unshift(
          () =>
            new Promise<void>((resolve) => {
              recoveredServer?.close(() => resolve());
            }),
        );
        return true;
      },
    });
    closables.push(async () => client.close());

    const result = await client.recognize(Uint8Array.from([0xff, 0xd8]));
    expect(restarted).toBe(true);
    expect(result.nodes[0]?.text).toBe("Recovered");
  });

  it("supports HttpOcrClient and queryReportedAdbPort", async () => {
    let ocrContentType: string | undefined;
    const httpServer = http.createServer((req, res) => {
      if (req.url === "/ocr") {
        ocrContentType = String(req.headers["content-type"] ?? "");
      }
      if (req.url === "/adb-port") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ port: 39123 }));
        return;
      }
      if (req.url === "/ocr") {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            nodes: [{ text: "Confirm Button", bounds: [100, 200, 300, 260], score: 0.99 }],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = (httpServer.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => httpServer.close(() => resolve())));

    expect(await queryReportedAdbPort("127.0.0.1", port)).toBe(39123);

    const httpOcr = new HttpOcrClient({ url: `http://127.0.0.1:${port}/ocr` });
    const pngMagic = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const result = await httpOcr.recognize(pngMagic);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]?.text).toBe("Confirm Button");
    expect(result.engine.provider).toBe("custom");
    expect(ocrContentType).toBe("image/png");
  });

  it("adapts a self-hosted PaddleOCR response into the unified model", async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          results: [
            [
              {
                text: "Operation Succeeded",
                confidence: 0.96,
                text_region: [
                  [10, 20],
                  [110, 20],
                  [110, 60],
                  [10, 60],
                ],
              },
            ],
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const client = new HttpOcrClient({
      url: `http://127.0.0.1:${port}/ocr`,
      provider: "custom",
      headers: { "X-Api-Key": "demo" },
    });
    const result = await client.recognize(Uint8Array.from([1, 2, 3]), {
      width: 1000,
      height: 2000,
    });
    expect(result.nodes[0]).toMatchObject({ text: "Operation Succeeded", score: 0.96 });
    expect(result.nodes[0]?.bounds).toEqual([10, 20, 110, 60]);
    expect(result.unpositioned).toHaveLength(0);
    expect(result.warnings).toEqual([]);
    expect(result.engine).toMatchObject({ provider: "custom", mode: "api" });
  });

  it("degrades to unpositioned text when the service returns no coordinates", async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: ["Line One", "Line Two"] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const client = new HttpOcrClient({ url: `http://127.0.0.1:${port}/ocr` });
    const result = await client.recognize(Uint8Array.from([1, 2, 3]));
    expect(result.nodes).toHaveLength(0);
    expect(result.unpositioned.map((l) => l.text)).toEqual(["Line One", "Line Two"]);
    expect(result.warnings[0]?.code).toBe("NO_COORDINATES");
  });

  it("maps auth failures to a non-retryable AUTH_FAILED error", async () => {
    let hits = 0;
    const server = http.createServer((req, res) => {
      hits += 1;
      req.resume();
      res.statusCode = 401;
      res.end("bad token");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const client = new HttpOcrClient({
      url: `http://127.0.0.1:${port}/ocr`,
      retries: 2,
      timeoutMs: 2_000,
    });
    await expect(client.recognize(Uint8Array.from([1, 2, 3]))).rejects.toMatchObject({
      code: "AUTH_FAILED",
      retryable: false,
    });
    expect(hits).toBe(1);
  });

  it("rejects unsupported OCR providers with an explicit error", () => {
    expect(() =>
      createOcrBackend({
        config: {
          ...DEFAULT_APP_CONFIG.ocr,
          mode: "api",
          provider: "unknown" as never,
          platform: { android: "inherit", ios: "inherit" },
          api: { ...DEFAULT_APP_CONFIG.ocr.api, url: "https://example.com/ocr" },
        },
        platform: "android",
      }),
    ).toThrowError(OcrError);
  });

  it("refuses to build an api backend when no service url is configured", () => {
    expect(() =>
      createOcrBackend({
        config: {
          ...DEFAULT_APP_CONFIG.ocr,
          mode: "api",
          provider: "custom",
          api: { ...DEFAULT_APP_CONFIG.ocr.api, url: "   " },
        },
        platform: "android",
      }),
    ).toThrowError(/no service URL is configured/);
  });

  it("resolves per-platform mode overrides in the factory", () => {
    const backend = createOcrBackend({
      config: {
        ...DEFAULT_APP_CONFIG.ocr,
        mode: "device",
        platform: { android: "api", ios: "device" },
        provider: "native",
        api: { ...DEFAULT_APP_CONFIG.ocr.api, url: "http://127.0.0.1:8766/ocr" },
      },
      platform: "android",
      host: "127.0.0.1",
    });
    expect(backend.name).toBe("http:native");
  });

  it("absorbs idle TCP RST (ECONNRESET) without uncaughtException and reconnects on next call", async () => {
    let connectionCount = 0;
    const serverSockets: net.Socket[] = [];

    const tcpServer = net.createServer((socket) => {
      connectionCount += 1;
      const myConn = connectionCount;
      serverSockets.push(socket);
      let buf = Buffer.alloc(0);

      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.byteLength >= 4) {
          const len = buf.readUInt32BE(0);
          if (buf.byteLength < 4 + len) {
            break;
          }
          buf = buf.subarray(4 + len);
          const payload = Buffer.from(
            JSON.stringify({
              nodes: [{ text: `ocr-conn-${myConn}`, bounds: [0, 0, 50, 20], score: 0.98 }],
            }),
            "utf8",
          );
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(payload.byteLength, 0);
          socket.write(Buffer.concat([header, payload]));
        }
      });
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const port = (tcpServer.address() as net.AddressInfo).port;
    closables.push(async () => {
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    });

    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => {
      uncaught.push(err);
    };
    process.on("uncaughtException", onUncaught);

    const client = new TcpOcrClient({
      host: "127.0.0.1",
      port,
      connectTimeoutMs: 2_000,
      coldTimeoutMs: 2_000,
      hotTimeoutMs: 2_000,
    });
    closables.push(async () => client.close());

    try {
      const first = await client.recognize(Uint8Array.from([1, 2, 3]));
      expect(first.nodes[0]?.text).toBe("ocr-conn-1");
      expect(serverSockets).toHaveLength(1);

      // Force a TCP RST (SO_LINGER=0) while the client socket sits idle between calls
      serverSockets[0]?.resetAndDestroy();
      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(uncaught).toEqual([]);

      const second = await client.recognize(Uint8Array.from([4, 5, 6]));
      expect(second.nodes[0]?.text).toBe("ocr-conn-2");
      expect(connectionCount).toBe(2);
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("does not resend on inference timeout and uses hot/cold timeouts", async () => {
    let requests = 0;
    const tcpServer = net.createServer((socket) => {
      socket.on("data", () => {
        requests += 1; // never reply
      });
    });
    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const port = (tcpServer.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => tcpServer.close(() => resolve())));

    const client = new TcpOcrClient({
      host: "127.0.0.1",
      port,
      coldTimeoutMs: 400,
      hotTimeoutMs: 200,
      keepWarm: false,
    });
    closables.push(async () => client.close());

    const started = Date.now();
    await expect(client.recognize(Uint8Array.from([1, 2, 3]))).rejects.toThrow(/cold.*not retried/);
    expect(requests).toBe(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("sends keep-warm heartbeats while active and stops after the active window", async () => {
    let requests = 0;
    const tcpServer = net.createServer((socket) => {
      socket.on("data", () => {
        requests += 1;
        const payload = Buffer.from(JSON.stringify({ nodes: [] }), "utf8");
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(payload.byteLength, 0);
        socket.write(Buffer.concat([header, payload]));
      });
    });
    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const port = (tcpServer.address() as net.AddressInfo).port;
    closables.push(() => new Promise<void>((resolve) => tcpServer.close(() => resolve())));

    const client = new TcpOcrClient({
      host: "127.0.0.1",
      port,
      keepWarmIdleMs: 1_000,
      keepWarmActiveMs: 2_500,
    });
    closables.push(async () => client.close());

    await client.recognize(Uint8Array.from([1, 2, 3]));
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    const duringActive = requests;
    expect(duringActive).toBeGreaterThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const afterStop = requests;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(requests).toBe(afterStop);
  }, 15_000);
});
