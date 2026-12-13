import { lookup } from "node:dns/promises";
import net, { type LookupFunction } from "node:net";

/** 目标地址被 SSRF 策略拒绝。 */
export class BlockedAddressError extends Error {
  readonly code = "BLOCKED_ADDRESS";

  constructor(message: string) {
    super(message);
    this.name = "BlockedAddressError";
  }
}

/**
 * 禁止出站的 IPv4 网段（CIDR）。
 * 覆盖回环、私网、CGNAT、链路本地（含云元数据 169.254.169.254）、文档/基准测试段、
 * 组播与保留地址。
 */
const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet > 255) {
      return null;
    }
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) {
    // 无法解析的 IPv4 一律视为不安全
    return true;
  }
  for (const [base, prefix] of BLOCKED_IPV4_CIDRS) {
    const baseInt = ipv4ToInt(base);
    if (baseInt === null) {
      continue;
    }
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((value & mask) >>> 0 === (baseInt & mask) >>> 0) {
      return true;
    }
  }
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const raw = ip.split("%")[0] ?? ip;
  if (!net.isIPv6(raw)) {
    return null;
  }
  let head = raw;
  let tail = "";
  const doubleColon = raw.indexOf("::");
  if (doubleColon >= 0) {
    head = raw.slice(0, doubleColon);
    tail = raw.slice(doubleColon + 2);
  }
  const split = (segment: string): string[] =>
    segment.length === 0 ? [] : segment.split(":").filter((item) => item.length > 0);

  const headGroups = split(head);
  const tailGroups = split(tail);
  const toHextet = (group: string): number => {
    if (group.includes(".")) {
      const v4 = ipv4ToInt(group);
      return v4 === null ? 0 : v4 >>> 16;
    }
    const parsed = Number.parseInt(group, 16);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const headNums = headGroups.map(toHextet);
  const tailNums = tailGroups.map(toHextet);
  // IPv4 结尾写法（如 ::ffff:127.0.0.1）需要补齐两个 hextet
  const lastTail = tailGroups.at(-1);
  if (lastTail?.includes(".")) {
    const v4 = ipv4ToInt(lastTail);
    if (v4 !== null) {
      tailNums.pop();
      tailNums.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
    }
  }
  const lastHead = headGroups.at(-1);
  if (lastHead?.includes(".")) {
    const v4 = ipv4ToInt(lastHead);
    if (v4 !== null) {
      headNums.pop();
      headNums.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
    }
  }

  const missing = 8 - headNums.length - tailNums.length;
  if (doubleColon < 0 && missing !== 0) {
    return null;
  }
  if (missing < 0) {
    return null;
  }
  return [...headNums, ...new Array<number>(missing).fill(0), ...tailNums];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (groups?.length !== 8) {
    return true;
  }
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;

  // :: 与 ::1
  if (groups.every((g) => g === 0)) {
    return true;
  }
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 1
  ) {
    return true;
  }
  // IPv4 映射 ::ffff:a.b.c.d 与 IPv4 兼容 ::a.b.c.d
  const isV4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const isV4Compat = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (isV4Mapped || isV4Compat) {
    const v4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // fc00::/7 唯一本地地址
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 链路本地
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // ff00::/8 组播
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }
  // 64:ff9b::/96 NAT64（内嵌 IPv4）
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const v4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // 2002::/16 6to4（内嵌 IPv4）
  if (g0 === 0x2002) {
    const v4 = `${(g1 >> 8) & 0xff}.${g1 & 0xff}.${(g2 >> 8) & 0xff}.${g2 & 0xff}`;
    return isBlockedIpv4(v4);
  }
  return false;
}

const INTERNAL_HOST_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".arpa"];

/**
 * 判断 IP 是否属于代理工具（Clash / Mihomo / Surge / Sing-box）TUN Fake-IP 常用的 198.18.0.0/15 网段。
 */
export function isProxyFakeIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const value = ipv4ToInt(ip);
    const base = ipv4ToInt("198.18.0.0");
    if (value === null || base === null) return false;
    const mask = (0xffffffff << (32 - 15)) >>> 0;
    return (value & mask) >>> 0 === (base & mask) >>> 0;
  }
  if (version === 6) {
    const groups = expandIpv6(ip);
    if (groups?.length !== 8) return false;
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const v4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isProxyFakeIp(v4);
    }
  }
  return false;
}

function isPublicDomainHostname(host: string): boolean {
  const lower = host.toLowerCase().replace(/\.+$/, "");
  if (!lower.includes(".") || net.isIP(lower) !== 0) {
    return false;
  }
  return !INTERNAL_HOST_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * 判断字面量 IP 是否属于链路本地或云元数据地址（覆盖 IPv4 169.254.0.0/16、
 * IPv6 fe80::/10、AWS IPv6 IMDS fd00:ec2::254 及 IPv4 映射/NAT64/6to4 内嵌地址）。
 * 供管理端外发校验（允许局域网/本机自托管服务，但阻止元数据 SSRF）复用。
 */
export function isLinkLocalOrMetadataIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "").split("%")[0] ?? ip;
  const version = net.isIP(bare);
  if (version === 4) {
    const value = ipv4ToInt(bare);
    const linkLocalBase = ipv4ToInt("169.254.0.0");
    if (value === null || linkLocalBase === null) return true;
    const mask = (0xffffffff << (32 - 16)) >>> 0;
    return (value & mask) >>> 0 === (linkLocalBase & mask) >>> 0;
  }
  if (version === 6) {
    const groups = expandIpv6(bare);
    if (groups?.length !== 8) return true;
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    // fe80::/10 链路本地
    if ((g0 & 0xffc0) === 0xfe80) {
      return true;
    }
    // AWS EC2 IPv6 IMDS fd00:ec2::254
    if (
      g0 === 0xfd00 &&
      g1 === 0x0ec2 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0 &&
      g6 === 0 &&
      g7 === 0x0254
    ) {
      return true;
    }
    // IPv4 映射 ::ffff:a.b.c.d 与 IPv4 兼容 ::a.b.c.d
    const isV4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
    const isV4Compat = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    if (isV4Mapped || isV4Compat) {
      const v4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isLinkLocalOrMetadataIp(v4);
    }
    // 64:ff9b::/96 NAT64（内嵌 IPv4）
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const v4 = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      return isLinkLocalOrMetadataIp(v4);
    }
    // 2002::/16 6to4（内嵌 IPv4）
    if (g0 === 0x2002) {
      const v4 = `${(g1 >> 8) & 0xff}.${g1 & 0xff}.${(g2 >> 8) & 0xff}.${g2 & 0xff}`;
      return isLinkLocalOrMetadataIp(v4);
    }
    return false;
  }
  return false;
}

/** 判断字面量 IP 是否属于禁止出站的地址段。 */
export function isBlockedAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    return isBlockedIpv4(ip);
  }
  if (version === 6) {
    return isBlockedIpv6(ip);
  }
  return true;
}

export interface ResolvedHost {
  address: string;
  family: 4 | 6;
}

/**
 * 走代理时的目标主机同步字面量 SSRF 校验（不触发本地 DNS 解析，避免 Clash Fake-IP 或隔离容器无本地 DNS 导致误拦截）：
 * - 当 `allowPrivateNetworks` 为 false 时，拦截所有私网/回环/元数据 IP 字面量，以及 localhost / .local / .internal / 单标签主机名；
 * - 合法公网域名交由代理远端解析。
 */
export function assertTargetHostAllowedForProxy(
  hostname: string,
  allowPrivateNetworks: boolean,
): void {
  if (allowPrivateNetworks) return;
  const host = hostname.replace(/^\[|\]$/g, "");
  const literal = net.isIP(host);
  if (literal !== 0) {
    if (isBlockedAddress(host)) {
      throw new BlockedAddressError(`Blocked address for ctx.http.fetch: ${host}`);
    }
    return;
  }
  if (!isPublicDomainHostname(host)) {
    throw new BlockedAddressError(
      `Blocked non-public hostname for proxied ctx.http.fetch: ${host}`,
    );
  }
}

/**
 * 解析主机名并校验所有解析结果。
 * 只要任意一条 A/AAAA 记录落在禁止网段就整体拒绝，避免多记录绕过。
 * 默认严格拦截 198.18.0.0/15（代理 TUN Fake-IP 网段）；
 * 仅当 `allowProxyFakeIp === true` 且目标为公网域名时，才放行解析到 198.18.0.0/15 的记录，
 * 字面量 IP 请求 198.18.x.x 及所有私网/回环/云元数据网段仍始终拦截。
 */
export async function resolveAndAssertAllowedHost(
  hostname: string,
  allowPrivateNetworks: boolean,
  allowProxyFakeIp = false,
): Promise<ResolvedHost> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const literal = net.isIP(host);
  if (literal !== 0) {
    if (!allowPrivateNetworks && isBlockedAddress(host)) {
      throw new BlockedAddressError(`Blocked address for ctx.http.fetch: ${host}`);
    }
    return { address: host, family: literal === 4 ? 4 : 6 };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(
      `Failed to resolve host for ctx.http.fetch: ${host} (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (records.length === 0) {
    throw new Error(`Failed to resolve host for ctx.http.fetch: ${host}`);
  }

  if (!allowPrivateNetworks) {
    const allowFakeIp = allowProxyFakeIp === true && isPublicDomainHostname(host);
    for (const record of records) {
      if (isBlockedAddress(record.address)) {
        if (allowFakeIp && isProxyFakeIp(record.address)) {
          continue;
        }
        if (isProxyFakeIp(record.address) && isPublicDomainHostname(host)) {
          throw new BlockedAddressError(
            `Blocked address for ctx.http.fetch: ${host} -> ${record.address} (198.18.0.0/15 proxy Fake-IP; if running behind a trusted local proxy TUN, enable it in Settings → Runtime & Data → Script Gateway / 设置 → 运行与数据 → 脚本网关)`,
          );
        }
        throw new BlockedAddressError(
          `Blocked address for ctx.http.fetch: ${host} -> ${record.address}`,
        );
      }
    }
  }

  const first = records[0];
  if (!first) {
    throw new Error(`Failed to resolve host for ctx.http.fetch: ${host}`);
  }
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

/**
 * 构造固定解析结果的 lookup，用于把连接锁定到已校验的 IP，
 * 防止校验通过后被 DNS rebinding 换成内网地址。
 */
export function createPinnedLookup(resolved: ResolvedHost): LookupFunction {
  return (_hostname, options, callback) => {
    if (options?.all) {
      callback(null, [{ address: resolved.address, family: resolved.family }]);
      return;
    }
    callback(null, resolved.address, resolved.family);
  };
}
