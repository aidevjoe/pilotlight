#!/usr/bin/env node
/**
 * Bump @pilotlight-dev/script-toolchain version consistently across:
 *   - tooling/package.json
 *   - package-lock.json (root workspace entry for tooling)
 *
 * Auto-syncs bundled SDK types via `npm run build` + `prepack`, verifies full gates,
 * and optionally commits, tags (tooling-v<version>), and pushes to trigger npm publish CI.
 *
 * Usage:
 *   npm run release:tooling -- patch
 *   npm run release:tooling -- patch --push
 *   npm run release:tooling -- 0.2.6 --publish
 *   npm run release:tooling -- patch --dry-run
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const toolingDir = path.join(repoRoot, "tooling");
const toolingPkgPath = path.join(toolingDir, "package.json");
const rootLockPath = path.join(repoRoot, "package-lock.json");

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const targetArg = args.find((a) => !a.startsWith("--"));

const dryRun = flags.has("--dry-run");
const shouldPush = flags.has("--push");
const shouldPublish = flags.has("--publish");
const skipChecks = flags.has("--skip-checks");

function printUsage() {
  console.log(`Usage: npm run release:tooling -- <patch|minor|major|x.y.z> [options]

Options:
  --push         Commit, tag tooling-v<version>, and push to origin after checks pass (triggers npm CI)
  --publish      Run npm publish locally after checks pass
  --dry-run      Preview the target version without modifying any files
  --skip-checks  Skip build / check:sync / lint / tooling check (for debugging only)
`);
}

if (!targetArg || flags.has("--help") || flags.has("-h")) {
  printUsage();
  process.exit(targetArg ? 0 : 1);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function computeNextVersion(current, spec) {
  const semverRe = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
  if (semverRe.test(spec)) {
    return spec;
  }
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!match) {
    throw new Error(`Failed to parse current version: ${current}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(
    `Invalid version specifier "${spec}". Expected patch, minor, major, or a semver version (e.g. 0.2.6)`,
  );
}

function run(cmd, cmdArgs, cwd = repoRoot) {
  console.log(`\n$ ${cmd} ${cmdArgs.join(" ")}`);
  execFileSync(cmd, cmdArgs, { cwd, stdio: "inherit" });
}

function runCapture(cmd, cmdArgs, cwd = repoRoot) {
  return execFileSync(cmd, cmdArgs, { cwd, encoding: "utf8" }).trim();
}

const toolingPkg = readJson(toolingPkgPath);
const currentVersion = String(toolingPkg.version);
const nextVersion = computeNextVersion(currentVersion, targetArg);
const tag = `tooling-v${nextVersion}`;

console.log(
  `[release:tooling] @pilotlight-dev/script-toolchain: ${currentVersion} -> ${nextVersion}`,
);

if (dryRun) {
  console.log("[release:tooling] --dry-run mode; no files modified.");
  process.exit(0);
}

if (shouldPush) {
  const status = runCapture("git", ["status", "--porcelain"]);
  if (status) {
    console.error(
      "[release:tooling] --push requires a clean working tree. Commit or stash your changes first.",
    );
    process.exit(1);
  }
  const branch = runCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") {
    console.error(`[release:tooling] --push must be run on the main branch (current: ${branch}).`);
    process.exit(1);
  }
  const existingTag = runCapture("git", ["tag", "-l", tag]);
  if (existingTag) {
    console.error(`[release:tooling] Tag ${tag} already exists.`);
    process.exit(1);
  }
}

// 1. Update tooling/package.json
toolingPkg.version = nextVersion;
writeJson(toolingPkgPath, toolingPkg);

// 2. Update root package-lock.json workspace entry for tooling
if (fs.existsSync(rootLockPath)) {
  const lock = readJson(rootLockPath);
  if (lock.packages?.tooling) {
    lock.packages.tooling.version = nextVersion;
    writeJson(rootLockPath, lock);
  }
}

console.log("[release:tooling] Updated tooling/package.json and root package-lock.json");

// 3. Build (auto-syncs sdk-types), check:sync, lint, and tooling workspace checks
if (!skipChecks) {
  run("npm", ["run", "build"]);
  run("npm", ["run", "check:sync"]);
  run("npm", ["run", "lint"]);
  run("npm", ["run", "check", "--workspace=@pilotlight-dev/script-toolchain"]);
}

// 4. Preview npm tarball (also triggers prepack -> sync:sdk)
run("npm", ["pack", "--dry-run", "--workspace=@pilotlight-dev/script-toolchain"]);

// 5. Publish locally, push tag for CI, or print next steps
if (shouldPublish) {
  run("npm", ["publish", "--workspace=@pilotlight-dev/script-toolchain", "--access", "public"]);
  console.log(`\n[release:tooling] Published @pilotlight-dev/script-toolchain@${nextVersion}`);
} else if (shouldPush) {
  run("git", ["add", "tooling/package.json", "package-lock.json", "tooling/sdk-types/index.d.ts"]);
  run("git", [
    "commit",
    "-m",
    `chore(tooling): release @pilotlight-dev/script-toolchain ${nextVersion}`,
  ]);
  run("git", ["tag", "-a", tag, "-m", `Release @pilotlight-dev/script-toolchain ${nextVersion}`]);
  run("git", ["push", "origin", "main", "--follow-tags"]);
  console.log(
    `\n[release:tooling] Pushed main and ${tag}; GitHub Actions will publish the package to npm.`,
  );
} else {
  console.log("\n[release:tooling] Ready! Push the tag to trigger GitHub Actions npm publishing:");
  console.log("  git add tooling/package.json package-lock.json tooling/sdk-types/index.d.ts");
  console.log(
    `  git commit -m "chore(tooling): release @pilotlight-dev/script-toolchain ${nextVersion}"`,
  );
  console.log(`  git tag -a ${tag} -m "Release @pilotlight-dev/script-toolchain ${nextVersion}"`);
  console.log("  git push origin main --follow-tags");
}
