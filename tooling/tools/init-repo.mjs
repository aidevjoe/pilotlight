import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const name = args
  .find(
    (a, i) => !a.startsWith("-") && !(i > 0 && ["--spec", "--first"].includes(args[i - 1])),
  )
  ?.trim();
const specOverride = readArg("--spec");
const firstScript = readArg("--first");
const noInstall = args.includes("--no-install");
const noSkill = args.includes("--no-skill");
const force = args.includes("--force");

if (!name || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
  console.error(
    "Usage: pilot-scripts init <repo-name> [--spec <dependency-spec>] [--first <script-id>] [--no-install] [--no-skill] [--force]",
  );
  console.error("Examples:");
  console.error("  pilot-scripts init my-scripts");
  console.error("  pilot-scripts init my-scripts --first alice.hello");
  console.error("  pilot-scripts init my-scripts --spec file:/absolute/path/to/tooling");
  process.exit(1);
}

const targetDir = path.resolve(process.cwd(), name);
if (fs.existsSync(targetDir) && !force) {
  console.error(`Directory already exists: ${targetDir} (use --force to overwrite)`);
  process.exit(1);
}

const templateDir = path.join(packageRoot, "template");
if (!fs.existsSync(templateDir)) {
  console.error(`Missing template directory in toolchain: ${templateDir}`);
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });
fs.cpSync(templateDir, targetDir, { recursive: true, force: true });

// npm pack ignores .gitignore by default, so the template ships _gitignore and restores it here
const packedGitignore = path.join(targetDir, "_gitignore");
const targetGitignore = path.join(targetDir, ".gitignore");
if (fs.existsSync(packedGitignore)) {
  fs.renameSync(packedGitignore, targetGitignore);
}

if (!noSkill) {
  const skillSource = path.join(packageRoot, ".agents", "skills");
  const skillTarget = path.join(targetDir, ".agents", "skills");
  if (fs.existsSync(skillSource)) {
    fs.mkdirSync(path.dirname(skillTarget), { recursive: true });
    for (const entry of fs.readdirSync(skillSource, { withFileTypes: true })) {
      const src = path.join(skillSource, entry.name);
      const dest = path.join(skillTarget, entry.name);
      if (entry.isDirectory()) fs.cpSync(src, dest, { recursive: true, force: true });
    }
    console.log("[init] Installed script dev Skill -> .agents/skills/");
  }
}

const toolPkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
const isInstalled = packageRoot.split(path.sep).includes("node_modules");
const spec = specOverride ?? (isInstalled ? `^${toolPkg.version}` : `file:${packageRoot}`);
const nodeEngine = String(toolPkg.engines?.node ?? ">=24.0.0");
const nodeMajor = /\d+/.exec(nodeEngine)?.[0] ?? "24";

const pkgPath = path.join(targetDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.name = name;
pkg.engines = { ...pkg.engines, node: nodeEngine };
pkg.devDependencies["@pilotlight-dev/script-toolchain"] = spec;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

for (const wfName of ["ci.yml", "release.yml"]) {
  const wfPath = path.join(targetDir, ".github", "workflows", wfName);
  if (!fs.existsSync(wfPath)) continue;
  const raw = fs.readFileSync(wfPath, "utf8");
  const updated = raw
    .replace(/Setup Node\.js \d+/g, `Setup Node.js ${nodeMajor}`)
    .replace(/node-version:\s*["']?\d+["']?/g, `node-version: "${nodeMajor}"`);
  fs.writeFileSync(wfPath, updated, "utf8");
}

console.log(`[init] Created ${targetDir}`);
console.log(`[init] Toolchain dependency: ${spec}`);

if (noInstall) {
  console.log(`[init] Skipped dependency install. Run manually: cd ${name} && npm install`);
} else {
  const npmBin = process.env.npm_execpath
    ? process.execPath
    : process.platform === "win32"
      ? "npm.cmd"
      : "npm";
  const npmArgs = process.env.npm_execpath ? [process.env.npm_execpath, "install"] : ["install"];
  const result = spawnSync(npmBin, npmArgs, {
    cwd: targetDir,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    console.error(`[init] npm install failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[init] npm install exited with code ${result.status}`);
    process.exit(result.status ?? 1);
  }
  console.log("[init] Dependencies installed");
}

if (firstScript) {
  const result = spawnSync(
    process.execPath,
    [path.join(packageRoot, "tools", "new-script.mjs"), firstScript],
    {
      cwd: targetDir,
      stdio: "inherit",
      env: { ...process.env, PILOTLIGHT_SCRIPTS_ROOT: targetDir },
    },
  );
  if (result.error) {
    console.error(`[init] Failed to create initial script: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

console.log(`[init] Done. Next step: cd ${name} && npm run new -- <script-id>`);
