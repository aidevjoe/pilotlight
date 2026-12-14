import net from "node:net";
import {
  DNS_TYPE_A,
  DNS_TYPE_AAAA,
  DNS_TYPE_PTR,
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  extractInstanceName,
  isIpv4Literal,
  isSafeMdnsHost,
  normalizeDnsName,
  type ParsedDnsRecord,
  pickBestHost,
  queryMdnsRecords,
} from "../ios/mdns-browser.js";

export const ANDROID_ADB_TLS_CONNECT_SERVICE = "_adb-tls-connect._tcp.local";
export const ANDROID_ADB_TLS_PAIRING_SERVICE = "_adb-tls-pairing._tcp.local";
export const ANDROID_ADB_TCP_SERVICE = "_adb._tcp.local";
export const DEFAULT_ANDROID_MDNS_TIMEOUT_MS = 2_000;

export const ANDROID_MDNS_SERVICES = [
  ANDROID_ADB_TLS_CONNECT_SERVICE,
  ANDROID_ADB_TLS_PAIRING_SERVICE,
  ANDROID_ADB_TCP_SERVICE,
] as const;

export interface AndroidMdnsDevice {
  /** Primary wireless debugging connection address (`ip:port`), when `_adb-tls-connect._tcp` or `_adb._tcp` is advertised. */
  connectAddr?: string;
  /** Android 11+ wireless debugging pairing address (`ip:pairPort`), when `_adb-tls-pairing._tcp` is advertised. */
  pairAddr?: string;
  /** Transport protocol advertised by the phone (`tls` for Android 11+ wireless debugging, `tcp` for `_adb._tcp`). */
  transport: "tls" | "tcp";
  /** Resolved IPv4/IPv6 literal or validated `.local` hostname. */
  host: string;
  /** SRV target `.local` hostname (without trailing dot), when safe. */
  hostname?: string;
  /** Primary DNS-SD instance name (e.g. `adb-ABC123456-uCv8bu`). */
  instanceName: string;
  /** Stable hardware serial extracted from `adb-<serial>-<6char>`, when present. */
  serial?: string;
  /** Friendly device display name derived from TXT `name` or `.local` hostname. */
  displayName?: string;
  /** Merged TXT key-value pairs. */
  txt: Record<string, string>;
}

export interface AndroidMdnsBrowseOptions {
  timeoutMs?: number;
  serviceTypes?: readonly string[];
  signal?: AbortSignal;
}

export type AndroidMdnsBrowser = (
  options?: AndroidMdnsBrowseOptions,
) => Promise<AndroidMdnsDevice[]>;

const ANDROID_MDNS_TLS_SERIAL_RE = /^adb-(.+)-[A-Za-z0-9]{6}$/i;
const ANDROID_MDNS_TCP_SERIAL_RE = /^adb-([A-Za-z0-9][A-Za-z0-9._-]{3,99})$/i;

function isStableAndroidSerial(value: string): boolean {
  const token = value.trim();
  if (
    !token ||
    token.length < 4 ||
    token.length > 100 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token)
  ) {
    return false;
  }
  return !["unknown", "null", "n/a", "none", "0000000000000000"].includes(token.toLowerCase());
}

/**
 * 从 Android 无线调试的 mDNS 实例名（如 `adb-ABC123456-uCv8bu` 或 `_adb._tcp` 的 `adb-ABC123456`）中提取硬件序列号。
 */
export function extractAndroidSerialFromMdnsInstance(instanceName: string): string | undefined {
  const trimmed = instanceName.trim();
  const tlsMatch = ANDROID_MDNS_TLS_SERIAL_RE.exec(trimmed);
  const candidate = tlsMatch?.[1]?.trim() ?? ANDROID_MDNS_TCP_SERIAL_RE.exec(trimmed)?.[1]?.trim();
  return candidate && isStableAndroidSerial(candidate) ? candidate : undefined;
}

function sanitizeDisplayName(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  let sanitized = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    sanitized += code <= 0x1f || code === 0x7f ? " " : value[i];
  }
  const cleaned = sanitized.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) {
    return undefined;
  }
  return cleaned;
}

function deriveAndroidDisplayName(
  txt: Record<string, string>,
  hostname: string | undefined,
): string | undefined {
  const fromTxt = sanitizeDisplayName(txt.name);
  if (fromTxt) {
    return fromTxt;
  }
  if (!hostname) {
    return undefined;
  }
  const stripped = hostname.replace(/\.local$/i, "").trim();
  if (!stripped || net.isIP(stripped) !== 0) {
    return undefined;
  }
  return sanitizeDisplayName(stripped);
}

type RawServiceKind = "tls-connect" | "tls-pairing" | "tcp";

interface RawAndroidService {
  kind: RawServiceKind;
  instanceName: string;
  host: string;
  hostname?: string;
  port: number;
  addr: string;
  serial?: string;
  displayName?: string;
  txt: Record<string, string>;
}

const SERVICE_KIND_DEFS: ReadonlyArray<{ serviceType: string; kind: RawServiceKind }> = [
  { serviceType: ANDROID_ADB_TLS_CONNECT_SERVICE, kind: "tls-connect" },
  { serviceType: ANDROID_ADB_TCP_SERVICE, kind: "tcp" },
  { serviceType: ANDROID_ADB_TLS_PAIRING_SERVICE, kind: "tls-pairing" },
];

/**
 * 将一批 mDNS 资源记录（PTR / SRV / TXT / A / AAAA）归并组装为局域网 Android 无线调试设备列表，
 * 自动将同设备的 `_adb-tls-connect._tcp` 与 `_adb-tls-pairing._tcp` 记录合并。
 */
export function collectAndroidMdnsDevices(
  records: readonly ParsedDnsRecord[],
): AndroidMdnsDevice[] {
  const aMap = new Map<string, string[]>();
  const aaaaMap = new Map<string, string[]>();
  const txtMap = new Map<string, Record<string, string>>();

  for (const rec of records) {
    if (rec.type === DNS_TYPE_TXT) {
      const key = normalizeDnsName(rec.name);
      txtMap.set(key, { ...(txtMap.get(key) ?? {}), ...rec.txt });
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

  const rawEntries: RawAndroidService[] = [];

  for (const { serviceType, kind } of SERVICE_KIND_DEFS) {
    const normalizedService = normalizeDnsName(serviceType);
    const suffix = `.${normalizedService}`;
    const instanceLabelsMap = new Map<string, string[]>();
    const srvMap = new Map<string, { port: number; target: string; labels: string[] }>();

    for (const rec of records) {
      if (rec.type === DNS_TYPE_PTR && normalizeDnsName(rec.name) === normalizedService) {
        const instKey = normalizeDnsName(rec.target);
        if (instKey && !instanceLabelsMap.has(instKey)) {
          instanceLabelsMap.set(instKey, rec.targetLabels);
        }
      } else if (rec.type === DNS_TYPE_SRV) {
        const key = normalizeDnsName(rec.name);
        if (key.endsWith(suffix)) {
          if (!instanceLabelsMap.has(key)) {
            instanceLabelsMap.set(key, rec.labels);
          }
          srvMap.set(key, { port: rec.port, target: rec.target, labels: rec.labels });
        }
      }
    }

    for (const [instKey, labels] of instanceLabelsMap.entries()) {
      const srv = srvMap.get(instKey);
      if (!srv || srv.port <= 0 || srv.port > 65535) {
        continue;
      }
      const host = pickBestHost(srv.target, aMap, aaaaMap);
      if (!host || !isSafeMdnsHost(host)) {
        continue;
      }
      const rawHostname = srv.target.trim().replace(/\.+$/, "");
      const hostname = rawHostname && isSafeMdnsHost(rawHostname) ? rawHostname : undefined;
      const instanceName = extractInstanceName(labels, serviceType) || rawHostname || host;
      const txt = { ...(txtMap.get(instKey) ?? {}) };
      const serial = extractAndroidSerialFromMdnsInstance(instanceName);
      const displayName = deriveAndroidDisplayName(txt, hostname);

      rawEntries.push({
        kind,
        instanceName,
        host,
        hostname,
        port: srv.port,
        addr: `${host}:${srv.port}`,
        serial,
        displayName,
        txt,
      });
    }
  }

  const devices: AndroidMdnsDevice[] = [];
  const byTransportSerial = new Map<string, AndroidMdnsDevice>();
  const byHost = new Map<string, AndroidMdnsDevice[]>();

  const serialBucketKey = (transport: "tls" | "tcp", serial: string): string =>
    `${transport}:${serial.toLowerCase()}`;

  const findMergeTarget = (entry: RawAndroidService): AndroidMdnsDevice | undefined => {
    const entryTransport: "tls" | "tcp" = entry.kind === "tcp" ? "tcp" : "tls";
    if (entry.serial) {
      const matched = byTransportSerial.get(serialBucketKey(entryTransport, entry.serial));
      if (matched) {
        return matched;
      }
    }
    const hostCandidates = byHost.get(entry.host.toLowerCase()) ?? [];
    for (const candidate of hostCandidates) {
      if (candidate.transport !== entryTransport) {
        continue;
      }
      if (
        entry.serial &&
        candidate.serial &&
        entry.serial.toLowerCase() !== candidate.serial.toLowerCase()
      ) {
        continue;
      }
      if (entry.kind === "tls-pairing" && !candidate.pairAddr) {
        return candidate;
      }
      if (
        (entry.kind === "tls-connect" || entry.kind === "tcp") &&
        (candidate.connectAddr?.toLowerCase() === entry.addr.toLowerCase() ||
          (!candidate.connectAddr && candidate.pairAddr))
      ) {
        return candidate;
      }
    }
    return undefined;
  };

  for (const entry of rawEntries) {
    const existing = findMergeTarget(entry);
    if (existing) {
      const preferIncomingHost = isIpv4Literal(entry.host) && !isIpv4Literal(existing.host);
      if (preferIncomingHost) {
        existing.host = entry.host;
      }
      if (entry.kind === "tls-connect") {
        if (!existing.connectAddr || preferIncomingHost) {
          existing.connectAddr = entry.addr;
          existing.transport = "tls";
          existing.instanceName = entry.instanceName;
        }
      } else if (entry.kind === "tcp") {
        if (!existing.connectAddr || preferIncomingHost) {
          existing.connectAddr = entry.addr;
          existing.transport = "tcp";
          existing.instanceName = entry.instanceName;
        }
      } else if (entry.kind === "tls-pairing") {
        if (!existing.pairAddr || preferIncomingHost) {
          existing.pairAddr = entry.addr;
        }
      }
      existing.hostname ??= entry.hostname;
      existing.displayName ??= entry.displayName;
      if (!existing.serial && entry.serial) {
        existing.serial = entry.serial;
        byTransportSerial.set(serialBucketKey(existing.transport, entry.serial), existing);
      }
      existing.txt = { ...existing.txt, ...entry.txt };
      continue;
    }

    const created: AndroidMdnsDevice = {
      connectAddr: entry.kind === "tls-pairing" ? undefined : entry.addr,
      pairAddr: entry.kind === "tls-pairing" ? entry.addr : undefined,
      transport: entry.kind === "tcp" ? "tcp" : "tls",
      host: entry.host,
      hostname: entry.hostname,
      instanceName: entry.instanceName,
      serial: entry.serial,
      displayName: entry.displayName,
      txt: { ...entry.txt },
    };
    devices.push(created);
    if (created.serial) {
      byTransportSerial.set(serialBucketKey(created.transport, created.serial), created);
    }
    const hostKey = created.host.toLowerCase();
    const list = byHost.get(hostKey) ?? [];
    list.push(created);
    byHost.set(hostKey, list);
  }

  return devices.sort((a, b) => {
    const aKey = a.connectAddr ?? a.pairAddr ?? a.instanceName;
    const bKey = b.connectAddr ?? b.pairAddr ?? b.instanceName;
    return aKey.localeCompare(bKey);
  });
}

/**
 * 通过纯 UDP 组播（`224.0.0.251:5353`）发现局域网内已开启无线调试的 Android 设备
 * （`_adb-tls-connect._tcp.local`、`_adb-tls-pairing._tcp.local`、`_adb._tcp.local`），
 * 不依赖容器内 `adb mdns` 或 `avahi-daemon`。
 */
export async function browseAndroidMdns(
  options: AndroidMdnsBrowseOptions = {},
): Promise<AndroidMdnsDevice[]> {
  const records = await queryMdnsRecords({
    serviceTypes: options.serviceTypes ?? ANDROID_MDNS_SERVICES,
    timeoutMs: options.timeoutMs ?? DEFAULT_ANDROID_MDNS_TIMEOUT_MS,
    signal: options.signal,
  });
  return collectAndroidMdnsDevices(records);
}
