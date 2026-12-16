import fs from "node:fs";
import path from "node:path";
import { compareSemver } from "@pilot/contracts";
import {
  checkMinPilotVersion,
  performGuardedBinaryFetch,
  type ScriptInstaller,
} from "@pilot/script-runner";
import type { ScriptPermission } from "@pilot/script-sdk";
import type {
  MarketIndex,
  MarketInstallResult,
  MarketPackageEntry,
  MarketSearchHit,
  MarketSource,
  PermissionRiskLevel,
} from "./types.js";
import {
  applyMarketReleaseToEntry,
  auditPermissions,
  MarketVerificationError,
  resolveCompatibleMarketRelease,
  verifyPackageBeforeInstall,
} from "./verify.js";

export interface MarketSearchQuery {
  text?: string;
  permission?: ScriptPermission;
  sourceId?: string;
  maxRisk?: PermissionRiskLevel;
  forceRefresh?: boolean;
}

export interface MarketInstallOptions {
  installer: ScriptInstaller;
  version?: string;
  sourceId?: string;
  confirmUnsafe?: boolean;
  /** 可选覆盖本次安装的宿主版本（默认使用 MarketClientOptions.currentPilotVersion）。 */
  currentPilotVersion?: string;
}

export interface MarketClientOptions {
  sources?: MarketSource[];
  fetchImpl?: typeof fetch;
  /** 单个安装包/索引的最大字节数（默认 16 MiB），防止异常源把控制面内存打满。 */
  maxPackageBytes?: number;
  /** 是否允许远程市场源访问回环/私网地址（默认 false，防止恶意 index.json 探测内网）。 */
  allowPrivateNetworks?: boolean;
  /** 是否放行公网域名解析到代理 TUN Fake-IP（198.18.0.0/15，默认 false；支持传入 getter 以便运行时即时生效）。 */
  allowProxyFakeIp?: boolean | (() => boolean);
  /** 远程 HTTP 索引的内存缓存 TTL（毫秒，默认 5 分钟；传 0 禁用缓存）。 */
  indexCacheTtlMs?: number;
  /** 当前运行的 Pilotlight 主程序版本（SemVer 或 getter），用于市场索引兼容性判定与自动回退兼容版本。 */
  currentPilotVersion?: string | (() => string);
}

const DEFAULT_MAX_PACKAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_INDEX_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * 带上限地读取响应体。
 *
 * 之前直接 `await res.arrayBuffer()` / `res.json()`，大小完全由对端决定；
 * 一个被投毒或配置错误的市场源可以让控制面在读入 300MB 响应时 OOM，
 * 而校验（SHA-256）是在全量读入之后才做的。
 */
async function readBodyWithCap(
  res: Response,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label} exceeds max size ${maxBytes} bytes (content-length=${declared})`);
  }
  if (!res.body) {
    return new Uint8Array(await res.arrayBuffer());
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`${label} exceeds max size ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const RISK_ORDER: Record<PermissionRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

interface CachedIndexEntry {
  index: MarketIndex;
  expiresAt: number;
}

export class MarketClient {
  private readonly sources = new Map<string, MarketSource>();
  private readonly customFetchImpl?: typeof fetch;
  private readonly maxPackageBytes: number;
  private readonly allowPrivateNetworks: boolean;
  private readonly allowProxyFakeIp: boolean | (() => boolean);
  private readonly indexCacheTtlMs: number;
  private readonly currentPilotVersion?: string | (() => string);
  private readonly indexCache = new Map<string, CachedIndexEntry>();
  private readonly inflightIndexes = new Map<string, Promise<MarketIndex>>();

  constructor(options: MarketClientOptions = {}) {
    this.customFetchImpl = options.fetchImpl;
    this.allowPrivateNetworks = options.allowPrivateNetworks === true;
    this.allowProxyFakeIp = options.allowProxyFakeIp ?? false;
    this.currentPilotVersion = options.currentPilotVersion;
    this.maxPackageBytes = Math.max(
      1024,
      Math.floor(options.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES),
    );
    this.indexCacheTtlMs = Math.max(
      0,
      Math.floor(options.indexCacheTtlMs ?? DEFAULT_INDEX_CACHE_TTL_MS),
    );
    for (const source of options.sources ?? []) {
      this.addSource(source);
    }
  }

  private resolveCurrentPilotVersion(override?: string): string | undefined {
    if (typeof override === "string" && override.trim()) {
      return override.trim();
    }
    if (typeof this.currentPilotVersion === "function") {
      const val = this.currentPilotVersion();
      return typeof val === "string" && val.trim() ? val.trim() : undefined;
    }
    return typeof this.currentPilotVersion === "string" && this.currentPilotVersion.trim()
      ? this.currentPilotVersion.trim()
      : undefined;
  }

  addSource(source: MarketSource): void {
    const prev = this.sources.get(source.id);
    if (prev && this.sourceCacheKey(prev) !== this.sourceCacheKey(source)) {
      const oldKey = this.sourceCacheKey(prev);
      if (oldKey) this.indexCache.delete(oldKey);
    }
    this.sources.set(source.id, { ...source });
  }

  removeSource(sourceId: string): boolean {
    const prev = this.sources.get(sourceId);
    if (prev) {
      const key = this.sourceCacheKey(prev);
      if (key) this.indexCache.delete(key);
    }
    return this.sources.delete(sourceId);
  }

  invalidateCache(sourceId?: string): void {
    if (!sourceId) {
      this.indexCache.clear();
      return;
    }
    const source = this.sources.get(sourceId);
    if (source) {
      const key = this.sourceCacheKey(source);
      if (key) this.indexCache.delete(key);
    }
  }

  getSource(sourceId: string): MarketSource | undefined {
    return this.sources.get(sourceId);
  }

  listSources(): MarketSource[] {
    return [...this.sources.values()];
  }

  async inspectSource(
    sourceId: string,
    opts?: { forceRefresh?: boolean },
  ): Promise<{ ok: true; packageCount: number } | { ok: false; error: string }> {
    const source = this.requireSource(sourceId);
    try {
      const index = await this.loadSourceIndex(source, opts);
      if (!index || typeof index !== "object" || !Array.isArray(index.packages)) {
        return { ok: false, error: "Index JSON is missing a valid packages array" };
      }
      return { ok: true, packageCount: index.packages.length };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchIndex(
    sourceId?: string,
    opts?: { forceRefresh?: boolean },
  ): Promise<MarketSearchHit[]> {
    const targets = sourceId
      ? [this.requireSource(sourceId)]
      : [...this.sources.values()].filter((s) => s.enabled !== false);

    if (targets.length === 0) {
      return [];
    }

    const currentPilotVersion = this.resolveCurrentPilotVersion();
    const results = await Promise.allSettled(
      targets.map(async (source) => {
        const index = await this.loadSourceIndex(source, opts);
        return index.packages.map((entry) => ({
          sourceId: source.id,
          sourceName: source.name,
          sourceKind: source.kind,
          entry,
          audit: auditPermissions(entry.permissions),
          ...(currentPilotVersion
            ? { compatibility: resolveCompatibleMarketRelease(entry, currentPilotVersion) }
            : {}),
        }));
      }),
    );

    const hits: MarketSearchHit[] = [];
    let firstError: unknown;
    let successCount = 0;
    for (const res of results) {
      if (res.status === "fulfilled") {
        successCount += 1;
        hits.push(...res.value);
      } else if (firstError === undefined) {
        firstError = res.reason;
      }
    }

    if (successCount === 0 && firstError !== undefined) {
      throw firstError;
    }
    return hits;
  }

  async search(query: MarketSearchQuery = {}): Promise<MarketSearchHit[]> {
    const all = await this.fetchIndex(query.sourceId, { forceRefresh: query.forceRefresh });
    const needle = query.text?.trim().toLowerCase();

    return all.filter((hit) => {
      if (needle) {
        const hay =
          `${hit.entry.id} ${hit.entry.name} ${hit.entry.description} ${hit.entry.author} ${(hit.entry.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(needle)) {
          return false;
        }
      }
      const fallbackPerms =
        hit.compatibility?.compatible === false
          ? hit.compatibility.fallbackRelease?.permissions
          : undefined;
      const effectivePermissions = fallbackPerms ?? hit.entry.permissions;
      const effectiveAudit = fallbackPerms ? auditPermissions(fallbackPerms) : hit.audit;
      if (query.permission && !effectivePermissions.includes(query.permission)) {
        return false;
      }
      if (query.maxRisk && RISK_ORDER[effectiveAudit.riskLevel] > RISK_ORDER[query.maxRisk]) {
        return false;
      }
      return true;
    });
  }

  async install(packageId: string, options: MarketInstallOptions): Promise<MarketInstallResult> {
    const hits = await this.fetchIndex(options.sourceId);
    const currentPilotVersion = this.resolveCurrentPilotVersion(options.currentPilotVersion);
    const byId = hits.filter((h) => h.entry.id === packageId);

    let targetSourceId: string | undefined;
    let targetEntry: MarketPackageEntry | undefined;

    if (options.version !== undefined) {
      const explicitCandidates: Array<{ sourceId: string; entry: MarketPackageEntry }> = [];
      for (const hit of byId) {
        if (hit.entry.version === options.version) {
          explicitCandidates.push({ sourceId: hit.sourceId, entry: hit.entry });
        } else {
          const rel = hit.entry.compatReleases?.find((r) => r.version === options.version);
          if (rel) {
            explicitCandidates.push({
              sourceId: hit.sourceId,
              entry: applyMarketReleaseToEntry(hit.entry, rel),
            });
          }
        }
      }
      const compatiblePicked = explicitCandidates.find(
        (candidate) =>
          checkMinPilotVersion(candidate.entry.minPilotVersion, currentPilotVersion).compatible,
      );
      const picked = compatiblePicked ?? explicitCandidates[0];
      if (!picked) {
        throw new Error(`Package '${packageId}@${options.version}' not found in market sources`);
      }
      if (!compatiblePicked) {
        const compat = checkMinPilotVersion(picked.entry.minPilotVersion, currentPilotVersion);
        throw new MarketVerificationError(
          "INCOMPATIBLE_PILOT_VERSION",
          `Package '${picked.entry.id}@${picked.entry.version}' requires Pilotlight >= ${compat.requiredPilotVersion ?? "newer"}, but current version is ${compat.currentPilotVersion ?? "unknown"}. Please upgrade Pilotlight first.`,
          undefined,
          {
            requiredPilotVersion: compat.requiredPilotVersion,
            currentPilotVersion: compat.currentPilotVersion,
          },
        );
      }
      targetSourceId = picked.sourceId;
      targetEntry = picked.entry;
    } else {
      if (byId.length === 0) {
        throw new Error(`Package '${packageId}' not found in market sources`);
      }
      byId.sort((a, b) => compareSemver(b.entry.version, a.entry.version));
      const compatibleCandidates: Array<{ sourceId: string; entry: MarketPackageEntry }> = [];
      for (const hit of byId) {
        const compat = resolveCompatibleMarketRelease(hit.entry, currentPilotVersion);
        if (compat.compatible) {
          compatibleCandidates.push({ sourceId: hit.sourceId, entry: hit.entry });
        } else if (compat.fallbackRelease) {
          compatibleCandidates.push({
            sourceId: hit.sourceId,
            entry: applyMarketReleaseToEntry(hit.entry, compat.fallbackRelease),
          });
        }
      }
      compatibleCandidates.sort((a, b) => compareSemver(b.entry.version, a.entry.version));
      const best = compatibleCandidates[0];
      if (!best) {
        const newest = byId[0];
        if (!newest) {
          throw new Error(`Package '${packageId}' not found in market sources`);
        }
        const compat = resolveCompatibleMarketRelease(newest.entry, currentPilotVersion);
        throw new MarketVerificationError(
          "INCOMPATIBLE_PILOT_VERSION",
          `Package '${newest.entry.id}@${newest.entry.version}' requires Pilotlight >= ${compat.requiredPilotVersion ?? "newer"}, but current version is ${compat.currentPilotVersion ?? "unknown"}. Please upgrade Pilotlight first.`,
          undefined,
          {
            requiredPilotVersion: compat.requiredPilotVersion,
            currentPilotVersion: compat.currentPilotVersion,
          },
        );
      }
      targetSourceId = best.sourceId;
      targetEntry = best.entry;
    }

    const source = this.requireSource(targetSourceId);
    const zipBytes = await this.downloadPackage(source, targetEntry);

    const verified = verifyPackageBeforeInstall(targetEntry, zipBytes, {
      confirmUnsafe: options.confirmUnsafe,
    });

    const installed = await options.installer.installZip(zipBytes, {
      expectedSha256: verified.sha256,
      expectedPermissions: targetEntry.permissions,
      ...(currentPilotVersion ? { currentPilotVersion } : {}),
    });

    return {
      sourceId: source.id,
      entry: targetEntry,
      installed,
      audit: verified.audit,
    };
  }

  private requireSource(sourceId: string): MarketSource {
    const source = this.sources.get(sourceId);
    if (!source) {
      throw new Error(`Market source not found: ${sourceId}`);
    }
    return source;
  }

  private async fetchRemoteBytes(
    url: string,
    headers: Record<string, string> | undefined,
    timeoutMs: number,
    label: string,
  ): Promise<Uint8Array> {
    if (this.customFetchImpl) {
      const res = await this.customFetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`${label} failed (${res.status}) for ${url}`);
      }
      return await readBodyWithCap(res, this.maxPackageBytes, `${label} ${url}`);
    }
    const allowProxyFakeIp =
      typeof this.allowProxyFakeIp === "function"
        ? this.allowProxyFakeIp() === true
        : this.allowProxyFakeIp === true;
    const res = await performGuardedBinaryFetch(
      url,
      { method: "GET", headers, timeoutMs },
      {
        allowPrivateNetworks: this.allowPrivateNetworks,
        allowProxyFakeIp,
        maxResponseBytes: this.maxPackageBytes,
        maxRedirects: 5,
      },
    );
    if (!res.ok) {
      throw new Error(`${label} failed (${res.status}) for ${url}`);
    }
    return res.body;
  }

  private sourceCacheKey(source: MarketSource): string | null {
    return source.kind === "http" ? `http:${source.indexUrl}` : null;
  }

  private async loadSourceIndex(
    source: MarketSource,
    opts?: { forceRefresh?: boolean },
  ): Promise<MarketIndex> {
    if (source.kind === "local") {
      const indexPath = path.resolve(source.dirPath, "index.json");
      const raw = fs.readFileSync(indexPath, "utf8");
      return JSON.parse(raw) as MarketIndex;
    }

    const cacheKey = this.sourceCacheKey(source);
    const now = Date.now();
    if (!opts?.forceRefresh && cacheKey && this.indexCacheTtlMs > 0) {
      const cached = this.indexCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.index;
      }
    }

    if (!opts?.forceRefresh && cacheKey) {
      const inflight = this.inflightIndexes.get(cacheKey);
      if (inflight) {
        return await inflight;
      }
    }

    const task = (async () => {
      const bytes = await this.fetchRemoteBytes(
        source.indexUrl,
        source.headers,
        15_000,
        "HTTP market index",
      );
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as MarketIndex;
      if (cacheKey && this.indexCacheTtlMs > 0) {
        this.indexCache.set(cacheKey, {
          index: parsed,
          expiresAt: Date.now() + this.indexCacheTtlMs,
        });
      }
      return parsed;
    })();

    if (cacheKey) {
      this.inflightIndexes.set(cacheKey, task);
    }
    try {
      return await task;
    } finally {
      if (cacheKey && this.inflightIndexes.get(cacheKey) === task) {
        this.inflightIndexes.delete(cacheKey);
      }
    }
  }

  private async downloadPackage(
    source: MarketSource,
    entry: MarketPackageEntry,
  ): Promise<Uint8Array> {
    if (source.kind === "local") {
      const rootReal = fs.realpathSync(source.dirPath);
      const resolved = path.resolve(rootReal, entry.downloadUrl);
      if (!resolved.startsWith(rootReal + path.sep)) {
        throw new Error(`Local package path escapes source dir: ${entry.downloadUrl}`);
      }
      if (!fs.existsSync(resolved)) {
        throw new Error(`Local package not found: ${entry.downloadUrl}`);
      }
      const targetReal = fs.realpathSync(resolved);
      if (!targetReal.startsWith(rootReal + path.sep)) {
        throw new Error(`Local package symlink escapes source dir: ${entry.downloadUrl}`);
      }
      const size = fs.statSync(targetReal).size;
      if (size > this.maxPackageBytes) {
        throw new Error(
          `Local package ${entry.downloadUrl} exceeds max size ${this.maxPackageBytes} bytes (${size})`,
        );
      }
      return fs.readFileSync(targetReal);
    }

    const url = new URL(entry.downloadUrl, source.indexUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`Unsupported download protocol: ${url.protocol}`);
    }
    return await this.fetchRemoteBytes(url.toString(), source.headers, 30_000, "Package download");
  }
}
