import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { verifyAssets } from "@pilot/device-gateway";
import { testProxyConnectivity } from "@pilot/script-runner";
import type { DeepPartialAppConfig } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import {
  type ConfigImportStrategy,
  exportConfigBackup,
  exportConfigBackupZip,
  importConfigBackup,
  parseConfigBackupZip,
} from "../config-backup.js";
import { resolveMaskedProxyUrl, toConfigView } from "../config-view.js";
import type { ControlPlaneContext, PilotRuntimeMode } from "../context.js";
import {
  applySecurityHeaders,
  readJsonBody,
  sendJson,
  writeRequestBodyToTempFile,
} from "../http-utils.js";
import { inspectStorageAndRuntimeHealth, reclaimStorageSpace } from "../system-health.js";
import { checkForUpdates, readCurrentAppVersion } from "../update-checker.js";

const ASSET_VERIFY_CACHE_TTL_MS = 30_000;
const assetVerifyCache = new Map<
  string,
  { expiresAt: number; report: Awaited<ReturnType<typeof verifyAssets>> }
>();

async function getCachedAssetReport(
  assetsDir: string,
  force = false,
  mode: PilotRuntimeMode = "full",
): Promise<Awaited<ReturnType<typeof verifyAssets>>> {
  const cacheKey = `${mode}:${assetsDir}`;
  const now = Date.now();
  const hit = assetVerifyCache.get(cacheKey);
  if (!force && hit && hit.expiresAt > now) {
    return hit.report;
  }
  try {
    const report = await verifyAssets(assetsDir);
    assetVerifyCache.set(cacheKey, { expiresAt: now + ASSET_VERIFY_CACHE_TTL_MS, report });
    return report;
  } catch (error) {
    // Headless 镜像或极简部署允许完全不携带 Android 设备资产目录与 manifest.json，
    // 此时应静默返回空列表而非让 /api/status 或 /api/assets 报 500。
    if (mode === "headless") {
      const report: Awaited<ReturnType<typeof verifyAssets>> = {
        assetsDir,
        allValid: true,
        items: [],
      };
      assetVerifyCache.set(cacheKey, { expiresAt: now + ASSET_VERIFY_CACHE_TTL_MS, report });
      return report;
    }
    throw error;
  }
}

function areDeviceAssetsRequired(ctx: ControlPlaneContext): boolean {
  if (ctx.mode === "headless") {
    return false;
  }
  return ctx.deviceRepo.list().some((d) => d.platform === "android");
}

export async function routeSystemRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/events/stream") {
    ctx.sseHub.subscribe(req, res);
    return true;
  }

  if (method === "GET" && pathname === "/api/status") {
    const assets = await getCachedAssetReport(ctx.assetsDir, false, ctx.mode);
    const assetsRequired = areDeviceAssetsRequired(ctx);
    const activeRuns = ctx.runManager.listActiveRuns();
    const queuedRuns = ctx.runManager.listQueuedRuns();
    const activeInterventions = ctx.runManager.listActiveInterventions();
    const cfg = ctx.configRepo.getConfig();
    const allEnvVars = ctx.envRepo.list();
    const expiredEnvCount = allEnvVars.filter((v) => v.status !== "active").length;
    sendJson(res, 200, {
      version: readCurrentAppVersion(),
      mode: ctx.mode,
      node: process.version,
      dbPath: ctx.db.path,
      sseSubscribers: ctx.sseHub.subscriberCount,
      activeRuns,
      queuedRuns,
      activeInterventions,
      pendingApprovalsCount: ctx.approvalManager.countPending(),
      devices: {
        enabled: Boolean(ctx.deviceModule),
        persistedCount: ctx.deviceRepo.list().length,
        activeLeases: ctx.leaseRepo.listActive().length,
        activeSlots: (ctx.deviceModule?.gateway.listSlots() ?? []).map((slot) => ({
          deviceId: slot.deviceId,
          platform: slot.platform,
          transportAddr: slot.transportAddr,
          status: slot.status,
          activeRunId: slot.activeRunId,
        })),
      },
      headless: {
        activeCount: activeRuns.filter((r) => r.targetKind === "headless").length,
        queuedCount: queuedRuns.filter((r) => r.targetKind === "headless").length,
        maxConcurrency: cfg.headless?.maxConcurrency ?? 4,
      },
      env: {
        totalCount: allEnvVars.length,
        expiredCount: expiredEnvCount,
      },
      scripts: {
        count: ctx.scriptRepo.list().length,
      },
      assets: {
        dir: assets.assetsDir,
        allValid: assets.allValid,
        required: assetsRequired,
      },
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/assets") {
    const report = await getCachedAssetReport(ctx.assetsDir, true, ctx.mode);
    sendJson(res, 200, {
      ...report,
      mode: ctx.mode,
      required: areDeviceAssetsRequired(ctx),
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/config") {
    sendJson(res, 200, toConfigView(ctx.configRepo.getConfig()));
    return true;
  }

  if (method === "GET" && pathname === "/api/config/secrets/reveal") {
    const cfg = ctx.configRepo.getConfig();
    recordAudit(ctx, req, {
      category: "system",
      action: "config.secrets_reveal",
      resourceType: "config",
      resourceId: "app_config",
      summary: "Revealed saved OCR credentials in system settings",
    });
    sendJson(res, 200, {
      ocr: {
        apiKey: cfg.ocr.api.apiKey ?? "",
        appCode: cfg.ocr.api.appCode ?? "",
        secretKey: cfg.ocr.api.secretKey ?? "",
      },
    });
    return true;
  }

  if (method === "PUT" && pathname === "/api/config") {
    const patch = await readJsonBody<DeepPartialAppConfig>(req);
    const prev = ctx.configRepo.getConfig();
    if (typeof patch.scriptGateway?.httpProxy === "string") {
      patch.scriptGateway = {
        ...patch.scriptGateway,
        httpProxy: resolveMaskedProxyUrl(
          patch.scriptGateway.httpProxy,
          prev.scriptGateway.httpProxy ?? "",
        ),
      };
    }
    const saved = ctx.configRepo.saveConfig(patch);
    await ctx.applyConfigUpdate(prev, saved);
    const changedSections = Object.keys(patch).filter(
      (k) => (patch as Record<string, unknown>)[k] !== undefined,
    );
    recordAudit(ctx, req, {
      category: "system",
      action: "config.update",
      resourceType: "config",
      resourceId: "app_config",
      summary: `Updated system settings (${changedSections.join(", ") || "config"})`,
      detail: { changedSections },
    });
    sendJson(res, 200, toConfigView(saved));
    return true;
  }

  if (method === "POST" && pathname === "/api/system/prune-history") {
    const body = await readJsonBody<{ keepDays?: number; maxRuns?: number }>(req).catch(
      () => ({}) as { keepDays?: number; maxRuns?: number },
    );
    const retention = ctx.configRepo.getConfig().retention;
    const keepDays = body.keepDays ?? retention?.keepDays ?? 14;
    const maxRuns = body.maxRuns ?? retention?.maxRuns ?? 300;
    const resData = ctx.runRepo.pruneHistory({ keepDays, maxRuns });
    if (resData.deletedRunIds.length > 0) {
      ctx.artifactStore.deleteRunArtifacts(resData.deletedRunIds);
    }
    const summaryCounts = {
      deletedRuns: resData.deletedRuns,
      deletedEvents: resData.deletedEvents,
    };
    recordAudit(ctx, req, {
      category: "system",
      action: "history.prune",
      resourceType: "run_history",
      summary: `Pruned ${summaryCounts.deletedRuns} run(s) and ${summaryCounts.deletedEvents} event(s)`,
      detail: { keepDays, maxRuns, ...summaryCounts },
    });
    sendJson(res, 200, { ok: true, ...summaryCounts });
    return true;
  }

  if (method === "GET" && pathname === "/api/system/storage-health") {
    const report = await inspectStorageAndRuntimeHealth(ctx);
    sendJson(res, 200, report);
    return true;
  }

  if (method === "POST" && pathname === "/api/system/storage-reclaim") {
    const body = await readJsonBody<{ pruneHistory?: boolean }>(req).catch(
      () => ({}) as { pruneHistory?: boolean },
    );
    const result = await reclaimStorageSpace(ctx, {
      pruneHistory: body.pruneHistory !== false,
    });
    recordAudit(ctx, req, {
      category: "system",
      action: "system.storage_reclaim",
      resourceType: "storage",
      summary: `Reclaimed ${result.reclaimedBytes} byte(s) (runs: ${result.prunedRuns}, orphan artifacts: ${result.removedOrphanArtifacts}, orphan approvals: ${result.removedOrphanApprovals}, expired KV: ${result.prunedExpiredKv})`,
      detail: {
        prunedRuns: result.prunedRuns,
        prunedEvents: result.prunedEvents,
        removedOrphanArtifacts: result.removedOrphanArtifacts,
        removedOrphanApprovals: result.removedOrphanApprovals,
        prunedExpiredKv: result.prunedExpiredKv,
        reclaimedBytes: result.reclaimedBytes,
      },
    });
    sendJson(res, 200, result);
    return true;
  }

  if (method === "GET" && pathname === "/api/system/update-check") {
    const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
    const result = await checkForUpdates({ force });
    sendJson(res, 200, result);
    return true;
  }

  if (method === "POST" && pathname === "/api/system/test-proxy") {
    const body = await readJsonBody<{ proxyUrl?: unknown; timeoutMs?: unknown }>(req).catch(
      () => ({}) as { proxyUrl?: unknown; timeoutMs?: unknown },
    );
    const existingProxy = ctx.configRepo.getConfig().scriptGateway.httpProxy ?? "";
    const rawUrl =
      typeof body.proxyUrl === "string"
        ? resolveMaskedProxyUrl(body.proxyUrl.trim(), existingProxy).trim()
        : existingProxy.trim();
    if (!rawUrl) {
      sendJson(res, 200, { ok: false, latencyMs: 0, error: "Proxy URL is empty" });
      return true;
    }
    const timeoutMs =
      typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
        ? body.timeoutMs
        : 5_000;
    const result = await testProxyConnectivity(rawUrl, timeoutMs);
    sendJson(res, 200, result);
    return true;
  }

  if (method === "GET" && pathname === "/api/system/config-backup") {
    const includeScripts =
      url.searchParams.get("includeScripts") === "1" ||
      url.searchParams.get("includeScripts") === "true";
    const dateStr = new Date().toISOString().slice(0, 10);

    if (includeScripts) {
      const zipBuf = await exportConfigBackupZip(ctx);
      recordAudit(ctx, req, {
        category: "system",
        action: "backup.export",
        resourceType: "backup",
        summary: "Exported full workspace backup archive (ZIP with scripts)",
        detail: { format: "zip", includeScripts: true, bytes: zipBuf.byteLength },
      });
      res.statusCode = 200;
      applySecurityHeaders(res);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="pilotlight-backup-${dateStr}.zip"`,
      );
      res.setHeader("Content-Length", String(zipBuf.byteLength));
      res.end(zipBuf);
      return true;
    }

    const bundle = await exportConfigBackup(ctx);
    recordAudit(ctx, req, {
      category: "system",
      action: "backup.export",
      resourceType: "backup",
      summary: "Exported workspace configuration backup (JSON)",
      detail: { format: "json", includeScripts: false },
    });
    res.setHeader("Cache-Control", "no-store");
    if (url.searchParams.get("download") === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="pilotlight-backup-${dateStr}.json"`,
      );
    }
    sendJson(res, 200, bundle);
    return true;
  }

  if (method === "POST" && pathname === "/api/system/config-backup/import") {
    const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
    if (contentType.includes("zip") || contentType.includes("octet-stream")) {
      const dryRun =
        url.searchParams.get("dryRun") === "1" || url.searchParams.get("dryRun") === "true";
      const strategy: ConfigImportStrategy =
        url.searchParams.get("strategy") === "skip-existing" ? "skip-existing" : "merge";
      const { filePath } = await writeRequestBodyToTempFile(req, ".zip", 64 * 1024 * 1024);
      try {
        const zipBytes = fs.readFileSync(filePath);
        const { bundle, scriptZips } = await parseConfigBackupZip(zipBytes);
        const report = await importConfigBackup(ctx, bundle, {
          dryRun,
          strategy,
          scriptZips,
        });
        if (!dryRun) {
          recordAudit(ctx, req, {
            category: "system",
            action: "backup.import",
            resourceType: "backup",
            summary: `Restored workspace ZIP backup (${strategy})`,
            detail: {
              format: "zip",
              strategy,
              appliedAppConfig: report.appliedAppConfig,
              counts: report.counts,
            },
          });
        }
        sendJson(res, 200, { ok: true, report });
        return true;
      } finally {
        fs.rmSync(filePath, { force: true });
      }
    }

    const body = await readJsonBody<{
      bundle?: unknown;
      dryRun?: boolean;
      strategy?: ConfigImportStrategy;
    }>(req, 32 * 1024 * 1024);
    const dryRun = Boolean(body.dryRun);
    const strategy: ConfigImportStrategy =
      body.strategy === "skip-existing" ? "skip-existing" : "merge";
    const report = await importConfigBackup(ctx, body.bundle, {
      dryRun,
      strategy,
    });
    if (!dryRun) {
      recordAudit(ctx, req, {
        category: "system",
        action: "backup.import",
        resourceType: "backup",
        summary: `Restored workspace JSON backup (${strategy})`,
        detail: {
          format: "json",
          strategy,
          appliedAppConfig: report.appliedAppConfig,
          counts: report.counts,
        },
      });
    }
    sendJson(res, 200, { ok: true, report });
    return true;
  }

  return false;
}
