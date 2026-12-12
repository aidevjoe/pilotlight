#!/usr/bin/env node
/**
 * One-command release helper for Pilotlight maintainers.
 *
 * Usage:
 *   npm run release -- 0.4.0                        # Bump main version, check, commit & tag v0.4.0
 *   npm run release -- 0.4.0 --push                 # Also push main and tags to origin
 *   npm run release -- 0.4.0 --with-tooling patch   # Also bump @pilotlight-dev/script-toolchain & tag tooling-v*
 *   npm run release -- 0.4.0 --with-tooling --dry-run
 */

import { execFileSync, execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const pushFlag = args.includes("--push");
const dryRun = args.includes("--dry-run");

function parseToolingSpec(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--with-tooling") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        return { enabled: true, spec: next, consumedIndex: i + 1 };
      }
      return { enabled: true, spec: "patch", consumedIndex: -1 };
    }
    if (token?.startsWith("--with-tooling=")) {
      const val = token.slice("--with-tooling=".length).trim();
      return { enabled: true, spec: val || "patch", consumedIndex: -1 };
    }
  }
  return { enabled: false, spec: "", consumedIndex: -1 };
}

const toolingOpt = parseToolingSpec(args);
const rawVersion = args.find((a, idx) => !a.startsWith("-") && idx !== toolingOpt.consumedIndex);

if (!rawVersion || args.includes("--help") || args.includes("-h")) {
  console.error(
    "Usage: npm run release -- <version> [--with-tooling [patch|minor|major|x.y.z]] [--push] [--dry-run]",
  );
  process.exit(rawVersion ? 0 : 1);
}

const version = rawVersion.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Invalid semver version: ${rawVersion}`);
  process.exit(1);
}
const tag = `v${version}`;

function computeNextVersion(current, spec) {
  const semverRe = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
  if (semverRe.test(spec)) {
    return spec;
  }
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!match) {
    throw new Error(`Unable to parse current tooling version: ${current}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(
    `Invalid --with-tooling spec "${spec}" (expected patch, minor, major, or semver like 0.3.0)`,
  );
}

function run(cmd, stdio = "inherit") {
  return execSync(cmd, { stdio, encoding: "utf8" });
}

function detectToolingChangesSinceLastTag() {
  try {
    const lastTag = execFileSync(
      "git",
      ["describe", "--tags", "--match", "tooling-v*", "--abbrev=0"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (!lastTag) return { changed: true, lastTag: "" };
    try {
      execFileSync(
        "git",
        ["diff", "--quiet", `${lastTag}..HEAD`, "--", "packages/script-sdk", "tooling/"],
        { stdio: "ignore" },
      );
      return { changed: false, lastTag };
    } catch {
      return { changed: true, lastTag };
    }
  } catch {
    return { changed: false, lastTag: "" };
  }
}

const toolingPkgPath = resolve(process.cwd(), "tooling/package.json");
const toolingPkg = existsSync(toolingPkgPath)
  ? JSON.parse(readFileSync(toolingPkgPath, "utf8"))
  : undefined;
const currentToolingVersion = String(toolingPkg?.version ?? "");
const nextToolingVersion =
  toolingOpt.enabled && currentToolingVersion
    ? computeNextVersion(currentToolingVersion, toolingOpt.spec)
    : "";
const toolingTag = nextToolingVersion ? `tooling-v${nextToolingVersion}` : "";

if (dryRun) {
  console.log(`[release] --dry-run preview: main -> ${tag}`);
  if (toolingTag) {
    console.log(
      `[release] --dry-run preview: @pilotlight-dev/script-toolchain ${currentToolingVersion} -> ${nextToolingVersion} (${toolingTag})`,
    );
  } else {
    const diffInfo = detectToolingChangesSinceLastTag();
    if (diffInfo.changed) {
      console.log(
        `[release] Notice: packages/script-sdk or tooling/ changed since ${diffInfo.lastTag || "last tooling tag"}. Consider passing --with-tooling patch.`,
      );
    } else if (diffInfo.lastTag) {
      console.log(`[release] No SDK/tooling changes detected since ${diffInfo.lastTag}.`);
    }
  }
  process.exit(0);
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

if (toolingTag) {
  const existingToolingTag = run(`git tag -l "${toolingTag}"`, "pipe").trim();
  if (existingToolingTag) {
    console.error(`Tag ${toolingTag} already exists.`);
    process.exit(1);
  }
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

if (toolingPkg && nextToolingVersion && toolingPkg.version !== nextToolingVersion) {
  toolingPkg.version = nextToolingVersion;
  writeFileSync(toolingPkgPath, `${JSON.stringify(toolingPkg, null, 2)}\n`, "utf8");
  changedFiles.push("tooling/package.json");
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
  if (nextToolingVersion && lockJson.packages.tooling) {
    if (lockJson.packages.tooling.version !== nextToolingVersion) {
      lockJson.packages.tooling.version = nextToolingVersion;
      lockChanged = true;
    }
  }
}
if (lockChanged) {
  writeFileSync(lockPath, `${JSON.stringify(lockJson, null, 2)}\n`, "utf8");
  changedFiles.push("package-lock.json");
}

if (changedFiles.length > 0) {
  const biomeTargets = changedFiles.filter(
    (f) => f !== "package-lock.json" && !f.startsWith("tooling/"),
  );
  if (biomeTargets.length > 0) {
    run(`npx biome format --write ${biomeTargets.join(" ")}`);
  }
}

console.log("[release] Running full verification gate (npm run check) after version bump...");
run("npm run check");

if (toolingTag) {
  run("npm pack --dry-run --workspace=@pilotlight-dev/script-toolchain");
}

// Include auto-synced SDK types if build updated tooling/sdk-types/index.d.ts
const postBuildDirty = run("git status --porcelain tooling/sdk-types/index.d.ts", "pipe").trim();
if (postBuildDirty && !changedFiles.includes("tooling/sdk-types/index.d.ts")) {
  changedFiles.push("tooling/sdk-types/index.d.ts");
}

if (changedFiles.length > 0) {
  run(`git add ${changedFiles.join(" ")}`);
  const commitMsg = toolingTag
    ? `chore(release): ${tag} & ${toolingTag}`
    : `chore(release): ${tag}`;
  run(`git commit -m "${commitMsg}"`);
}

run(`git tag -a "${tag}" -m "Release ${tag}"`);
if (toolingTag) {
  run(
    `git tag -a "${toolingTag}" -m "Release @pilotlight-dev/script-toolchain ${nextToolingVersion}"`,
  );
}
console.log(
  toolingTag
    ? `\n[release] Created tags ${tag} and ${toolingTag}.`
    : `\n[release] Created tag ${tag}.`,
);

if (!toolingTag) {
  const diffInfo = detectToolingChangesSinceLastTag();
  if (diffInfo.changed) {
    console.log(
      `\n[release] Notice: packages/script-sdk or tooling/ changed since ${diffInfo.lastTag || "last tooling tag"}.`,
    );
    console.log("[release] If you also want to publish @pilotlight-dev/script-toolchain to npm:");
    console.log("  npm run release:tooling -- patch --push");
  }
}

if (pushFlag) {
  run("git push origin main --follow-tags");
  console.log(
    toolingTag
      ? `[release] Pushed main, ${tag}, and ${toolingTag}. GitHub Actions will publish GHCR, Release & npm.`
      : `[release] Pushed main and ${tag} to origin. GitHub Actions will build GHCR & Release.`,
  );
} else {
  console.log("[release] Run the following command to publish:");
  console.log("  git push origin main --follow-tags");
}
