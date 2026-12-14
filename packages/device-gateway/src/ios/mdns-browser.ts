import dgram, { type Socket } from "node:dgram";
import net from "node:net";
import os from "node:os";

export const MDNS_MULTICAST_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;
export const SWIPT_MDNS_SERVICE = "_swipt._tcp.local";
export const DEFAULT_MDNS_BROWSE_TIMEOUT_MS = 1_500;
export const MAX_MDNS_RECORDS = 512;
export const MAX_MDNS_FOLLOWUP_QUERIES = 128;

export const DNS_TYPE_A = 1;
export const DNS_TYPE_PTR = 12;
export const DNS_TYPE_TXT = 16;
export const DNS_TYPE_AAAA = 28;
export const DNS_TYPE_SRV = 33;

const DNS_CLASS_IN = 0x0001;
const DNS_QU_BIT = 0x8000;

export interface SwiptDiscoveredService {
  /** 原始 Bonjour / DNS-SD 实例名（如 "Test-iPhone" 或 "Test iPhone"）。 */
  instanceName: string;
  /** 对齐 Swipt CLI `labelName` 的 slug 标识。 */
  labelName: string;
  /** 解析出的主机（优先 IPv4，其次 IPv6 字面量或 SRV target 主机名）。 */
  host: string;
  /** SRV 记录指向的 `.local` 主机名（若有）。 */
  hostname?: string;
  port: number;
  /** 带 scheme 的访问地址（形如 `http://host:port`，绝不含 token）。 */
  url: string;
  /** TXT 记录声明 `auth=1`（需要携带 token 鉴权）。 */
  requiresAuth: boolean;
  /** TXT 记录中的设备 `udid`（若有）。 */
  udid?: string;
  /** 解析出的 TXT 键值对。 */
  txt: Record<string, string>;
}

export interface SwiptMdnsBrowseOptions {
  timeoutMs?: number;
  serviceType?: string;
  signal?: AbortSignal;
}

export type SwiptMdnsBrowser = (
  options?: SwiptMdnsBrowseOptions,
) => Promise<SwiptDiscoveredService[]>;

export interface DnsQuestion {
  name: string;
  type: number;
  unicastResponse?: boolean;
}

export type ParsedDnsRecord =
  | {
      type: typeof DNS_TYPE_PTR;
      name: string;
      labels: string[];
      target: string;
      targetLabels: string[];
    }
  | {
      type: typeof DNS_TYPE_SRV;
      name: string;
      labels: string[];
      priority: number;
      weight: number;
      port: number;
      target: string;
    }
  | {
      type: typeof DNS_TYPE_TXT;
      name: string;
      labels: string[];
      txt: Record<string, string>;
    }
  | {
      type: typeof DNS_TYPE_A;
      name: string;
      labels: string[];
      address: string;
    }
  | {
      type: typeof DNS_TYPE_AAAA;
      name: string;
      labels: string[];
      address: string;
    };

export function normalizeDnsName(name: string): string {
  return name.trim().replace(/\.+$/, "").toLowerCase();
}

/** 对齐 Swipt CLI 的实例名 slugify，用于生成稳定可读的短标识。 */
export function slugifySwiptLabel(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "ios-device";
}

export function encodeDnsName(name: string): Buffer {
  const trimmed = name.trim().replace(/\.+$/, "");
  if (!trimmed) {
    return Buffer.from([0]);
  }
  const labels = trimmed.split(".").filter((part) => part.length > 0);
  const chunks: Buffer[] = [];
  for (const label of labels) {
    const raw = Buffer.from(label, "utf8");
    if (raw.byteLength === 0 || raw.byteLength > 63) {
      throw new Error(`Invalid DNS label length (${raw.byteLength}) in ${name}`);
    }
    chunks.push(Buffer.from([raw.byteLength]), raw);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

export function encodeDnsQuery(questions: readonly DnsQuestion[]): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // ID = 0 per RFC 6762
  header.writeUInt16BE(0, 2); // Standard query flags
  header.writeUInt16BE(questions.length, 4); // QDCOUNT
  const parts: Buffer[] = [header];
  for (const q of questions) {
    const encodedName = encodeDnsName(q.name);
    const meta = Buffer.alloc(4);
    meta.writeUInt16BE(q.type, 0);
    meta.writeUInt16BE(DNS_CLASS_IN | (q.unicastResponse ? DNS_QU_BIT : 0), 2);
    parts.push(encodedName, meta);
  }
  return Buffer.concat(parts);
}

export function decodeDnsName(
  buf: Buffer,
  startOffset: number,
): { name: string; labels: string[]; nextOffset: number } | undefined {
  const labels: string[] = [];
  let offset = startOffset;
  let nextOffset = -1;
  let jumps = 0;
  const visited = new Set<number>();

  while (offset < buf.byteLength) {
    if (visited.has(offset)) {
      return undefined;
    }
    visited.add(offset);

    const len = buf[offset];
    if (len === undefined) {
      return undefined;
    }
    if (len === 0) {
      if (nextOffset === -1) {
        nextOffset = offset + 1;
      }
      return { name: labels.join("."), labels, nextOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.byteLength) {
        return undefined;
      }
      const pointer = ((len & 0x3f) << 8) | (buf[offset + 1] ?? 0);
      if (pointer >= buf.byteLength) {
        return undefined;
      }
      if (nextOffset === -1) {
        nextOffset = offset + 2;
      }
      offset = pointer;
      jumps += 1;
      if (jumps > 32) {
        return undefined;
      }
      continue;
    }
    if ((len & 0xc0) !== 0) {
      return undefined;
    }
    const end = offset + 1 + len;
    if (end > buf.byteLength) {
      return undefined;
    }
    labels.push(buf.subarray(offset + 1, end).toString("utf8"));
    offset = end;
  }

  return undefined;
}

function parseTxtRdata(rdata: Buffer): Record<string, string> {
  const txt: Record<string, string> = {};
  let pos = 0;
  while (pos < rdata.byteLength) {
    const len = rdata[pos] ?? 0;
    pos += 1;
    if (len === 0) {
      continue;
    }
    if (pos + len > rdata.byteLength) {
      break;
    }
    const entry = rdata.subarray(pos, pos + len).toString("utf8");
    pos += len;
    const eqIdx = entry.indexOf("=");
    if (eqIdx === -1) {
      const key = entry.trim().toLowerCase();
      if (key) {
        txt[key] = "";
      }
    } else {
      const key = entry.slice(0, eqIdx).trim().toLowerCase();
      const val = entry.slice(eqIdx + 1);
      if (key) {
        txt[key] = val;
      }
    }
  }
  return txt;
}

function formatIpv6(rdata: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(rdata.readUInt16BE(i).toString(16));
  }
  return groups.join(":");
}

export function parseDnsPacket(buf: Buffer): ParsedDnsRecord[] {
  if (buf.byteLength < 12) {
    return [];
  }
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);

  let pos = 12;
  for (let i = 0; i < qdCount; i += 1) {
    const decoded = decodeDnsName(buf, pos);
    if (!decoded || decoded.nextOffset + 4 > buf.byteLength) {
      return [];
    }
    pos = decoded.nextOffset + 4;
  }

  const totalRr = anCount + nsCount + arCount;
  const records: ParsedDnsRecord[] = [];
  for (let i = 0; i < totalRr; i += 1) {
    const owner = decodeDnsName(buf, pos);
    if (!owner || owner.nextOffset + 10 > buf.byteLength) {
      break;
    }
    const rrStart = owner.nextOffset;
    const type = buf.readUInt16BE(rrStart);
    const rdLength = buf.readUInt16BE(rrStart + 8);
    const rdataStart = rrStart + 10;
    const rdataEnd = rdataStart + rdLength;
    if (rdataEnd > buf.byteLength) {
      break;
    }
    const rdata = buf.subarray(rdataStart, rdataEnd);
    pos = rdataEnd;

    if (type === DNS_TYPE_PTR) {
      const ptrTarget = decodeDnsName(buf, rdataStart);
      if (ptrTarget) {
        records.push({
          type: DNS_TYPE_PTR,
          name: owner.name,
          labels: owner.labels,
          target: ptrTarget.name,
          targetLabels: ptrTarget.labels,
        });
      }
    } else if (type === DNS_TYPE_SRV && rdLength >= 6) {
      const priority = buf.readUInt16BE(rdataStart);
      const weight = buf.readUInt16BE(rdataStart + 2);
      const port = buf.readUInt16BE(rdataStart + 4);
      const srvTarget = decodeDnsName(buf, rdataStart + 6);
      if (srvTarget && port > 0) {
        records.push({
          type: DNS_TYPE_SRV,
          name: owner.name,
          labels: owner.labels,
          priority,
          weight,
          port,
          target: srvTarget.name,
        });
      }
    } else if (type === DNS_TYPE_TXT) {
      records.push({
        type: DNS_TYPE_TXT,
        name: owner.name,
        labels: owner.labels,
        txt: parseTxtRdata(rdata),
      });
    } else if (type === DNS_TYPE_A && rdLength === 4) {
      records.push({
        type: DNS_TYPE_A,
        name: owner.name,
        labels: owner.labels,
        address: `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}`,
      });
    } else if (type === DNS_TYPE_AAAA && rdLength === 16) {
      records.push({
        type: DNS_TYPE_AAAA,
        name: owner.name,
        labels: owner.labels,
        address: formatIpv6(rdata),
      });
    }
  }

  return records;
}

export function extractInstanceName(labels: readonly string[], serviceType: string): string {
  const serviceLabels = normalizeDnsName(serviceType).split(".").filter(Boolean);
  if (labels.length > serviceLabels.length) {
    const suffix = labels.slice(labels.length - serviceLabels.length).map((s) => s.toLowerCase());
    if (suffix.every((part, idx) => part === serviceLabels[idx])) {
      return labels.slice(0, labels.length - serviceLabels.length).join(".");
    }
  }
  return labels[0] ?? "";
}

export function pickBestHost(
  target: string,
  aMap: Map<string, string[]>,
  aaaaMap: Map<string, string[]>,
): string {
  const key = normalizeDnsName(target);
  const v4List = aMap.get(key) ?? [];
  const preferredV4 = v4List.find((ip) => !ip.startsWith("169.254."));
  if (preferredV4) {
    return preferredV4;
  }
  if (v4List[0]) {
    return v4List[0];
  }
  const v6List = aaaaMap.get(key) ?? [];
  const preferredV6 = v6List.find((ip) => !ip.toLowerCase().startsWith("fe80:"));
  if (preferredV6) {
    return `[${preferredV6}]`;
  }
  return target.trim().replace(/\.+$/, "");
}

export function isIpv4Literal(host: string): boolean {
  return net.isIPv4(host);
}

const MDNS_HOSTNAME_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

function isDisallowedMdnsIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  if (a === 0 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254 && c === 169 && d === 254) return true;
  return false;
}

function isDisallowedMdnsIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (
    lower === "::1" ||
    lower === "::" ||
    lower === "0:0:0:0:0:0:0:1" ||
    lower === "0:0:0:0:0:0:0:0"
  ) {
    return true;
  }
  if (lower.startsWith("ff")) return true;
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
  if (v4Mapped?.[1]) {
    return isDisallowedMdnsIpv4(v4Mapped[1]);
  }
  return false;
}

function hasUnsafeHostChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /[@/?#\\;]/.test(value);
}

/**
 * 校验 mDNS 返回的主机名/IP 字面量，拦截 SSRF（回环/元数据/组播）与 URL 注入字符（@/?# 等）。
 */
export function isSafeMdnsHost(host: string): boolean {
  if (!host || hasUnsafeHostChars(host)) return false;
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253) return false;

  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1);
    if (!net.isIPv6(inner) || inner.includes("%")) return false;
    return !isDisallowedMdnsIpv6(inner);
  }
  if (net.isIPv4(trimmed)) {
    return !isDisallowedMdnsIpv4(trimmed);
  }
  if (net.isIPv6(trimmed)) {
    return !isDisallowedMdnsIpv6(trimmed);
  }
  const lower = trimmed.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost")) {
    return false;
  }
  const labels = trimmed.split(".");
  return labels.length > 0 && labels.every((label) => MDNS_HOSTNAME_LABEL_RE.test(label));
}

/**
 * 将一批 mDNS 资源记录（PTR / SRV / TXT / A / AAAA）归并组装为去重后的 Swipt 服务列表。
 */
export function collectSwiptServices(
  records: readonly ParsedDnsRecord[],
  serviceType = SWIPT_MDNS_SERVICE,
): SwiptDiscoveredService[] {
  const normalizedService = normalizeDnsName(serviceType);
  const suffix = `.${normalizedService}`;

  const instanceLabelsMap = new Map<string, string[]>();
  const srvMap = new Map<string, { port: number; target: string; labels: string[] }>();
  const txtMap = new Map<string, Record<string, string>>();
  const aMap = new Map<string, string[]>();
  const aaaaMap = new Map<string, string[]>();

  for (const rec of records) {
    if (rec.type === DNS_TYPE_PTR) {
      if (normalizeDnsName(rec.name) === normalizedService) {
        const instKey = normalizeDnsName(rec.target);
        if (instKey && !instanceLabelsMap.has(instKey)) {
          instanceLabelsMap.set(instKey, rec.targetLabels);
        }
      }
    } else if (rec.type === DNS_TYPE_SRV) {
      const key = normalizeDnsName(rec.name);
      if (key.endsWith(suffix)) {
        if (!instanceLabelsMap.has(key)) {
          instanceLabelsMap.set(key, rec.labels);
        }
        srvMap.set(key, { port: rec.port, target: rec.target, labels: rec.labels });
      }
    } else if (rec.type === DNS_TYPE_TXT) {
      const key = normalizeDnsName(rec.name);
      const prev = txtMap.get(key) ?? {};
      txtMap.set(key, { ...prev, ...rec.txt });
    } else if (rec.type === DNS_TYPE_A) {
      const key = normalizeDnsName(rec.name);
      const list = aMap.get(key) ?? [];
      if (!list.includes(rec.address)) {
        list.push(rec.address);
        aMap.set(key, list);
      }
    } else if (rec.type === DNS_TYPE_AAAA) {
      const key = normalizeDnsName(rec.name);
      const list = aaaaMap.get(key) ?? [];
      if (!list.includes(rec.address)) {
        list.push(rec.address);
        aaaaMap.set(key, list);
      }
    }
  }

  const byKey = new Map<string, SwiptDiscoveredService>();
  const urlToKey = new Map<string, string>();

  for (const [instKey, labels] of instanceLabelsMap.entries()) {
    const srv = srvMap.get(instKey);
    if (!srv || srv.port <= 0 || srv.port > 65535) {
      continue;
    }
    const host = pickBestHost(srv.target, aMap, aaaaMap);
    if (!host || !isSafeMdnsHost(host)) {
      continue;
    }
    const url = `http://${host}:${srv.port}`;
    try {
      const parsedUrl = new URL(url);
      if (
        parsedUrl.username ||
        parsedUrl.password ||
        parsedUrl.pathname !== "/" ||
        parsedUrl.search ||
        parsedUrl.hash
      ) {
        continue;
      }
    } catch {
      continue;
    }
    const instanceName = extractInstanceName(labels, serviceType) || srv.target;
    const labelName = slugifySwiptLabel(instanceName);
    const txt = { ...(txtMap.get(instKey) ?? {}) };
    const authVal = (txt.auth ?? "").trim().toLowerCase();
    const requiresAuth = authVal === "1" || authVal === "true";
    const udid = txt.udid?.trim() || undefined;
    const rawHostname = srv.target.trim().replace(/\.+$/, "");
    const hostname = rawHostname && isSafeMdnsHost(rawHostname) ? rawHostname : undefined;

    const candidate: SwiptDiscoveredService = {
      instanceName,
      labelName,
      host,
      hostname,
      port: srv.port,
      url,
      requiresAuth,
      udid,
      txt,
    };

    const dedupeKey = udid ? `udid:${udid.toLowerCase()}` : `url:${url.toLowerCase()}`;
    const existingKey = byKey.has(dedupeKey) ? dedupeKey : urlToKey.get(url.toLowerCase());
    if (existingKey) {
      const prev = byKey.get(existingKey);
      if (prev) {
        const preferCandidateHost = isIpv4Literal(candidate.host) && !isIpv4Literal(prev.host);
        const mergedHost = preferCandidateHost ? candidate.host : prev.host;
        const mergedPort = preferCandidateHost ? candidate.port : prev.port;
        const merged: SwiptDiscoveredService = {
          instanceName: prev.instanceName || candidate.instanceName,
          labelName: prev.labelName || candidate.labelName,
          host: mergedHost,
          hostname: prev.hostname ?? candidate.hostname,
          port: mergedPort,
          url: `http://${mergedHost}:${mergedPort}`,
          requiresAuth: prev.requiresAuth || candidate.requiresAuth,
          udid: prev.udid ?? candidate.udid,
          txt: { ...prev.txt, ...candidate.txt },
        };
        byKey.set(existingKey, merged);
        urlToKey.set(merged.url.toLowerCase(), existingKey);
        continue;
      }
    }

    byKey.set(dedupeKey, candidate);
    urlToKey.set(url.toLowerCase(), dedupeKey);
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const byName = a.instanceName.localeCompare(b.instanceName);
    return byName !== 0 ? byName : a.url.localeCompare(b.url);
  });
}

export interface ActiveIpv4Interface {
  name: string;
  address: string;
  netmask: string;
}

const VIRTUAL_INTERFACE_RE =
  /^(?:docker\d*|br-[0-9a-f]+|virbr\d*|veth[0-9a-z]*|tailscale\d*|utun\d*|tun\d*|tap\d*|wg\d*|zt[0-9a-z]*|podman\d*|cni\d*|flannel\.?\d*|kube-?ipvs\d*|lo\d*)$/i;

function parseIpv4ToUint32(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) {
      return undefined;
    }
    value = (value * 256 + octet) >>> 0;
  }
  return value;
}

function uint32ToIpv4(value: number): string {
  return `${(value >>> 24) & 0xff}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`;
}

export function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * 枚举非虚拟 RFC 1918 小网段（如 `/24`，主机数 <= maxHosts）中的同网段邻居 IP，
 * 供 RFC 6762 §6.7 单播 mDNS 兜底探测（兼容 Wi-Fi 省电或路由器丢弃 224.0.0.251 组播的设备）。
 */
export function enumerateUnicastMdnsPeers(iface: ActiveIpv4Interface, maxHosts = 254): string[] {
  if (!iface.name || VIRTUAL_INTERFACE_RE.test(iface.name.trim())) {
    return [];
  }
  if (!isPrivateLanIpv4(iface.address)) {
    return [];
  }
  const ipInt = parseIpv4ToUint32(iface.address);
  const maskInt = parseIpv4ToUint32(iface.netmask);
  if (ipInt === undefined || maskInt === undefined || maskInt === 0) {
    return [];
  }
  const invMask = ~maskInt >>> 0;
  // 校验子网掩码连续有效（invMask + 1 必须为 2 的幂）
  if (((invMask + 1) & invMask) !== 0) {
    return [];
  }
  const hostCount = invMask - 1;
  if (hostCount < 1 || hostCount > maxHosts) {
    return [];
  }
  const networkInt = (ipInt & maskInt) >>> 0;
  const broadcastInt = (networkInt | invMask) >>> 0;
  const peers: string[] = [];
  for (let addr = networkInt + 1; addr < broadcastInt; addr += 1) {
    if (addr === ipInt) {
      continue;
    }
    peers.push(uint32ToIpv4(addr));
  }
  return peers;
}

function listActiveIpv4Interfaces(): ActiveIpv4Interface[] {
  const interfaces = os.networkInterfaces();
  const seen = new Set<string>();
  const result: ActiveIpv4Interface[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal && info.address && !seen.has(info.address)) {
        seen.add(info.address);
        result.push({
          name,
          address: info.address,
          netmask: info.netmask || "255.255.255.0",
        });
      }
    }
  }
  return result;
}

function tryBindSocket(socket: Socket, port: number, address?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const onError = () => {
      socket.removeListener("listening", onListening);
      resolve(false);
    };
    const onListening = () => {
      socket.removeListener("error", onError);
      resolve(true);
    };
    socket.once("error", onError);
    socket.once("listening", onListening);
    try {
      if (address) {
        socket.bind(port, address);
      } else {
        socket.bind(port);
      }
    } catch {
      socket.removeListener("error", onError);
      socket.removeListener("listening", onListening);
      resolve(false);
    }
  });
}

function createInterfacePacketSender(
  socket: Socket,
  interfaces: readonly string[],
  isClosed: () => boolean,
): (packet: Buffer) => void {
  const queue: Buffer[] = [];
  let draining = false;

  const drainNextPacket = () => {
    if (isClosed()) {
      queue.length = 0;
      draining = false;
      return;
    }
    const packet = queue.shift();
    if (!packet) {
      draining = false;
      return;
    }
    if (interfaces.length === 0) {
      try {
        socket.send(packet, 0, packet.byteLength, MDNS_PORT, MDNS_MULTICAST_ADDR, () => {
          drainNextPacket();
        });
      } catch {
        drainNextPacket();
      }
      return;
    }
    // 串行切换 IP_MULTICAST_IF 并等待前一次异步 send 完成，同时排队多个并发查询包，
    // 避免多网卡（如 docker0 + LAN + tailscale0）下后续同步 setsockopt 覆盖前包的发包出口。
    let index = 0;
    const sendNextInterface = () => {
      while (index < interfaces.length) {
        if (isClosed()) {
          queue.length = 0;
          draining = false;
          return;
        }
        const iface = interfaces[index++];
        if (!iface) {
          continue;
        }
        try {
          socket.setMulticastInterface(iface);
          socket.send(packet, 0, packet.byteLength, MDNS_PORT, MDNS_MULTICAST_ADDR, () => {
            sendNextInterface();
          });
          return;
        } catch {
          // 忽略虚拟网卡/不可达接口发送失败，继续遍历其他活跃接口
        }
      }
      drainNextPacket();
    };
    sendNextInterface();
  };

  return (packet: Buffer) => {
    if (isClosed()) {
      return;
    }
    if (queue.length < 32) {
      queue.push(packet);
    }
    if (!draining) {
      draining = true;
      drainNextPacket();
    }
  };
}

export interface MdnsQueryOptions {
  serviceTypes: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * 是否对非虚拟 RFC 1918 小网段（如 `/24`）补发轻量 UDP 5353 单播 mDNS 查询（RFC 6762 §6.7），
   * 解决部分 Android 手机省电模式或路由器过滤 `224.0.0.251` 组播导致漏扫的问题。默认开启。
   */
  unicastLanFallback?: boolean;
}

/**
 * 通过纯 UDP 组播（`224.0.0.251:5353`）+ 受限私有 `/24` 单播兜底并行查询一组 DNS-SD 服务类型的 mDNS 记录，
 * 不依赖 avahi-daemon 或原生模块。
 */
export async function queryMdnsRecords(options: MdnsQueryOptions): Promise<ParsedDnsRecord[]> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_MDNS_BROWSE_TIMEOUT_MS);
  const unicastLanFallback = options.unicastLanFallback ?? true;
  const uniqueServices = Array.from(
    new Set(options.serviceTypes.map((svc) => svc.trim()).filter(Boolean)),
  );
  if (uniqueServices.length === 0 || options.signal?.aborted) {
    return [];
  }

  const normalizedServices = new Set(uniqueServices.map(normalizeDnsName));
  const serviceSuffixes = Array.from(normalizedServices, (svc) => `.${svc}`);
  const matchesServiceInstance = (name: string): boolean => {
    const normalized = normalizeDnsName(name);
    return serviceSuffixes.some((sfx) => normalized.endsWith(sfx));
  };

  const ifaceInfos = listActiveIpv4Interfaces().slice(0, 16);
  const interfaceAddrs = ifaceInfos.map((item) => item.address);
  const ephemeralBindings: Array<{ sock: Socket; iface?: ActiveIpv4Interface }> = [];
  const sockets: Socket[] = [];
  const records: ParsedDnsRecord[] = [];
  const queriedFollowUps = new Set<string>();
  const resolvedSrv = new Set<string>();
  const resolvedHostA = new Set<string>();
  let closed = false;

  // 为每个活跃 IPv4 网卡创建独立绑定的临时 UDP socket：
  // 既确保 QU 单播回包源 IP 与局域网网卡一致，也彻底避免多网卡切换 IP_MULTICAST_IF 的竞态。
  for (const iface of ifaceInfos) {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", () => {});
    const bound = await tryBindSocket(sock, 0, iface.address);
    if (bound) {
      try {
        sock.setMulticastTTL(255);
        sock.setMulticastInterface(iface.address);
      } catch {
        // ignore
      }
      ephemeralBindings.push({ sock, iface });
      sockets.push(sock);
    } else {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
  }

  if (ephemeralBindings.length === 0) {
    const fallbackSocket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    fallbackSocket.on("error", () => {});
    const bound = await tryBindSocket(fallbackSocket, 0);
    if (bound) {
      ephemeralBindings.push({ sock: fallbackSocket });
      sockets.push(fallbackSocket);
    } else {
      try {
        fallbackSocket.close();
      } catch {
        // ignore
      }
    }
  }

  const multicastSocket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  multicastSocket.on("error", () => {});
  const multicastBound = await tryBindSocket(multicastSocket, MDNS_PORT);
  if (multicastBound) {
    try {
      multicastSocket.setMulticastTTL(255);
      multicastSocket.setMulticastLoopback(true);
    } catch {
      // ignore
    }
    if (interfaceAddrs.length === 0) {
      try {
        multicastSocket.addMembership(MDNS_MULTICAST_ADDR);
      } catch {
        // ignore
      }
    } else {
      for (const ifaceAddr of interfaceAddrs) {
        try {
          multicastSocket.addMembership(MDNS_MULTICAST_ADDR, ifaceAddr);
        } catch {
          // 某些虚拟网卡不支持组播成员加入，忽略即可
        }
      }
    }
    sockets.push(multicastSocket);
  } else {
    try {
      multicastSocket.close();
    } catch {
      // ignore
    }
  }

  if (sockets.length === 0) {
    return [];
  }

  if (options.signal?.aborted) {
    closed = true;
    for (const sock of sockets) {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
    return [];
  }

  const sendMulticastPacket = multicastBound
    ? createInterfacePacketSender(multicastSocket, interfaceAddrs, () => closed)
    : undefined;

  // 每个问题单独成包（QDCOUNT=1），兼容只解析首个问题的极简/嵌入式 mDNS 协议栈。
  const sendQuestions = (
    questions: readonly DnsQuestion[],
    directUnicastTarget?: { sock: Socket; ip: string },
  ) => {
    if (closed || questions.length === 0) {
      return;
    }
    for (const q of questions) {
      if (closed) break;
      if (ephemeralBindings.length > 0) {
        const quPacket = encodeDnsQuery([{ ...q, unicastResponse: true }]);
        for (const { sock } of ephemeralBindings) {
          if (closed) break;
          try {
            sock.send(quPacket, 0, quPacket.byteLength, MDNS_PORT, MDNS_MULTICAST_ADDR);
          } catch {
            // ignore send failure on virtual/unreachable interface
          }
        }
        if (directUnicastTarget) {
          try {
            directUnicastTarget.sock.send(
              quPacket,
              0,
              quPacket.byteLength,
              MDNS_PORT,
              directUnicastTarget.ip,
            );
          } catch {
            // ignore
          }
        }
      }
      if (sendMulticastPacket) {
        const qmPacket = encodeDnsQuery([{ ...q, unicastResponse: false }]);
        sendMulticastPacket(qmPacket);
      }
    }
  };

  const makeMessageHandler =
    (receivingSocket: Socket) => (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      if (records.length >= MAX_MDNS_RECORDS) {
        return;
      }
      const parsed = parseDnsPacket(msg);
      if (parsed.length === 0) {
        return;
      }
      // 过滤无关局域网 mDNS 广播，避免 AirPlay / 智能家居等噪音耗尽记录上限；保留全部 A/AAAA 供 SRV 目标解析
      const relevant = parsed.filter((rec) => {
        if (rec.type === DNS_TYPE_A || rec.type === DNS_TYPE_AAAA) {
          return true;
        }
        if (rec.type === DNS_TYPE_PTR) {
          return normalizedServices.has(normalizeDnsName(rec.name));
        }
        return matchesServiceInstance(rec.name);
      });
      if (relevant.length === 0) {
        return;
      }

      const remainingCapacity = MAX_MDNS_RECORDS - records.length;
      const accepted = relevant.slice(0, remainingCapacity);
      records.push(...accepted);

      for (const rec of accepted) {
        if (rec.type === DNS_TYPE_SRV) {
          resolvedSrv.add(normalizeDnsName(rec.name));
        } else if (rec.type === DNS_TYPE_A) {
          resolvedHostA.add(normalizeDnsName(rec.name));
        }
      }

      // 针对只回了 PTR 或只回了 SRV 未附带 A 的设备，立即补发单次精确查询（受上限约束防洪泛）
      const followUps: DnsQuestion[] = [];
      for (const rec of accepted) {
        if (queriedFollowUps.size >= MAX_MDNS_FOLLOWUP_QUERIES) {
          break;
        }
        if (rec.type === DNS_TYPE_PTR && normalizedServices.has(normalizeDnsName(rec.name))) {
          const instKey = normalizeDnsName(rec.target);
          if (instKey && !resolvedSrv.has(instKey) && !queriedFollowUps.has(`srv:${instKey}`)) {
            queriedFollowUps.add(`srv:${instKey}`);
            followUps.push(
              { name: rec.target, type: DNS_TYPE_SRV },
              { name: rec.target, type: DNS_TYPE_TXT },
            );
          }
        } else if (rec.type === DNS_TYPE_SRV) {
          const hostKey = normalizeDnsName(rec.target);
          if (hostKey && !resolvedHostA.has(hostKey) && !queriedFollowUps.has(`a:${hostKey}`)) {
            queriedFollowUps.add(`a:${hostKey}`);
            followUps.push(
              { name: rec.target, type: DNS_TYPE_A },
              { name: rec.target, type: DNS_TYPE_AAAA },
            );
          }
        }
      }
      if (followUps.length > 0) {
        const directTarget =
          rinfo.address && isSafeMdnsHost(rinfo.address) && receivingSocket !== multicastSocket
            ? { sock: receivingSocket, ip: rinfo.address }
            : undefined;
        sendQuestions(followUps, directTarget);
      }
    };

  const listeners = new Map<Socket, (msg: Buffer, rinfo: dgram.RemoteInfo) => void>();
  for (const sock of sockets) {
    const listener = makeMessageHandler(sock);
    listeners.set(sock, listener);
    sock.on("message", listener);
  }

  return await new Promise<ParsedDnsRecord[]>((resolve) => {
    let settled = false;
    const initialQuestions: DnsQuestion[] = uniqueServices.map((name) => ({
      name,
      type: DNS_TYPE_PTR,
    }));
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();

    const scheduleTimer = (fn: () => void, delayMs: number) => {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        if (!closed) {
          fn();
        }
      }, delayMs);
      timer.unref?.();
      activeTimers.add(timer);
    };

    const cleanupAndFinish = () => {
      if (settled) {
        return;
      }
      settled = true;
      closed = true;
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      clearTimeout(finishTimer);
      options.signal?.removeEventListener("abort", cleanupAndFinish);
      for (const sock of sockets) {
        const listener = listeners.get(sock);
        if (listener) {
          sock.removeListener("message", listener);
        }
        try {
          sock.close();
        } catch {
          // ignore
        }
      }
      resolve(records);
    };

    // 受限私有 /24 局域网单播兜底：分批（每批 32 台，间隔 10ms）发往 <peer>:5353，
    // 最多扫 2 张合格物理/桥接局域网网卡，不拥塞内核 UDP 缓冲区。
    const startUnicastLanSweep = () => {
      if (!unicastLanFallback || closed) {
        return;
      }
      const unicastPacket = encodeDnsQuery(
        initialQuestions.map((q) => ({ ...q, unicastResponse: true })),
      );
      let sweptIfaces = 0;
      for (const { sock, iface } of ephemeralBindings) {
        if (!iface || sweptIfaces >= 2) {
          break;
        }
        const peers = enumerateUnicastMdnsPeers(iface);
        if (peers.length === 0) {
          continue;
        }
        sweptIfaces += 1;
        const batchSize = 32;
        const sendBatch = (offset: number) => {
          if (closed || offset >= peers.length) {
            return;
          }
          const end = Math.min(offset + batchSize, peers.length);
          for (let i = offset; i < end; i += 1) {
            const peer = peers[i];
            if (!peer || closed) {
              break;
            }
            try {
              sock.send(unicastPacket, 0, unicastPacket.byteLength, MDNS_PORT, peer);
            } catch {
              // ignore unreachable peer / buffer transient error
            }
          }
          if (end < peers.length && !closed) {
            scheduleTimer(() => sendBatch(end), 10);
          }
        };
        sendBatch(0);
      }
    };

    if (timeoutMs >= 600) {
      scheduleTimer(
        () => sendQuestions(initialQuestions),
        Math.min(400, Math.floor(timeoutMs / 3)),
      );
    }
    if (timeoutMs >= 1_200) {
      scheduleTimer(
        () => sendQuestions(initialQuestions),
        Math.min(1_000, Math.floor((timeoutMs * 3) / 5)),
      );
    }

    const finishTimer = setTimeout(cleanupAndFinish, timeoutMs);
    finishTimer.unref?.();

    options.signal?.addEventListener("abort", cleanupAndFinish, { once: true });
    sendQuestions(initialQuestions);
    startUnicastLanSweep();
  });
}

/**
 * 通过纯 UDP 组播（`224.0.0.251:5353`）浏览局域网中的 `_swipt._tcp.local` 服务，
 * 不依赖 avahi-daemon 或原生模块。
 */
export async function browseSwiptMdns(
  options: SwiptMdnsBrowseOptions = {},
): Promise<SwiptDiscoveredService[]> {
  const serviceType = options.serviceType ?? SWIPT_MDNS_SERVICE;
  const records = await queryMdnsRecords({
    serviceTypes: [serviceType],
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });
  return collectSwiptServices(records, serviceType);
}
