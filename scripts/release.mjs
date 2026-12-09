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

console.log("[release] Running full verification gate (npm run check)...");
run("npm run check");

const pkgPath = resolve(process.cwd(), "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
if (pkg.version !== version) {
  pkg.version = version;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  run("npx biome format --write package.json");
  run("git add package.json");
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
