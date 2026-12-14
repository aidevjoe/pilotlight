#!/usr/bin/env node
/**
 * Release helper for user script repositories powered by @pilotlight-dev/script-toolchain.
 *
 * Usage:
 *   pilot-scripts release <scriptDir|scriptId> <patch|minor|major|x.y.z> [--min-pilot <x.y.z> | --clear-min-pilot] [--tag vX.Y.Z] [--push] [--dry-run]
 *   pilot-scripts release --check
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());
const scriptsRoot = path.join(repoRoot, "scripts");

const SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const argv = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (token === "--") continue;
  if (token.startsWith("--")) {
    const eq = token.indexOf("=");
    if (eq !== -1) {
      flags.set(token.slice(2, eq), token.slice(eq + 1));
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if ((key === "tag" || key === "min-pilot") && next && !next.startsWith("--")) {
        flags.set(key, next);
        i += 1;
      } else {
        flags.set(key, true);
      }
    }
  } else if (token === "-h") {
    flags.set("help", true);
  } else {
    positional.push(token);
  }
}

function printUsage() {
  console.log(`Usage:
  pilot-scripts release <scriptDir|scriptId> <patch|minor|major|x.y.z> [--min-pilot <x.y.z> | --clear-min-pilot] [--tag vX.Y.Z] [--push] [--dry-run]
  pilot-scripts release --check

Examples:
  npm run release -- scripts/daily-sign patch
  npm run release -- scripts/daily-sign minor --min-pilot 1.2.0
  npm run release -- alice.daily-sign minor --push
  npm run release -- --check`);
}

if (flags.get("help") || (!flags.get("check") && positional.length < 2)) {
  printUsage();
  process.exit(flags.get("help") ? 0 : 1);
}

function runGit(args, allowFail = false) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch (err) {
    if (allowFail) return "";
    throw err;
  }
}

function listScripts() {
  if (!fs.existsSync(scriptsRoot)) return [];
  const results = [];
  for (const entry of fs.readdirSync(scriptsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(scriptsRoot, entry.name);
    const manifestPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    results.push({
      dir,
      relDir: path.relative(repoRoot, dir),
      folder: entry.name,
      manifestPath,
      manifest,
    });
  }
  return results;
}

function compareSemver(a, b) {
  const parse = (raw) => {
    const clean = String(raw).trim().replace(/^v/i, "").split("+", 1)[0];
    const [core, pre = ""] = clean.split("-", 2);
    const [maj = 0, min = 0, pat = 0] = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { maj, min, pat, pre: pre ? pre.split(".") : [] };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.maj !== pb.maj) return pa.maj - pb.maj;
  if (pa.min !== pb.min) return pa.min - pb.min;
  if (pa.pat !== pb.pat) return pa.pat - pb.pat;
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (ia !== ib) {
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

function computeNextVersion(current, spec) {
  if (SEMVER_RE.test(spec)) {
    return spec;
  }
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!m) {
    throw new Error(`Failed to parse current manifest.json version: ${current}`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(
    `Invalid version specifier "${spec}". Expected patch, minor, major, or a semver version (e.g. 1.0.1)`,
  );
}

function runCheck() {
  const lastTag = runGit(["describe", "--tags", "--abbrev=0", "--match", "v*"], true);
  if (!lastTag) {
    console.log("[release:check] No v* tag found yet; skipping version bump check.");
    process.exit(0);
  }
  const diffFiles = runGit(["diff", "--name-only", `${lastTag}..HEAD`], true)
    .split(/\r?\n/)
    .filter(Boolean);
  const changedFolders = new Set();
  for (const file of diffFiles) {
    const m = /^scripts\/([^/]+)\//.exec(file);
    if (m?.[1]) changedFolders.add(m[1]);
  }
  if (changedFolders.size === 0) {
    console.log(`[release:check] No changes under scripts/ since ${lastTag}.`);
    process.exit(0);
  }
  const warnings = [];
  for (const folder of changedFolders) {
    const relManifest = `scripts/${folder}/manifest.json`;
    const fullManifest = path.join(repoRoot, relManifest);
    if (!fs.existsSync(fullManifest)) continue;
    const currentVersion = JSON.parse(fs.readFileSync(fullManifest, "utf8")).version;
    const oldRaw = runGit(["show", `${lastTag}:${relManifest}`], true);
    if (!oldRaw) continue;
    const oldVersion = JSON.parse(oldRaw).version;
    if (oldVersion === currentVersion) {
      warnings.push(`${relManifest} (modified since ${lastTag}, but version is still ${currentVersion})`);
    }
  }
  if (warnings.length > 0) {
    console.error(`[release:check] The following scripts changed since ${lastTag} without a version bump:`);
    for (const w of warnings) {
      console.error(`  - ${w}`);
    }
    process.exit(1);
  }
  console.log(`[release:check] All modified scripts bumped their versions (compared to ${lastTag}).`);
  process.exit(0);
}

if (flags.get("check")) {
  runCheck();
}

const [targetSelector, versionSpec] = positional;
const allScripts = listScripts();
const normalizedSelector = targetSelector.replace(/\/+$/, "");
const matched = allScripts.find(
  (s) =>
    s.relDir === normalizedSelector ||
    s.folder === normalizedSelector ||
    s.manifest.id === normalizedSelector,
);

if (!matched) {
  console.error(`Script "${targetSelector}" not found. Available scripts:`);
  for (const s of allScripts) {
    console.error(`  - ${s.relDir} (id=${s.manifest.id}, version=${s.manifest.version})`);
  }
  process.exit(1);
}

const rawMinPilotFlag = flags.get("min-pilot");
const clearMinPilotFlag = Boolean(flags.get("clear-min-pilot"));
if (rawMinPilotFlag === true) {
  console.error("[release] --min-pilot requires a semver version (e.g. --min-pilot 1.2.0)");
  process.exit(1);
}
const requestedMinPilot = typeof rawMinPilotFlag === "string" ? rawMinPilotFlag.trim() : "";
if (clearMinPilotFlag && requestedMinPilot) {
  console.error("[release] Cannot combine --min-pilot with --clear-min-pilot");
  process.exit(1);
}
if (requestedMinPilot && !SEMVER_RE.test(requestedMinPilot)) {
  console.error(
    `[release] Invalid --min-pilot semver version "${requestedMinPilot}" (expected e.g. 1.2.0)`,
  );
  process.exit(1);
}
const clearMinPilot = clearMinPilotFlag || rawMinPilotFlag === "";
const hasMinPilotChange = clearMinPilot || Boolean(requestedMinPilot);

const currentVersion = String(matched.manifest.version ?? "0.0.0");
const nextVersion = computeNextVersion(currentVersion, versionSpec);
const prevMinPilot =
  typeof matched.manifest.minPilotVersion === "string"
    ? matched.manifest.minPilotVersion.trim()
    : "";
const nextMinPilot = clearMinPilot
  ? ""
  : requestedMinPilot
    ? requestedMinPilot
    : prevMinPilot;
const minPilotRaised =
  Boolean(nextMinPilot) && (!prevMinPilot || compareSemver(nextMinPilot, prevMinPilot) > 0);
const tag =
  typeof flags.get("tag") === "string" ? String(flags.get("tag")) : `v${nextVersion}`;
const dryRun = Boolean(flags.get("dry-run"));
const shouldPush = Boolean(flags.get("push"));

function printCompatReminder() {
  const compatFile = path.posix.join(
    matched.relDir.split(path.sep).join("/"),
    "compat-releases.json",
  );
  const templateEntry = {
    version: currentVersion,
    ...(prevMinPilot ? { minPilotVersion: prevMinPilot } : {}),
    sha256: `<sha256-of-${matched.manifest.id}-${currentVersion}.zip>`,
    downloadUrl: `https://github.com/<owner>/<repo>/releases/download/v${currentVersion}/${matched.manifest.id}-${currentVersion}.zip`,
    permissions: Array.isArray(matched.manifest.permissions) ? matched.manifest.permissions : [],
  };
  console.log(
    `\n[release] Notice: minPilotVersion was raised (${prevMinPilot || "none"} -> ${nextMinPilot}).`,
  );
  console.log(
    `[release] To keep older Pilotlight users on v${currentVersion} automatically, record it in ${compatFile}:`,
  );
  console.log(JSON.stringify([templateEntry], null, 2));
}

console.log(
  `[release] ${matched.manifest.id} (${matched.relDir}): ${currentVersion} -> ${nextVersion}`,
);
if (hasMinPilotChange) {
  console.log(
    `[release] minPilotVersion: ${prevMinPilot || "(none)"} -> ${nextMinPilot || "(none)"}`,
  );
}

if (dryRun) {
  console.log(`[release] --dry-run mode (target tag: ${tag}); no files modified.`);
  if (minPilotRaised) {
    printCompatReminder();
  }
  process.exit(0);
}

matched.manifest.version = nextVersion;
if (clearMinPilot) {
  delete matched.manifest.minPilotVersion;
} else if (requestedMinPilot) {
  matched.manifest.minPilotVersion = requestedMinPilot;
}
fs.writeFileSync(matched.manifestPath, `${JSON.stringify(matched.manifest, null, 2)}\n`, "utf8");

// Validate and flat-build
for (const [tool, toolArgs] of [
  ["tools/validate-manifests.mjs", []],
  ["tools/build-market.mjs", ["--flat"]],
]) {
  const res = spawnSync(process.execPath, [path.join(packageRoot, tool), ...toolArgs], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const relManifest = path.relative(repoRoot, matched.manifestPath);
if (shouldPush) {
  execFileSync("git", ["add", relManifest], { cwd: repoRoot, stdio: "inherit" });
  execFileSync("git", ["commit", "-m", `chore(release): ${matched.manifest.id}@${nextVersion}`], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  execFileSync("git", ["tag", "-a", tag, "-m", `Release ${tag}`], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  execFileSync("git", ["push", "origin", "HEAD", "--follow-tags"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  console.log(`\n[release] Pushed ${tag}; GitHub Actions will package and publish the Release.`);
  if (minPilotRaised) {
    printCompatReminder();
  }
} else {
  if (minPilotRaised) {
    printCompatReminder();
  }
  console.log("\n[release] Version bumped and validated! Push the tag to trigger a GitHub Release:");
  console.log(`  git add ${relManifest}`);
  console.log(`  git commit -m "chore(release): ${matched.manifest.id}@${nextVersion}"`);
  console.log(`  git tag -a ${tag} -m "Release ${tag}"`);
  console.log("  git push origin HEAD --follow-tags");
}
