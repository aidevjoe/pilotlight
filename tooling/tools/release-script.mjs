#!/usr/bin/env node
/**
 * Release helper for user script repositories powered by @pilotlight-dev/script-toolchain.
 *
 * Usage:
 *   pilot-scripts release <scriptDir|scriptId> <patch|minor|major|x.y.z> [--tag vX.Y.Z] [--push] [--dry-run]
 *   pilot-scripts release --check
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = process.cwd();
const scriptsRoot = path.join(repoRoot, "scripts");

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
      if (key === "tag" && next && !next.startsWith("--")) {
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
  console.log(`用法:
  pilot-scripts release <脚本目录或ID> <patch|minor|major|x.y.z> [--tag vX.Y.Z] [--push] [--dry-run]
  pilot-scripts release --check

示例:
  npm run release -- scripts/daily-sign patch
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

function computeNextVersion(current, spec) {
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec)) {
    return spec;
  }
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!m) {
    throw new Error(`无法解析当前 manifest.json 版本号: ${current}`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(`无效版本参数 "${spec}"，请使用 patch / minor / major 或语义化版本号 (如 1.0.1)`);
}

function runCheck() {
  const lastTag = runGit(["describe", "--tags", "--abbrev=0", "--match", "v*"], true);
  if (!lastTag) {
    console.log("[release:check] 尚未创建任何 v* 标签，跳过变更版本比对。");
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
    console.log(`[release:check] 自 ${lastTag} 以来 scripts/ 无代码变动。`);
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
      warnings.push(`${relManifest} (代码已变动，但 version 仍停留在 ${currentVersion})`);
    }
  }
  if (warnings.length > 0) {
    console.error(`[release:check] 发现以下脚本自 ${lastTag} 以来有改动但未升级 version：`);
    for (const w of warnings) {
      console.error(`  - ${w}`);
    }
    process.exit(1);
  }
  console.log(`[release:check] 所有变动脚本均已升级版本号（对比基线 ${lastTag}）。`);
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
  console.error(`未找到脚本 "${targetSelector}"。可用脚本：`);
  for (const s of allScripts) {
    console.error(`  - ${s.relDir} (id=${s.manifest.id}, version=${s.manifest.version})`);
  }
  process.exit(1);
}

const currentVersion = String(matched.manifest.version ?? "0.0.0");
const nextVersion = computeNextVersion(currentVersion, versionSpec);
const tag =
  typeof flags.get("tag") === "string"
    ? String(flags.get("tag"))
    : `v${nextVersion}`;
const dryRun = Boolean(flags.get("dry-run"));
const shouldPush = Boolean(flags.get("push"));

console.log(`[release] ${matched.manifest.id} (${matched.relDir}): ${currentVersion} -> ${nextVersion}`);

if (dryRun) {
  console.log(`[release] --dry-run 模式，目标标签 ${tag}，未修改文件。`);
  process.exit(0);
}

matched.manifest.version = nextVersion;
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
  console.log(`\n[release] 已推送 ${tag}，GitHub Actions 将自动打包并发布 Release。`);
} else {
  console.log("\n[release] 版本已更新并校验通过！推送标签即可触发 GitHub Release：");
  console.log(`  git add ${relManifest}`);
  console.log(`  git commit -m "chore(release): ${matched.manifest.id}@${nextVersion}"`);
  console.log(`  git tag -a ${tag} -m "Release ${tag}"`);
  console.log("  git push origin HEAD --follow-tags");
}
