import { createHash } from "node:crypto";

export interface RawScreenshotEntry {
  bytes: Uint8Array;
  rawEtag: string;
  capturedAt: number;
}

export interface ThumbnailResult {
  bytes: Uint8Array;
  mime: "image/webp" | "image/jpeg" | "image/png";
  etag: string;
}

interface SharpResizePipeline {
  resize(options: { width: number; withoutEnlargement: boolean }): SharpResizePipeline;
  webp(options: { quality: number; effort: number }): SharpResizePipeline;
  jpeg(options: { quality: number; mozjpeg?: boolean }): SharpResizePipeline;
  toBuffer(): Promise<Buffer>;
}

type SharpFactory = ((input: Uint8Array | Buffer) => SharpResizePipeline) & {
  cache?: (options?: boolean) => unknown;
};

interface RawCacheRecord {
  entry: RawScreenshotEntry;
  expireAt: number;
  byteLength: number;
}

interface ThumbCacheRecord {
  result: ThumbnailResult;
  cachedAt: number;
  byteLength: number;
}

const SHARP_MODULE = "sharp";
const MAX_RAW_CACHE_ENTRIES = 16;
const MAX_RAW_CACHE_BYTES = 16 * 1024 * 1024;
const RAW_IDLE_EXPIRE_MIN_MS = 5_000;

const MAX_THUMB_CACHE_ENTRIES = 48;
const MAX_THUMB_CACHE_BYTES = 8 * 1024 * 1024;
const THUMB_TTL_MS = 60_000;

const CACHE_SWEEP_INTERVAL_MS = 15_000;

let sharpPromise: Promise<SharpFactory | null> | undefined;

async function tryLoadSharp(): Promise<SharpFactory | null> {
  if (!sharpPromise) {
    sharpPromise = import(SHARP_MODULE)
      .then((mod: Record<string, unknown>) => {
        const sharp = (mod.default ?? mod) as SharpFactory;
        // 监控墙截图每帧内容不同，关闭 libvips 默认 50 MiB 操作缓存避免无意义内存驻留；
        // 并发线程数保持 sharp 自身的平台自适应策略。
        sharp.cache?.(false);
        return sharp;
      })
      .catch(() => null);
  }
  return sharpPromise;
}

const rawCache = new Map<string, RawCacheRecord>();
const inflightRaw = new Map<string, Promise<RawScreenshotEntry>>();
const thumbCache = new Map<string, ThumbCacheRecord>();
let rawCacheBytes = 0;
let thumbCacheBytes = 0;
let cacheEpoch = 0;
let sweepTimer: NodeJS.Timeout | undefined;

export function detectRawMime(bytes: Uint8Array): "image/jpeg" | "image/png" {
  return bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
}

export function computeRawEtag(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex").slice(0, 16);
}

function stopSweepTimerIfEmpty(): void {
  if (rawCache.size === 0 && thumbCache.size === 0 && sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
}

function ensureSweepTimer(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    sweepExpiredScreenshotCache();
  }, CACHE_SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

function deleteRawEntry(deviceId: string): void {
  const existing = rawCache.get(deviceId);
  if (!existing) return;
  rawCache.delete(deviceId);
  rawCacheBytes = Math.max(0, rawCacheBytes - existing.byteLength);
}

function setRawEntry(deviceId: string, entry: RawScreenshotEntry, ttlMs: number): void {
  deleteRawEntry(deviceId);
  const byteLength = entry.bytes.byteLength;
  if (byteLength > MAX_RAW_CACHE_BYTES) {
    stopSweepTimerIfEmpty();
    return;
  }
  const expireAt = entry.capturedAt + Math.max(ttlMs * 2, RAW_IDLE_EXPIRE_MIN_MS);
  rawCache.set(deviceId, { entry, expireAt, byteLength });
  rawCacheBytes += byteLength;

  for (const key of rawCache.keys()) {
    if (rawCache.size <= MAX_RAW_CACHE_ENTRIES && rawCacheBytes <= MAX_RAW_CACHE_BYTES) {
      break;
    }
    deleteRawEntry(key);
  }
  ensureSweepTimer();
}

function deleteThumbEntry(cacheKey: string): void {
  const existing = thumbCache.get(cacheKey);
  if (!existing) return;
  thumbCache.delete(cacheKey);
  thumbCacheBytes = Math.max(0, thumbCacheBytes - existing.byteLength);
}

function setThumbEntry(cacheKey: string, result: ThumbnailResult, now: number): void {
  deleteThumbEntry(cacheKey);
  const byteLength = result.bytes.byteLength;
  if (byteLength > MAX_THUMB_CACHE_BYTES) {
    stopSweepTimerIfEmpty();
    return;
  }
  thumbCache.set(cacheKey, { result, cachedAt: now, byteLength });
  thumbCacheBytes += byteLength;

  for (const key of thumbCache.keys()) {
    if (thumbCache.size <= MAX_THUMB_CACHE_ENTRIES && thumbCacheBytes <= MAX_THUMB_CACHE_BYTES) {
      break;
    }
    deleteThumbEntry(key);
  }
  ensureSweepTimer();
}

/**
 * 主动淘汰已过期的原图与缩略图缓存；两张表均为空时自动停表，确保闲置期零唤醒。
 */
export function sweepExpiredScreenshotCache(now = Date.now()): void {
  for (const [key, rec] of rawCache) {
    if (now >= rec.expireAt) {
      deleteRawEntry(key);
    }
  }
  for (const [key, rec] of thumbCache) {
    if (now - rec.cachedAt > THUMB_TTL_MS) {
      deleteThumbEntry(key);
    }
  }
  stopSweepTimerIfEmpty();
}

export function getScreenshotCacheStats(): {
  rawEntries: number;
  rawBytes: number;
  thumbEntries: number;
  thumbBytes: number;
} {
  return {
    rawEntries: rawCache.size,
    rawBytes: rawCacheBytes,
    thumbEntries: thumbCache.size,
    thumbBytes: thumbCacheBytes,
  };
}

/**
 * Fetch a device screenshot with short-lived caching and single-flight coalescing.
 * Used for monitor-wall thumbnail previews so concurrent tabs do not hammer the device.
 */
export async function captureScreenshotCached(
  deviceId: string,
  fetcher: () => Promise<Uint8Array>,
  ttlMs = 300,
): Promise<RawScreenshotEntry> {
  const now = Date.now();
  const cached = rawCache.get(deviceId);
  if (cached) {
    if (now - cached.entry.capturedAt <= ttlMs) {
      return cached.entry;
    }
    if (now >= cached.expireAt) {
      deleteRawEntry(deviceId);
      stopSweepTimerIfEmpty();
    }
  }

  const inflight = inflightRaw.get(deviceId);
  if (inflight) {
    return inflight;
  }

  const epoch = cacheEpoch;
  const task = (async (): Promise<RawScreenshotEntry> => {
    const bytes = await fetcher();
    const entry: RawScreenshotEntry = {
      bytes,
      rawEtag: computeRawEtag(bytes),
      capturedAt: Date.now(),
    };
    if (epoch === cacheEpoch) {
      setRawEntry(deviceId, entry, ttlMs);
    }
    return entry;
  })();

  inflightRaw.set(deviceId, task);
  try {
    return await task;
  } finally {
    if (inflightRaw.get(deviceId) === task) {
      inflightRaw.delete(deviceId);
    }
  }
}

/**
 * Resize & compress a raw screenshot into a lightweight WebP/JPEG thumbnail.
 * Gracefully falls back to raw bytes when `sharp` is unavailable (e.g. headless image).
 */
export async function buildScreenshotThumbnail(
  raw: RawScreenshotEntry,
  opts: {
    maxWidth: number;
    quality: number;
    format: "webp" | "jpeg";
  },
): Promise<ThumbnailResult> {
  const cacheKey = `${raw.rawEtag}:${opts.maxWidth}:${opts.quality}:${opts.format}`;
  const now = Date.now();
  const cached = thumbCache.get(cacheKey);
  if (cached) {
    if (now - cached.cachedAt <= THUMB_TTL_MS) {
      thumbCache.delete(cacheKey);
      cached.cachedAt = now;
      thumbCache.set(cacheKey, cached);
      return cached.result;
    }
    deleteThumbEntry(cacheKey);
    stopSweepTimerIfEmpty();
  }

  const epoch = cacheEpoch;
  const sharp = await tryLoadSharp();
  if (!sharp) {
    return {
      bytes: raw.bytes,
      mime: detectRawMime(raw.bytes),
      etag: `W/"${raw.rawEtag}"`,
    };
  }

  try {
    const pipeline = sharp(raw.bytes).resize({
      width: opts.maxWidth,
      withoutEnlargement: true,
    });
    const outBuf =
      opts.format === "webp"
        ? await pipeline.webp({ quality: opts.quality, effort: 2 }).toBuffer()
        : await pipeline.jpeg({ quality: opts.quality }).toBuffer();

    const result: ThumbnailResult = {
      bytes: outBuf,
      mime: opts.format === "webp" ? "image/webp" : "image/jpeg",
      etag: `W/"${raw.rawEtag}-${opts.maxWidth}-${opts.quality}-${opts.format}"`,
    };
    if (epoch === cacheEpoch) {
      setThumbEntry(cacheKey, result, Date.now());
    }
    return result;
  } catch {
    return {
      bytes: raw.bytes,
      mime: detectRawMime(raw.bytes),
      etag: `W/"${raw.rawEtag}"`,
    };
  }
}

export function clearScreenshotCache(): void {
  cacheEpoch += 1;
  rawCache.clear();
  rawCacheBytes = 0;
  inflightRaw.clear();
  thumbCache.clear();
  thumbCacheBytes = 0;
  stopSweepTimerIfEmpty();
}
