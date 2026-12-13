import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ValidationError } from "@pilot/contracts";
import { performGuardedFetch } from "@pilot/script-runner";
import type { ScriptPermission as SdkPermission } from "@pilot/script-sdk";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  sendJson,
} from "../http-utils.js";
import { Router } from "../router.js";
import {
  buildScriptResponseItem,
  pruneOldScriptVersions,
  syncInstalledVersionToRepos,
} from "../scripts/script-service.js";
import { parseBoolEnv } from "../utils.js";

function toMarketSource(src: {
  id: string;
  name: string;
  kind: "local" | "http";
  location: string;
  resolvedLocation?: string;
  enabled: boolean;
}) {
  const effectiveLocation = src.resolvedLocation ?? src.location;
  return src.kind === "local"
    ? {
        id: src.id,
        name: src.name,
        kind: "local" as const,
        dirPath: effectiveLocation,
        enabled: src.enabled,
      }
    : {
        id: src.id,
        name: src.name,
        kind: "http" as const,
        indexUrl: effectiveLocation,
        enabled: src.enabled,
      };
}

function normalizeMarketLocation(kind: "local" | "http", rawLocation: string): string {
  const trimmed = rawLocation.trim();
  if (kind === "local") {
    return path.resolve(trimmed);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new ValidationError("HTTP market source location is not a valid URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ValidationError("HTTP market source location must use http or https");
  }
  return parsedUrl.toString();
}

/** 识别 https://github.com/<owner>/<repo> 形式的仓库链接，用于自动探测 Release / Pages 索引。 */
function parseGitHubRepoUrl(rawUrl: string): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) {
    return null;
  }
  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/i, "");
  if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }
  return { owner, repo };
}

function safeNormalizeStoredLocation(kind: "local" | "http", rawLocation: string): string {
  try {
    return normalizeMarketLocation(kind, rawLocation);
  } catch {
    return rawLocation.trim();
  }
}

type MarketProbeResult = { ok: true; packageCount: number } | { ok: false; error: string };

function probeLocalMarketDir(dirPath: string): MarketProbeResult {
  if (!existsSync(dirPath)) {
    return { ok: false, error: "Directory does not exist" };
  }
  try {
    if (!statSync(dirPath).isDirectory()) {
      return { ok: false, error: "Path is not a directory" };
    }
  } catch {
    return { ok: false, error: "Cannot access directory" };
  }
  const indexPath = path.join(dirPath, "index.json");
  if (!existsSync(indexPath)) {
    return { ok: false, error: "index.json not found" };
  }
  try {
    const raw = readFileSync(indexPath, "utf8");
    const parsed = JSON.parse(raw) as { packages?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.packages)) {
      return { ok: false, error: "index.json is missing a valid packages array" };
    }
    return { ok: true, packageCount: parsed.packages.length };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse index.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function probeHttpMarketIndex(
  indexUrl: string,
  timeoutMs = 4000,
  allowProxyFakeIp = false,
): Promise<MarketProbeResult> {
  try {
    const allowPrivate = parseBoolEnv(process.env.PILOT_MARKET_ALLOW_PRIVATE_NETWORKS);
    const res = await performGuardedFetch(
      indexUrl,
      {
        method: "GET",
        timeoutMs,
        headers: { Accept: "application/json" },
      },
      {
        maxResponseBytes: 2 * 1024 * 1024,
        allowPrivateNetworks: allowPrivate,
        allowProxyFakeIp: allowProxyFakeIp === true,
      },
    );
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const parsed = JSON.parse(res.text) as { packages?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.packages)) {
      return { ok: false, error: "Index JSON is missing a valid packages array" };
    }
    return { ok: true, packageCount: parsed.packages.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg || "Request failed" };
  }
}

function stripInternalMarketFields<T extends { resolvedLocation?: string }>(
  src: T,
): Omit<T, "resolvedLocation"> {
  const { resolvedLocation: _ignored, ...publicSrc } = src;
  return publicSrc;
}

async function enrichMarketSourceStatus<
  T extends {
    id: string;
    name: string;
    kind: "local" | "http";
    location: string;
    resolvedLocation?: string;
    enabled: boolean;
  },
>(
  ctx: ControlPlaneContext,
  src: T,
  opts?: { forceRefresh?: boolean },
): Promise<
  Omit<T, "resolvedLocation"> & {
    status: "ok" | "error" | "disabled";
    packageCount?: number;
    error?: string;
  }
> {
  const publicSrc = stripInternalMarketFields(src);
  const effectiveLocation = src.resolvedLocation ?? src.location;
  if (src.kind === "local") {
    const probe = probeLocalMarketDir(effectiveLocation);
    return probe.ok
      ? { ...publicSrc, status: "ok", packageCount: probe.packageCount }
      : { ...publicSrc, status: "error", packageCount: 0, error: probe.error };
  }
  if (!src.enabled) {
    return { ...publicSrc, status: "disabled" };
  }
  ctx.marketClient.addSource(toMarketSource(src));
  const probe = await ctx.marketClient.inspectSource(src.id, opts);
  return probe.ok
    ? { ...publicSrc, status: "ok", packageCount: probe.packageCount }
    : { ...publicSrc, status: "error", packageCount: 0, error: probe.error };
}

const marketRouter = new Router()
  .get("/api/market/sources", async ({ res, ctx, url }) => {
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const skipProbe = url.searchParams.get("probe") === "0";
    const rawItems = ctx.marketSourceRepo.list();
    if (skipProbe) {
      const items = rawItems.map((src) => {
        const publicSrc = stripInternalMarketFields(src);
        if (!src.enabled) {
          return { ...publicSrc, status: "disabled" as const };
        }
        if (src.kind === "local") {
          const probe = probeLocalMarketDir(src.resolvedLocation ?? src.location);
          return probe.ok
            ? { ...publicSrc, status: "ok" as const, packageCount: probe.packageCount }
            : { ...publicSrc, status: "error" as const, packageCount: 0, error: probe.error };
        }
        return publicSrc;
      });
      sendJson(res, 200, { items });
      return;
    }
    const items = await Promise.all(
      rawItems.map((src) => enrichMarketSourceStatus(ctx, src, { forceRefresh })),
    );
    sendJson(res, 200, { items });
  })
  .post("/api/market/sources", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{
      id?: string;
      name?: string;
      kind?: "local" | "http";
      location?: string;
      enabled?: boolean;
    }>(req);
    if (!body.id || !body.name || !body.location) {
      throw new ValidationError("Market source is missing required fields: id / name / location");
    }
    if (
      body.kind !== undefined &&
      body.kind !== null &&
      body.kind !== "local" &&
      body.kind !== "http"
    ) {
      throw new ValidationError('Field kind must be "local" or "http"');
    }
    const sourceId = assertStringField(body.id, "id", 128);
    const sourceName = assertStringField(body.name, "name", 128);
    const kind = body.kind === "local" ? "local" : "http";
    const rawLocation = assertStringField(body.location, "location", 1024);
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

    const existingSources = ctx.marketSourceRepo.list();
    const existingById = existingSources.find((s) => s.id === sourceId);
    const userLocation = normalizeMarketLocation(kind, rawLocation);
    let resolvedLocation = userLocation;
    let autoResolvedDist = false;
    let autoResolvedUrl = false;

    const isOnlyDisablingExisting =
      existingById !== undefined &&
      enabled === false &&
      existingById.kind === kind &&
      safeNormalizeStoredLocation(existingById.kind, existingById.location) === userLocation;

    if (isOnlyDisablingExisting) {
      resolvedLocation = existingById.resolvedLocation ?? userLocation;
    } else if (kind === "local") {
      const baseProbe = probeLocalMarketDir(userLocation);
      if (!baseProbe.ok) {
        if (
          baseProbe.error === "Directory does not exist" ||
          baseProbe.error === "Path is not a directory"
        ) {
          throw new ValidationError(
            `Local market source error (${baseProbe.error}): ${userLocation}`,
          );
        }
        const distDir = path.join(userLocation, "dist");
        const distProbe = probeLocalMarketDir(distDir);
        if (distProbe.ok) {
          resolvedLocation = distDir;
          autoResolvedDist = true;
        } else {
          throw new ValidationError(
            `No valid index.json (with packages array) found in directory or dist/: ${userLocation}`,
          );
        }
      }
    } else {
      const allowProxyFakeIp = ctx.configRepo.getConfig().scriptGateway.allowProxyFakeIp === true;
      const ghRepo = parseGitHubRepoUrl(userLocation);
      if (ghRepo) {
        const candidates = [
          `https://github.com/${ghRepo.owner}/${ghRepo.repo}/releases/latest/download/index.json`,
          `https://${ghRepo.owner}.github.io/${ghRepo.repo}/index.json`,
          `https://raw.githubusercontent.com/${ghRepo.owner}/${ghRepo.repo}/main/dist/index.json`,
        ];
        let matchedUrl: string | null = null;
        const errors: string[] = [];
        for (const candidate of candidates) {
          const probe = await probeHttpMarketIndex(candidate, 8000, allowProxyFakeIp);
          if (probe.ok) {
            matchedUrl = candidate;
            break;
          }
          errors.push(`${candidate} (${probe.error})`);
        }
        if (!matchedUrl) {
          throw new ValidationError(
            `No valid index.json found in GitHub repo ${ghRepo.owner}/${ghRepo.repo} (Releases, GitHub Pages, or main/dist): ${errors[0] ?? "probe failed"}`,
          );
        }
        resolvedLocation = matchedUrl;
        autoResolvedUrl = true;
      } else {
        const httpProbe = await probeHttpMarketIndex(userLocation, 6000, allowProxyFakeIp);
        if (!httpProbe.ok) {
          throw new ValidationError(
            `Remote market index unavailable (${httpProbe.error}): ${userLocation}`,
          );
        }
      }
    }

    const duplicate = existingSources.find((s) => {
      if (s.id === sourceId || s.kind !== kind) return false;
      const existingUserLoc = safeNormalizeStoredLocation(s.kind, s.location);
      const existingEffectiveLoc = safeNormalizeStoredLocation(
        s.kind,
        s.resolvedLocation ?? s.location,
      );
      return (
        existingUserLoc === userLocation ||
        existingEffectiveLoc === resolvedLocation ||
        existingUserLoc === resolvedLocation ||
        existingEffectiveLoc === userLocation
      );
    });
    if (duplicate) {
      throw new ValidationError(
        `Market source "${duplicate.name}" (${duplicate.location}) already exists`,
      );
    }

    const saved = ctx.marketSourceRepo.upsert({
      id: sourceId,
      name: sourceName,
      kind,
      location: userLocation,
      ...(resolvedLocation !== userLocation ? { resolvedLocation } : {}),
      enabled,
    });
    ctx.marketClient.addSource(toMarketSource(saved));
    ctx.marketClient.invalidateCache(saved.id);
    const enriched = await enrichMarketSourceStatus(ctx, saved);
    recordAudit(ctx, req, {
      category: "script",
      action: "market.source_save",
      resourceType: "market_source",
      resourceId: saved.id,
      resourceName: saved.name,
      summary: `${existingById ? "Updated" : "Added"} market source "${saved.name}"`,
      detail: {
        isNew: !existingById,
        kind: saved.kind,
        location: saved.location,
        enabled: saved.enabled,
      },
    });
    sendJson(res, 200, { item: enriched, autoResolvedDist, autoResolvedUrl });
  })
  .delete("/api/market/sources/:id*", ({ req, res, ctx, params }) => {
    const sourceId = params.id ?? "";
    const existing = ctx.marketSourceRepo.list().find((s) => s.id === sourceId);
    const deleted = ctx.marketSourceRepo.delete(sourceId);
    ctx.marketClient.removeSource(sourceId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "script",
        action: "market.source_delete",
        resourceType: "market_source",
        resourceId: sourceId,
        resourceName: existing?.name ?? sourceId,
        summary: `Deleted market source "${existing?.name ?? sourceId}"`,
      });
    }
    sendJson(res, 200, { deleted, sourceId });
  })
  .get("/api/market/search", async ({ res, ctx, url }) => {
    const text = url.searchParams.get("q")?.trim() || url.searchParams.get("text")?.trim();
    const sourceId = url.searchParams.get("sourceId")?.trim() || undefined;
    const permission = url.searchParams.get("permission")?.trim() as SdkPermission | undefined;
    const maxRisk = url.searchParams.get("maxRisk")?.trim() as
      | "low"
      | "medium"
      | "high"
      | undefined;
    const forceRefresh = url.searchParams.get("refresh") === "1";

    for (const src of ctx.marketSourceRepo.list({ enabledOnly: true })) {
      ctx.marketClient.addSource(toMarketSource(src));
    }
    const hits = await ctx.marketClient.search({
      text,
      sourceId,
      permission,
      maxRisk,
      forceRefresh,
    });
    sendJson(res, 200, { items: hits });
  })
  .post("/api/market/install", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{
      packageId?: string;
      version?: string;
      sourceId?: string;
      confirmUnsafe?: boolean;
    }>(req);
    if (!body.packageId) {
      throw new ValidationError("Missing required field: packageId");
    }
    const packageId = assertStringField(body.packageId, "packageId", 128);
    for (const src of ctx.marketSourceRepo.list({ enabledOnly: true })) {
      ctx.marketClient.addSource(toMarketSource(src));
    }
    const prevRecord = ctx.scriptRepo.getById(packageId);
    const previousVersion = prevRecord?.version;
    const resInstall = await ctx.marketClient.install(packageId, {
      installer: ctx.scriptInstaller,
      version: assertOptionalStringField(body.version, "version", 64),
      sourceId: assertOptionalStringField(body.sourceId, "sourceId", 128),
      confirmUnsafe: assertOptionalBooleanField(body.confirmUnsafe, "confirmUnsafe") ?? false,
    });
    const record = syncInstalledVersionToRepos(ctx, resInstall.installed, "");
    await pruneOldScriptVersions(ctx, resInstall.installed.id);
    recordAudit(ctx, req, {
      category: "script",
      action: "market.install",
      resourceType: "script",
      resourceId: record.scriptId,
      resourceName: record.name,
      summary: `${previousVersion ? "Upgraded" : "Installed"} script "${record.name}" from market (v${record.version})`,
      detail: {
        version: record.version,
        upgraded: Boolean(previousVersion),
        previousVersion,
        sourceId: resInstall.sourceId,
      },
    });
    sendJson(res, 200, {
      item: buildScriptResponseItem(ctx, record),
      market: resInstall,
      upgraded: Boolean(previousVersion),
      previousVersion,
    });
  });

export function routeMarketRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return marketRouter.handle(req, res, ctx, method, url);
}
