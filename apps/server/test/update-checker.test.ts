import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkForUpdates,
  PROJECT_RELEASES_URL,
  resetUpdateCheckCache,
} from "../src/update-checker.js";

describe("update-checker rate-limit resilience", () => {
  beforeEach(() => {
    resetUpdateCheckCache();
  });

  it("sends If-None-Match ETag and renews cached payload on 304 Not Modified", async () => {
    let clock = 1_700_000_000_000;
    const seenHeaders: Array<Record<string, string>> = [];
    const tagUrl = `${PROJECT_RELEASES_URL}/tag/v9.9.9`;

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push((init?.headers as Record<string, string>) ?? {});
      if (seenHeaders.length === 1) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v9.9.9",
              name: "Release v9.9.9",
              body: "Changelog entry",
              html_url: tagUrl,
              published_at: "2026-12-01T00:00:00Z",
              draft: false,
              prerelease: false,
            },
          ]),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              etag: 'W/"abc-123"',
            },
          },
        );
      }
      return new Response(null, {
        status: 304,
        headers: { etag: 'W/"abc-123"' },
      });
    }) as unknown as typeof fetch;

    const first = await checkForUpdates({ fetchImpl: fetchMock, now: () => clock });
    expect(first.status).toBe("update_available");
    expect(first.latestVersion).toBe("9.9.9");
    expect(first.releaseNotes).toBe("Changelog entry");
    expect(first.cached).toBe(false);
    expect(seenHeaders[0]?.["If-None-Match"]).toBeUndefined();

    // Advance past force cooldown and force revalidation
    clock += 120_000;
    const second = await checkForUpdates({
      force: true,
      fetchImpl: fetchMock,
      now: () => clock,
    });
    expect(seenHeaders[1]?.["If-None-Match"]).toBe('W/"abc-123"');
    expect(second.status).toBe("update_available");
    expect(second.latestVersion).toBe("9.9.9");
    expect(second.releaseNotes).toBe("Changelog entry");
    expect(second.checkedAt).toBe(clock);
    expect(second.cached).toBe(false);
  });

  it("falls back to releases/latest 302 Location when GitHub API returns 403 rate limit", async () => {
    const clock = 1_700_000_000_000;
    const urls: string[] = [];
    const fallbackUrl = `${PROJECT_RELEASES_URL}/tag/v8.2.0`;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("api.github.com")) {
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor((clock + 900_000) / 1000)),
          },
        });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: fallbackUrl,
        },
      });
    }) as unknown as typeof fetch;

    const res = await checkForUpdates({ fetchImpl: fetchMock, now: () => clock });
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("/releases/latest");
    expect(res.status).toBe("update_available");
    expect(res.latestVersion).toBe("8.2.0");
    expect(res.releaseName).toBe("v8.2.0");
    expect(res.releaseUrl).toBe(fallbackUrl);
    expect(res.releaseNotes).toBeNull();
    expect(res.cached).toBe(false);
  });

  it("respects x-ratelimit-reset backoff when both API and 302 fallback fail", async () => {
    let clock = 1_700_000_000_000;
    const resetEpochSec = Math.floor((clock + 15 * 60 * 1000) / 1000);
    let apiCalls = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.github.com")) {
        apiCalls += 1;
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetEpochSec),
          },
        });
      }
      return new Response("forbidden", { status: 403 });
    }) as unknown as typeof fetch;

    const first = await checkForUpdates({ fetchImpl: fetchMock, now: () => clock });
    expect(first.status).toBe("error");
    expect(first.error).toContain("rate limited");
    expect(first.rateLimitResetAt).toBe(resetEpochSec * 1000);
    expect(apiCalls).toBe(1);

    // Even after 10 minutes with force=true, backoff holds until reset time
    clock += 10 * 60 * 1000;
    const duringBackoff = await checkForUpdates({
      force: true,
      fetchImpl: fetchMock,
      now: () => clock,
    });
    expect(duringBackoff.cached).toBe(true);
    expect(apiCalls).toBe(1);

    // After reset window passes, a new API call is allowed
    clock = resetEpochSec * 1000 + 1000;
    await checkForUpdates({ fetchImpl: fetchMock, now: () => clock });
    expect(apiCalls).toBe(2);
  });

  it("preserves last successful cached result when a later refresh hits 403 rate limit", async () => {
    let clock = 1_700_000_000_000;
    const resetEpochSec = Math.floor((clock + 15 * 60 * 1000) / 1000);
    const tagUrl = `${PROJECT_RELEASES_URL}/tag/v9.1.0`;
    let apiCalls = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.github.com")) {
        apiCalls += 1;
        if (apiCalls === 1) {
          return new Response(
            JSON.stringify([
              {
                tag_name: "v9.1.0",
                name: "Release v9.1.0",
                body: "Notes",
                html_url: tagUrl,
                published_at: "2026-12-01T00:00:00Z",
                draft: false,
                prerelease: false,
              },
            ]),
            {
              status: 200,
              headers: { "content-type": "application/json", etag: 'W/"ok-1"' },
            },
          );
        }
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetEpochSec),
          },
        });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const first = await checkForUpdates({ fetchImpl: fetchMock, now: () => clock });
    expect(first.status).toBe("update_available");
    expect(first.latestVersion).toBe("9.1.0");
    expect(apiCalls).toBe(1);

    clock += 120_000;
    const limited = await checkForUpdates({
      force: true,
      fetchImpl: fetchMock,
      now: () => clock,
    });
    expect(apiCalls).toBe(2);
    expect(limited.status).toBe("update_available");
    expect(limited.latestVersion).toBe("9.1.0");
    expect(limited.hasUpdate).toBe(true);
    expect(limited.cached).toBe(true);
    expect(limited.rateLimitResetAt).toBe(resetEpochSec * 1000);
    expect(limited.error).toContain("rate limited");

    // Subsequent force refresh before reset still honors rate-limit backoff
    clock += 120_000;
    const backoff = await checkForUpdates({
      force: true,
      fetchImpl: fetchMock,
      now: () => clock,
    });
    expect(apiCalls).toBe(2);
    expect(backoff.cached).toBe(true);
    expect(backoff.latestVersion).toBe("9.1.0");
  });
});
