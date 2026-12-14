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

type SharpFactory = (input: Uint8Array | Buffer) => SharpResizePipeline;

const SHARP_MODULE = "sharp";
const MAX_RAW_CACHE_ENTRIES = 64;
const MAX_THUMB_CACHE_ENTRIES = 128;

let sharpPromise: Promise<SharpFactory | null> | undefined;

async function tryLoadSharp(): Promise<SharpFactory | null> {
  if (!sharpPromise) {
    sharpPromise = import(SHARP_MODULE)
      .then((mod: Record<string, unknown>) => (mod.default ?? mod) as SharpFactory)
      .catch(() => null);
  }
  return sharpPromise;
}

const rawCache = new Map<string, RawScreenshotEntry>();
const inflightRaw = new Map<string, Promise<RawScreenshotEntry>>();
const thumbCache = new Map<string, ThumbnailResult>();

export function detectRawMime(bytes: Uint8Array): "image/jpeg" | "image/png" {
  return bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
}

export function computeRawEtag(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex").slice(0, 16);
}

function pruneMap<K, V>(map: Map<K, V>, maxEntries: number): void {
  if (map.size <= maxEntries) return;
  const excess = map.size - maxEntries;
  let removed = 0;
  for (const key of map.keys()) {
    map.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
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
  if (cached && now - cached.capturedAt <= ttlMs) {
    return cached;
  }

  const inflight = inflightRaw.get(deviceId);
  if (inflight) {
    return inflight;
  }

  const task = (async (): Promise<RawScreenshotEntry> => {
    const bytes = await fetcher();
    const entry: RawScreenshotEntry = {
      bytes,
      rawEtag: computeRawEtag(bytes),
      capturedAt: Date.now(),
    };
    rawCache.set(deviceId, entry);
    pruneMap(rawCache, MAX_RAW_CACHE_ENTRIES);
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
  const cached = thumbCache.get(cacheKey);
  if (cached) {
    return cached;
  }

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
      bytes: new Uint8Array(outBuf),
      mime: opts.format === "webp" ? "image/webp" : "image/jpeg",
      etag: `W/"${raw.rawEtag}-${opts.maxWidth}-${opts.quality}-${opts.format}"`,
    };
    thumbCache.set(cacheKey, result);
    pruneMap(thumbCache, MAX_THUMB_CACHE_ENTRIES);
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
  rawCache.clear();
  inflightRaw.clear();
  thumbCache.clear();
}
