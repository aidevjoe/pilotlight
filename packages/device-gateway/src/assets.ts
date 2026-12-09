import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { AssetIntegrityError } from "@pilot/contracts";

export interface AssetEntry {
  id: string;
  filename: string;
  version: string;
  size: number;
  sha256: string;
}

export interface AssetManifest {
  schemaVersion: number;
  assets: AssetEntry[];
}

export interface AssetVerificationItem {
  id: string;
  filename: string;
  version: string;
  filePath: string;
  expectedSha256: string;
  actualSha256?: string;
  expectedSize: number;
  actualSize?: number;
  ok: boolean;
  reason?: string;
}

export interface AssetVerificationReport {
  assetsDir: string;
  allValid: boolean;
  items: AssetVerificationItem[];
}

export function resolveDefaultAssetsDir(cwd = process.cwd()): string {
  const fromEnv = process.env.PILOT_ASSETS_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  let current = path.resolve(cwd);
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(current, "assets", "manifest.json");
    if (existsSync(candidate)) {
      return path.join(current, "assets");
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(cwd, "assets");
}

export async function loadAssetManifest(assetsDir: string): Promise<AssetManifest> {
  const manifestPath = path.join(assetsDir, "manifest.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (error) {
    throw new AssetIntegrityError("manifest", `无法读取资产清单: ${manifestPath}`, {
      manifestPath,
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  const parsed = JSON.parse(raw) as AssetManifest;
  if (!Array.isArray(parsed.assets)) {
    throw new AssetIntegrityError("manifest", "资产清单格式非法：缺少 assets 数组", {
      manifestPath,
    });
  }
  return parsed;
}

export async function sha256File(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function verifyAssets(
  assetsDir: string,
  options?: { throwOnFailure?: boolean },
): Promise<AssetVerificationReport> {
  const manifest = await loadAssetManifest(assetsDir);
  const items: AssetVerificationItem[] = [];

  for (const entry of manifest.assets) {
    const filePath = path.join(assetsDir, entry.filename);
    try {
      const st = await stat(filePath);
      const actualSize = st.size;
      const actualSha256 = await sha256File(filePath);
      const sizeMatch = actualSize === entry.size;
      const hashMatch = actualSha256.toLowerCase() === entry.sha256.toLowerCase();
      const ok = sizeMatch && hashMatch;
      const reason = !sizeMatch
        ? `大小不匹配：期望 ${entry.size}，实际 ${actualSize}`
        : !hashMatch
          ? `SHA-256 不匹配：期望 ${entry.sha256}，实际 ${actualSha256}`
          : undefined;
      items.push({
        id: entry.id,
        filename: entry.filename,
        version: entry.version,
        filePath,
        expectedSha256: entry.sha256,
        actualSha256,
        expectedSize: entry.size,
        actualSize,
        ok,
        reason,
      });
    } catch (error) {
      items.push({
        id: entry.id,
        filename: entry.filename,
        version: entry.version,
        filePath,
        expectedSha256: entry.sha256,
        expectedSize: entry.size,
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const allValid = items.every((item) => item.ok);
  if (!allValid && options?.throwOnFailure) {
    const failed = items.filter((item) => !item.ok);
    throw new AssetIntegrityError(
      failed.map((item) => item.id).join(","),
      `设备端资产校验失败: ${failed.map((f) => `${f.filename}(${f.reason})`).join("; ")}`,
      { failed },
    );
  }

  return { assetsDir, allValid, items };
}
