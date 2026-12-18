import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_REPO = "aidevjoe/pilotlight";
export const PROJECT_REPO_URL = `https://github.com/${PROJECT_REPO}`;
export const PROJECT_RELEASES_URL = `${PROJECT_REPO_URL}/releases`;
export const PROJECT_ISSUES_URL = `${PROJECT_REPO_URL}/issues`;
export const PROJECT_LICENSE = "Apache-2.0";

const GITHUB_RELEASES_API = `https://api.github.com/repos/${PROJECT_REPO}/releases?per_page=20`;
const GITHUB_LATEST_RELEASE_WEB = `${PROJECT_RELEASES_URL}/latest`;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FORCE_COOLDOWN_OK_MS = 60 * 1000; // 60 seconds after successful fetch
const FORCE_COOLDOWN_ERR_MS = 5 * 1000; // 5 seconds after failed fetch
const MAX_RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000; // cap rate-limit backoff at 1 hour
const FETCH_TIMEOUT_MS = 6000;
const MAX_RELEASE_NOTES_CHARS = 2400;

export type DeployMode = "docker" | "source";

export type UpdateCheckStatus =
  "up_to_date" | "update_available" | "no_release" | "offline" | "error";

export interface UpdateCheckPayload {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  status: UpdateCheckStatus;
  releaseUrl: string;
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  checkedAt: number;
  cached: boolean;
  deployMode: DeployMode;
  upgradeCommand: string;
  repoUrl: string;
  releasesUrl: string;
  issuesUrl: string;
  license: string;
  rateLimitResetAt?: number;
  error?: string;
}

let cachedAppVersion: string | null = null;

/** Read version from the monorepo root package.json (single source of truth). */
export function readCurrentAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (parsed.name === "pilotlight" && typeof parsed.version === "string" && parsed.version) {
          cachedAppVersion = parsed.version.trim();
          return cachedAppVersion;
        }
      } catch {
        // continue walking up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cachedAppVersion = "0.3.0";
  return cachedAppVersion;
}

export function detectDeployMode(): DeployMode {
  if (process.env.PILOT_DEPLOY_MODE?.trim().toLowerCase() === "docker") {
    return "docker";
  }
  if (existsSync("/.dockerenv")) {
    return "docker";
  }
  return "source";
}

export function getUpgradeCommand(mode: DeployMode): string {
  return mode === "docker"
    ? "docker compose pull && docker compose up -d"
    : "git pull && npm run setup";
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const clean = raw.trim().replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/**
 * Compare two SemVer strings (handles optional leading `v` and prerelease tags).
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return 0;
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1; // stable > prerelease
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const aNum = /^\d+$/.test(ai) ? Number(ai) : null;
    const bNum = /^\d+$/.test(bi) ? Number(bi) : null;
    if (aNum !== null && bNum !== null) {
      if (aNum !== bNum) return aNum - bNum;
    } else if (aNum !== null) {
      return -1;
    } else if (bNum !== null) {
      return 1;
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

interface GitHubReleaseItem {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
}

let cachedResult: UpdateCheckPayload | null = null;
let cachedOkResult: UpdateCheckPayload | null = null;
let cachedEtag: string | null = null;
let rateLimitUntilMs: number | null = null;
let inflightPromise: Promise<UpdateCheckPayload> | null = null;

/** Reset in-memory update-check cache (used by tests). */
export function resetUpdateCheckCache(): void {
  cachedResult = null;
  cachedOkResult = null;
  cachedEtag = null;
  rateLimitUntilMs = null;
  inflightPromise = null;
}

function buildBasePayload(
  checkedAt: number,
): Omit<
  UpdateCheckPayload,
  | "latestVersion"
  | "hasUpdate"
  | "status"
  | "releaseUrl"
  | "releaseName"
  | "releaseNotes"
  | "publishedAt"
  | "cached"
  | "rateLimitResetAt"
  | "error"
> {
  const currentVersion = readCurrentAppVersion();
  const deployMode = detectDeployMode();
  return {
    currentVersion,
    checkedAt,
    deployMode,
    upgradeCommand: getUpgradeCommand(deployMode),
    repoUrl: PROJECT_REPO_URL,
    releasesUrl: PROJECT_RELEASES_URL,
    issuesUrl: PROJECT_ISSUES_URL,
    license: PROJECT_LICENSE,
  };
}

const ERROR_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for transient offline/error states

function parseRateLimitResetMs(headers: Headers, nowMs: number): number | undefined {
  const raw = headers.get("x-ratelimit-reset")?.trim();
  if (!raw) return undefined;
  const epochSec = Number(raw);
  if (!Number.isFinite(epochSec) || epochSec <= 0) return undefined;
  const resetMs = Math.floor(epochSec * 1000);
  return resetMs > nowMs ? resetMs : undefined;
}

async function tryFallbackLatestReleaseTag(
  fetchImpl: typeof fetch,
  base: ReturnType<typeof buildBasePayload>,
): Promise<UpdateCheckPayload | null> {
  try {
    const res = await fetchImpl(GITHUB_LATEST_RELEASE_WEB, {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "text/html",
        "User-Agent": `Pilotlight/${base.currentVersion}`,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status < 300 || res.status >= 400) {
      return null;
    }
    const location = res.headers.get("location")?.trim();
    if (!location) {
      return null;
    }
    const resolvedUrl = new URL(location, GITHUB_LATEST_RELEASE_WEB).toString();
    const match = /\/releases\/tag\/([^/?#]+)/i.exec(resolvedUrl);
    if (!match?.[1]) {
      return null;
    }
    const rawTag = decodeURIComponent(match[1]).trim();
    if (!rawTag || parseSemver(rawTag) === null) {
      return null;
    }
    const latestVersion = rawTag.replace(/^v/i, "");
    const hasUpdate = compareSemver(latestVersion, base.currentVersion) > 0;
    return {
      ...base,
      latestVersion,
      hasUpdate,
      status: hasUpdate ? "update_available" : "up_to_date",
      releaseUrl: resolvedUrl,
      releaseName: rawTag,
      releaseNotes: null,
      publishedAt: null,
      cached: false,
    };
  } catch {
    return null;
  }
}

export async function checkForUpdates(opts?: {
  force?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<UpdateCheckPayload> {
  const force = opts?.force === true;
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const nowFn = opts?.now ?? Date.now;
  const now = nowFn();

  if (cachedResult) {
    const age = now - cachedResult.checkedAt;
    const isOkState =
      cachedResult.status === "up_to_date" ||
      cachedResult.status === "update_available" ||
      cachedResult.status === "no_release";

    if (rateLimitUntilMs !== null && now < rateLimitUntilMs) {
      return { ...cachedResult, cached: true };
    }
    const ttl = isOkState ? CACHE_TTL_MS : ERROR_CACHE_TTL_MS;
    if (!force && age < ttl) {
      return { ...cachedResult, cached: true };
    }
    const cooldown = isOkState ? FORCE_COOLDOWN_OK_MS : FORCE_COOLDOWN_ERR_MS;
    if (force && age < cooldown) {
      return { ...cachedResult, cached: true };
    }
  }

  if (inflightPromise) {
    return inflightPromise;
  }

  inflightPromise = (async () => {
    const checkedAt = nowFn();
    const base = buildBasePayload(checkedAt);
    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": `Pilotlight/${base.currentVersion}`,
      };
      if (cachedEtag && cachedOkResult) {
        headers["If-None-Match"] = cachedEtag;
      }

      const res = await fetchImpl(GITHUB_RELEASES_API, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.status === 304 && cachedOkResult) {
        const nextEtag = res.headers.get("etag")?.trim();
        if (nextEtag) {
          cachedEtag = nextEtag;
        }
        rateLimitUntilMs = null;
        const renewed: UpdateCheckPayload = {
          ...cachedOkResult,
          checkedAt,
          cached: false,
        };
        cachedResult = renewed;
        cachedOkResult = renewed;
        return renewed;
      }

      if (res.status === 404) {
        rateLimitUntilMs = null;
        const result: UpdateCheckPayload = {
          ...base,
          latestVersion: null,
          hasUpdate: false,
          status: "no_release",
          releaseUrl: PROJECT_RELEASES_URL,
          releaseName: null,
          releaseNotes: null,
          publishedAt: null,
          cached: false,
        };
        cachedResult = result;
        cachedOkResult = result;
        return result;
      }

      if (res.status === 403 || res.status === 429) {
        const isRateLimited =
          res.status === 429 || res.headers.get("x-ratelimit-remaining")?.trim() === "0";
        const resetAt = isRateLimited ? parseRateLimitResetMs(res.headers, checkedAt) : undefined;
        if (isRateLimited) {
          const fallbackUntil = checkedAt + ERROR_CACHE_TTL_MS;
          rateLimitUntilMs = resetAt
            ? Math.min(resetAt, checkedAt + MAX_RATE_LIMIT_BACKOFF_MS)
            : fallbackUntil;
        }

        if (!cachedOkResult) {
          const fallback = await tryFallbackLatestReleaseTag(fetchImpl, base);
          if (fallback) {
            cachedResult = fallback;
            cachedOkResult = fallback;
            return fallback;
          }
        }

        const errorMsg = isRateLimited
          ? `GitHub API HTTP ${res.status} (rate limited)`
          : `GitHub API HTTP ${res.status}`;

        if (cachedOkResult) {
          const preserved: UpdateCheckPayload = {
            ...cachedOkResult,
            checkedAt,
            cached: true,
            ...(resetAt ? { rateLimitResetAt: resetAt } : {}),
            error: errorMsg,
          };
          cachedResult = preserved;
          return preserved;
        }

        const result: UpdateCheckPayload = {
          ...base,
          latestVersion: null,
          hasUpdate: false,
          status: "error",
          releaseUrl: PROJECT_RELEASES_URL,
          releaseName: null,
          releaseNotes: null,
          publishedAt: null,
          cached: false,
          ...(resetAt ? { rateLimitResetAt: resetAt } : {}),
          error: errorMsg,
        };
        cachedResult = result;
        return result;
      }

      if (!res.ok) {
        const result: UpdateCheckPayload = {
          ...base,
          latestVersion: null,
          hasUpdate: false,
          status: "offline",
          releaseUrl: PROJECT_RELEASES_URL,
          releaseName: null,
          releaseNotes: null,
          publishedAt: null,
          cached: false,
          error: `GitHub API HTTP ${res.status}`,
        };
        cachedResult = result;
        return result;
      }

      const nextEtag = res.headers.get("etag")?.trim();
      if (nextEtag) {
        cachedEtag = nextEtag;
      }
      rateLimitUntilMs = null;

      const releases = (await res.json()) as GitHubReleaseItem[];
      // Only consider stable main-app SemVer tags (e.g. v0.2.1), ignoring tooling-v* / assets-v* tags
      const data = Array.isArray(releases)
        ? releases.find(
            (item) =>
              !item.draft &&
              !item.prerelease &&
              typeof item.tag_name === "string" &&
              parseSemver(item.tag_name) !== null,
          )
        : undefined;

      if (!data) {
        const result: UpdateCheckPayload = {
          ...base,
          latestVersion: null,
          hasUpdate: false,
          status: "no_release",
          releaseUrl: PROJECT_RELEASES_URL,
          releaseName: null,
          releaseNotes: null,
          publishedAt: null,
          cached: false,
        };
        cachedResult = result;
        cachedOkResult = result;
        return result;
      }

      const rawTag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
      const latestVersion = rawTag ? rawTag.replace(/^v/i, "") : null;
      const hasUpdate = Boolean(
        latestVersion && compareSemver(latestVersion, base.currentVersion) > 0,
      );
      const rawNotes =
        typeof data.body === "string" ? data.body.replace(/<!--[\s\S]*?-->/g, "").trim() : "";
      const releaseNotes = rawNotes
        ? rawNotes.length > MAX_RELEASE_NOTES_CHARS
          ? `${rawNotes.slice(0, MAX_RELEASE_NOTES_CHARS).trimEnd()}\n…`
          : rawNotes
        : null;

      const result: UpdateCheckPayload = {
        ...base,
        latestVersion,
        hasUpdate,
        status: latestVersion ? (hasUpdate ? "update_available" : "up_to_date") : "no_release",
        releaseUrl:
          typeof data.html_url === "string" && data.html_url.trim()
            ? data.html_url.trim()
            : PROJECT_RELEASES_URL,
        releaseName:
          typeof data.name === "string" && data.name.trim() ? data.name.trim() : rawTag || null,
        releaseNotes,
        publishedAt: typeof data.published_at === "string" ? data.published_at : null,
        cached: false,
      };
      cachedResult = result;
      cachedOkResult = result;
      return result;
    } catch (err) {
      const result: UpdateCheckPayload = {
        ...base,
        latestVersion: null,
        hasUpdate: false,
        status: "offline",
        releaseUrl: PROJECT_RELEASES_URL,
        releaseName: null,
        releaseNotes: null,
        publishedAt: null,
        cached: false,
        error: err instanceof Error ? err.message : String(err),
      };
      cachedResult = result;
      return result;
    } finally {
      inflightPromise = null;
    }
  })();

  return inflightPromise;
}
