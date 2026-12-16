#!/usr/bin/env node
/**
 * Download and verify Pilotlight runtime device assets listed in assets/manifest.json.
 *
 * Usage:
 *   node scripts/fetch-assets.mjs               # Download missing or mismatched assets
 *   node scripts/fetch-assets.mjs --force       # Re-download all assets
 *   node scripts/fetch-assets.mjs --verify-only # Only verify existing files
 *
 * Environment overrides:
 *   PILOT_ASSETS_BASE_URL  Custom base URL hosting the asset files
 *   PILOT_ASSETS_REPO      GitHub owner/repo (default: aidevjoe/pilotlight)
 *   PILOT_ASSETS_TAG       GitHub release tag (default: assets-v1)
 */

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");
const ASSETS_DIR = join(ROOT_DIR, "assets");
const MANIFEST_PATH = join(ASSETS_DIR, "manifest.json");

const args = new Set(process.argv.slice(2));
const force = args.has("--force");
const verifyOnly = args.has("--verify-only");

const repo = process.env.PILOT_ASSETS_REPO || "aidevjoe/pilotlight";
const envTag = process.env.PILOT_ASSETS_TAG?.trim();
const envBaseUrl = process.env.PILOT_ASSETS_BASE_URL?.trim().replace(/\/+$/, "");

function resolveAssetUrl(asset) {
  if (asset.downloadUrl) {
    return asset.downloadUrl;
  }
  const encoded = encodeURIComponent(asset.filename);
  if (envBaseUrl) {
    return `${envBaseUrl}/${encoded}`;
  }
  const assetTag = envTag || (typeof asset.tag === "string" && asset.tag.trim()) || "assets-v1";
  return [
    "https://github.com",
    repo,
    "releases",
    "download",
    encodeURIComponent(assetTag),
    encoded,
  ].join("/");
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  const buf = await readFile(filePath);
  hash.update(buf);
  return hash.digest("hex");
}

async function verifyAsset(asset, filePath) {
  if (!existsSync(filePath)) {
    return { ok: false, reason: "missing" };
  }
  const size = statSync(filePath).size;
  if (size !== asset.size) {
    return { ok: false, reason: `size mismatch (expected ${asset.size}, got ${size})` };
  }
  const digest = await sha256File(filePath);
  if (digest !== asset.sha256) {
    return { ok: false, reason: `sha256 mismatch (expected ${asset.sha256}, got ${digest})` };
  }
  return { ok: true };
}

const DOWNLOAD_TIMEOUT_MS = 120_000;

async function downloadAndVerifyFile(url, asset, destPath) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`download timed out after ${DOWNLOAD_TIMEOUT_MS}ms`));
  }, DOWNLOAD_TIMEOUT_MS);
  const tmpPath = `${destPath}.tmp`;
  try {
    const res = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath), {
      signal: controller.signal,
    });
    const check = await verifyAsset(asset, tmpPath);
    if (!check.ok) {
      throw new Error(`verification failed after download: ${check.reason}`);
    }
    await rename(tmpPath, destPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      await unlink(tmpPath).catch(() => {});
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const raw = await readFile(MANIFEST_PATH, "utf8");
  const manifest = JSON.parse(raw);
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];

  if (assets.length === 0) {
    console.log("[assets:fetch] manifest.json has no assets.");
    return;
  }

  await mkdir(ASSETS_DIR, { recursive: true });
  let failed = 0;

  for (const asset of assets) {
    const filePath = join(ASSETS_DIR, asset.filename);
    const check = await verifyAsset(asset, filePath);

    if (check.ok && !force) {
      console.log(
        `[ok] ${asset.filename} (v${asset.version}, ${(asset.size / 1024 / 1024).toFixed(2)} MB)`,
      );
      continue;
    }

    if (verifyOnly) {
      console.error(`[fail] ${asset.filename}: ${check.reason}`);
      failed += 1;
      continue;
    }

    const url = resolveAssetUrl(asset);
    console.log(`[download] ${asset.filename} <- ${url}`);
    try {
      await downloadAndVerifyFile(url, asset, filePath);
      console.log(`[verified] ${asset.filename} (sha256 ok)`);
    } catch (err) {
      console.error(
        `[error] ${asset.filename}: ${err instanceof Error ? err.message : String(err)}`,
      );
      failed += 1;
    }
  }

  if (failed > 0) {
    console.error(
      `\n[assets:fetch] ${failed} asset(s) failed. You can also set PILOT_ASSETS_BASE_URL to a mirror or build android-agent.apk from services/android-agent/.`,
    );
    process.exit(1);
  }
  console.log("\n[assets:fetch] All runtime assets are present and verified.");
}

main().catch((err) => {
  console.error("[assets:fetch] Fatal error:", err);
  process.exit(1);
});
