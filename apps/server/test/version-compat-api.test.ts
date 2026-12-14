import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { computeSha256, type MarketIndex } from "@pilot/script-market";
import { createZipBuffer } from "@pilot/script-runner";
import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { exportConfigBackup, importConfigBackup } from "../src/config-backup.js";
import { type ControlPlaneContext, createControlPlaneContext } from "../src/context.js";
import { toHttpError } from "../src/index.js";
import { routeHttpRequest } from "../src/routes.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function invokeJsonRoute<T = unknown>(
  ctx: ControlPlaneContext,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : Buffer.alloc(0);
  const req = Readable.from(payload.byteLength > 0 ? [payload] : []) as unknown as IncomingMessage;
  req.method = method;
  req.url = urlPath;
  req.headers = {
    host: "127.0.0.1:8765",
    ...(body !== undefined
      ? {
          "content-type": "application/json",
          "content-length": String(payload.byteLength),
        }
      : {}),
  };
  (req as unknown as { socket: { remoteAddress: string } }).socket = {
    remoteAddress: "127.0.0.1",
  };

  let statusCode = 200;
  const headers = new Map<string, string>();
  const chunks: Buffer[] = [];
  let finished = false;
  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    get headersSent() {
      return finished;
    },
    hasHeader(name: string) {
      return headers.has(name.toLowerCase());
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(", ") : String(value));
      return this;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers.set(k.toLowerCase(), v);
        }
      }
      return this;
    },
    write(chunk: string | Buffer) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      finished = true;
      return this;
    },
  } as unknown as ServerResponse;

  try {
    await routeHttpRequest(req, res, ctx);
  } catch (error) {
    const mapped = toHttpError(error);
    return {
      status: mapped.statusCode,
      json: {
        error: mapped.error,
        message: mapped.message,
        ...(mapped.requiredPilotVersion
          ? { requiredPilotVersion: mapped.requiredPilotVersion }
          : {}),
        ...(mapped.currentPilotVersion ? { currentPilotVersion: mapped.currentPilotVersion } : {}),
      } as T,
    };
  }

  const rawText = Buffer.concat(chunks).toString("utf8");
  return {
    status: statusCode,
    json: (rawText ? JSON.parse(rawText) : undefined) as T,
  };
}

function createTestContext(runtimeDir: string): ControlPlaneContext {
  const db = new SqliteDatabase(":memory:");
  const ctx = createControlPlaneContext({
    db,
    mode: "headless",
    runtimeDir,
    assetsDir: resolveDefaultAssetsDir(),
    authPolicy: { disabled: true },
  });
  cleanups.push(async () => {
    await ctx.runManager.stopAll();
    ctx.sseHub.closeAll();
    db.close();
  });
  return ctx;
}

describe("Control plane script/SDK version compatibility", () => {
  it("rejects incompatible ZIP installs with structured INCOMPATIBLE_PILOT_VERSION details and persists minPilotVersion via editor API", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-compat-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const ctx = createTestContext(tmpDir);

    // 1. Incompatible ZIP rejected before parseManifest with HTTP 400 + structured details
    const futureZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.future-api",
          name: "Future API Script",
          version: "2.0.0",
          minPilotVersion: "99.0.0",
          entry: "index.ts",
          permissions: ["future.super.perm"],
        }),
      },
      {
        name: "index.ts",
        content: `export default { async run() { return { ok: true }; } };`,
      },
    ]);

    const badZipRes = await invokeJsonRoute<{
      error: string;
      message: string;
      requiredPilotVersion?: string;
      currentPilotVersion?: string;
    }>(ctx, "POST", "/api/scripts/install-zip", { zipBase64: futureZip.toString("base64") });
    expect(badZipRes.status).toBe(400);
    expect(badZipRes.json.error).toBe("INCOMPATIBLE_PILOT_VERSION");
    expect(badZipRes.json.requiredPilotVersion).toBe("99.0.0");
    expect(badZipRes.json.currentPilotVersion).toBeTruthy();

    // 2. Save script via editor API with minPilotVersion, verify listing, then clear with ""
    const saveRes = await invokeJsonRoute<{
      item: { minPilotVersion?: string; manifest: { minPilotVersion?: string } };
    }>(ctx, "POST", "/api/scripts", {
      scriptId: "custom.compat_editor",
      name: "Compat Editor Script",
      version: "1.0.0",
      minPilotVersion: "0.1.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: [],
      sourceCode: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    return { pilotVersion: ctx.run.pilotVersion };
  },
});`,
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.json.item.minPilotVersion).toBe("0.1.0");
    expect(saveRes.json.item.manifest.minPilotVersion).toBe("0.1.0");

    // Execute script and confirm host injected real ctx.run.pilotVersion
    const runRes = await invokeJsonRoute<{ item: { runId: string } }>(
      ctx,
      "POST",
      "/api/scripts/custom.compat_editor/run",
      { targetKind: "headless" },
    );
    expect(runRes.status).toBe(202);
    await ctx.runManager.waitForRun(runRes.json.item.runId);
    const runDetail = await invokeJsonRoute<{
      item: { status: string; summary?: { output?: { pilotVersion?: string } } };
    }>(ctx, "GET", `/api/runs/${runRes.json.item.runId}`);
    expect(runDetail.json.item.status).toBe("success");
    expect(runDetail.json.item.summary?.output?.pilotVersion).toMatch(/^\d+\.\d+\.\d+/);

    // Clear minPilotVersion using empty string
    const clearRes = await invokeJsonRoute<{
      item: { minPilotVersion?: string; manifest: { minPilotVersion?: string } };
    }>(ctx, "POST", "/api/scripts", {
      scriptId: "custom.compat_editor",
      name: "Compat Editor Script",
      version: "1.0.1",
      minPilotVersion: "",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: [],
      sourceCode: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({ async run() { return { ok: true }; } });`,
    });
    expect(clearRes.status).toBe(200);
    expect(clearRes.json.item.minPilotVersion).toBeUndefined();
    expect(clearRes.json.item.manifest.minPilotVersion).toBeUndefined();
  });

  it("auto-falls back on market install when compatReleases exists and returns 400 INCOMPATIBLE_PILOT_VERSION when none fits", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-mkt-compat-")));
    const marketDir = path.join(tmpDir, "market");
    fs.mkdirSync(marketDir, { recursive: true });
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const v1Zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "market.multi-ver",
          name: "Multi Version Pkg",
          version: "1.0.0",
          minPilotVersion: "0.1.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { v: 1 }; } });`,
      },
    ]);
    const v2Zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "market.multi-ver",
          name: "Multi Version Pkg",
          version: "2.0.0",
          minPilotVersion: "99.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { v: 2 }; } });`,
      },
    ]);
    const futureOnlyZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "market.future-only",
          name: "Future Only Pkg",
          version: "3.0.0",
          minPilotVersion: "99.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { v: 3 }; } });`,
      },
    ]);

    writeFileSync(path.join(marketDir, "multi-1.0.0.zip"), v1Zip);
    writeFileSync(path.join(marketDir, "multi-2.0.0.zip"), v2Zip);
    writeFileSync(path.join(marketDir, "future-3.0.0.zip"), futureOnlyZip);

    const indexJson: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "market.multi-ver",
          name: "Multi Version Pkg",
          version: "2.0.0",
          minPilotVersion: "99.0.0",
          description: "Has v1 fallback",
          author: "Tester",
          sha256: computeSha256(v2Zip),
          downloadUrl: "multi-2.0.0.zip",
          permissions: [],
          platforms: ["headless"],
          updatedAt: new Date().toISOString(),
          compatReleases: [
            {
              version: "1.0.0",
              minPilotVersion: "0.1.0",
              sha256: computeSha256(v1Zip),
              downloadUrl: "multi-1.0.0.zip",
              permissions: [],
            },
          ],
        },
        {
          id: "market.future-only",
          name: "Future Only Pkg",
          version: "3.0.0",
          minPilotVersion: "99.0.0",
          description: "No fallback",
          author: "Tester",
          sha256: computeSha256(futureOnlyZip),
          downloadUrl: "future-3.0.0.zip",
          permissions: [],
          platforms: ["headless"],
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    writeFileSync(path.join(marketDir, "index.json"), JSON.stringify(indexJson, null, 2));

    const ctx = createTestContext(path.join(tmpDir, "rt"));

    const addSrcRes = await invokeJsonRoute(ctx, "POST", "/api/market/sources", {
      id: "local-compat",
      name: "Local Compat",
      kind: "local",
      location: marketDir,
    });
    expect(addSrcRes.status).toBe(200);

    // Search returns compatibility metadata
    const searchRes = await invokeJsonRoute<{
      items: Array<{
        entry: { id: string };
        compatibility?: {
          compatible: boolean;
          requiredPilotVersion?: string;
          fallbackRelease?: { version: string };
        };
      }>;
    }>(ctx, "GET", "/api/market/search");
    expect(searchRes.status).toBe(200);
    const multiHit = searchRes.json.items.find((x) => x.entry.id === "market.multi-ver");
    expect(multiHit?.compatibility?.compatible).toBe(false);
    expect(multiHit?.compatibility?.requiredPilotVersion).toBe("99.0.0");
    expect(multiHit?.compatibility?.fallbackRelease?.version).toBe("1.0.0");

    // Installing without version auto-falls back to v1.0.0
    const fallbackInstallRes = await invokeJsonRoute<{ item: { version: string } }>(
      ctx,
      "POST",
      "/api/market/install",
      { packageId: "market.multi-ver" },
    );
    expect(fallbackInstallRes.status).toBe(200);
    expect(fallbackInstallRes.json.item.version).toBe("1.0.0");

    // Installing future-only package fails with 400 + INCOMPATIBLE_PILOT_VERSION
    const futureInstallRes = await invokeJsonRoute<{
      error: string;
      requiredPilotVersion?: string;
      currentPilotVersion?: string;
    }>(ctx, "POST", "/api/market/install", { packageId: "market.future-only" });
    expect(futureInstallRes.status).toBe(400);
    expect(futureInstallRes.json.error).toBe("INCOMPATIBLE_PILOT_VERSION");
    expect(futureInstallRes.json.requiredPilotVersion).toBe("99.0.0");
    expect(futureInstallRes.json.currentPilotVersion).toBeTruthy();
  });

  it("skips incompatible scripts with warnings during config-backup import while restoring compatible scripts", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-bak-compat-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const ctx = createTestContext(tmpDir);

    const baseBundle = await exportConfigBackup(ctx);
    const compatZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.compat_ok",
          name: "Compat OK",
          version: "1.0.0",
          minPilotVersion: "0.1.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk"; export default defineHeadlessScript({ async run() { return { ok: true }; } });`,
      },
    ]);
    const futureZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "custom.future_skip",
          name: "Future Skip",
          version: "2.0.0",
          minPilotVersion: "99.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: ["future.unknown.perm"],
        }),
      },
      {
        name: "index.ts",
        content: `export default { async run() { return { ok: true }; } };`,
      },
    ]);

    const bundleWithScripts = {
      ...baseBundle,
      includesScripts: true,
      data: {
        ...baseBundle.data,
        scripts: [
          { scriptId: "custom.compat_ok", enabled: true, zipFile: "scripts/custom.compat_ok.zip" },
          {
            scriptId: "custom.future_skip",
            enabled: true,
            zipFile: "scripts/custom.future_skip.zip",
          },
        ],
      },
    };

    const report = await importConfigBackup(ctx, bundleWithScripts, {
      dryRun: false,
      strategy: "merge",
      scriptZips: new Map([
        ["scripts/custom.compat_ok.zip", compatZip],
        ["scripts/custom.future_skip.zip", futureZip],
      ]),
    });

    expect(report.counts.scripts).toEqual({ created: 1, updated: 0, skipped: 1 });
    expect(
      report.warnings.some((w) => w.includes("custom.future_skip") && w.includes("99.0.0")),
    ).toBe(true);
    expect(ctx.scriptRepo.getById("custom.compat_ok")).toBeDefined();
    expect(ctx.scriptRepo.getById("custom.future_skip")).toBeUndefined();
  });
});
