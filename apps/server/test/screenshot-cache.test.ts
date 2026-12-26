import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildScreenshotThumbnail,
  captureScreenshotCached,
  clearScreenshotCache,
  computeRawEtag,
  detectRawMime,
  getScreenshotCacheStats,
  sweepExpiredScreenshotCache,
} from "../src/routes/devices/screenshot-cache.js";

describe("screenshot-cache", () => {
  afterEach(() => {
    clearScreenshotCache();
  });

  it("coalesces concurrent captures (single-flight) and serves cached entry within TTL", async () => {
    const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    let resolveFetch!: (buf: Uint8Array) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Uint8Array>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = captureScreenshotCached("dev-1", fetcher, 500);
    const p2 = captureScreenshotCached("dev-1", fetcher, 500);
    const p3 = captureScreenshotCached("dev-1", fetcher, 500);
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFetch(sample);
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.rawEtag).toBe(computeRawEtag(sample));
    expect(r2).toBe(r1);
    expect(r3).toBe(r1);

    // Subsequent call within TTL hits raw cache without calling fetcher
    const r4 = await captureScreenshotCached("dev-1", fetcher, 500);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(r4).toBe(r1);
  });

  it("detects JPEG vs PNG mime and gracefully falls back on invalid image bytes", async () => {
    expect(detectRawMime(new Uint8Array([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
    expect(detectRawMime(new Uint8Array([0x89, 0x50, 0x4e]))).toBe("image/png");

    const invalid = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    const raw = { bytes: invalid, rawEtag: computeRawEtag(invalid), capturedAt: Date.now() };
    const thumb = await buildScreenshotThumbnail(raw, {
      maxWidth: 360,
      quality: 70,
      format: "webp",
    });
    expect(thumb.bytes).toBe(invalid);
    expect(thumb.mime).toBe("image/png");
    expect(thumb.etag).toBe(`W/"${raw.rawEtag}"`);
  });

  it("enforces raw cache byte limit and evicts expired entries on sweep", async () => {
    const chunk = new Uint8Array(5 * 1024 * 1024);
    for (let i = 0; i < 4; i += 1) {
      chunk[0] = i;
      const copy = new Uint8Array(chunk);
      await captureScreenshotCached(`dev-${i}`, async () => copy, 300);
    }

    // 4 x 5 MiB exceeds 16 MiB cap, so oldest entry must have been evicted
    const beforeSweep = getScreenshotCacheStats();
    expect(beforeSweep.rawEntries).toBe(3);
    expect(beforeSweep.rawBytes).toBe(15 * 1024 * 1024);

    // Sweeping far enough into the future clears idle raw entries completely
    sweepExpiredScreenshotCache(Date.now() + 60_000);
    const afterSweep = getScreenshotCacheStats();
    expect(afterSweep.rawEntries).toBe(0);
    expect(afterSweep.rawBytes).toBe(0);
  });

  it("does not repopulate cache when clearScreenshotCache runs while a capture is in flight", async () => {
    let resolveFetch!: (buf: Uint8Array) => void;
    const pending = captureScreenshotCached(
      "dev-race",
      () =>
        new Promise<Uint8Array>((resolve) => {
          resolveFetch = resolve;
        }),
      300,
    );

    clearScreenshotCache();
    resolveFetch(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]));
    const entry = await pending;
    expect(entry.bytes.byteLength).toBe(7);

    const stats = getScreenshotCacheStats();
    expect(stats.rawEntries).toBe(0);
    expect(stats.rawBytes).toBe(0);
  });
});
