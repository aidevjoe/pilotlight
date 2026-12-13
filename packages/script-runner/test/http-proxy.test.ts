import http from "node:http";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BlockedAddressError, performGuardedFetch } from "../src/http-fetch.js";
import {
  connectViaHttpProxyTunnel,
  parseProxyUrl,
  shouldBypassProxy,
  testProxyConnectivity,
} from "../src/http-proxy.js";

describe("http-proxy helpers", () => {
  it("parses http, https, socks5, and socks5h proxy URLs with auth", () => {
    expect(parseProxyUrl("http://127.0.0.1:7890")).toMatchObject({
      protocol: "http:",
      hostname: "127.0.0.1",
      port: 7890,
    });
    expect(parseProxyUrl("socks5://user%40a:p%3Ass@proxy.example.com:1080")).toMatchObject({
      protocol: "socks5:",
      hostname: "proxy.example.com",
      port: 1080,
      username: "user@a",
      password: "p:ss",
    });
    expect(parseProxyUrl("socks5h://proxy.example.com")).toMatchObject({
      protocol: "socks5h:",
      hostname: "proxy.example.com",
      port: 1080,
    });
    expect(() => parseProxyUrl("ftp://proxy.example.com:21")).toThrow(/Unsupported proxy protocol/);
    // Error messages must redact embedded credentials
    try {
      parseProxyUrl("http://user:supersecret@bad host:7890");
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("supersecret");
    }
  });

  it("matches noProxy rules cleanly", () => {
    expect(shouldBypassProxy("localhost", "localhost,127.0.0.1,.internal.local")).toBe(true);
    expect(shouldBypassProxy("api.internal.local", "localhost,127.0.0.1,.internal.local")).toBe(
      true,
    );
    expect(shouldBypassProxy("internal.local", ".internal.local")).toBe(true);
    expect(shouldBypassProxy("api.example.com", "localhost,127.0.0.1,.internal.local")).toBe(false);
    expect(shouldBypassProxy("anything.example.com", "*")).toBe(true);
  });
});

describe("performGuardedFetch with proxies", () => {
  let targetServer: http.Server;
  let targetPort = 0;
  let httpProxyServer: http.Server;
  let httpProxyPort = 0;
  let socks5Server: net.Server;
  let socks5Port = 0;
  const proxyLog: string[] = [];

  beforeAll(async () => {
    targetServer = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          path: req.url,
          via: "target",
          customHeader: req.headers["x-test"] ?? "",
        }),
      );
    });
    await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
    targetPort = (targetServer.address() as net.AddressInfo).port;

    // Local forward HTTP proxy (supports Proxy-Authorization & CONNECT tunnel)
    httpProxyServer = http.createServer((req, res) => {
      const auth = req.headers["proxy-authorization"] ?? "";
      proxyLog.push(`http-proxy:${req.url}:${auth}`);
      const targetUrl = new URL(req.url ?? "/");
      // Map remote-only test domain to local target server to verify proxy-side DNS resolution
      const resolvedHost =
        targetUrl.hostname === "remote-only.example.com" ? "127.0.0.1" : targetUrl.hostname;
      const resolvedPort =
        targetUrl.hostname === "remote-only.example.com"
          ? targetPort
          : Number(targetUrl.port || 80);
      const { "proxy-authorization": _pa, ...forwardHeaders } = req.headers;
      const upstream = http.request(
        {
          hostname: resolvedHost,
          port: resolvedPort,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: req.method,
          headers: forwardHeaders,
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, {
            ...upRes.headers,
            "x-via-proxy": "http",
          });
          upRes.pipe(res);
        },
      );
      req.pipe(upstream);
    });
    httpProxyServer.on("connect", (req, clientSocket, head) => {
      proxyLog.push(`connect:${req.url}:${req.headers["proxy-authorization"] ?? ""}`);
      const [host, rawPort] = (req.url ?? "").split(":");
      const upstream = net.connect(Number(rawPort || 80), host || "127.0.0.1", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.byteLength > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstream.destroy());
    });
    await new Promise<void>((resolve) => httpProxyServer.listen(0, "127.0.0.1", resolve));
    httpProxyPort = (httpProxyServer.address() as net.AddressInfo).port;

    // Minimal SOCKS5 server (supports no-auth and username/password auth: alice/secret)
    socks5Server = net.createServer((client) => {
      let stage: "greeting" | "auth" | "request" | "pipe" = "greeting";
      let upstream: net.Socket | null = null;
      client.on("data", (chunk) => {
        if (stage === "pipe") {
          upstream?.write(chunk);
          return;
        }
        if (stage === "greeting") {
          const nMethods = chunk[1] ?? 0;
          const methods = Array.from(chunk.subarray(2, 2 + nMethods));
          if (methods.includes(0x02)) {
            stage = "auth";
            client.write(Buffer.from([0x05, 0x02]));
          } else {
            stage = "request";
            client.write(Buffer.from([0x05, 0x00]));
          }
          return;
        }
        if (stage === "auth") {
          const uLen = chunk[1] ?? 0;
          const user = chunk.subarray(2, 2 + uLen).toString("utf8");
          const pLen = chunk[2 + uLen] ?? 0;
          const pass = chunk.subarray(3 + uLen, 3 + uLen + pLen).toString("utf8");
          if (user === "alice" && pass === "secret") {
            stage = "request";
            client.write(Buffer.from([0x01, 0x00]));
          } else {
            client.write(Buffer.from([0x01, 0x01]));
            client.end();
          }
          return;
        }
        if (stage === "request") {
          const atyp = chunk[3];
          let host = "127.0.0.1";
          let portOffset = 4;
          if (atyp === 0x01) {
            host = `${chunk[4]}.${chunk[5]}.${chunk[6]}.${chunk[7]}`;
            portOffset = 8;
          } else if (atyp === 0x03) {
            const len = chunk[4] ?? 0;
            host = chunk.subarray(5, 5 + len).toString("utf8");
            portOffset = 5 + len;
          }
          const port = chunk.readUInt16BE(portOffset);
          proxyLog.push(`socks5:${host}:${port}`);
          upstream = net.connect({ host, port }, () => {
            stage = "pipe";
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          });
          upstream.on("data", (d) => client.write(d));
          upstream.on("close", () => client.end());
          upstream.on("error", () => client.destroy());
        }
      });
      client.on("close", () => upstream?.destroy());
      client.on("error", () => upstream?.destroy());
    });
    await new Promise<void>((resolve) => socks5Server.listen(0, "127.0.0.1", resolve));
    socks5Port = (socks5Server.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    targetServer.closeAllConnections();
    httpProxyServer.closeAllConnections();
    await new Promise<void>((resolve) => targetServer.close(() => resolve()));
    await new Promise<void>((resolve) => httpProxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => socks5Server.close(() => resolve()));
  });

  it("routes requests through global HTTP proxy with Basic auth and supports bypass", async () => {
    proxyLog.length = 0;
    const res = await performGuardedFetch(
      `http://127.0.0.1:${targetPort}/hello`,
      { headers: { "x-test": "abc" } },
      {
        allowPrivateNetworks: true,
        defaultProxy: `http://bob:pw@127.0.0.1:${httpProxyPort}`,
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers["x-via-proxy"]).toBe("http");
    expect(JSON.parse(res.text)).toEqual({ path: "/hello", via: "target", customHeader: "abc" });
    expect(proxyLog[0]).toContain("Basic Ym9iOnB3");

    // options.proxy: false bypasses global proxy
    const directRes = await performGuardedFetch(
      `http://127.0.0.1:${targetPort}/direct`,
      { proxy: false },
      {
        allowPrivateNetworks: true,
        defaultProxy: `http://127.0.0.1:${httpProxyPort}`,
      },
    );
    expect(directRes.status).toBe(200);
    expect(directRes.headers["x-via-proxy"]).toBeUndefined();

    // noProxy bypasses global proxy
    const noProxyRes = await performGuardedFetch(
      `http://127.0.0.1:${targetPort}/bypassed`,
      {},
      {
        allowPrivateNetworks: true,
        defaultProxy: `http://127.0.0.1:${httpProxyPort}`,
        noProxy: "127.0.0.1",
      },
    );
    expect(noProxyRes.status).toBe(200);
    expect(noProxyRes.headers["x-via-proxy"]).toBeUndefined();
  });

  it("routes requests through SOCKS5 proxy with username/password auth", async () => {
    proxyLog.length = 0;
    const res = await performGuardedFetch(
      `http://127.0.0.1:${targetPort}/via-socks`,
      { proxy: `socks5://alice:secret@127.0.0.1:${socks5Port}` },
      { allowPrivateNetworks: true },
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      path: "/via-socks",
      via: "target",
      customHeader: "",
    });
    expect(proxyLog.some((entry) => entry.startsWith("socks5:127.0.0.1:"))).toBe(true);
  });

  it("blocks script-supplied private proxy when allowPrivateNetworks is false", async () => {
    await expect(
      performGuardedFetch(
        `http://127.0.0.1:${targetPort}/blocked`,
        { proxy: `http://127.0.0.1:${httpProxyPort}` },
        { allowPrivateNetworks: false },
      ),
    ).rejects.toThrow(BlockedAddressError);
  });

  it("defers public domain DNS resolution to proxy (Fake-IP safe) while blocking private literal targets", async () => {
    const res = await performGuardedFetch(
      "http://remote-only.example.com/via-remote-dns",
      {},
      {
        allowPrivateNetworks: false,
        defaultProxy: `http://127.0.0.1:${httpProxyPort}`,
      },
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      path: "/via-remote-dns",
      via: "target",
      customHeader: "",
    });

    await expect(
      performGuardedFetch(
        `http://127.0.0.1:${targetPort}/secret`,
        {},
        {
          allowPrivateNetworks: false,
          defaultProxy: `http://127.0.0.1:${httpProxyPort}`,
        },
      ),
    ).rejects.toThrow(BlockedAddressError);

    await expect(
      performGuardedFetch(
        "http://localhost:8765/api/config",
        {},
        {
          allowPrivateNetworks: false,
          defaultProxy: `http://127.0.0.1:${httpProxyPort}`,
        },
      ),
    ).rejects.toThrow(BlockedAddressError);
  });

  it("establishes HTTP CONNECT tunnel with Basic auth", async () => {
    proxyLog.length = 0;
    const proxy = parseProxyUrl(`http://bob:pw@127.0.0.1:${httpProxyPort}`);
    const socket = await connectViaHttpProxyTunnel(
      proxy,
      { address: "127.0.0.1", family: 4 },
      "127.0.0.1",
      targetPort,
      AbortSignal.timeout(3000),
    );
    const response = await new Promise<string>((resolve, reject) => {
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString("utf8");
      });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
      socket.write("GET /via-connect HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
    });
    expect(response).toContain("200 OK");
    expect(response).toContain("/via-connect");
    expect(proxyLog[0]).toContain("connect:127.0.0.1:");
    expect(proxyLog[0]).toContain("Basic Ym9iOnB3");
  });

  it("tests HTTP and SOCKS5 proxy connectivity including auth verification", async () => {
    const httpRes = await testProxyConnectivity(`http://127.0.0.1:${httpProxyPort}`, 3000);
    expect(httpRes.ok).toBe(true);
    expect(httpRes.protocol).toBe("http:");

    const socksOk = await testProxyConnectivity(
      `socks5://alice:secret@127.0.0.1:${socks5Port}`,
      3000,
    );
    expect(socksOk.ok).toBe(true);
    expect(socksOk.protocol).toBe("socks5:");

    const socksBadAuth = await testProxyConnectivity(
      `socks5://alice:wrong@127.0.0.1:${socks5Port}`,
      3000,
    );
    expect(socksBadAuth.ok).toBe(false);
    expect(socksBadAuth.error).toContain("authentication failed");

    const invalid = await testProxyConnectivity("127.0.0.1:7890", 3000);
    expect(invalid.ok).toBe(false);
  });
});
