import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { createPinnedLookup, type ResolvedHost, resolveAndAssertAllowedHost } from "./net-guard.js";

export type ProxyProtocol = "http:" | "https:" | "socks5:" | "socks5h:";

/** 代理配置或认证相关的确定性错误（不应触发自动重试）。 */
export class ProxyConfigError extends Error {
  readonly code = "PROXY_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ProxyConfigError";
  }
}

export interface ParsedProxyUrl {
  protocol: ProxyProtocol;
  hostname: string;
  port: number;
  username?: string;
  password?: string;
  raw: string;
}

const SUPPORTED_PROXY_PROTOCOLS = new Set<string>(["http:", "https:", "socks5:", "socks5h:"]);

export function redactProxyUrlForError(raw: string): string {
  return raw.replace(/\/\/([^/@\s]+)@/g, "//***@");
}

export function parseProxyUrl(raw: string): ParsedProxyUrl {
  const trimmed = raw.trim();
  const safeDisplay = redactProxyUrlForError(trimmed);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ProxyConfigError(`Invalid proxy URL: ${safeDisplay}`);
  }
  if (!SUPPORTED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new ProxyConfigError(
      `Unsupported proxy protocol '${parsed.protocol}' (supported: http, https, socks5, socks5h)`,
    );
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new ProxyConfigError(`Proxy URL is missing hostname: ${safeDisplay}`);
  }
  const defaultPort = parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : 1080;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ProxyConfigError(`Invalid proxy port in URL: ${safeDisplay}`);
  }
  return {
    protocol: parsed.protocol as ProxyProtocol,
    hostname,
    port,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    raw: trimmed,
  };
}

export function shouldBypassProxy(hostname: string, noProxy?: string): boolean {
  const raw = noProxy?.trim();
  if (!raw) return false;
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const entries = raw
    .split(/[,\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === "*") return true;
    const normalized = entry.startsWith(".") ? entry.slice(1) : entry;
    if (!normalized) continue;
    if (host === normalized || host.endsWith(`.${normalized}`)) {
      return true;
    }
  }
  return false;
}

export function buildProxyAuthHeader(proxy: ParsedProxyUrl): string | undefined {
  if (proxy.username === undefined && proxy.password === undefined) {
    return undefined;
  }
  const creds = `${proxy.username ?? ""}:${proxy.password ?? ""}`;
  return `Basic ${Buffer.from(creds, "utf8").toString("base64")}`;
}

function readExactBytes(socket: net.Socket, count: number, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const chunks: Buffer[] = [];
    let received = 0;

    const cleanup = () => {
      socket.removeListener("readable", onReadable);
      socket.removeListener("error", onError);
      socket.removeListener("end", onClose);
      socket.removeListener("close", onClose);
      signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      cleanup();
      socket.destroy();
      reject(signal.reason ?? new Error("Aborted"));
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error("SOCKS5 proxy closed connection unexpectedly"));
    };

    const tryRead = () => {
      while (received < count) {
        const needed = count - received;
        const chunk = socket.read(needed) as Buffer | null;
        if (!chunk) {
          const partial = socket.read() as Buffer | null;
          if (!partial) return;
          if (partial.byteLength > needed) {
            chunks.push(partial.subarray(0, needed));
            received += needed;
            socket.unshift(partial.subarray(needed));
            break;
          }
          chunks.push(partial);
          received += partial.byteLength;
          continue;
        }
        chunks.push(chunk);
        received += chunk.byteLength;
      }
      if (received >= count) {
        cleanup();
        resolve(Buffer.concat(chunks, count));
      }
    };

    const onReadable = () => {
      tryRead();
    };

    socket.on("readable", onReadable);
    socket.on("error", onError);
    socket.on("end", onClose);
    socket.on("close", onClose);
    signal.addEventListener("abort", onAbort, { once: true });
    tryRead();
  });
}

function writeAll(socket: net.Socket, data: Buffer, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    socket.write(data, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export async function connectViaSocks5(
  proxy: ParsedProxyUrl,
  proxyResolved: ResolvedHost,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<net.Socket> {
  if (signal.aborted) {
    throw signal.reason ?? new Error("Aborted");
  }

  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect({
      host: proxy.hostname,
      port: proxy.port,
      lookup: createPinnedLookup(proxyResolved),
    });
    const cleanup = () => {
      s.removeListener("connect", onConnect);
      s.removeListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      s.destroy();
      reject(signal.reason ?? new Error("Aborted"));
    };
    const onConnect = () => {
      cleanup();
      resolve(s);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    s.once("connect", onConnect);
    s.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    const hasAuth = proxy.username !== undefined || proxy.password !== undefined;
    const greeting = hasAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02])
      : Buffer.from([0x05, 0x01, 0x00]);
    await writeAll(socket, greeting, signal);

    const methodResp = await readExactBytes(socket, 2, signal);
    if (methodResp[0] !== 0x05) {
      throw new Error(`Invalid SOCKS5 version from proxy: ${methodResp[0]}`);
    }
    const chosenMethod = methodResp[1];
    if (chosenMethod === 0x02) {
      const userBuf = Buffer.from(proxy.username ?? "", "utf8");
      const passBuf = Buffer.from(proxy.password ?? "", "utf8");
      if (userBuf.byteLength > 255 || passBuf.byteLength > 255) {
        throw new Error("SOCKS5 proxy credentials exceed 255 bytes");
      }
      const authReq = Buffer.concat([
        Buffer.from([0x01, userBuf.byteLength]),
        userBuf,
        Buffer.from([passBuf.byteLength]),
        passBuf,
      ]);
      await writeAll(socket, authReq, signal);
      const authResp = await readExactBytes(socket, 2, signal);
      if (authResp[1] !== 0x00) {
        throw new ProxyConfigError("SOCKS5 proxy authentication failed");
      }
    } else if (chosenMethod !== 0x00) {
      throw new ProxyConfigError(
        `SOCKS5 proxy rejected authentication methods (0x${chosenMethod?.toString(16)})`,
      );
    }

    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    let addrHeader: Buffer;
    if (net.isIPv4(targetHost)) {
      const octets = targetHost.split(".").map((n) => Number(n));
      addrHeader = Buffer.from([0x05, 0x01, 0x00, 0x01, ...octets]);
    } else if (net.isIPv6(targetHost)) {
      const bare = targetHost.split("%")[0] ?? targetHost;
      const parts = bare.split("::");
      const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
      const right = parts[1] ? parts[1].split(":").filter(Boolean) : [];
      const missing = Math.max(0, 8 - left.length - right.length);
      const groups = [...left, ...Array<string>(missing).fill("0"), ...right].map((g) =>
        Number.parseInt(g, 16),
      );
      const ipv6Buf = Buffer.alloc(16);
      for (let i = 0; i < 8; i++) {
        ipv6Buf.writeUInt16BE(groups[i] ?? 0, i * 2);
      }
      addrHeader = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x04]), ipv6Buf]);
    } else {
      const hostBuf = Buffer.from(targetHost, "utf8");
      if (hostBuf.byteLength > 255) {
        throw new ProxyConfigError(`Target hostname exceeds SOCKS5 limit: ${targetHost}`);
      }
      addrHeader = Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.byteLength]),
        hostBuf,
      ]);
    }
    const connectReq = Buffer.concat([addrHeader, portBuf]);
    await writeAll(socket, connectReq, signal);

    const head = await readExactBytes(socket, 4, signal);
    if (head[0] !== 0x05) {
      throw new Error(`Invalid SOCKS5 reply version: ${head[0]}`);
    }
    if (head[1] !== 0x00) {
      throw new Error(`SOCKS5 CONNECT failed with reply code 0x${head[1]?.toString(16)}`);
    }
    const atyp = head[3];
    if (atyp === 0x01) {
      await readExactBytes(socket, 4 + 2, signal);
    } else if (atyp === 0x04) {
      await readExactBytes(socket, 16 + 2, signal);
    } else if (atyp === 0x03) {
      const lenBuf = await readExactBytes(socket, 1, signal);
      await readExactBytes(socket, (lenBuf[0] ?? 0) + 2, signal);
    } else {
      throw new Error(`Unknown SOCKS5 address type: 0x${atyp?.toString(16)}`);
    }

    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

export async function connectViaHttpProxyTunnel(
  proxy: ParsedProxyUrl,
  proxyResolved: ResolvedHost,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<net.Socket> {
  if (signal.aborted) {
    throw signal.reason ?? new Error("Aborted");
  }

  return await new Promise<net.Socket>((resolve, reject) => {
    const authority = targetHost.includes(":")
      ? `[${targetHost}]:${targetPort}`
      : `${targetHost}:${targetPort}`;
    const headers: Record<string, string> = {
      Host: authority,
    };
    const proxyAuth = buildProxyAuthHeader(proxy);
    if (proxyAuth) {
      headers["Proxy-Authorization"] = proxyAuth;
    }
    const mod = proxy.protocol === "https:" ? https : http;
    const req = mod.request({
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxy.port,
      method: "CONNECT",
      path: authority,
      headers,
      lookup: createPinnedLookup(proxyResolved),
      signal,
    });

    req.once("connect", (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(
          new Error(`HTTP proxy CONNECT to ${authority} failed with status ${res.statusCode ?? 0}`),
        );
        return;
      }
      if (head && head.byteLength > 0) {
        socket.unshift(head);
      }
      resolve(socket);
    });

    req.once("error", (err) => {
      reject(err);
    });

    req.end();
  });
}

export function upgradeToTls(
  socket: net.Socket,
  servername: string,
  signal: AbortSignal,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      socket.destroy();
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const tlsSocket = tls.connect({
      socket,
      servername: net.isIP(servername) ? undefined : servername,
    });
    const cleanup = () => {
      tlsSocket.removeListener("secureConnect", onConnect);
      tlsSocket.removeListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      tlsSocket.destroy();
      reject(signal.reason ?? new Error("Aborted"));
    };
    const onConnect = () => {
      cleanup();
      resolve(tlsSocket);
    };
    const onError = (err: Error) => {
      cleanup();
      tlsSocket.destroy();
      reject(err);
    };
    tlsSocket.once("secureConnect", onConnect);
    tlsSocket.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ProxyConnectivityResult {
  ok: boolean;
  latencyMs: number;
  protocol?: ProxyProtocol;
  host?: string;
  port?: number;
  error?: string;
}

/**
 * 轻量级代理连通性检测（供管理端设置页「测试代理」按钮调用）：
 * - 校验 URL 协议与端口；
 * - 建立 TCP（https:// 代理会做 TLS 握手）；
 * - 若为 SOCKS5/SOCKS5h，额外完成握手与账密认证校验。
 */
export async function testProxyConnectivity(
  rawProxyUrl: string,
  timeoutMs = 5_000,
): Promise<ProxyConnectivityResult> {
  const startedAt = Date.now();
  let proxy: ParsedProxyUrl;
  try {
    proxy = parseProxyUrl(rawProxyUrl);
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const signal = AbortSignal.timeout(Math.max(500, Math.min(15_000, Math.floor(timeoutMs))));
  let socket: net.Socket | undefined;
  try {
    const resolved = await resolveAndAssertAllowedHost(proxy.hostname, true);
    socket = await new Promise<net.Socket>((resolve, reject) => {
      const s =
        proxy.protocol === "https:"
          ? tls.connect({
              host: proxy.hostname,
              port: proxy.port,
              servername: net.isIP(proxy.hostname) ? undefined : proxy.hostname,
              lookup: createPinnedLookup(resolved),
            })
          : net.connect({
              host: proxy.hostname,
              port: proxy.port,
              lookup: createPinnedLookup(resolved),
            });
      const readyEvent = proxy.protocol === "https:" ? "secureConnect" : "connect";
      const cleanup = () => {
        s.removeListener(readyEvent, onReady);
        s.removeListener("error", onError);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        s.destroy();
        reject(new Error(`Proxy connection timed out after ${timeoutMs}ms`));
      };
      const onReady = () => {
        cleanup();
        resolve(s);
      };
      const onError = (err: Error) => {
        cleanup();
        s.destroy();
        reject(err);
      };
      s.once(readyEvent, onReady);
      s.once("error", onError);
      signal.addEventListener("abort", onAbort, { once: true });
    });

    if (proxy.protocol === "socks5:" || proxy.protocol === "socks5h:") {
      const hasAuth = proxy.username !== undefined || proxy.password !== undefined;
      const greeting = hasAuth
        ? Buffer.from([0x05, 0x02, 0x00, 0x02])
        : Buffer.from([0x05, 0x01, 0x00]);
      await writeAll(socket, greeting, signal);
      const methodResp = await readExactBytes(socket, 2, signal);
      if (methodResp[0] !== 0x05) {
        throw new ProxyConfigError(`Invalid SOCKS5 version from proxy: ${methodResp[0]}`);
      }
      if (methodResp[1] === 0x02) {
        const userBuf = Buffer.from(proxy.username ?? "", "utf8");
        const passBuf = Buffer.from(proxy.password ?? "", "utf8");
        const authReq = Buffer.concat([
          Buffer.from([0x01, userBuf.byteLength]),
          userBuf,
          Buffer.from([passBuf.byteLength]),
          passBuf,
        ]);
        await writeAll(socket, authReq, signal);
        const authResp = await readExactBytes(socket, 2, signal);
        if (authResp[1] !== 0x00) {
          throw new ProxyConfigError("SOCKS5 proxy authentication failed");
        }
      } else if (methodResp[1] !== 0x00) {
        throw new ProxyConfigError(
          `SOCKS5 proxy rejected authentication methods (0x${methodResp[1]?.toString(16)})`,
        );
      }
    }

    socket.destroy();
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      protocol: proxy.protocol,
      host: proxy.hostname,
      port: proxy.port,
    };
  } catch (err) {
    socket?.destroy();
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      protocol: proxy.protocol,
      host: proxy.hostname,
      port: proxy.port,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
