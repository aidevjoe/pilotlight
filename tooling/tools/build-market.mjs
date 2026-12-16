import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const cliArgs = process.argv.slice(2);
let flatOutput = process.env.PILOTLIGHT_MARKET_FLAT === "1";
let baseUrl = process.env.PILOTLIGHT_MARKET_BASE_URL?.trim() || "";
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  if (arg === "--flat") {
    flatOutput = true;
  } else if (arg === "--base-url" && cliArgs[i + 1]) {
    baseUrl = cliArgs[++i].trim();
  } else if (arg?.startsWith("--base-url=")) {
    baseUrl = arg.slice("--base-url=".length).trim();
  }
}
const normalizedBaseUrl = baseUrl ? baseUrl.replace(/\/+$/, "") : "";

const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());
const scriptsRoot = path.join(repoRoot, "scripts");
const outDir = path.resolve(process.env.PILOTLIGHT_MARKET_OUT?.trim() || path.join(repoRoot, "dist"));
const packagesOutDir = flatOutput ? outDir : path.join(outDir, "packages");

const VALID_PERMISSIONS = new Set([
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "env.read",
  "env.status",
  "env.write",
  "notify.send",
  "http.outbound",
  "ai.invoke",
  "ssh.exec",
]);
const STRICT_SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

const LFH_SIGNATURE = 0x04034b50;
const CD_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

function computeSha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawData =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : Buffer.from(entry.content);
    const checksum = zlib.crc32(rawData);
    const compressed = rawData.length > 0 ? zlib.deflateRawSync(rawData) : rawData;
    const useDeflate = compressed.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : rawData;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(LFH_SIGNATURE, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, payload);

    const unixMode = 0o100644;
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(CD_SIGNATURE, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE((unixMode << 16) >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(packagesOutDir, { recursive: true });

const scriptDirs = fs
  .readdirSync(scriptsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(scriptsRoot, d.name))
  .filter((dir) => fs.existsSync(path.join(dir, "manifest.json")))
  .sort();

const nowIso = new Date().toISOString();
const indexPackages = [];

for (const dir of scriptDirs) {
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entryPath = path.resolve(dir, manifest.entry || "index.ts");
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Missing entry file ${entryPath} declared in ${manifestPath}`);
  }

  const buildResult = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    charset: "utf8",
    external: ["@pilot/script-sdk", "node:*"],
    write: false,
    logLevel: "silent",
  });

  const bundledJs = buildResult.outputFiles[0]?.text;
  if (!bundledJs) {
    throw new Error(`esbuild produced empty bundle for ${entryPath}`);
  }

  const packagedManifest = {
    ...manifest,
    entry: "index.mjs",
  };

  const zipEntries = [
    { name: "manifest.json", content: JSON.stringify(packagedManifest, null, 2) },
    { name: "index.mjs", content: bundledJs },
  ];

  // 自动打包脚本包内的 assets/ 静态资源（如模板匹配图标 PNG）
  const assetsDir = path.join(dir, "assets");
  if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
    const walkAssets = (currentDir) => {
      for (const item of fs.readdirSync(currentDir, { withFileTypes: true })) {
        if (item.name.startsWith(".")) continue;
        const full = path.join(currentDir, item.name);
        if (item.isDirectory()) {
          walkAssets(full);
        } else if (item.isFile()) {
          const rel = path.relative(dir, full).split(path.sep).join("/");
          zipEntries.push({ name: rel, content: fs.readFileSync(full) });
        }
      }
    };
    walkAssets(assetsDir);
  }

  const zipFileName = `${manifest.id}-${manifest.version}.zip`;
  const zipBuf = createZipBuffer(zipEntries);

  fs.writeFileSync(path.join(packagesOutDir, zipFileName), zipBuf);

  const relativeDownloadUrl = flatOutput ? zipFileName : `packages/${zipFileName}`;
  const downloadUrl = normalizedBaseUrl ? `${normalizedBaseUrl}/${relativeDownloadUrl}` : relativeDownloadUrl;

  const sha256 = computeSha256(zipBuf);
  const mergedAllowedEnv = Array.from(
    new Set([
      ...(typeof manifest.accountEnv === "string" && manifest.accountEnv.trim()
        ? [manifest.accountEnv.trim()]
        : []),
      ...(Array.isArray(manifest.allowedEnv)
        ? manifest.allowedEnv.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
        : []),
      ...(Array.isArray(manifest.entries)
        ? manifest.entries.flatMap((e) => [
            ...(typeof e?.accountEnv === "string" && e.accountEnv.trim()
              ? [e.accountEnv.trim()]
              : []),
            ...(Array.isArray(e?.allowedEnv)
              ? e.allowedEnv.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
              : []),
          ])
        : []),
    ]),
  );
  const compatReleasesPath = path.join(dir, "compat-releases.json");
  let compatReleases;
  if (fs.existsSync(compatReleasesPath)) {
    let rawCompat;
    try {
      rawCompat = JSON.parse(fs.readFileSync(compatReleasesPath, "utf8"));
    } catch (err) {
      throw new Error(
        `Failed to parse ${compatReleasesPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(rawCompat)) {
      throw new Error(`compat-releases.json in ${dir} must be a JSON array`);
    }
    const seenVersions = new Set([String(manifest.version).trim()]);
    const normalizedCompat = [];
    for (const [idx, item] of rawCompat.entries()) {
      const label = `${compatReleasesPath}[${idx}]`;
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(`${label} must be a JSON object`);
      }
      if (typeof item.version !== "string" || !STRICT_SEMVER_RE.test(item.version.trim())) {
        throw new Error(
          `${label} has invalid semver version "${String(item.version)}" (expected e.g. 1.0.0)`,
        );
      }
      const compatVersion = item.version.trim();
      if (seenVersions.has(compatVersion)) {
        throw new Error(
          `${label} has duplicate or colliding version "${compatVersion}" (conflicts with manifest.version or another compat release)`,
        );
      }
      seenVersions.add(compatVersion);

      let compatMinPilot;
      if (item.minPilotVersion !== undefined) {
        if (
          typeof item.minPilotVersion !== "string" ||
          !STRICT_SEMVER_RE.test(item.minPilotVersion.trim())
        ) {
          throw new Error(
            `${label} has invalid semver minPilotVersion "${String(item.minPilotVersion)}"`,
          );
        }
        compatMinPilot = item.minPilotVersion.trim();
      }

      if (typeof item.sha256 !== "string" || !SHA256_RE.test(item.sha256.trim())) {
        throw new Error(`${label} must have a valid 64-char hex sha256`);
      }
      const compatSha256 = item.sha256.trim().toLowerCase();

      if (typeof item.downloadUrl !== "string" || !item.downloadUrl.trim()) {
        throw new Error(`${label} must have a non-empty downloadUrl`);
      }
      const cleanUrl = item.downloadUrl.trim();
      const resolvedCompatUrl =
        !/^https?:\/\//i.test(cleanUrl) && normalizedBaseUrl
          ? `${normalizedBaseUrl}/${cleanUrl.replace(/^\/+/, "")}`
          : cleanUrl;

      let compatPermissions;
      if (item.permissions !== undefined) {
        if (!Array.isArray(item.permissions)) {
          throw new Error(`${label} permissions must be an array of strings`);
        }
        for (const perm of item.permissions) {
          if (typeof perm !== "string" || !VALID_PERMISSIONS.has(perm)) {
            throw new Error(`${label} has unknown permission "${String(perm)}"`);
          }
        }
        compatPermissions = [...item.permissions];
      }

      let compatUpdatedAt;
      if (item.updatedAt !== undefined) {
        if (typeof item.updatedAt !== "string" || !item.updatedAt.trim()) {
          throw new Error(`${label} updatedAt must be a non-empty string`);
        }
        compatUpdatedAt = item.updatedAt.trim();
      }

      normalizedCompat.push({
        version: compatVersion,
        ...(compatMinPilot ? { minPilotVersion: compatMinPilot } : {}),
        sha256: compatSha256,
        downloadUrl: resolvedCompatUrl,
        ...(compatPermissions !== undefined ? { permissions: compatPermissions } : {}),
        ...(compatUpdatedAt ? { updatedAt: compatUpdatedAt } : {}),
      });
    }
    if (normalizedCompat.length > 0) {
      compatReleases = normalizedCompat;
    }
  }

  indexPackages.push({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    ...(typeof manifest.minPilotVersion === "string" && manifest.minPilotVersion.trim()
      ? { minPilotVersion: manifest.minPilotVersion.trim() }
      : {}),
    description: manifest.description ?? "",
    author: manifest.author ?? "community",
    sha256,
    downloadUrl,
    permissions: manifest.permissions ?? [],
    updatedAt: nowIso,
    tags: manifest.tags,
    targetApp: manifest.targetApp,
    entriesCount: Array.isArray(manifest.entries) ? manifest.entries.length : 1,
    triggerMode: manifest.triggerMode,
    platforms: manifest.platforms,
    ...(typeof manifest.accountEnv === "string" && manifest.accountEnv.trim()
      ? { accountEnv: manifest.accountEnv.trim() }
      : {}),
    ...(mergedAllowedEnv.length > 0 ? { allowedEnv: mergedAllowedEnv } : {}),
    ...(compatReleases ? { compatReleases } : {}),
  });

  console.log(
    `[market] built ${zipFileName} (${(zipBuf.byteLength / 1024).toFixed(1)} KiB, entries=${Array.isArray(manifest.entries) ? manifest.entries.length : 1})`,
  );
}

const marketIndex = {
  schemaVersion: 1,
  updatedAt: nowIso,
  packages: indexPackages,
};
fs.writeFileSync(path.join(outDir, "index.json"), JSON.stringify(marketIndex, null, 2), "utf8");
console.log(`[market] index.json written (${indexPackages.length} packages) -> ${outDir}`);
