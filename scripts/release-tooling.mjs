#!/usr/bin/env node
/**
 * Bump @pilotlight-dev/script-toolchain version consistently across:
 *   - tooling/package.json
 *   - tooling/package-lock.json
 *   - tooling/template/package.json
 *
 * Syncs bundled SDK types, verifies build/sync/lint/pack, and optionally commits,
 * tags (tooling-v<version>), and pushes to trigger GitHub Actions npm publish.
 *
 * Usage:
 *   npm run release:tooling -- patch
 *   npm run release:tooling -- patch --push
 *   npm run release:tooling -- 0.2.3 --publish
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
const toolingLockPath = path.join(toolingDir, "package-lock.json");
const templatePkgPath = path.join(toolingDir, "template", "package.json");

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const targetArg = args.find((a) => !a.startsWith("--"));

const dryRun = flags.has("--dry-run");
const shouldPush = flags.has("--push");
const shouldPublish = flags.has("--publish");
const skipChecks = flags.has("--skip-checks");

function printUsage() {
  console.log(`用法: npm run release:tooling -- <patch|minor|major|x.y.z> [选项]

选项:
  --push         校验通过后自动 commit、打 tooling-v<version> 标签并推送到 origin（触发 CI 发 npm）
  --publish      校验通过后直接在本地执行 npm publish
  --dry-run      仅预览目标版本号，不写入文件
  --skip-checks  跳过 build / sync:sdk / check:sync / lint（仅调试用）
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
    throw new Error(`无法解析当前版本号: ${current}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(
    `无效的版本参数 "${spec}"，请使用 patch / minor / major 或完整语义化版本号 (如 0.2.3)`,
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
  console.log("[release:tooling] --dry-run 模式，未修改任何文件。");
  process.exit(0);
}

if (shouldPush) {
  const status = runCapture("git", ["status", "--porcelain"]);
  if (status) {
    console.error("[release:tooling] 使用 --push 要求工作区干净，请先提交或暂存当前改动。");
    process.exit(1);
  }
  const branch = runCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") {
    console.error(`[release:tooling] 使用 --push 必须在 main 分支（当前分支: ${branch}）。`);
    process.exit(1);
  }
  const existingTag = runCapture("git", ["tag", "-l", tag]);
  if (existingTag) {
    console.error(`[release:tooling] 标签 ${tag} 已存在。`);
    process.exit(1);
  }
}

// 1. Update tooling/package.json
toolingPkg.version = nextVersion;
writeJson(toolingPkgPath, toolingPkg);

// 2. Update tooling/package-lock.json
if (fs.existsSync(toolingLockPath)) {
  const lock = readJson(toolingLockPath);
  lock.version = nextVersion;
  if (lock.packages?.[""]) {
    lock.packages[""].version = nextVersion;
  }
  writeJson(toolingLockPath, lock);
}

// 3. Update tooling/template/package.json
if (fs.existsSync(templatePkgPath)) {
  const tplPkg = readJson(templatePkgPath);
  if (tplPkg.devDependencies?.["@pilotlight-dev/script-toolchain"]) {
    tplPkg.devDependencies["@pilotlight-dev/script-toolchain"] = `^${nextVersion}`;
    writeJson(templatePkgPath, tplPkg);
  }
}

console.log(
  "[release:tooling] 已同步更新 tooling/package.json、package-lock.json 与 template/package.json",
);

// 4. Build, sync SDK types, and run full verification gates
if (!skipChecks) {
  run("npm", ["run", "build"]);
  run("npm", ["run", "sync:sdk"], toolingDir);
  run("npm", ["run", "check:sync"]);
  run("npm", ["run", "lint"]);
}

// 5. Preview npm tarball
run("npm", ["pack", "--dry-run"], toolingDir);

// 6. Publish locally, push tag for CI, or print next steps
if (shouldPublish) {
  run("npm", ["publish", "--access", "public"], toolingDir);
  console.log(`\n[release:tooling] 已发布 @pilotlight-dev/script-toolchain@${nextVersion}`);
} else if (shouldPush) {
  run("git", [
    "add",
    "tooling/package.json",
    "tooling/package-lock.json",
    "tooling/template/package.json",
    "tooling/sdk-types/index.d.ts",
  ]);
  run("git", [
    "commit",
    "-m",
    `chore(tooling): release @pilotlight-dev/script-toolchain ${nextVersion}`,
  ]);
  run("git", ["tag", "-a", tag, "-m", `Release @pilotlight-dev/script-toolchain ${nextVersion}`]);
  run("git", ["push", "origin", "main", "--follow-tags"]);
  console.log(`\n[release:tooling] 已推送 main 与 ${tag}，GitHub Actions 将自动发布到 npm。`);
} else {
  console.log("\n[release:tooling] 准备就绪！推送标签即可触发 GitHub Actions 自动发布 npm：");
  console.log(
    "  git add tooling/package.json tooling/package-lock.json tooling/template/package.json tooling/sdk-types/index.d.ts",
  );
  console.log(
    `  git commit -m "chore(tooling): release @pilotlight-dev/script-toolchain ${nextVersion}"`,
  );
  console.log(`  git tag -a ${tag} -m "Release @pilotlight-dev/script-toolchain ${nextVersion}"`);
  console.log("  git push origin main --follow-tags");
}
