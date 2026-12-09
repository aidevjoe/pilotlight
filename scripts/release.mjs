#!/usr/bin/env node
/**
 * One-command release helper for Pilotlight maintainers.
 *
 * Usage:
 *   npm run release -- 0.2.0          # Run full checks, bump version, commit & tag v0.2.0
 *   npm run release -- v0.2.0 --push  # Also push main and tag to origin
 */

import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const pushFlag = args.includes("--push");
const rawVersion = args.find((a) => !a.startsWith("-"));

if (!rawVersion) {
  console.error("Usage: npm run release -- <version> [--push]  (e.g. npm run release -- 0.2.0)");
  process.exit(1);
}

const version = rawVersion.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Invalid semver version: ${rawVersion}`);
  process.exit(1);
}
const tag = `v${version}`;

function run(cmd, stdio = "inherit") {
  return execSync(cmd, { stdio, encoding: "utf8" });
}

const status = run("git status --porcelain", "pipe").trim();
if (status) {
  console.error("Working tree is not clean. Commit or stash changes before releasing.");
  process.exit(1);
}

const branch = run("git rev-parse --abbrev-ref HEAD", "pipe").trim();
if (branch !== "main") {
  console.error(`Releases must be created from 'main' (current branch: ${branch}).`);
  process.exit(1);
}

const existingTag = run(`git tag -l "${tag}"`, "pipe").trim();
if (existingTag) {
  console.error(`Tag ${tag} already exists.`);
  process.exit(1);
}

const pkgFiles = [
  "package.json",
  "apps/cli/package.json",
  "apps/server/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
  "packages/core/package.json",
  "packages/device-gateway/package.json",
  "packages/script-market/package.json",
  "packages/script-runner/package.json",
  "packages/script-sdk/package.json",
  "packages/storage/package.json",
  "packages/u2-client/package.json",
];

const parsedPackages = pkgFiles.map((rel) => {
  const fullPath = resolve(process.cwd(), rel);
  return { rel, fullPath, parsed: JSON.parse(readFileSync(fullPath, "utf8")) };
});

const workspaceNames = new Set(
  parsedPackages
    .filter((entry) => entry.rel !== "package.json" && typeof entry.parsed.name === "string")
    .map((entry) => entry.parsed.name),
);

const depFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

function syncInternalDeps(pkgObj) {
  let updated = false;
  for (const field of depFields) {
    const deps = pkgObj?.[field];
    if (!deps || typeof deps !== "object") continue;
    for (const depName of Object.keys(deps)) {
      if (workspaceNames.has(depName) && deps[depName] !== version) {
        deps[depName] = version;
        updated = true;
      }
    }
  }
  return updated;
}

const changedFiles = [];
for (const { rel, fullPath, parsed } of parsedPackages) {
  let fileChanged = false;
  if (parsed.version !== version) {
    parsed.version = version;
    fileChanged = true;
  }
  if (syncInternalDeps(parsed)) {
    fileChanged = true;
  }
  if (fileChanged) {
    writeFileSync(fullPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    changedFiles.push(rel);
  }
}

const lockPath = resolve(process.cwd(), "package-lock.json");
const lockJson = JSON.parse(readFileSync(lockPath, "utf8"));
let lockChanged = false;
if (lockJson.version !== version) {
  lockJson.version = version;
  lockChanged = true;
}
if (lockJson.packages && typeof lockJson.packages === "object") {
  for (const rel of pkgFiles) {
    const key = rel === "package.json" ? "" : rel.replace(/\/package\.json$/, "");
    const pkgEntry = lockJson.packages[key];
    if (!pkgEntry) continue;
    if (pkgEntry.version !== version) {
      pkgEntry.version = version;
      lockChanged = true;
    }
    if (syncInternalDeps(pkgEntry)) {
      lockChanged = true;
    }
  }
}
if (lockChanged) {
  writeFileSync(lockPath, `${JSON.stringify(lockJson, null, 2)}\n`, "utf8");
  changedFiles.push("package-lock.json");
}

if (changedFiles.length > 0) {
  const biomeTargets = changedFiles.filter((f) => f !== "package-lock.json");
  if (biomeTargets.length > 0) {
    run(`npx biome format --write ${biomeTargets.join(" ")}`);
  }
}

console.log("[release] Running full verification gate (npm run check) after version bump...");
run("npm run check");

if (changedFiles.length > 0) {
  run(`git add ${changedFiles.join(" ")}`);
  run(`git commit -m "chore(release): ${tag}"`);
}

run(`git tag -a "${tag}" -m "Release ${tag}"`);
console.log(`\n[release] Created tag ${tag}.`);

if (pushFlag) {
  run("git push origin main --follow-tags");
  console.log(
    `[release] Pushed main and ${tag} to origin. GitHub Actions will build GHCR & Release.`,
  );
} else {
  console.log("[release] Run the following command to publish:");
  console.log("  git push origin main --follow-tags");
}
